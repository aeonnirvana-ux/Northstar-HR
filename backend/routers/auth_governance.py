"""
Auth, Sessions, 2FA (TOTP), Password Reset, User Management, Bulk CSV Import,
Company Settings, Indian Statutory Policies, Workspace Reset, Background Jobs,
and Immutable Audit Log routes.
"""
from __future__ import annotations

import datetime
import json
import re
import secrets
import string
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field
import pyotp

from backend.config import get_settings
from backend.db import fetch_all, fetch_one, get_db_cursor, now_utc_iso, now_utc_mysql
from backend.email_service import build_password_reset_email, build_welcome_email
from backend.hris_logic import (
    build_audit_log_csv,
    build_bulk_import_template_csv,
    calculate_compensation,
    calculate_us_fica,
    compute_default_401k,
    encrypt_sensitive_field,
    estimate_annual_us_federal_tax,
    estimate_annual_us_state_tax,
    format_dob_to_vault_password,
    hash_vault_password,
    is_valid_ein,
    mask_bank_account_number,
    mask_ssn,
    validate_bulk_import_rows,
    verify_vault_password,
)
from backend.jobs import enqueue_job, process_pending_jobs
from backend.security import (
    check_login_rate_limit,
    create_user_session,
    extract_client_ip,
    get_current_user,
    hash_session_token,
    load_auth_user_by_id,
    record_login_attempt,
    require_roles,
    revoke_all_user_sessions,
    revoke_session_token,
    write_audit_log,
)

router = APIRouter()


def _generate_temp_password(length: int = 14) -> str:
    alphabet = string.ascii_letters + string.digits + "@#$%&*!"
    # Guarantee at least one upper, lower, digit, and symbol
    chars = [
        secrets.choice(string.ascii_uppercase),
        secrets.choice(string.ascii_lowercase),
        secrets.choice(string.digits),
        secrets.choice("@#$%&*!"),
        *[secrets.choice(alphabet) for _ in range(max(8, length) - 4)],
    ]
    secrets.SystemRandom().shuffle(chars)
    return "".join(chars)


def _validate_password_strength(password: str) -> None:
    if len(password) < 8:
        raise HTTPException(status_code=400, detail="Password must be at least 8 characters long.")
    if not any(c.isupper() for c in password) or not any(c.islower() for c in password) or not any(c.isdigit() for c in password):
        raise HTTPException(
            status_code=400,
            detail="Password must contain at least one uppercase letter, one lowercase letter, and one digit.",
        )


class LoginPayload(BaseModel):
    email: str = Field(..., min_length=3, max_length=150)
    password: str = Field(..., min_length=4, max_length=128)
    totpCode: str | None = Field(default=None, max_length=10)


class DemoLoginPayload(BaseModel):
    role: str


class CreateUserPayload(BaseModel):
    displayName: str = Field(..., min_length=2, max_length=120)
    email: str = Field(..., min_length=3, max_length=150)
    role: str = Field(default="EMPLOYEE")
    employeeId: int | None = Field(default=None, gt=0)
    password: str | None = Field(default=None, min_length=8, max_length=128)


class UpdateUserPayload(BaseModel):
    displayName: str | None = Field(default=None, min_length=2, max_length=120)
    role: str | None = None
    isActive: bool | None = None


class ChangePasswordPayload(BaseModel):
    currentPassword: str = Field(..., min_length=4, max_length=128)
    newPassword: str = Field(..., min_length=8, max_length=128)


class ForgotPasswordPayload(BaseModel):
    email: str = Field(..., min_length=3, max_length=150)


class ResetPasswordPayload(BaseModel):
    token: str = Field(..., min_length=16, max_length=256)
    newPassword: str = Field(..., min_length=8, max_length=128)


class TotpCodePayload(BaseModel):
    code: str = Field(..., min_length=6, max_length=10)


class BulkCsvPayload(BaseModel):
    csvText: str = Field(..., min_length=10, max_length=2_000_000)


class CompanySettingsPayload(BaseModel):
    companyName: str = Field(..., min_length=2, max_length=100)
    legalEntityName: str = Field(..., min_length=2, max_length=160)
    registeredAddress: str = Field(..., min_length=5, max_length=300)
    ein: str
    stateTaxId: str = Field(..., min_length=3, max_length=60)
    sutaAccountNumber: str = Field(..., min_length=3, max_length=60)
    brandAccentColor: str


class HolidayItem(BaseModel):
    id: str = Field(..., min_length=1, max_length=40)
    date: str
    name: str = Field(..., min_length=2, max_length=100)
    type: str


class PolicyUpdatePayload(BaseModel):
    ptoQuota: int = Field(..., ge=0, le=90)
    sickLeaveQuota: int = Field(..., ge=0, le=60)
    floatingHolidayQuota: int = Field(..., ge=0, le=30)
    retirement401kDefaultPct: float = Field(..., ge=0, le=50)
    retirement401kEmployerMatchPct: float = Field(..., ge=0, le=20)
    socialSecurityPct: float = Field(6.2, ge=0, le=15)
    socialSecurityWageBase: float = Field(176100.0, ge=0, le=1000000)
    medicarePct: float = Field(1.45, ge=0, le=10)
    additionalMedicarePct: float = Field(0.9, ge=0, le=5)
    additionalMedicareThreshold: float = Field(200000.0, ge=0, le=2000000)
    futaPct: float = Field(0.6, ge=0, le=10)
    sutaPct: float = Field(2.7, ge=0, le=15)
    defaultStateTaxPct: float = Field(4.5, ge=0, le=15)
    defaultPayFrequency: str = Field(default="BIWEEKLY")
    holidays: list[HolidayItem] = Field(default_factory=list, max_length=50)


class ClearSamplePayload(BaseModel):
    confirmationPhrase: str


class MaintenanceJobPayload(BaseModel):
    runPruneSessions: bool = True
    runExpireOffers: bool = True
    runMonthlyLeaveAccrual: bool = False
    earnedIncrement: float = Field(default=1.5, ge=0.5, le=5.0)


def get_company_settings() -> dict[str, Any]:
    row = fetch_one(
        """
        SELECT id, company_name AS companyName, legal_entity_name AS legalEntityName,
               registered_address AS registeredAddress,
               COALESCE(NULLIF(TRIM(ein), ''), '84-3921048') AS ein,
               COALESCE(NULLIF(TRIM(state_tax_id), ''), 'TX-32084910248') AS stateTaxId,
               COALESCE(NULLIF(TRIM(suta_account_number), ''), 'SUTA-TX-0482910') AS sutaAccountNumber,
               brand_accent_color AS brandAccentColor,
               updated_at AS updatedAt
        FROM company_settings WHERE id = 1
        """
    )
    if row:
        return row
    return {
        "id": 1,
        "companyName": "Northstar HR",
        "legalEntityName": "Northstar People Technologies, Inc.",
        "registeredAddress": "500 Congress Ave, Suite 1400, Austin, TX 78701",
        "ein": "84-3921048",
        "stateTaxId": "TX-32084910248",
        "sutaAccountNumber": "SUTA-TX-0482910",
        "brandAccentColor": "#1d4ed8",
        "updatedAt": now_utc_iso(),
    }


def get_policy_configuration() -> dict[str, Any]:
    row = fetch_one(
        """
        SELECT id, pto_quota AS ptoQuota, sick_leave_quota AS sickLeaveQuota,
               floating_holiday_quota AS floatingHolidayQuota,
               retirement_401k_default_pct AS retirement401kDefaultPct,
               retirement_401k_employer_match_pct AS retirement401kEmployerMatchPct,
               social_security_pct AS socialSecurityPct,
               social_security_wage_base AS socialSecurityWageBase,
               medicare_pct AS medicarePct,
               additional_medicare_pct AS additionalMedicarePct,
               additional_medicare_threshold AS additionalMedicareThreshold,
               futa_pct AS futaPct,
               suta_pct AS sutaPct,
               default_state_tax_pct AS defaultStateTaxPct,
               default_pay_frequency AS defaultPayFrequency,
               holidays_json AS holidaysJson,
               updated_at AS updatedAt
        FROM policy_configurations WHERE id = 1
        """
    )
    holidays: list[dict[str, Any]] = []
    if row and row.get("holidaysJson"):
        raw_h = row["holidaysJson"]
        if isinstance(raw_h, list):
            holidays = raw_h
        elif isinstance(raw_h, str):
            try:
                holidays = json.loads(raw_h)
            except Exception:
                holidays = []

    return {
        "id": 1,
        "ptoQuota": int(row["ptoQuota"]) if row else 15,
        "sickLeaveQuota": int(row["sickLeaveQuota"]) if row else 7,
        "floatingHolidayQuota": int(row["floatingHolidayQuota"]) if row else 3,
        "retirement401kDefaultPct": float(row["retirement401kDefaultPct"]) if row else 5.0,
        "retirement401kEmployerMatchPct": float(row["retirement401kEmployerMatchPct"]) if row else 4.0,
        "socialSecurityPct": float(row["socialSecurityPct"]) if row else 6.2,
        "socialSecurityWageBase": float(row["socialSecurityWageBase"]) if row else 176100.0,
        "medicarePct": float(row["medicarePct"]) if row else 1.45,
        "additionalMedicarePct": float(row["additionalMedicarePct"]) if row else 0.9,
        "additionalMedicareThreshold": float(row["additionalMedicareThreshold"]) if row else 200000.0,
        "futaPct": float(row["futaPct"]) if row else 0.6,
        "sutaPct": float(row["sutaPct"]) if row else 2.7,
        "defaultStateTaxPct": float(row["defaultStateTaxPct"]) if row else 4.5,
        "defaultPayFrequency": str(row["defaultPayFrequency"]) if row else "BIWEEKLY",
        "holidays": holidays,
        "updatedAt": row["updatedAt"] if row else now_utc_iso(),
    }


def _build_bulk_context() -> tuple[set[str], set[str], dict[str, dict[str, Any]], dict[str, int]]:
    emps = fetch_all("SELECT id, employee_code, email FROM employees WHERE deleted_at IS NULL")
    depts = fetch_all("SELECT id, code, name FROM departments WHERE deleted_at IS NULL")
    existing_emails: set[str] = set()
    existing_codes: set[str] = set()
    manager_ids: dict[str, int] = {}
    for e in emps:
        em = str(e["email"]).strip().lower()
        existing_emails.add(em)
        existing_codes.add(str(e["employee_code"]).strip().upper())
        manager_ids[em] = int(e["id"])

    dept_map: dict[str, dict[str, Any]] = {}
    for d in depts:
        dept_map[str(d["name"]).strip().lower()] = {"id": int(d["id"]), "name": d["name"]}
        dept_map[str(d["code"]).strip().lower()] = {"id": int(d["id"]), "name": d["name"]}
    return existing_emails, existing_codes, dept_map, manager_ids


@router.get("/settings/public")
def public_branding() -> dict[str, Any]:
    s = get_company_settings()
    settings = get_settings()
    return {
        "companyName": s["companyName"],
        "legalEntityName": s["legalEntityName"],
        "brandAccentColor": s["brandAccentColor"],
        "demoLoginEnabled": settings.demo_login_allowed,
    }


@router.post("/auth/login")
def login(payload: LoginPayload, request: Request) -> dict[str, Any]:
    email = payload.email.strip().lower()
    if not re.match(r"^[^\s@]+@[^\s@]+\.[^\s@]+$", email):
        raise HTTPException(status_code=400, detail="Enter a valid work email address.")

    ip = extract_client_ip(request)
    check_login_rate_limit(email, ip)

    user_row = fetch_one(
        """
        SELECT user_id, display_name, email, password_hash, role, is_active,
               totp_enabled, totp_secret
        FROM users WHERE LOWER(email) = %s
        """,
        (email,),
    )
    if (
        not user_row
        or not user_row["is_active"]
        or not verify_vault_password(payload.password, user_row["password_hash"])
    ):
        record_login_attempt(email, ip, succeeded=False)
        raise HTTPException(status_code=401, detail="Invalid email or password.")

    if user_row.get("totp_enabled") and user_row.get("totp_secret"):
        code = (payload.totpCode or "").strip()
        if not code:
            raise HTTPException(
                status_code=401,
                detail="2FA authenticator code is required for this account.",
            )
        totp = pyotp.TOTP(str(user_row["totp_secret"]))
        if not totp.verify(code, valid_window=1):
            record_login_attempt(email, ip, succeeded=False)
            raise HTTPException(status_code=401, detail="Invalid 2FA authenticator code.")

    record_login_attempt(email, ip, succeeded=True)
    ua = request.headers.get("user-agent", "unknown")
    session = create_user_session(int(user_row["user_id"]), ip, ua)
    user = load_auth_user_by_id(int(user_row["user_id"]))

    write_audit_log(
        actor_user_id=int(user_row["user_id"]),
        actor_name=user_row["display_name"],
        actor_role=user_row["role"],
        module="AUTH",
        action_type="LOGIN",
        target_entity=user_row["email"],
        change_summary=f"Signed in via email/password portal ({user_row['role']}).",
        ip_address=ip,
    )
    return {"token": session["token"], "expiresAt": session["expiresAt"], "user": user}


@router.post("/auth/demo-login")
def demo_login(payload: DemoLoginPayload, request: Request) -> dict[str, Any]:
    if not get_settings().demo_login_allowed:
        raise HTTPException(
            status_code=403,
            detail="Demo role switcher is disabled in this environment. Use email and password sign-in.",
        )
    if payload.role not in ("SUPER_ADMIN", "HR_MANAGER", "REPORTING_MANAGER", "EMPLOYEE"):
        raise HTTPException(status_code=400, detail="Select a valid demo role.")

    user_row = fetch_one(
        """
        SELECT user_id, display_name, email, role
        FROM users WHERE role = %s AND is_active = 1
        ORDER BY user_id ASC LIMIT 1
        """,
        (payload.role,),
    )
    if not user_row:
        raise HTTPException(status_code=404, detail=f"No active user account found for role {payload.role}.")

    ip = extract_client_ip(request)
    ua = request.headers.get("user-agent", "unknown")
    session = create_user_session(int(user_row["user_id"]), ip, ua)
    user = load_auth_user_by_id(int(user_row["user_id"]))

    write_audit_log(
        actor_user_id=int(user_row["user_id"]),
        actor_name=user_row["display_name"],
        actor_role=user_row["role"],
        module="AUTH",
        action_type="DEMO_ROLE_LOGIN",
        target_entity=user_row["email"],
        change_summary=f"Authenticated via Demo Handover Role Switcher as {user_row['role']}.",
        ip_address=ip,
    )
    return {"token": session["token"], "expiresAt": session["expiresAt"], "user": user}


@router.get("/auth/me")
def auth_me(user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    return {"user": user}


@router.post("/auth/logout")
def auth_logout(request: Request, user: dict[str, Any] = Depends(get_current_user)) -> dict[str, bool]:
    raw_token = getattr(request.state, "raw_session_token", None)
    if raw_token:
        revoke_session_token(raw_token)
    write_audit_log(
        request=request,
        user=user,
        module="AUTH",
        action_type="LOGOUT",
        target_entity=user["email"],
        change_summary="Signed out and revoked active session token.",
    )
    return {"loggedOut": True}


# =============================================================================
# PASSWORD LIFECYCLE, 2FA (TOTP) & ACTIVE SESSIONS
# =============================================================================
@router.post("/auth/change-password")
def change_password(
    payload: ChangePasswordPayload,
    request: Request,
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    _validate_password_strength(payload.newPassword)
    row = fetch_one(
        "SELECT user_id, password_hash FROM users WHERE user_id = %s",
        (user["userId"],),
    )
    if not row or not verify_vault_password(payload.currentPassword, row["password_hash"]):
        raise HTTPException(status_code=401, detail="Current password is incorrect.")

    new_hash = hash_vault_password(payload.newPassword)
    current_token = getattr(request.state, "raw_session_token", None)
    current_hash = hash_session_token(current_token) if current_token else None

    with get_db_cursor(dictionary=False) as (_, cursor):
        cursor.execute(
            """
            UPDATE users
            SET password_hash = %s, must_change_password = 0, updated_at = CURRENT_TIMESTAMP
            WHERE user_id = %s
            """,
            (new_hash, user["userId"]),
        )
        if current_hash:
            cursor.execute(
                "DELETE FROM sessions WHERE user_id = %s AND session_id != %s",
                (user["userId"], current_hash),
            )
            revoked_others = cursor.rowcount
        else:
            revoked_others = 0

    write_audit_log(
        request=request,
        user=user,
        module="AUTH",
        action_type="CHANGE_PASSWORD",
        target_entity=user["email"],
        change_summary=f"Changed account password and revoked {revoked_others} other active session(s).",
    )
    return {"changed": True, "revokedOtherSessions": revoked_others}


@router.post("/auth/forgot-password")
def forgot_password(payload: ForgotPasswordPayload, request: Request) -> dict[str, Any]:
    email = payload.email.strip().lower()
    if not re.match(r"^[^\s@]+@[^\s@]+\.[^\s@]+$", email):
        raise HTTPException(status_code=400, detail="Enter a valid work email address.")

    settings = get_settings()
    user_row = fetch_one(
        "SELECT user_id, display_name, email, is_active FROM users WHERE LOWER(email) = %s",
        (email,),
    )

    dev_token: str | None = None
    if user_row and user_row.get("is_active"):
        raw_token = secrets.token_urlsafe(32)
        token_hash = hash_session_token(raw_token)
        expires_mysql = (
            datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=30)
        ).strftime("%Y-%m-%d %H:%M:%S")
        with get_db_cursor(dictionary=False) as (_, cursor):
            cursor.execute(
                """
                INSERT INTO password_reset_tokens (token_hash, user_id, expires_at)
                VALUES (%s, %s, %s)
                """,
                (token_hash, int(user_row["user_id"]), expires_mysql),
            )
        reset_url = f"{settings.app_base_url.rstrip('/')}/reset-password?token={raw_token}"
        company = get_company_settings()
        subj, html = build_password_reset_email(
            user_row["display_name"],
            raw_token,
            reset_url,
            company_name=company["companyName"],
            accent_color=company["brandAccentColor"],
        )
        enqueue_job("SEND_EMAIL", {"to_email": user_row["email"], "subject": subj, "html_body": html})
        process_pending_jobs(limit=5)
        if not settings.is_production:
            dev_token = raw_token

        write_audit_log(
            actor_user_id=int(user_row["user_id"]),
            actor_name=user_row["display_name"],
            actor_role="USER",
            module="AUTH",
            action_type="PASSWORD_RESET_REQUESTED",
            target_entity=user_row["email"],
            change_summary="Issued single-use 30-minute password reset token.",
            ip_address=extract_client_ip(request),
        )

    resp: dict[str, Any] = {
        "accepted": True,
        "message": "If an active account exists for that email, a password reset link has been sent.",
    }
    if dev_token is not None:
        resp["devResetToken"] = dev_token
    return resp


@router.post("/auth/reset-password")
def reset_password(payload: ResetPasswordPayload, request: Request) -> dict[str, Any]:
    _validate_password_strength(payload.newPassword)
    token_hash = hash_session_token(payload.token)
    row = fetch_one(
        """
        SELECT prt.id, prt.user_id, prt.expires_at, prt.used_at, u.email, u.display_name
        FROM password_reset_tokens prt
        INNER JOIN users u ON u.user_id = prt.user_id
        WHERE prt.token_hash = %s
        """,
        (token_hash,),
    )
    if not row or row.get("used_at"):
        raise HTTPException(status_code=400, detail="Reset token is invalid or has already been used.")

    try:
        exp_dt = datetime.datetime.fromisoformat(str(row["expires_at"]).replace("Z", "+00:00"))
    except ValueError:
        raise HTTPException(status_code=400, detail="Reset token is invalid.")
    if exp_dt <= datetime.datetime.now(datetime.timezone.utc):
        raise HTTPException(status_code=400, detail="Reset token has expired. Request a new one.")

    new_hash = hash_vault_password(payload.newPassword)
    uid = int(row["user_id"])
    with get_db_cursor(dictionary=False) as (_, cursor):
        cursor.execute(
            """
            UPDATE users
            SET password_hash = %s, must_change_password = 0, failed_login_attempts = 0,
                locked_until = NULL, updated_at = CURRENT_TIMESTAMP
            WHERE user_id = %s
            """,
            (new_hash, uid),
        )
        cursor.execute(
            "UPDATE password_reset_tokens SET used_at = %s WHERE id = %s",
            (now_utc_mysql(), int(row["id"])),
        )
        cursor.execute("DELETE FROM sessions WHERE user_id = %s", (uid,))
        cursor.execute("DELETE FROM vault_sessions WHERE user_id = %s", (uid,))
        cursor.execute("DELETE FROM login_attempts WHERE identifier = %s AND succeeded = 0", (row["email"].lower(),))

    write_audit_log(
        actor_user_id=uid,
        actor_name=row["display_name"],
        actor_role="USER",
        module="AUTH",
        action_type="PASSWORD_RESET_COMPLETED",
        target_entity=row["email"],
        change_summary="Completed password reset via single-use token and revoked all active sessions.",
        ip_address=extract_client_ip(request),
    )
    return {"reset": True}


@router.post("/auth/2fa/setup")
def setup_2fa(
    request: Request,
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    secret = pyotp.random_base32()
    with get_db_cursor(dictionary=False) as (_, cursor):
        cursor.execute(
            "UPDATE users SET totp_secret = %s, totp_enabled = 0, updated_at = CURRENT_TIMESTAMP WHERE user_id = %s",
            (secret, user["userId"]),
        )
    company = get_company_settings()
    uri = pyotp.TOTP(secret).provisioning_uri(
        name=user["email"],
        issuer_name=company["companyName"],
    )
    write_audit_log(
        request=request,
        user=user,
        module="AUTH",
        action_type="TOTP_2FA_SETUP",
        target_entity=user["email"],
        change_summary="Generated new TOTP 2FA authenticator secret (pending confirmation).",
    )
    return {"secret": secret, "provisioningUri": uri, "enabled": False}


@router.post("/auth/2fa/enable")
def enable_2fa(
    payload: TotpCodePayload,
    request: Request,
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    row = fetch_one("SELECT totp_secret FROM users WHERE user_id = %s", (user["userId"],))
    if not row or not row.get("totp_secret"):
        raise HTTPException(status_code=400, detail="Run /api/auth/2fa/setup before enabling 2FA.")
    if not pyotp.TOTP(str(row["totp_secret"])).verify(payload.code.strip(), valid_window=1):
        raise HTTPException(status_code=400, detail="Invalid 6-digit authenticator code.")

    with get_db_cursor(dictionary=False) as (_, cursor):
        cursor.execute(
            "UPDATE users SET totp_enabled = 1, updated_at = CURRENT_TIMESTAMP WHERE user_id = %s",
            (user["userId"],),
        )
    write_audit_log(
        request=request,
        user=user,
        module="AUTH",
        action_type="TOTP_2FA_ENABLED",
        target_entity=user["email"],
        change_summary="Verified TOTP code and enabled 2FA protection on account.",
    )
    return {"enabled": True}


@router.post("/auth/2fa/disable")
def disable_2fa(
    payload: TotpCodePayload,
    request: Request,
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    row = fetch_one("SELECT totp_secret, totp_enabled FROM users WHERE user_id = %s", (user["userId"],))
    if not row or not row.get("totp_enabled"):
        return {"enabled": False}
    if not pyotp.TOTP(str(row["totp_secret"])).verify(payload.code.strip(), valid_window=1):
        raise HTTPException(status_code=400, detail="Valid 6-digit TOTP code required to disable 2FA.")

    with get_db_cursor(dictionary=False) as (_, cursor):
        cursor.execute(
            "UPDATE users SET totp_enabled = 0, totp_secret = NULL, updated_at = CURRENT_TIMESTAMP WHERE user_id = %s",
            (user["userId"],),
        )
    write_audit_log(
        request=request,
        user=user,
        module="AUTH",
        action_type="TOTP_2FA_DISABLED",
        target_entity=user["email"],
        change_summary="Disabled TOTP 2FA on account.",
    )
    return {"enabled": False}


@router.get("/auth/sessions")
def list_my_sessions(
    request: Request,
    user: dict[str, Any] = Depends(get_current_user),
) -> list[dict[str, Any]]:
    current_token = getattr(request.state, "raw_session_token", None)
    current_hash = hash_session_token(current_token) if current_token else None
    rows = fetch_all(
        """
        SELECT session_id, ip_address AS ipAddress, user_agent AS userAgent,
               expires_at AS expiresAt, created_at AS createdAt
        FROM sessions
        WHERE user_id = %s AND expires_at > %s
        ORDER BY created_at DESC
        """,
        (user["userId"], now_utc_mysql()),
    )
    return [
        {
            "sessionPrefix": str(r["session_id"])[:12],
            "isCurrent": r["session_id"] == current_hash,
            "ipAddress": r["ipAddress"],
            "userAgent": r["userAgent"],
            "expiresAt": r["expiresAt"],
            "createdAt": r["createdAt"],
        }
        for r in rows
    ]


@router.delete("/auth/sessions")
def revoke_other_sessions(
    request: Request,
    includeCurrent: bool = Query(default=False),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    current_token = getattr(request.state, "raw_session_token", None)
    current_hash = hash_session_token(current_token) if current_token else None
    if includeCurrent or not current_hash:
        revoked = revoke_all_user_sessions(int(user["userId"]))
    else:
        with get_db_cursor(dictionary=False) as (_, cursor):
            cursor.execute(
                "DELETE FROM sessions WHERE user_id = %s AND session_id != %s",
                (user["userId"], current_hash),
            )
            revoked = cursor.rowcount
    write_audit_log(
        request=request,
        user=user,
        module="AUTH",
        action_type="REVOKE_SESSIONS",
        target_entity=user["email"],
        change_summary=f"Revoked {revoked} session(s) (includeCurrent={includeCurrent}).",
    )
    return {"revokedSessions": revoked}


# =============================================================================
# USER & ACCOUNT MANAGEMENT (ADMIN / HR)
# =============================================================================
@router.get("/users")
def list_users(
    _user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> list[dict[str, Any]]:
    rows = fetch_all(
        """
        SELECT u.user_id AS userId, u.employee_id AS employeeId, e.employee_code AS employeeCode,
               u.display_name AS displayName, u.email, u.role, u.is_active AS isActive,
               u.must_change_password AS mustChangePassword, u.totp_enabled AS totpEnabled,
               u.last_login AS lastLogin, u.created_at AS createdAt
        FROM users u
        LEFT JOIN employees e ON e.id = u.employee_id
        ORDER BY u.user_id ASC
        """
    )
    for r in rows:
        r["isActive"] = bool(r["isActive"])
        r["mustChangePassword"] = bool(r["mustChangePassword"])
        r["totpEnabled"] = bool(r["totpEnabled"])
    return rows


@router.post("/users", status_code=201)
def create_user_account(
    payload: CreateUserPayload,
    request: Request,
    actor: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    email = payload.email.strip().lower()
    if not re.match(r"^[^\s@]+@[^\s@]+\.[^\s@]+$", email):
        raise HTTPException(status_code=400, detail="Enter a valid work email address.")
    if payload.role not in ("SUPER_ADMIN", "HR_MANAGER", "REPORTING_MANAGER", "EMPLOYEE"):
        raise HTTPException(status_code=400, detail="Invalid role.")
    if payload.role == "SUPER_ADMIN" and actor["role"] != "SUPER_ADMIN":
        raise HTTPException(status_code=403, detail="Only SUPER_ADMIN can create another SUPER_ADMIN account.")

    existing = fetch_one("SELECT user_id FROM users WHERE LOWER(email) = %s", (email,))
    if existing:
        raise HTTPException(status_code=409, detail="A user account with this email already exists.")

    temp_pw = payload.password if payload.password else _generate_temp_password()
    _validate_password_strength(temp_pw)
    pw_hash = hash_vault_password(temp_pw)
    must_change = 0 if payload.password else 1

    with get_db_cursor(dictionary=False) as (_, cursor):
        cursor.execute(
            """
            INSERT INTO users (employee_id, display_name, email, password_hash, role, is_active, must_change_password)
            VALUES (%s, %s, %s, %s, %s, 1, %s)
            """,
            (payload.employeeId, payload.displayName.strip(), email, pw_hash, payload.role, must_change),
        )
        new_uid = int(cursor.lastrowid)

    settings = get_settings()
    company = get_company_settings()
    subj, html = build_welcome_email(
        payload.displayName.strip(),
        email,
        temp_pw,
        f"{settings.app_base_url.rstrip('/')}/login",
        company_name=company["companyName"],
        accent_color=company["brandAccentColor"],
    )
    enqueue_job("SEND_EMAIL", {"to_email": email, "subject": subj, "html_body": html})
    process_pending_jobs(limit=5)

    write_audit_log(
        request=request,
        user=actor,
        module="AUTH",
        action_type="CREATE_USER",
        target_entity=email,
        change_summary=f"Provisioned {payload.role} user account for {payload.displayName.strip()}.",
    )
    resp: dict[str, Any] = {
        "user": load_auth_user_by_id(new_uid),
        "welcomeEmailQueued": True,
    }
    if not settings.is_production and not payload.password:
        resp["devTemporaryPassword"] = temp_pw
    return resp


@router.patch("/users/{user_id}")
def update_user_account(
    user_id: int,
    payload: UpdateUserPayload,
    request: Request,
    actor: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    target = fetch_one(
        "SELECT user_id, display_name, email, role, is_active FROM users WHERE user_id = %s",
        (user_id,),
    )
    if not target:
        raise HTTPException(status_code=404, detail="User account not found.")

    if payload.role is not None:
        if payload.role not in ("SUPER_ADMIN", "HR_MANAGER", "REPORTING_MANAGER", "EMPLOYEE"):
            raise HTTPException(status_code=400, detail="Invalid role.")
        if payload.role == "SUPER_ADMIN" and actor["role"] != "SUPER_ADMIN":
            raise HTTPException(status_code=403, detail="Only SUPER_ADMIN can assign SUPER_ADMIN.")
    if payload.isActive is False and int(actor["userId"]) == user_id:
        raise HTTPException(status_code=400, detail="You cannot deactivate your own active account.")

    new_name = payload.displayName.strip() if payload.displayName else target["display_name"]
    new_role = payload.role if payload.role else target["role"]
    new_active = 1 if (payload.isActive if payload.isActive is not None else bool(target["is_active"])) else 0

    with get_db_cursor(dictionary=False) as (_, cursor):
        cursor.execute(
            """
            UPDATE users
            SET display_name = %s, role = %s, is_active = %s, updated_at = CURRENT_TIMESTAMP
            WHERE user_id = %s
            """,
            (new_name, new_role, new_active, user_id),
        )
        if new_active == 0:
            cursor.execute("DELETE FROM sessions WHERE user_id = %s", (user_id,))
            cursor.execute("DELETE FROM vault_sessions WHERE user_id = %s", (user_id,))

    write_audit_log(
        request=request,
        user=actor,
        module="AUTH",
        action_type="UPDATE_USER",
        target_entity=target["email"],
        change_summary=f"Updated user account: role={new_role}, isActive={bool(new_active)}.",
    )
    return {
        "userId": user_id,
        "displayName": new_name,
        "email": target["email"],
        "role": new_role,
        "isActive": bool(new_active),
    }


# =============================================================================
# BULK CSV EMPLOYEE IMPORT
# =============================================================================
@router.get("/employees/bulk-import/template")
def download_bulk_template(_user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER"))):
    csv_text = build_bulk_import_template_csv()
    return PlainTextResponse(
        content=csv_text,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="employee_import_template.csv"',
            "Cache-Control": "no-store",
        },
    )


@router.post("/employees/bulk-import/preview")
def preview_bulk_import(
    payload: BulkCsvPayload,
    _user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    existing_emails, existing_codes, dept_map, manager_ids = _build_bulk_context()
    rows = validate_bulk_import_rows(
        payload.csvText, existing_emails, existing_codes, dept_map, manager_ids
    )
    valid_count = sum(1 for r in rows if r["isValid"])
    return {
        "totalRows": len(rows),
        "validCount": valid_count,
        "invalidCount": len(rows) - valid_count,
        "rows": [
            {
                "rowNumber": r["rowNumber"],
                "employeeCode": r["employeeCode"],
                "firstName": r["firstName"],
                "lastName": r["lastName"],
                "email": r["email"],
                "phone": r["phone"],
                "dobMmddyyyy": r["dobMmddyyyy"],
                "dobIso": r["dobIso"],
                "designation": r["designation"],
                "department": r["department"],
                "companyLevel": r["companyLevel"],
                "managerEmail": r["managerEmail"],
                "joiningDate": r["joiningDate"],
                "workState": r["workState"],
                "baseSalary": r["baseSalary"],
                "bankName": r["bankName"],
                "accountNumberMasked": r["accountNumberMasked"],
                "abaRoutingNumber": r["abaRoutingNumber"],
                "ssnMasked": r["ssnMasked"],
                "isValid": r["isValid"],
                "errors": r["errors"],
            }
            for r in rows
        ],
    }


@router.post("/employees/bulk-import/commit", status_code=201)
def commit_bulk_import(
    payload: BulkCsvPayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    existing_emails, existing_codes, dept_map, manager_ids = _build_bulk_context()
    validated = validate_bulk_import_rows(
        payload.csvText, existing_emails, existing_codes, dept_map, manager_ids
    )
    valid_rows = [r for r in validated if r["isValid"]]
    skipped = len(validated) - len(valid_rows)
    if not valid_rows:
        raise HTTPException(
            status_code=400,
            detail="No valid rows found in CSV to import. Fix highlighted errors first.",
        )

    policy = get_policy_configuration()
    settings = get_settings()
    imported_codes: list[str] = []
    welcome_jobs: list[tuple[str, str, str]] = []

    with get_db_cursor(dictionary=False) as (_, cursor):
        for row in valid_rows:
            dob_iso = row["dobIso"]
            cursor.execute(
                """
                INSERT INTO employees (
                  employee_code, first_name, last_name, email, phone, dob, gender,
                  designation, department_id, company_level, reporting_manager_id,
                  date_of_joining, employment_status, rbac_role
                ) VALUES (%s, %s, %s, %s, %s, %s, 'PREFER_NOT_TO_SAY', %s, %s, %s, %s, %s, 'ACTIVE', 'EMPLOYEE')
                """,
                (
                    row["employeeCode"],
                    row["firstName"],
                    row["lastName"],
                    row["email"],
                    row["phone"],
                    dob_iso,
                    row["designation"],
                    row["departmentId"],
                    row["companyLevel"],
                    row["reportingManagerId"],
                    row["joiningDate"],
                ),
            )
            emp_id = int(cursor.lastrowid)

            cursor.execute(
                """
                INSERT INTO leave_balances (employee_id, pto_leave, sick_leave, floating_leave, casual_leave, earned_leave)
                VALUES (%s, %s, %s, %s, %s, %s)
                """,
                (
                    emp_id,
                    policy["ptoQuota"],
                    policy["sickLeaveQuota"],
                    policy["floatingHolidayQuota"],
                    policy["floatingHolidayQuota"],
                    policy["ptoQuota"],
                ),
            )
            cursor.execute(
                """
                INSERT INTO leadership_roles (
                  employee_id, department_head, reporting_manager, performance_reviewer, assigned_reviewer_id
                ) VALUES (%s, 0, 0, 0, %s)
                """,
                (emp_id, row["reportingManagerId"]),
            )
            if row["reportingManagerId"]:
                cursor.execute(
                    """
                    INSERT INTO leadership_roles (employee_id, reporting_manager, performance_reviewer)
                    VALUES (%s, 1, 1)
                    ON DUPLICATE KEY UPDATE reporting_manager = 1, updated_at = CURRENT_TIMESTAMP
                    """,
                    (row["reportingManagerId"],),
                )

            k401 = compute_default_401k(row["baseSalary"], policy["retirement401kDefaultPct"])
            health_ins = 250.0
            annual_gross = row["baseSalary"] * 12.0
            fed_m = round(
                estimate_annual_us_federal_tax(annual_gross, annual_pretax_deductions=(k401 + health_ins) * 12.0) / 12.0,
                2,
            )
            state_m = round(
                estimate_annual_us_state_tax(
                    max(0.0, annual_gross - (k401 + health_ins) * 12.0),
                    row["workState"],
                    policy["defaultStateTaxPct"],
                )
                / 12.0,
                2,
            )
            fica = calculate_us_fica(annual_gross)
            total_tax = round(fed_m + state_m + fica["monthlySocialSecurity"] + fica["monthlyMedicare"], 2)
            comp = calculate_compensation(row["baseSalary"], 0.0, 0.0, k401, total_tax, health_ins)

            holder = f"{row['firstName']} {row['lastName']}"
            acc_enc = encrypt_sensitive_field(row["accountNumberRaw"])
            acc_masked = mask_bank_account_number(row["accountNumberRaw"])
            ssn_enc = encrypt_sensitive_field(row["ssnRaw"])
            ssn_masked = mask_ssn(row["ssnRaw"])

            cursor.execute(
                """
                INSERT INTO salary_structures (
                  employee_id, pay_type, pay_frequency, base_salary, hra, special_allowances,
                  pf_deduction, health_insurance_deduction, tax_deduction, net_payable,
                  account_holder_name, bank_name, account_number_encrypted, account_number_masked,
                  aba_routing_number, ifsc_routing_code, account_type,
                  tax_pan_ssn_encrypted, tax_pan_ssn_masked, work_state, i9_verified,
                  bank_verification_status
                ) VALUES (%s,'SALARIED_EXEMPT',%s,%s,0,0,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'CHECKING',%s,%s,%s,1,'UNVERIFIED')
                """,
                (
                    emp_id, policy["defaultPayFrequency"], row["baseSalary"], k401, health_ins, total_tax, comp["netPayable"],
                    holder, row["bankName"], acc_enc, acc_masked,
                    row["abaRoutingNumber"], row["abaRoutingNumber"], ssn_enc, ssn_masked, row["workState"],
                ),
            )

            vault_pw = format_dob_to_vault_password(dob_iso)
            cursor.execute(
                """
                INSERT INTO document_vault_folders (folder_id, employee_id, encryption_hash, is_locked)
                VALUES (%s, %s, %s, 1)
                """,
                (f"VLT-{row['employeeCode']}", emp_id, hash_vault_password(vault_pw)),
            )

            # Secure unique random temporary password per employee (no shared hardcoded password!)
            temp_pw = _generate_temp_password()
            cursor.execute(
                """
                INSERT IGNORE INTO users (
                  employee_id, display_name, email, password_hash, role, is_active, must_change_password
                ) VALUES (%s, %s, %s, %s, 'EMPLOYEE', 1, 1)
                """,
                (emp_id, holder, row["email"], hash_vault_password(temp_pw)),
            )
            welcome_jobs.append((holder, row["email"], temp_pw))
            imported_codes.append(row["employeeCode"])

    login_url = f"{settings.app_base_url.rstrip('/')}/login"
    company = get_company_settings()
    for holder, em, temp_pw in welcome_jobs:
        subj, html = build_welcome_email(
            holder,
            em,
            temp_pw,
            login_url,
            company_name=company["companyName"],
            accent_color=company["brandAccentColor"],
        )
        enqueue_job("SEND_EMAIL", {"to_email": em, "subject": subj, "html_body": html})

    result = {
        "importedCount": len(imported_codes),
        "skippedCount": skipped,
        "importedEmployeeCodes": imported_codes,
        "welcomeEmailsQueued": len(welcome_jobs),
    }
    write_audit_log(
        request=request,
        user=user,
        module="EMPLOYEES",
        action_type="BULK_CSV_IMPORT",
        target_entity=f"{result['importedCount']} employee records",
        change_summary=(
            f"Imported {result['importedCount']} employees ({', '.join(imported_codes)}) "
            f"with unique temporary passwords (forced reset on first login), AES-256 encrypted bank/PAN/UAN, "
            f"and DDMMYYYY vault folders. Skipped {skipped} invalid rows."
        ),
    )
    return result


# =============================================================================
# COMPANY SETTINGS, STATUTORY POLICIES & WORKSPACE RESET
# =============================================================================
@router.get("/settings/company")
def read_company_settings(_user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER"))):
    return get_company_settings()


@router.put("/settings/company")
def update_company_settings(
    payload: CompanySettingsPayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    ein = payload.ein.strip()
    state_id = payload.stateTaxId.strip().upper()
    suta_acct = payload.sutaAccountNumber.strip().upper()
    if not is_valid_ein(ein):
        raise HTTPException(
            status_code=400,
            detail="EIN must be a valid US Federal Employer Identification Number (format XX-XXXXXXX, e.g., 84-3921048)",
        )
    if not re.match(r"^#[0-9a-fA-F]{6}$", payload.brandAccentColor.strip()):
        raise HTTPException(status_code=400, detail="Brand accent color must be a valid 6-digit hex code.")

    with get_db_cursor(dictionary=False) as (_, cursor):
        cursor.execute(
            """
            UPDATE company_settings
            SET company_name = %s, legal_entity_name = %s, registered_address = %s,
                ein = %s, state_tax_id = %s, suta_account_number = %s,
                brand_accent_color = %s, updated_at = CURRENT_TIMESTAMP
            WHERE id = 1
            """,
            (
                payload.companyName.strip(),
                payload.legalEntityName.strip(),
                payload.registeredAddress.strip(),
                ein,
                state_id,
                suta_acct,
                payload.brandAccentColor.strip(),
            ),
        )

    write_audit_log(
        request=request,
        user=user,
        module="SETTINGS",
        action_type="UPDATE_COMPANY_PROFILE",
        target_entity=payload.companyName.strip(),
        change_summary=(
            f'Updated US company profile ("{payload.companyName.strip()}"), legal entity '
            f'("{payload.legalEntityName.strip()}"), EIN {ein}, State Tax ID {state_id}, SUTA {suta_acct}.'
        ),
    )
    return get_company_settings()


@router.get("/settings/policies")
def read_policies(
    _user: dict[str, Any] = Depends(
        require_roles("SUPER_ADMIN", "HR_MANAGER", "REPORTING_MANAGER", "EMPLOYEE")
    )
):
    return get_policy_configuration()


@router.put("/settings/policies")
def update_policies(
    payload: PolicyUpdatePayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    if payload.defaultPayFrequency not in ("WEEKLY", "BIWEEKLY", "SEMIMONTHLY", "MONTHLY"):
        raise HTTPException(status_code=400, detail="Invalid US pay frequency")
    for h in payload.holidays:
        if not re.match(r"^\d{4}-\d{2}-\d{2}$", h.date):
            raise HTTPException(status_code=400, detail="Holiday date must be YYYY-MM-DD")
        if h.type not in ("FEDERAL", "STATE", "COMPANY", "NATIONAL", "REGIONAL", "FESTIVAL"):
            raise HTTPException(status_code=400, detail="Invalid holiday type")

    holidays_list = [h.model_dump() for h in payload.holidays]
    with get_db_cursor(dictionary=False) as (_, cursor):
        cursor.execute(
            """
            UPDATE policy_configurations
            SET pto_quota = %s, sick_leave_quota = %s, floating_holiday_quota = %s,
                retirement_401k_default_pct = %s, retirement_401k_employer_match_pct = %s,
                social_security_pct = %s, social_security_wage_base = %s,
                medicare_pct = %s, additional_medicare_pct = %s, additional_medicare_threshold = %s,
                futa_pct = %s, suta_pct = %s, default_state_tax_pct = %s,
                default_pay_frequency = %s, holidays_json = %s, updated_at = CURRENT_TIMESTAMP
            WHERE id = 1
            """,
            (
                payload.ptoQuota,
                payload.sickLeaveQuota,
                payload.floatingHolidayQuota,
                payload.retirement401kDefaultPct,
                payload.retirement401kEmployerMatchPct,
                payload.socialSecurityPct,
                payload.socialSecurityWageBase,
                payload.medicarePct,
                payload.additionalMedicarePct,
                payload.additionalMedicareThreshold,
                payload.futaPct,
                payload.sutaPct,
                payload.defaultStateTaxPct,
                payload.defaultPayFrequency,
                json.dumps(holidays_list),
            ),
        )

    write_audit_log(
        request=request,
        user=user,
        module="SETTINGS",
        action_type="UPDATE_STATUTORY_POLICIES",
        target_entity="policy_configurations#1",
        change_summary=(
            f"Updated US leave quotas (PTO {payload.ptoQuota}, Sick {payload.sickLeaveQuota}, "
            f"Floating {payload.floatingHolidayQuota}), 401(k) {payload.retirement401kDefaultPct}%/{payload.retirement401kEmployerMatchPct}%, "
            f"FICA {payload.socialSecurityPct}%/{payload.medicarePct}%, and {len(holidays_list)} holidays."
        ),
    )
    return get_policy_configuration()


@router.post("/settings/clear-sample-data")
def clear_sample_data(
    payload: ClearSamplePayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    if not get_settings().clear_sample_data_allowed:
        raise HTTPException(
            status_code=403,
            detail="Workspace sample data wipe is disabled in production.",
        )
    if payload.confirmationPhrase.strip() != "CLEAR SAMPLE DATA":
        raise HTTPException(
            status_code=400,
            detail='Type "CLEAR SAMPLE DATA" exactly to confirm wiping sample records.',
        )

    with get_db_cursor(dictionary=True) as (_, cursor):
        cursor.execute("SELECT COUNT(*) AS cnt FROM employees")
        removed = int(cursor.fetchone()["cnt"])
        for tbl in (
            "vault_sessions",
            "document_blobs",
            "document_vault_folders",
            "employee_documents",
            "offer_letters",
            "leadership_roles",
            "offboarding_records",
            "kpis",
            "performance_reviews",
            "software_licenses",
            "company_assets",
            "reimbursement_claims",
            "tax_declarations",
            "payslips",
            "salary_structures",
            "leave_requests",
            "leave_balances",
            "attendance_logs",
        ):
            cursor.execute(f"DELETE FROM {tbl}")
        cursor.execute("UPDATE users SET employee_id = NULL WHERE user_id = %s", (user["userId"],))
        cursor.execute("DELETE FROM users WHERE user_id != %s", (user["userId"],))
        cursor.execute("DELETE FROM employees")

    write_audit_log(
        request=request,
        user=user,
        module="SETTINGS",
        action_type="CLEAR_SAMPLE_DATA",
        target_entity="Workspace Reset",
        change_summary=(
            f"Cleared {removed} sample employee profiles and operational records "
            "to prepare workspace for live company import."
        ),
    )
    return {"cleared": True, "removedEmployees": removed}


# =============================================================================
# BACKGROUND JOBS & MAINTENANCE WORKER ADMIN
# =============================================================================
@router.get("/jobs")
def list_background_jobs(
    status: str = Query(default=""),
    limit: int = Query(default=50, ge=1, le=200),
    _user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> list[dict[str, Any]]:
    st = status.strip().upper()
    if st in ("QUEUED", "RUNNING", "COMPLETED", "FAILED"):
        return fetch_all(
            """
            SELECT id, job_type AS jobType, status, attempts, last_error AS lastError,
                   scheduled_for AS scheduledFor, completed_at AS completedAt, created_at AS createdAt
            FROM background_jobs
            WHERE status = %s
            ORDER BY id DESC LIMIT %s
            """,
            (st, limit),
        )
    return fetch_all(
        """
        SELECT id, job_type AS jobType, status, attempts, last_error AS lastError,
               scheduled_for AS scheduledFor, completed_at AS completedAt, created_at AS createdAt
        FROM background_jobs
        ORDER BY id DESC LIMIT %s
        """,
        (limit,),
    )


@router.post("/jobs/run")
def run_pending_jobs(
    limit: int = Query(default=25, ge=1, le=100),
    _user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, int]:
    return process_pending_jobs(limit=limit)


@router.post("/jobs/maintenance")
def trigger_maintenance_jobs(
    payload: MaintenanceJobPayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    queued: list[str] = []
    if payload.runPruneSessions:
        enqueue_job("PRUNE_SESSIONS", {})
        queued.append("PRUNE_SESSIONS")
    if payload.runExpireOffers:
        enqueue_job("EXPIRE_OFFERS", {})
        queued.append("EXPIRE_OFFERS")
    if payload.runMonthlyLeaveAccrual:
        enqueue_job("MONTHLY_LEAVE_ACCRUAL", {"earnedIncrement": payload.earnedIncrement})
        queued.append("MONTHLY_LEAVE_ACCRUAL")

    outcome = process_pending_jobs(limit=25)
    write_audit_log(
        request=request,
        user=user,
        module="SYSTEM",
        action_type="MAINTENANCE_JOBS",
        target_entity="background_jobs",
        change_summary=f"Executed maintenance jobs ({', '.join(queued)}): processed={outcome['processed']}, failed={outcome['failed']}.",
    )
    return {"queued": queued, **outcome}


# =============================================================================
# IMMUTABLE AUDIT LOGS
# =============================================================================
@router.get("/audit-logs")
def list_audit_logs(
    search: str = Query(default=""),
    module: str = Query(default=""),
    role: str = Query(default=""),
    limit: int = Query(default=120, ge=10, le=300),
    _user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> list[dict[str, Any]]:
    where: list[str] = []
    params: list[Any] = []
    s = search.strip()
    m = module.strip().upper()
    r = role.strip().upper()
    if s:
        p = f"%{s}%"
        where.append(
            "(actor_name LIKE %s OR action_type LIKE %s OR target_entity LIKE %s OR change_summary LIKE %s OR ip_address LIKE %s)"
        )
        params.extend([p, p, p, p, p])
    if m and m != "ALL":
        where.append("module = %s")
        params.append(m)
    if r and r != "ALL":
        where.append("actor_role = %s")
        params.append(r)

    where_sql = f"WHERE {' AND '.join(where)}" if where else ""
    params.append(limit)
    return fetch_all(
        f"""
        SELECT id, actor_user_id AS actorUserId, actor_name AS actorName, actor_role AS actorRole,
               module, action_type AS actionType, target_entity AS targetEntity,
               change_summary AS changeSummary, ip_address AS ipAddress, created_at AS createdAt
        FROM audit_logs
        {where_sql}
        ORDER BY id DESC
        LIMIT %s
        """,
        params,
    )


@router.get("/audit-logs/export-csv")
def export_audit_logs_csv(
    module: str = Query(default=""),
    _user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
):
    m = module.strip().upper()
    has_module = bool(m and m != "ALL")
    rows = fetch_all(
        f"""
        SELECT id, actor_name AS actorName, actor_role AS actorRole, module,
               action_type AS actionType, target_entity AS targetEntity,
               change_summary AS changeSummary, ip_address AS ipAddress, created_at AS createdAt
        FROM audit_logs
        {"WHERE module = %s" if has_module else ""}
        ORDER BY id DESC
        LIMIT 1000
        """,
        (m,) if has_module else (),
    )
    csv_text = build_audit_log_csv(rows)
    stamp = now_utc_iso()[:10]
    return PlainTextResponse(
        content=csv_text,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="kestrel_audit_logs_{stamp}.csv"',
            "Cache-Control": "no-store",
        },
    )
