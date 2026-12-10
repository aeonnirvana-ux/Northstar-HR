"""
Core US Enterprise HRIS business logic for Northstar HR:
- AES-256-GCM field encryption & scrypt password/DOB hashing
- 2026 IRS Federal Income Tax (Form W-4), FICA (Social Security + Medicare), & 50-State Tax estimators
- US ABA Routing Number (checksum-verified), SSN, and EIN validators & maskers
- NACHA ACH Direct Deposit file generator, IRS Form 941 CSV, Form W-2 CSV, and Bulk CSV import
Mirrors src/utils/hrisLogic.ts for 1:1 parity.
"""
from __future__ import annotations

import base64
import datetime
import hashlib
import hmac
import os
import re
import secrets
from typing import Any

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

MAX_UPLOAD_BYTES = 5 * 1024 * 1024  # 5 MB

ALL_DOC_TYPES = (
    "FORM_I9",
    "FORM_W4",
    "GOVERNMENT_ID",
    "DIRECT_DEPOSIT_AUTH",
    "OFFER_LETTER",
    "NDA_IP_AGREEMENT",
    "EDUCATIONAL_CERTIFICATE",
)

BULK_IMPORT_HEADERS = [
    "employee_code",
    "first_name",
    "last_name",
    "email",
    "phone",
    "dob_mmddyyyy",
    "designation",
    "department",
    "company_level",
    "manager_email",
    "joining_date",
    "work_state",
    "base_salary",
    "bank_name",
    "account_number",
    "aba_routing_number",
    "ssn",
]

# Effective flat/average marginal state income tax rates (%) for US payroll withholding estimation
US_STATE_TAX_RATES: dict[str, float] = {
    "AL": 4.5, "AK": 0.0, "AZ": 2.5, "AR": 3.9, "CA": 7.5, "CO": 4.4, "CT": 5.0,
    "DE": 5.5, "DC": 6.5, "FL": 0.0, "GA": 5.39, "HI": 6.5, "ID": 5.695, "IL": 4.95,
    "IN": 3.0, "IA": 3.8, "KS": 5.2, "KY": 4.0, "LA": 3.0, "ME": 6.0, "MD": 4.75,
    "MA": 5.0, "MI": 4.25, "MN": 6.2, "MS": 4.4, "MO": 4.7, "MT": 5.0, "NE": 5.2,
    "NV": 0.0, "NH": 0.0, "NJ": 5.5, "NM": 4.9, "NY": 6.2, "NC": 4.25, "ND": 1.95,
    "OH": 3.2, "OK": 4.5, "OR": 7.5, "PA": 3.07, "RI": 4.75, "SC": 5.0, "SD": 0.0,
    "TN": 0.0, "TX": 0.0, "UT": 4.55, "VT": 5.8, "VA": 5.25, "WA": 0.0, "WV": 4.8,
    "WI": 5.0, "WY": 0.0,
}

_cached_fallback_key: bytes | None = None


def round_currency(value: float) -> float:
    return round(float(value), 2)


def calculate_attendance_metrics(
    check_in: str | None = None,
    check_out: str | None = None,
    explicit_status: str | None = None,
) -> dict[str, Any]:
    if not check_in or not check_out:
        return {"totalHours": 0.0, "status": explicit_status or "ABSENT"}

    in_parts = check_in.split(":")
    out_parts = check_out.split(":")
    if len(in_parts) < 2 or len(out_parts) < 2:
        raise ValueError("Invalid time format. Expected HH:MM.")

    try:
        in_minutes = int(in_parts[0]) * 60 + int(in_parts[1])
        out_minutes = int(out_parts[0]) * 60 + int(out_parts[1])
    except ValueError as exc:
        raise ValueError("Invalid time format. Expected HH:MM.") from exc

    diff_minutes = max(0, out_minutes - in_minutes)
    total_hours = round(diff_minutes / 60.0, 2)

    if explicit_status:
        return {"totalHours": total_hours, "status": explicit_status}
    if total_hours == 0:
        return {"totalHours": 0.0, "status": "ABSENT"}
    if total_hours < 5:
        return {"totalHours": total_hours, "status": "HALF_DAY"}
    if in_minutes > 9 * 60 + 30:
        return {"totalHours": total_hours, "status": "LATE"}
    return {"totalHours": total_hours, "status": "PRESENT"}


def calculate_compensation(
    base_salary: float,
    bonus_stipend: float,
    other_allowances: float,
    retirement_401k: float,
    tax_withholding: float,
    health_insurance: float = 0.0,
) -> dict[str, float]:
    gross = round_currency(max(0.0, base_salary) + max(0.0, bonus_stipend) + max(0.0, other_allowances))
    deductions = round_currency(
        max(0.0, retirement_401k) + max(0.0, health_insurance) + max(0.0, tax_withholding)
    )
    net = round_currency(max(0.0, gross - deductions))
    return {"grossEarnings": gross, "totalDeductions": deductions, "netPayable": net}


def mask_sensitive_identifier(raw: str, visible_tail: int = 4) -> str:
    cleaned = raw.strip()
    if not cleaned:
        return "••••"
    if len(cleaned) <= visible_tail:
        return "•" * max(4, len(cleaned))
    mask_len = min(8, len(cleaned) - visible_tail)
    return ("•" * mask_len) + cleaned[-visible_tail:]


def mask_bank_account_number(raw: str) -> str:
    cleaned = re.sub(r"\s+", "", raw or "").strip()
    if not cleaned:
        return "••••0000"
    return f"••••{cleaned[-4:]}"


def mask_ssn(raw: str) -> str:
    digits = re.sub(r"\D", "", raw or "")
    if not digits:
        return "•••-••-0000"
    return f"•••-••-{digits[-4:]}"


def is_valid_aba_routing_number(code: str) -> bool:
    """Validates a 9-digit US ABA Routing Transit Number including the official checksum."""
    cleaned = re.sub(r"\D", "", (code or "").strip())
    if len(cleaned) != 9:
        return False
    d = [int(ch) for ch in cleaned]
    checksum = 3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + (d[2] + d[5] + d[8])
    return checksum % 10 == 0


def is_valid_ssn(ssn: str) -> bool:
    """Validates US SSN (XXX-XX-XXXX or 9 digits), rejecting invalid IRS/SSA area/group/serial numbers."""
    digits = re.sub(r"\D", "", (ssn or "").strip())
    if len(digits) != 9:
        return False
    area, group, serial = digits[:3], digits[3:5], digits[5:]
    if area in ("000", "666") or area.startswith("9"):
        return False
    if group == "00" or serial == "0000":
        return False
    return True


def is_valid_ein(ein: str) -> bool:
    """Validates US Federal Employer Identification Number (XX-XXXXXXX)."""
    return bool(re.match(r"^\d{2}-\d{7}$", (ein or "").strip()))


def is_valid_us_state(state_code: str) -> bool:
    return (state_code or "").strip().upper() in US_STATE_TAX_RATES


def compute_default_401k(base_salary: float, pct: float = 5.0) -> float:
    return round_currency(max(0.0, base_salary) * (max(0.0, pct) / 100.0))


def _resolve_encryption_key() -> bytes:
    global _cached_fallback_key
    from backend.config import get_settings

    settings = get_settings()
    env_key = settings.hris_encryption_key.strip() or os.getenv("HRIS_ENCRYPTION_KEY", "").strip()
    if re.match(r"^[0-9a-fA-F]{64}$", env_key):
        return bytes.fromhex(env_key)
    if settings.is_production:
        raise RuntimeError(
            "FATAL: HRIS_ENCRYPTION_KEY (64-char hex) is required in production. Refusing ephemeral fallback."
        )
    if _cached_fallback_key is None:
        _cached_fallback_key = secrets.token_bytes(32)
    return _cached_fallback_key


def encrypt_sensitive_field(plaintext: str) -> str:
    key = _resolve_encryption_key()
    iv = secrets.token_bytes(12)
    ct_and_tag = AESGCM(key).encrypt(iv, plaintext.encode("utf-8"), None)
    ciphertext, auth_tag = ct_and_tag[:-16], ct_and_tag[-16:]
    return f"v1:{iv.hex()}:{auth_tag.hex()}:{ciphertext.hex()}"


def decrypt_sensitive_field(payload: str) -> str:
    if not payload:
        return ""
    parts = payload.split(":")
    if len(parts) == 4 and parts[0] == "v1":
        iv_hex, tag_hex, ct_hex = parts[1], parts[2], parts[3]
    elif len(parts) == 3:
        iv_hex, tag_hex, ct_hex = parts[0], parts[1], parts[2]
    else:
        return ""
    try:
        iv = bytes.fromhex(iv_hex)
        auth_tag = bytes.fromhex(tag_hex)
        ciphertext = bytes.fromhex(ct_hex)
        key = _resolve_encryption_key()
        pt = AESGCM(key).decrypt(iv, ciphertext + auth_tag, None)
        return pt.decode("utf-8")
    except Exception:
        return ""


BINARY_ENVELOPE_MAGIC = b"NSTENC1\x00"


def encrypt_binary_blob(data: bytes) -> bytes:
    """Encrypts raw file bytes with AES-256-GCM using a self-identifying envelope."""
    key = _resolve_encryption_key()
    iv = secrets.token_bytes(12)
    ct_and_tag = AESGCM(key).encrypt(iv, data, None)
    return BINARY_ENVELOPE_MAGIC + iv + ct_and_tag


def decrypt_binary_blob(payload: bytes) -> bytes:
    """Decrypts AES-256-GCM binary envelopes; passes legacy plaintext blobs through."""
    if not payload:
        return b""
    if not payload.startswith(BINARY_ENVELOPE_MAGIC):
        return payload
    body = payload[len(BINARY_ENVELOPE_MAGIC) :]
    if len(body) < 12 + 16:
        raise ValueError("Corrupted encrypted document blob")
    iv = body[:12]
    ct_and_tag = body[12:]
    key = _resolve_encryption_key()
    return AESGCM(key).decrypt(iv, ct_and_tag, None)


def format_dob_to_vault_password(dob: str) -> str:
    """Formats YYYY-MM-DD DOB to MMDDYYYY vault unlock passcode (US format)."""
    match = re.match(r"^(\d{4})-(\d{2})-(\d{2})$", (dob or "").strip())
    if not match:
        raise ValueError("Invalid DOB format. Expected YYYY-MM-DD.")
    year, month, day = match.groups()
    return f"{month}{day}{year}"


def hash_vault_password(password: str) -> str:
    salt = secrets.token_bytes(16).hex()
    derived = hashlib.scrypt(
        password.strip().encode("utf-8"),
        salt=salt.encode("utf-8"),
        n=16384,
        r=8,
        p=1,
        dklen=32,
    ).hex()
    return f"{salt}:{derived}"


def verify_vault_password(password: str, stored_hash: str) -> bool:
    if not stored_hash or ":" not in stored_hash:
        return False
    parts = stored_hash.split(":")
    if len(parts) != 2 or not parts[0] or not parts[1]:
        return False
    salt, expected_hex = parts
    try:
        derived = hashlib.scrypt(
            password.strip().encode("utf-8"),
            salt=salt.encode("utf-8"),
            n=16384,
            r=8,
            p=1,
            dklen=32,
        )
        expected = bytes.fromhex(expected_hex)
        if len(derived) != len(expected):
            return False
        return hmac.compare_digest(derived, expected)
    except Exception:
        return False


def generate_next_employee_code(existing_codes: list[str]) -> str:
    max_num = 100
    for code in existing_codes:
        m = re.match(r"^EMP-(\d+)$", (code or "").strip(), re.IGNORECASE)
        if m:
            val = int(m.group(1))
            if val > max_num:
                max_num = val
    return f"EMP-{max_num + 1}"


def generate_next_offer_id(existing_ids: list[str], year: int | None = None) -> str:
    target_year = year if year is not None else datetime.date.today().year
    max_num = 0
    for oid in existing_ids:
        m = re.match(r"^OFR-\d{4}-(\d+)$", (oid or "").strip(), re.IGNORECASE)
        if m:
            val = int(m.group(1))
            if val > max_num:
                max_num = val
    return f"OFR-{target_year}-{max_num + 1:03d}"


def is_safe_document_url(url: str) -> bool:
    trimmed = (url or "").strip()
    if not trimmed:
        return False
    if trimmed.startswith("/"):
        return not trimmed.startswith("//")
    return trimmed.startswith("https://") or trimmed.startswith("http://")


def validate_uploaded_file_payload(file_name: str, mime_type: str, base64_data: str) -> dict[str, Any]:
    normalized_mime = (mime_type or "").strip().lower()
    allowed = {
        "application/pdf": (".pdf", lambda b: len(b) >= 4 and b[:4] == b"%PDF"),
        "image/jpeg": (".jpg", lambda b: len(b) >= 3 and b[:3] == b"\xff\xd8\xff"),
        "image/png": (".png", lambda b: len(b) >= 8 and b[:4] == b"\x89PNG"),
    }
    if normalized_mime not in allowed:
        raise ValueError("Only PDF, JPG, and PNG files are allowed.")

    ext, check_magic = allowed[normalized_mime]
    raw_b64 = base64_data.split(",", 1)[1] if "," in base64_data else base64_data
    try:
        buf = base64.b64decode(raw_b64, validate=False)
    except Exception as exc:
        raise ValueError("Invalid base64 file encoding.") from exc

    if len(buf) == 0:
        raise ValueError("Uploaded file is empty.")
    if len(buf) > MAX_UPLOAD_BYTES:
        raise ValueError("Uploaded file exceeds the 5 MB limit.")
    if not check_magic(buf):
        raise ValueError(f"File contents do not match declared type ({normalized_mime}).")

    safe_name = re.sub(r"[^a-zA-Z0-9._ -]", "_", file_name or "")
    safe_name = re.sub(r"\s+", " ", safe_name).strip()[:140] or f"document{ext}"
    return {
        "buffer": buf,
        "ext": ext,
        "mimeType": normalized_mime,
        "size": len(buf),
        "safeOriginalName": safe_name,
    }


def compute_inclusive_leave_days(
    start_date: str,
    end_date: str,
    holiday_dates: set[str] | None = None,
    exclude_weekends: bool = False,
) -> int:
    try:
        start = datetime.date.fromisoformat(start_date)
        end = datetime.date.fromisoformat(end_date)
    except ValueError as exc:
        raise ValueError("Invalid date format. Expected YYYY-MM-DD.") from exc
    if end < start:
        raise ValueError("End date cannot be earlier than start date.")
    if not exclude_weekends and not holiday_dates:
        return (end - start).days + 1
    holidays = holiday_dates or set()
    working_days = 0
    cur = start
    while cur <= end:
        iso = cur.isoformat()
        is_weekend = exclude_weekends and cur.weekday() >= 5
        if not is_weekend and iso not in holidays:
            working_days += 1
        cur += datetime.timedelta(days=1)
    return working_days


def estimate_annual_us_federal_tax(
    annual_gross: float,
    filing_status: str = "SINGLE",
    step2_multiple_jobs: bool = False,
    step3_dependents_credit: float = 0.0,
    step4a_other_income: float = 0.0,
    step4b_deductions: float = 0.0,
    step4c_extra_withholding_monthly: float = 0.0,
    annual_pretax_deductions: float = 0.0,
) -> float:
    """
    Computes estimated annual US Federal Income Tax withholding using 2026 IRS Pub 15-T
    progressive brackets and Form W-4 elections.
    """
    status = (filing_status or "SINGLE").strip().upper()
    std_deductions = {
        "SINGLE": 15_000.0,
        "MARRIED_FILING_JOINTLY": 30_000.0,
        "HEAD_OF_HOUSEHOLD": 22_500.0,
    }
    std_ded = std_deductions.get(status, 15_000.0)
    adjusted_annual = (
        max(0.0, float(annual_gross))
        - max(0.0, float(annual_pretax_deductions))
        + max(0.0, float(step4a_other_income))
        - max(0.0, float(step4b_deductions))
    )
    taxable = max(0.0, adjusted_annual - std_ded)

    if status == "MARRIED_FILING_JOINTLY":
        brackets = [
            (23_850, 0.10),
            (96_950, 0.12),
            (206_700, 0.22),
            (394_600, 0.24),
            (501_050, 0.32),
            (751_600, 0.35),
            (float("inf"), 0.37),
        ]
    elif status == "HEAD_OF_HOUSEHOLD":
        brackets = [
            (17_000, 0.10),
            (64_850, 0.12),
            (103_350, 0.22),
            (197_300, 0.24),
            (250_500, 0.32),
            (626_350, 0.35),
            (float("inf"), 0.37),
        ]
    else:
        brackets = [
            (11_925, 0.10),
            (48_475, 0.12),
            (103_350, 0.22),
            (197_300, 0.24),
            (250_525, 0.32),
            (626_350, 0.35),
            (float("inf"), 0.37),
        ]

    if step2_multiple_jobs:
        brackets = [(limit / 2.0 if limit != float("inf") else limit, rate) for limit, rate in brackets]

    tax = 0.0
    prev = 0.0
    for limit, rate in brackets:
        if taxable > prev:
            chunk = min(taxable, limit) - prev
            tax += chunk * rate
            prev = limit
        else:
            break

    tax = max(0.0, tax - max(0.0, float(step3_dependents_credit)))
    tax += max(0.0, float(step4c_extra_withholding_monthly)) * 12.0
    return round_currency(tax)


def calculate_us_fica(
    annual_gross: float,
    social_security_pct: float = 6.20,
    social_security_wage_base: float = 176_100.0,
    medicare_pct: float = 1.45,
    additional_medicare_pct: float = 0.90,
    additional_medicare_threshold: float = 200_000.0,
) -> dict[str, float]:
    """Calculates annual employee & employer FICA (Social Security + Medicare)."""
    gross = max(0.0, float(annual_gross))
    ss_wages = min(gross, max(0.0, float(social_security_wage_base)))
    ss_tax = round_currency(ss_wages * (social_security_pct / 100.0))
    medicare_base = round_currency(gross * (medicare_pct / 100.0))
    addl_medicare = (
        round_currency((gross - additional_medicare_threshold) * (additional_medicare_pct / 100.0))
        if gross > additional_medicare_threshold
        else 0.0
    )
    return {
        "annualSocialSecurity": ss_tax,
        "monthlySocialSecurity": round_currency(ss_tax / 12.0),
        "annualMedicare": round_currency(medicare_base + addl_medicare),
        "monthlyMedicare": round_currency((medicare_base + addl_medicare) / 12.0),
        "employerAnnualFica": round_currency(ss_tax + medicare_base),
    }


def estimate_annual_us_state_tax(
    annual_taxable: float,
    work_state: str = "TX",
    fallback_pct: float = 4.50,
) -> float:
    code = (work_state or "TX").strip().upper()
    rate = US_STATE_TAX_RATES.get(code, fallback_pct)
    if rate <= 0:
        return 0.0
    return round_currency(max(0.0, float(annual_taxable)) * (rate / 100.0))


def build_form_941_csv(
    rows: list[dict[str, Any]],
    period_label: str,
    company_name: str,
    ein: str,
) -> str:
    """Generates IRS Form 941 Employer's Quarterly Federal Tax Return worksheet CSV."""
    headers = [
        "Company Name",
        "EIN",
        "Period",
        "Employee Code",
        "Employee Name",
        "Work State",
        "Taxable Wages (USD)",
        "Federal Income Tax Withheld",
        "Employee Social Security (6.2%)",
        "Employer Social Security (6.2%)",
        "Employee Medicare (1.45%+)",
        "Employer Medicare (1.45%)",
        "Total Federal Tax Liability",
    ]
    lines = [",".join(headers)]
    for r in rows:
        gross = round_currency(float(r.get("grossEarnings", 0)))
        fed = round_currency(float(r.get("federalTax", 0)))
        ss_ee = round_currency(float(r.get("socialSecurity", 0)))
        ss_er = ss_ee
        med_ee = round_currency(float(r.get("medicare", 0)))
        med_er = round_currency(gross * 0.0145)
        total_liab = round_currency(fed + ss_ee + ss_er + med_ee + med_er)
        lines.append(
            ",".join(
                [
                    escape_csv_cell(company_name),
                    escape_csv_cell(ein),
                    escape_csv_cell(period_label),
                    escape_csv_cell(r.get("employeeCode", "")),
                    escape_csv_cell(r.get("employeeName", "")),
                    escape_csv_cell(r.get("workState", "TX")),
                    escape_csv_cell(f"{gross:.2f}"),
                    escape_csv_cell(f"{fed:.2f}"),
                    escape_csv_cell(f"{ss_ee:.2f}"),
                    escape_csv_cell(f"{ss_er:.2f}"),
                    escape_csv_cell(f"{med_ee:.2f}"),
                    escape_csv_cell(f"{med_er:.2f}"),
                    escape_csv_cell(f"{total_liab:.2f}"),
                ]
            )
        )
    return "\r\n".join(lines) + "\r\n"


def build_w2_csv(
    rows: list[dict[str, Any]],
    tax_year: int,
    company_name: str,
    ein: str,
) -> str:
    """Generates annual IRS Form W-2 Wage & Tax Statement summary CSV."""
    headers = [
        "Tax Year",
        "Employer Name",
        "Employer EIN",
        "Employee Code",
        "Employee Name",
        "SSN (Masked)",
        "State",
        "Box 1 Wages Tips Other Comp",
        "Box 2 Federal Income Tax Withheld",
        "Box 3 Social Security Wages",
        "Box 4 Social Security Tax Withheld",
        "Box 5 Medicare Wages",
        "Box 6 Medicare Tax Withheld",
        "Box 12D 401(k) Elective Deferrals",
        "Box 17 State Income Tax",
    ]
    lines = [",".join(headers)]
    for r in rows:
        wages = round_currency(float(r.get("ytdGross", 0)))
        k401 = round_currency(float(r.get("ytd401k", 0)))
        box1 = round_currency(max(0.0, wages - k401))
        ss_wages = min(wages, 176_100.0)
        lines.append(
            ",".join(
                [
                    escape_csv_cell(tax_year),
                    escape_csv_cell(company_name),
                    escape_csv_cell(ein),
                    escape_csv_cell(r.get("employeeCode", "")),
                    escape_csv_cell(r.get("employeeName", "")),
                    escape_csv_cell(r.get("ssnMasked", "•••-••-0000")),
                    escape_csv_cell(r.get("workState", "TX")),
                    escape_csv_cell(f"{box1:.2f}"),
                    escape_csv_cell(f"{float(r.get('ytdFederalTax', 0)):.2f}"),
                    escape_csv_cell(f"{ss_wages:.2f}"),
                    escape_csv_cell(f"{float(r.get('ytdSocialSecurity', 0)):.2f}"),
                    escape_csv_cell(f"{wages:.2f}"),
                    escape_csv_cell(f"{float(r.get('ytdMedicare', 0)):.2f}"),
                    escape_csv_cell(f"{k401:.2f}"),
                    escape_csv_cell(f"{float(r.get('ytdStateTax', 0)):.2f}"),
                ]
            )
        )
    return "\r\n".join(lines) + "\r\n"


def can_complete_offboarding(it_clearance: Any, finance_clearance: Any, admin_clearance: Any) -> bool:
    return bool(it_clearance and finance_clearance and admin_clearance)


def build_summary_pdf(lines: list[str]) -> bytes:
    def sanitize(s: str) -> str:
        clean = re.sub(r"[^\x20-\x7E]", " ", s)
        return clean.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")

    text_ops = []
    for idx, line in enumerate(lines):
        y = 740 - idx * 22
        font_size = 18 if idx == 0 else 11
        font_name = "/F2" if idx == 0 else "/F1"
        text_ops.append(f"BT {font_name} {font_size} Tf 54 {y} Td ({sanitize(line)}) Tj ET")

    stream_content = "\n".join(text_ops) + "\n"
    stream_bytes = stream_content.encode("utf-8")

    objects = [
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n",
        "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
        "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n",
        f"6 0 obj\n<< /Length {len(stream_bytes)} >>\nstream\n{stream_content}endstream\nendobj\n",
    ]

    pdf = "%PDF-1.4\n"
    offsets = [0]
    for obj in objects:
        offsets.append(len(pdf.encode("utf-8")))
        pdf += obj
    xref_offset = len(pdf.encode("utf-8"))
    pdf += f"xref\n0 {len(objects) + 1}\n"
    pdf += "0000000000 65535 f \n"
    for offset in offsets[1:]:
        pdf += f"{offset:010d} 00000 n \n"
    pdf += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n"
    return pdf.encode("utf-8")


def escape_csv_cell(value: Any) -> str:
    raw = "" if value is None else str(value)
    trimmed = re.sub(r"\r?\n", " ", raw).strip()
    neutralized = f"'{trimmed}" if re.match(r"^[=+\-@\t\r]", trimmed) else trimmed
    if '"' in neutralized or "," in neutralized:
        return '"' + neutralized.replace('"', '""') + '"'
    return neutralized


def build_corporate_ach_csv(rows: list[dict[str, Any]]) -> str:
    """US Corporate Bank ACH Direct Deposit batch upload CSV."""
    headers = [
        "Recipient Name",
        "Account Type",
        "Account Number",
        "ABA Routing Number",
        "Amount (USD)",
        "Payment Rail",
        "SEC Code",
        "Memo",
        "Employee Code",
    ]
    lines = [",".join(headers)]
    for row in rows:
        lines.append(
            ",".join(
                [
                    escape_csv_cell(row["beneficiaryName"]),
                    escape_csv_cell(row.get("accountType", "CHECKING")),
                    escape_csv_cell(row["accountNumber"]),
                    escape_csv_cell(str(row["abaRouting"]).zfill(9)),
                    escape_csv_cell(f"{float(row['amount']):.2f}"),
                    escape_csv_cell(row["paymentMode"]),
                    escape_csv_cell("PPD"),
                    escape_csv_cell(row["narration"]),
                    escape_csv_cell(row["employeeCode"]),
                ]
            )
        )
    return "\r\n".join(lines) + "\r\n"


def build_nacha_ach_file(
    rows: list[dict[str, Any]],
    company_name: str = "NORTHSTAR HR INC",
    ein: str = "84-3921048",
    originating_dfi: str = "021000021",
) -> str:
    """
    Generates a standard 94-character fixed-width NACHA ACH PPD Payroll Direct Deposit file
    (File Header 1, Batch Header 5, Entry Detail 6, Batch Control 8, File Control 9).
    """
    now = datetime.datetime.now(datetime.timezone.utc)
    yymmdd = now.strftime("%y%m%d")
    hhmm = now.strftime("%H%M")
    clean_ein = ("1" + re.sub(r"\D", "", ein or "843921048"))[:10].ljust(10)
    odfi_8 = re.sub(r"\D", "", originating_dfi).zfill(9)[:8]
    odfi_9 = re.sub(r"\D", "", originating_dfi).zfill(9)[:9]
    comp_name_16 = re.sub(r"[^A-Za-z0-9 ]", "", company_name).upper()[:16].ljust(16)
    comp_name_23 = re.sub(r"[^A-Za-z0-9 ]", "", company_name).upper()[:23].ljust(23)

    lines: list[str] = []
    # Record 1: File Header (94 chars)
    rec1 = (
        f"101 {odfi_9}{clean_ein}{yymmdd}{hhmm}A094101"
        f"{'JPMORGAN CHASE':<23}{comp_name_23}{'':8}"
    )[:94].ljust(94)
    lines.append(rec1)

    # Record 5: Batch Header (94 chars)
    rec5 = (
        f"5220{comp_name_16}{'':20}{clean_ein}PPD{'PAYROLL':<10}"
        f"{yymmdd}{yymmdd}   1{odfi_8}0000001"
    )[:94].ljust(94)
    lines.append(rec5)

    entry_hash = 0
    total_credit_cents = 0
    for idx, row in enumerate(rows, start=1):
        aba = re.sub(r"\D", "", str(row.get("abaRouting") or "021000021")).zfill(9)[:9]
        rdfi_8 = aba[:8]
        check_digit = aba[8]
        entry_hash += int(rdfi_8)
        acct_type = str(row.get("accountType", "CHECKING")).upper()
        tx_code = "32" if acct_type == "SAVINGS" else "22"  # 22=Checking Credit, 32=Savings Credit
        acct_num = re.sub(r"\D", "", str(row.get("accountNumber") or "0000000000"))[:17].ljust(17)
        cents = int(round(float(row.get("amount", 0)) * 100))
        total_credit_cents += cents
        emp_id = str(row.get("employeeCode", ""))[:15].ljust(15)
        name = re.sub(r"[^A-Za-z0-9 ]", "", str(row.get("beneficiaryName", ""))).upper()[:22].ljust(22)
        rec6 = (
            f"6{tx_code}{rdfi_8}{check_digit}{acct_num}{cents:010d}{emp_id}{name}  0{odfi_8}{idx:07d}"
        )[:94].ljust(94)
        lines.append(rec6)

    entry_count = len(rows)
    entry_hash_10 = entry_hash % 10_000_000_000

    # Record 8: Batch Control (94 chars)
    rec8 = (
        f"8220{entry_count:06d}{entry_hash_10:010d}{0:012d}{total_credit_cents:012d}"
        f"{clean_ein}{'':19}{'':6}{odfi_8}0000001"
    )[:94].ljust(94)
    lines.append(rec8)

    # Record 9: File Control (94 chars)
    block_count = (len(lines) + 1 + 9) // 10
    rec9 = (
        f"9000001{block_count:06d}{entry_count:08d}{entry_hash_10:010d}"
        f"{0:012d}{total_credit_cents:012d}{'':39}"
    )[:94].ljust(94)
    lines.append(rec9)

    return "\r\n".join(lines) + "\r\n"


def generate_deterministic_ach_trace(aba_routing: str, payslip_id: int, iso_date: str | None = None) -> str:
    """Generates a deterministic 15-digit NACHA ACH Trace Number (8-digit ODFI + 7-digit sequence)."""
    if not iso_date:
        iso_date = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    odfi_8 = re.sub(r"\D", "", (aba_routing or "021000021")).zfill(9)[:8]
    digest = hashlib.sha256(f"northstar-ach:{payslip_id}:{aba_routing}:{iso_date[:10]}".encode("utf-8")).hexdigest()
    seq_7 = (int(digest[:8], 16) % 9_000_000) + 1_000_000
    return f"{odfi_8}{seq_7:07d}"


def verify_hmac_signature(raw_payload: str, provided_signature: str, secret: str, encoding: str = "hex") -> bool:
    if not provided_signature or not secret:
        return False
    mac = hmac.new(secret.encode("utf-8"), raw_payload.encode("utf-8"), hashlib.sha256)
    expected = base64.b64encode(mac.digest()).decode("utf-8") if encoding == "base64" else mac.hexdigest()
    return hmac.compare_digest(expected.encode("utf-8"), provided_signature.strip().encode("utf-8"))


def parse_us_dob_to_iso(raw_dob: str) -> str | None:
    """Accepts MMDDYYYY, MM/DD/YYYY, or YYYY-MM-DD and returns ISO YYYY-MM-DD."""
    text = (raw_dob or "").strip()
    if re.match(r"^\d{4}-\d{2}-\d{2}$", text):
        try:
            dt = datetime.date.fromisoformat(text)
            return dt.isoformat() if 1940 <= dt.year <= 2012 else None
        except ValueError:
            return None
    cleaned = re.sub(r"\D", "", text)
    if not re.match(r"^\d{8}$", cleaned):
        return None
    month = int(cleaned[0:2])
    day = int(cleaned[2:4])
    year = int(cleaned[4:8])
    if year < 1940 or year > 2012:
        return None
    try:
        dt = datetime.date(year, month, day)
    except ValueError:
        return None
    return dt.isoformat()


def parse_csv_text(csv_text: str) -> list[list[str]]:
    rows: list[list[str]] = []
    current_row: list[str] = []
    current_field: list[str] = []
    in_quotes = False
    text = csv_text.lstrip("\ufeff")
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if in_quotes:
            if ch == '"':
                if i + 1 < n and text[i + 1] == '"':
                    current_field.append('"')
                    i += 1
                else:
                    in_quotes = False
            else:
                current_field.append(ch)
        elif ch == '"':
            in_quotes = True
        elif ch == ",":
            current_row.append("".join(current_field).strip())
            current_field = []
        elif ch == "\r":
            if i + 1 < n and text[i + 1] == "\n":
                i += 1
            current_row.append("".join(current_field).strip())
            if any(cell for cell in current_row):
                rows.append(current_row)
            current_row = []
            current_field = []
        elif ch == "\n":
            current_row.append("".join(current_field).strip())
            if any(cell for cell in current_row):
                rows.append(current_row)
            current_row = []
            current_field = []
        else:
            current_field.append(ch)
        i += 1

    current_row.append("".join(current_field).strip())
    if any(cell for cell in current_row):
        rows.append(current_row)
    return rows


def build_bulk_import_template_csv() -> str:
    sample1 = [
        "EMP-201", "Jordan", "Bennett", "jordan.bennett@northstarhr.com", "+1-512-555-0191",
        "08151993", "Senior Backend Engineer", "Engineering", "L4", "elena.rostova@northstarhr.com",
        "2026-12-15", "TX", "13500", "JPMorgan Chase", "10482910455", "021000021", "123-45-6789",
    ]
    sample2 = [
        "EMP-202", "Hannah", "Brooks", "hannah.brooks@northstarhr.com", "+1-415-555-0148",
        "03241995", "Staff Product Designer", "Design", "L3", "daniel.okafor@northstarhr.com",
        "2026-12-15", "CA", "11800", "Bank of America", "004019928371", "026009593", "234-56-7890",
    ]
    return "\r\n".join([",".join(BULK_IMPORT_HEADERS), ",".join(sample1), ",".join(sample2)]) + "\r\n"


def validate_bulk_import_rows(
    csv_text: str,
    existing_emails: set[str],
    existing_codes: set[str],
    departments_by_name_or_code: dict[str, dict[str, Any]],
    manager_ids_by_email: dict[str, int],
) -> list[dict[str, Any]]:
    matrix = parse_csv_text(csv_text)
    if len(matrix) < 2:
        return []

    header_map = {col.strip().lower(): idx for idx, col in enumerate(matrix[0])}

    def get_cell(row: list[str], key: str) -> str:
        idx = header_map.get(key)
        if idx is None or idx >= len(row):
            return ""
        return row[idx].strip()

    seen_emails: set[str] = set()
    seen_codes: set[str] = set()
    valid_levels = {"L1", "L2", "L3", "L4", "L5", "L6"}
    results: list[dict[str, Any]] = []

    for i in range(1, len(matrix)):
        row = matrix[i]
        errors: list[str] = []

        emp_code = get_cell(row, "employee_code").upper()
        first_name = get_cell(row, "first_name")
        last_name = get_cell(row, "last_name")
        email = get_cell(row, "email").lower()
        phone = get_cell(row, "phone")
        dob_raw = get_cell(row, "dob_mmddyyyy") or get_cell(row, "dob_ddmmyyyy") or get_cell(row, "dob")
        designation = get_cell(row, "designation")
        department = get_cell(row, "department")
        company_level = get_cell(row, "company_level").upper()
        manager_email = get_cell(row, "manager_email").lower()
        joining_date = get_cell(row, "joining_date")
        work_state = (get_cell(row, "work_state") or "TX").upper()
        base_salary_str = get_cell(row, "base_salary")
        bank_name = get_cell(row, "bank_name")
        account_raw = re.sub(r"\s+", "", get_cell(row, "account_number"))
        aba_routing = re.sub(r"\D", "", get_cell(row, "aba_routing_number") or get_cell(row, "routing_number"))
        ssn_raw = get_cell(row, "ssn")

        if not emp_code:
            errors.append("Missing employee_code")
        elif emp_code in existing_codes or emp_code in seen_codes:
            errors.append(f"Duplicate employee_code ({emp_code})")
        else:
            seen_codes.add(emp_code)

        if not first_name or not last_name:
            errors.append("First & last name required")

        if not re.match(r"^[^\s@]+@[^\s@]+\.[^\s@]+$", email):
            errors.append("Invalid email address")
        elif email in existing_emails or email in seen_emails:
            errors.append(f"Duplicate email ({email})")
        else:
            seen_emails.add(email)

        if not phone:
            errors.append("Phone required")

        dob_iso = parse_us_dob_to_iso(dob_raw)
        if not dob_iso:
            errors.append("DOB must be valid MMDDYYYY or YYYY-MM-DD")

        if not designation:
            errors.append("Designation required")

        matched_dept = departments_by_name_or_code.get(department.lower())
        if not matched_dept:
            errors.append(f"Unknown department ({department or 'empty'})")

        if company_level not in valid_levels:
            errors.append("Level must be L1–L6")

        reporting_manager_id: int | None = None
        if manager_email:
            mgr_id = manager_ids_by_email.get(manager_email)
            if not mgr_id:
                errors.append(f"Manager email not found ({manager_email})")
            else:
                reporting_manager_id = mgr_id

        if not re.match(r"^\d{4}-\d{2}-\d{2}$", joining_date):
            errors.append("Joining date must be YYYY-MM-DD")

        if not is_valid_us_state(work_state):
            errors.append(f"Invalid US state code ({work_state})")

        try:
            base_salary = float(base_salary_str)
            if base_salary <= 0:
                raise ValueError()
        except ValueError:
            base_salary = 0.0
            errors.append("Base salary must be > 0")

        if not bank_name:
            errors.append("Bank name required")

        if not re.match(r"^\d{4,17}$", account_raw):
            errors.append("Account number must be 4–17 digits")

        if not is_valid_aba_routing_number(aba_routing):
            errors.append("Invalid 9-digit US ABA routing number")

        if not is_valid_ssn(ssn_raw):
            errors.append("Invalid US SSN (XXX-XX-XXXX)")

        results.append(
            {
                "rowNumber": i + 1,
                "employeeCode": emp_code,
                "firstName": first_name,
                "lastName": last_name,
                "email": email,
                "phone": phone,
                "dobMmddyyyy": dob_raw,
                "dobIso": dob_iso,
                "designation": designation,
                "department": matched_dept["name"] if matched_dept else department,
                "departmentId": matched_dept["id"] if matched_dept else None,
                "companyLevel": company_level,
                "managerEmail": manager_email,
                "reportingManagerId": reporting_manager_id,
                "joiningDate": joining_date,
                "workState": work_state,
                "baseSalary": base_salary,
                "bankName": bank_name,
                "accountNumberRaw": account_raw,
                "accountNumberMasked": mask_bank_account_number(account_raw) if account_raw else "—",
                "abaRoutingNumber": aba_routing,
                "ssnRaw": ssn_raw,
                "ssnMasked": mask_ssn(ssn_raw) if ssn_raw else "—",
                "isValid": len(errors) == 0,
                "errors": errors,
            }
        )

    return results


def build_audit_log_csv(logs: list[dict[str, Any]]) -> str:
    headers = [
        "Log ID",
        "Timestamp (UTC)",
        "Actor Name",
        "Actor Role",
        "Module",
        "Action Type",
        "Target Entity",
        "Change Summary",
        "IP Address",
    ]
    lines = [",".join(headers)]
    for row in logs:
        lines.append(
            ",".join(
                [
                    escape_csv_cell(row["id"]),
                    escape_csv_cell(row["createdAt"]),
                    escape_csv_cell(row["actorName"]),
                    escape_csv_cell(row["actorRole"]),
                    escape_csv_cell(row["module"]),
                    escape_csv_cell(row["actionType"]),
                    escape_csv_cell(row["targetEntity"]),
                    escape_csv_cell(row["changeSummary"]),
                    escape_csv_cell(row["ipAddress"]),
                ]
            )
        )
    return "\r\n".join(lines) + "\r\n"
