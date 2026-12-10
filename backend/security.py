"""
Enterprise authentication, Bearer session management, persistent MySQL vault sessions,
login rate-limiting & lockout, RBAC sync, offboarding revocation, immutable audit logs,
and pluggable object storage adapter.
"""
from __future__ import annotations

import datetime
import hashlib
import pathlib
import secrets
import uuid
from typing import Any, Callable

from fastapi import Depends, HTTPException, Request

from backend.config import get_settings
from backend.db import fetch_all, fetch_one, get_db_cursor
from backend.hris_logic import format_dob_to_vault_password, validate_uploaded_file_payload
from backend.logging_config import logger
from backend.storage import retrieve_document_object, store_document_object

UPLOADS_DIR = pathlib.Path(get_settings().uploads_dir).resolve()

EMPLOYEE_RBAC_TO_USER_ROLE = {
    "ADMIN": "SUPER_ADMIN",
    "HR_MANAGER": "HR_MANAGER",
    "TEAM_LEAD": "REPORTING_MANAGER",
    "EMPLOYEE": "EMPLOYEE",
}


def extract_client_ip(request: Request | None) -> str:
    if request is None:
        return "127.0.0.1"
    fwd = request.headers.get("x-forwarded-for")
    if fwd:
        first = fwd.split(",")[0].strip()
        if first:
            return first
    if request.client and request.client.host:
        return request.client.host
    return "127.0.0.1"


def hash_session_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.strip().encode("utf-8")).hexdigest()


def extract_bearer_token(request: Request) -> str | None:
    auth_header = request.headers.get("authorization", "")
    if not auth_header.lower().startswith("bearer "):
        return None
    token = auth_header[7:].strip()
    return token if len(token) >= 16 else None


def check_login_rate_limit(identifier: str, ip_address: str) -> None:
    """Enforces sliding-window failed-login rate limiting via MySQL login_attempts."""
    settings = get_settings()
    cutoff = (
        datetime.datetime.now(datetime.timezone.utc)
        - datetime.timedelta(seconds=settings.login_rate_limit_window_seconds)
    ).strftime("%Y-%m-%d %H:%M:%S")
    row = fetch_one(
        """
        SELECT COUNT(*) AS failed_cnt
        FROM login_attempts
        WHERE succeeded = 0 AND attempted_at >= %s AND (identifier = %s OR ip_address = %s)
        """,
        (cutoff, identifier.lower(), ip_address),
    )
    if row and int(row["failed_cnt"]) >= settings.login_rate_limit_max_attempts:
        raise HTTPException(
            status_code=429,
            detail="Too many failed login attempts. Please wait 15 minutes or reset your password.",
        )


def record_login_attempt(identifier: str, ip_address: str, succeeded: bool) -> None:
    try:
        with get_db_cursor(dictionary=False) as (_, cursor):
            cursor.execute(
                """
                INSERT INTO login_attempts (identifier, ip_address, succeeded, attempted_at)
                VALUES (%s, %s, %s, CURRENT_TIMESTAMP)
                """,
                (identifier.lower()[:180], ip_address[:45], 1 if succeeded else 0),
            )
            if succeeded:
                # Clear prior failed attempts for this identifier upon successful sign-in
                cursor.execute(
                    "DELETE FROM login_attempts WHERE identifier = %s AND succeeded = 0",
                    (identifier.lower()[:180],),
                )
    except Exception as exc:
        logger.warning("Failed to record login attempt: %s", exc)


def load_auth_user_by_id(user_id: int) -> dict[str, Any] | None:
    row = fetch_one(
        """
        SELECT
          u.user_id AS userId,
          u.employee_id AS employeeId,
          e.employee_code AS employeeCode,
          u.display_name AS displayName,
          u.email,
          u.role,
          u.is_active AS isActive,
          u.must_change_password AS mustChangePassword,
          u.totp_enabled AS totpEnabled,
          u.last_login AS lastLogin,
          e.designation,
          e.dob,
          d.name AS departmentName
        FROM users u
        LEFT JOIN employees e ON e.id = u.employee_id
        LEFT JOIN departments d ON d.id = e.department_id
        WHERE u.user_id = %s
        """,
        (user_id,),
    )
    if not row or not row.get("isActive"):
        return None

    dob_hint: str | None = None
    if row.get("dob"):
        try:
            dob_hint = format_dob_to_vault_password(str(row["dob"]))
        except ValueError:
            dob_hint = None

    return {
        "userId": row["userId"],
        "employeeId": row["employeeId"],
        "employeeCode": row["employeeCode"],
        "displayName": row["displayName"],
        "email": row["email"],
        "role": row["role"],
        "mustChangePassword": bool(row.get("mustChangePassword")),
        "totpEnabled": bool(row.get("totpEnabled")),
        "designation": row["designation"],
        "departmentName": row["departmentName"],
        "dobHintDdmmyyyy": dob_hint,
        "lastLogin": row["lastLogin"],
    }


def create_user_session(user_id: int, ip_address: str, user_agent: str) -> dict[str, str]:
    settings = get_settings()
    raw_token = secrets.token_hex(32)
    token_hash = hash_session_token(raw_token)
    now_dt = datetime.datetime.now(datetime.timezone.utc)
    expires_dt = now_dt + datetime.timedelta(hours=settings.session_ttl_hours)
    now_mysql = now_dt.strftime("%Y-%m-%d %H:%M:%S")
    expires_mysql = expires_dt.strftime("%Y-%m-%d %H:%M:%S")
    expires_iso = expires_dt.strftime("%Y-%m-%dT%H:%M:%SZ")

    with get_db_cursor() as (_, cursor):
        cursor.execute("DELETE FROM sessions WHERE expires_at <= %s", (now_mysql,))
        cursor.execute(
            """
            INSERT INTO sessions (session_id, user_id, ip_address, user_agent, expires_at)
            VALUES (%s, %s, %s, %s, %s)
            """,
            (token_hash, user_id, ip_address, (user_agent or "unknown")[:200], expires_mysql),
        )
        cursor.execute(
            """
            UPDATE users
            SET last_login = %s, failed_login_attempts = 0, locked_until = NULL, updated_at = CURRENT_TIMESTAMP
            WHERE user_id = %s
            """,
            (now_mysql, user_id),
        )

    return {"token": raw_token, "expiresAt": expires_iso}


def authenticate_session_token(raw_token: str) -> dict[str, Any] | None:
    token_hash = hash_session_token(raw_token)
    row = fetch_one(
        "SELECT session_id, user_id, expires_at FROM sessions WHERE session_id = %s",
        (token_hash,),
    )
    if not row:
        return None
    expires_str = row["expires_at"]
    try:
        expires_dt = datetime.datetime.fromisoformat(expires_str.replace("Z", "+00:00"))
    except ValueError:
        expires_dt = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(seconds=1)
    if expires_dt <= datetime.datetime.now(datetime.timezone.utc):
        with get_db_cursor() as (_, cursor):
            cursor.execute("DELETE FROM sessions WHERE session_id = %s", (token_hash,))
        return None
    return load_auth_user_by_id(int(row["user_id"]))


def revoke_session_token(raw_token: str) -> None:
    token_hash = hash_session_token(raw_token)
    with get_db_cursor() as (_, cursor):
        cursor.execute("DELETE FROM sessions WHERE session_id = %s", (token_hash,))


def revoke_all_user_sessions(user_id: int) -> int:
    with get_db_cursor(dictionary=False) as (_, cursor):
        cursor.execute("DELETE FROM sessions WHERE user_id = %s", (user_id,))
        count = cursor.rowcount
        cursor.execute("DELETE FROM vault_sessions WHERE user_id = %s", (user_id,))
        return count


def deactivate_user_for_employee(cursor: Any, employee_id: int) -> int:
    """Atomically disables login account and revokes all active sessions when an employee exits."""
    cursor.execute("SELECT user_id FROM users WHERE employee_id = %s", (employee_id,))
    user_rows = cursor.fetchall()
    revoked_users = 0
    for r in user_rows:
        uid = r["user_id"] if isinstance(r, dict) else r[0]
        cursor.execute(
            "UPDATE users SET is_active = 0, updated_at = CURRENT_TIMESTAMP WHERE user_id = %s",
            (uid,),
        )
        cursor.execute("DELETE FROM sessions WHERE user_id = %s", (uid,))
        cursor.execute("DELETE FROM vault_sessions WHERE user_id = %s", (uid,))
        revoked_users += 1
    return revoked_users


def sync_user_role_from_employee_rbac(cursor: Any, employee_id: int, rbac_role: str) -> None:
    mapped = EMPLOYEE_RBAC_TO_USER_ROLE.get(rbac_role)
    if mapped:
        cursor.execute(
            "UPDATE users SET role = %s, updated_at = CURRENT_TIMESTAMP WHERE employee_id = %s",
            (mapped, employee_id),
        )


# =============================================================================
# PERSISTENT DB-BACKED DOCUMENT VAULT SESSIONS (multi-worker & restart safe)
# =============================================================================
def create_vault_session(folder_id: int, employee_id: int, user_id: int) -> str:
    settings = get_settings()
    raw_token = secrets.token_hex(24)
    token_hash = hash_session_token(raw_token)
    now_dt = datetime.datetime.now(datetime.timezone.utc)
    expires_mysql = (now_dt + datetime.timedelta(minutes=settings.vault_session_ttl_minutes)).strftime(
        "%Y-%m-%d %H:%M:%S"
    )
    with get_db_cursor(dictionary=False) as (_, cursor):
        cursor.execute("DELETE FROM vault_sessions WHERE expires_at <= %s", (now_dt.strftime("%Y-%m-%d %H:%M:%S"),))
        cursor.execute(
            """
            INSERT INTO vault_sessions (token_hash, folder_id, employee_id, user_id, expires_at)
            VALUES (%s, %s, %s, %s, %s)
            """,
            (token_hash, folder_id, employee_id, user_id, expires_mysql),
        )
    return raw_token


def get_valid_vault_session(request: Request) -> dict[str, Any] | None:
    raw_token = (request.headers.get("x-vault-token") or "").strip()
    if not raw_token:
        return None
    token_hash = hash_session_token(raw_token)
    row = fetch_one(
        """
        SELECT folder_id AS folderId, employee_id AS employeeId, user_id AS userId, expires_at AS expiresAt
        FROM vault_sessions WHERE token_hash = %s
        """,
        (token_hash,),
    )
    if not row:
        return None
    try:
        exp_dt = datetime.datetime.fromisoformat(row["expiresAt"].replace("Z", "+00:00"))
    except ValueError:
        return None
    if exp_dt <= datetime.datetime.now(datetime.timezone.utc):
        with get_db_cursor(dictionary=False) as (_, cursor):
            cursor.execute("DELETE FROM vault_sessions WHERE token_hash = %s", (token_hash,))
        return None
    return row


def revoke_vault_session(request: Request, folder_id: int | None = None) -> None:
    raw_token = (request.headers.get("x-vault-token") or "").strip()
    with get_db_cursor(dictionary=False) as (_, cursor):
        if raw_token:
            cursor.execute("DELETE FROM vault_sessions WHERE token_hash = %s", (hash_session_token(raw_token),))
        elif folder_id is not None:
            cursor.execute("DELETE FROM vault_sessions WHERE folder_id = %s", (folder_id,))


def get_current_user(request: Request) -> dict[str, Any]:
    token = extract_bearer_token(request)
    if not token:
        raise HTTPException(
            status_code=401,
            detail="Authentication required. Please sign in to continue.",
        )
    user = authenticate_session_token(token)
    if not user:
        raise HTTPException(
            status_code=401,
            detail="Session expired or invalid. Please sign in again.",
        )
    request.state.auth_user = user
    request.state.raw_session_token = token
    return user


def require_roles(*allowed_roles: str) -> Callable[[dict[str, Any]], dict[str, Any]]:
    def _dep(user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
        if user["role"] not in allowed_roles:
            raise HTTPException(
                status_code=403,
                detail=f'Access denied. Role "{user["role"]}" does not have permission for this action.',
            )
        return user

    return _dep


def is_hr_or_admin(user: dict[str, Any] | None) -> bool:
    return bool(user and user.get("role") in ("SUPER_ADMIN", "HR_MANAGER"))


def get_direct_report_ids(manager_employee_id: int) -> list[int]:
    rows = fetch_all(
        "SELECT id FROM employees WHERE reporting_manager_id = %s AND deleted_at IS NULL",
        (manager_employee_id,),
    )
    return [int(r["id"]) for r in rows]


def get_assigned_reviewee_ids(reviewer_employee_id: int) -> list[int]:
    rows = fetch_all(
        """
        SELECT DISTINCT emp_id AS id FROM (
          SELECT id AS emp_id FROM employees WHERE reporting_manager_id = %s AND deleted_at IS NULL
          UNION
          SELECT employee_id AS emp_id FROM leadership_roles WHERE assigned_reviewer_id = %s
          UNION
          SELECT employee_id AS emp_id FROM performance_reviews WHERE reviewer_id = %s
        ) AS combined_reviewees
        """,
        (reviewer_employee_id, reviewer_employee_id, reviewer_employee_id),
    )
    return [int(r["id"]) for r in rows]


def write_audit_log(
    *,
    module: str,
    action_type: str,
    target_entity: str,
    change_summary: str,
    request: Request | None = None,
    user: dict[str, Any] | None = None,
    actor_user_id: int | None = None,
    actor_name: str | None = None,
    actor_role: str | None = None,
    ip_address: str | None = None,
) -> None:
    try:
        effective_user = user or getattr(getattr(request, "state", None), "auth_user", None)
        uid = actor_user_id if actor_user_id is not None else (effective_user["userId"] if effective_user else None)
        name = actor_name or (effective_user["displayName"] if effective_user else "System")
        role = actor_role or (effective_user["role"] if effective_user else "SYSTEM")
        ip = ip_address or extract_client_ip(request)
        with get_db_cursor() as (_, cursor):
            cursor.execute(
                """
                INSERT INTO audit_logs (
                  actor_user_id, actor_name, actor_role, module,
                  action_type, target_entity, change_summary, ip_address
                ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                """,
                (uid, name, role, module, action_type, target_entity, change_summary, ip),
            )
    except Exception as exc:
        logger.error("AuditLog write error: %s", exc)


def save_document_blob(
    cursor: Any,
    *,
    document_id: int,
    storage_key: str,
    mime_type: str,
    buffer: bytes,
) -> dict[str, Any]:
    return store_document_object(
        cursor,
        document_id=document_id,
        storage_key=storage_key,
        mime_type=mime_type,
        buffer=buffer,
    )


def read_document_blob(document_id: int) -> dict[str, Any] | None:
    return retrieve_document_object(document_id)


def persist_uploaded_file(file_name: str, mime_type: str, base64_data: str) -> dict[str, Any]:
    validated = validate_uploaded_file_payload(file_name, mime_type, base64_data)
    stored_filename = f"{uuid.uuid4()}{validated['ext']}"
    if get_settings().storage_provider == "LOCAL":
        UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
        target = (UPLOADS_DIR / stored_filename).resolve()
        if UPLOADS_DIR not in target.parents:
            raise ValueError("Invalid file storage path")
        target.write_bytes(validated["buffer"])
    return {
        "storedFilename": stored_filename,
        "mimeType": validated["mimeType"],
        "fileSize": validated["size"],
        "safeOriginalName": validated["safeOriginalName"],
        "buffer": validated["buffer"],
    }
