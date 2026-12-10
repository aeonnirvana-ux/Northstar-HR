"""
US Enterprise Payroll Router for Northstar HR:
- US Compensation Structures (Exempt/Non-Exempt, Pay Frequency, 401(k), Health, ABA Routing, Encrypted SSN, Work State)
- ACH Micro-Deposit / Plaid Bank Account Verification
- LOP-Prorated Batch Payroll Runs with 2026 IRS Form W-4 Federal Tax, 50-State Tax & FICA (Social Security + Medicare)
- Maker-Checker Approval Gate (with optional TOTP 2FA)
- US Statutory Filings: IRS Form 941 CSV, Form W-2 CSV, Form W-2 Summary PDF, NACHA (.ach) & Corporate ACH CSV
- Official US Letter Pay Stub PDFs, Direct Deposit Disbursements, Webhooks & Expense Reimbursements
"""
from __future__ import annotations

import calendar
import datetime
import re
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import PlainTextResponse, Response
from pydantic import BaseModel, Field
import pyotp

from backend.db import fetch_all, fetch_one, get_db_cursor, now_utc_mysql, paginate_list, serialize_row
from backend.hris_logic import (
    build_form_941_csv,
    build_w2_csv,
    calculate_compensation,
    calculate_us_fica,
    encrypt_sensitive_field,
    estimate_annual_us_federal_tax,
    estimate_annual_us_state_tax,
    is_valid_aba_routing_number,
    is_valid_ssn,
    is_valid_us_state,
    mask_bank_account_number,
    mask_ssn,
)
from backend.jobs import enqueue_job, process_pending_jobs
from backend.payout_gateway import (
    apply_payout_webhook_update,
    disburse_payslips_via_gateway,
    export_corporate_ach_csv_for_period,
    export_nacha_ach_file_for_period,
    get_payout_gateway_status,
    verify_bank_verification_proof,
    verify_employee_bank_account,
    verify_payout_webhook_request,
)
from backend.pdf_generator import generate_payslip_pdf, generate_w2_summary_pdf
from backend.routers.auth_governance import get_company_settings, get_policy_configuration
from backend.security import is_hr_or_admin, require_roles, write_audit_log

router = APIRouter()


def _current_tax_year() -> str:
    return str(datetime.date.today().year)


def _compute_us_tax_summary(
    *,
    annual_gross: float,
    filing_status: str = "SINGLE",
    work_state: str = "TX",
    step2_multiple_jobs: bool = False,
    step3_dependents_credit: float = 0.0,
    step4a_other_income: float = 0.0,
    step4b_deductions: float = 0.0,
    step4c_extra_withholding: float = 0.0,
    retirement_401k_pct: float = 5.0,
    health_insurance_monthly: float = 250.0,
    policy: dict[str, Any] | None = None,
) -> dict[str, Any]:
    pol = policy or get_policy_configuration()
    annual_401k = round(min(23_500.0, max(0.0, annual_gross * (retirement_401k_pct / 100.0))), 2)
    annual_health = round(max(0.0, health_insurance_monthly) * 12.0, 2)
    pretax_total = annual_401k + annual_health

    annual_fed = estimate_annual_us_federal_tax(
        annual_gross=annual_gross,
        filing_status=filing_status,
        step2_multiple_jobs=step2_multiple_jobs,
        step3_dependents_credit=step3_dependents_credit,
        step4a_other_income=step4a_other_income,
        step4b_deductions=step4b_deductions,
        step4c_extra_withholding_monthly=step4c_extra_withholding,
        annual_pretax_deductions=pretax_total,
    )
    annual_state = estimate_annual_us_state_tax(
        annual_taxable=max(0.0, annual_gross - pretax_total),
        work_state=work_state,
        fallback_pct=float(pol.get("defaultStateTaxPct", 4.5)),
    )
    fica = calculate_us_fica(
        annual_gross=annual_gross,
        social_security_pct=float(pol.get("socialSecurityPct", 6.2)),
        social_security_wage_base=float(pol.get("socialSecurityWageBase", 176100.0)),
        medicare_pct=float(pol.get("medicarePct", 1.45)),
        additional_medicare_pct=float(pol.get("additionalMedicarePct", 0.9)),
        additional_medicare_threshold=float(pol.get("additionalMedicareThreshold", 200000.0)),
    )
    annual_total_tax = round(
        annual_fed + annual_state + fica["annualSocialSecurity"] + fica["annualMedicare"], 2
    )
    return {
        "filingStatus": filing_status.upper(),
        "workState": work_state.upper(),
        "annualGross": round(annual_gross, 2),
        "annual401k": annual_401k,
        "annualHealth": annual_health,
        "annualFederalTax": annual_fed,
        "monthlyFederalTax": round(annual_fed / 12.0, 2),
        "annualStateTax": annual_state,
        "monthlyStateTax": round(annual_state / 12.0, 2),
        "annualSocialSecurity": fica["annualSocialSecurity"],
        "monthlySocialSecurity": fica["monthlySocialSecurity"],
        "annualMedicare": fica["annualMedicare"],
        "monthlyMedicare": fica["monthlyMedicare"],
        "annualTotalTax": annual_total_tax,
        "monthlyTotalTax": round(annual_total_tax / 12.0, 2),
    }


class VerificationProof(BaseModel):
    contactId: str | None = None
    fundAccountId: str | None = None
    signature: str = Field(..., min_length=16)


class SalaryStructurePayload(BaseModel):
    employeeId: int = Field(..., gt=0)
    payType: str = Field(default="SALARIED_EXEMPT")
    payFrequency: str = Field(default="BIWEEKLY")
    baseSalary: float = Field(..., ge=0)
    bonusStipend: float = Field(default=0.0, ge=0)
    otherAllowances: float = Field(default=0.0, ge=0)
    retirement401kDeduction: float = Field(default=0.0, ge=0)
    healthInsuranceDeduction: float = Field(default=250.0, ge=0)
    taxDeduction: float = Field(default=0.0, ge=0)
    accountHolderName: str | None = Field(default=None, max_length=120)
    bankName: str = Field(..., min_length=2, max_length=120)
    accountNumber: str | None = None
    abaRoutingNumber: str
    accountType: str = Field(default="CHECKING")
    ssn: str | None = None
    workState: str = Field(default="TX")
    i9Verified: bool = True
    verificationProof: VerificationProof | None = None


class VerifyBankPayload(BaseModel):
    employeeId: int = Field(..., gt=0)
    accountHolderName: str | None = Field(default=None, max_length=120)
    bankName: str | None = Field(default=None, max_length=120)
    accountNumber: str | None = None
    abaRoutingNumber: str | None = None


class PayrollRunPayload(BaseModel):
    month: int = Field(..., ge=1, le=12)
    year: int = Field(..., ge=2020, le=2040)
    requireApproval: bool | None = None


class ApprovePayslipsPayload(BaseModel):
    month: int = Field(..., ge=1, le=12)
    year: int = Field(..., ge=2020, le=2040)
    payslipIds: list[int] | None = Field(default=None, max_length=500)
    decision: str = Field(default="APPROVED")
    totpCode: str | None = Field(default=None, max_length=10)


class EmailPayslipsPayload(BaseModel):
    month: int = Field(..., ge=1, le=12)
    year: int = Field(..., ge=2020, le=2040)


class W4ElectionPayload(BaseModel):
    employeeId: int | None = Field(default=None, gt=0)
    taxYear: str = Field(default_factory=_current_tax_year, min_length=4, max_length=8)
    filingStatus: str = Field(default="SINGLE")
    workState: str = Field(default="TX")
    step2MultipleJobs: bool = False
    step3DependentsCredit: float = Field(default=0.0, ge=0, le=50000)
    step4aOtherIncome: float = Field(default=0.0, ge=0, le=1000000)
    step4bDeductions: float = Field(default=0.0, ge=0, le=500000)
    step4cExtraWithholding: float = Field(default=0.0, ge=0, le=20000)
    retirement401kPct: float = Field(default=5.0, ge=0, le=50)
    healthInsuranceMonthly: float = Field(default=250.0, ge=0, le=5000)
    verificationStatus: str | None = None


class DisburseGatewayPayload(BaseModel):
    month: int = Field(..., ge=1, le=12)
    year: int = Field(..., ge=2020, le=2040)
    payoutMode: str = "ACH"
    payslipIds: list[int] | None = Field(default=None, max_length=500)


class PayslipStatusPayload(BaseModel):
    paymentStatus: str


class ReimbursementCreatePayload(BaseModel):
    employeeId: int = Field(..., gt=0)
    category: str
    amount: float = Field(..., gt=0)
    claimDate: str
    description: str = Field(..., min_length=3, max_length=400)


class ReimbursementDecisionPayload(BaseModel):
    status: str


# =============================================================================
# PAYOUT GATEWAY STATUS & COMPENSATION STRUCTURES
# =============================================================================
@router.get("/payroll/gateway-status")
def gateway_status(
    _user: dict[str, Any] = Depends(
        require_roles("SUPER_ADMIN", "HR_MANAGER", "REPORTING_MANAGER", "EMPLOYEE")
    )
) -> dict[str, Any]:
    return get_payout_gateway_status()


@router.get("/payroll/structures")
def list_salary_structures(
    user: dict[str, Any] = Depends(
        require_roles("SUPER_ADMIN", "HR_MANAGER", "REPORTING_MANAGER", "EMPLOYEE")
    )
) -> list[dict[str, Any]]:
    where = "WHERE e.deleted_at IS NULL AND s.employee_id = %s" if not is_hr_or_admin(user) else "WHERE e.deleted_at IS NULL"
    params = (user["employeeId"] or -1,) if not is_hr_or_admin(user) else ()
    rows = fetch_all(
        f"""
        SELECT
          s.id,
          s.employee_id AS employeeId,
          e.employee_code AS employeeCode,
          CONCAT(e.first_name, ' ', e.last_name) AS employeeName,
          d.name AS departmentName,
          e.company_level AS companyLevel,
          e.employment_status AS employmentStatus,
          s.pay_type AS payType,
          s.pay_frequency AS payFrequency,
          s.base_salary AS baseSalary,
          s.hra AS bonusStipend,
          s.special_allowances AS otherAllowances,
          s.pf_deduction AS retirement401kDeduction,
          s.health_insurance_deduction AS healthInsuranceDeduction,
          s.tax_deduction AS taxDeduction,
          s.net_payable AS netPayable,
          COALESCE(s.account_holder_name, CONCAT(e.first_name, ' ', e.last_name)) AS accountHolderName,
          s.bank_name AS bankName,
          s.account_number_masked AS accountNumberMasked,
          COALESCE(NULLIF(TRIM(s.aba_routing_number), ''), s.ifsc_routing_code) AS abaRoutingNumber,
          s.account_type AS accountType,
          s.tax_pan_ssn_masked AS ssnMasked,
          s.work_state AS workState,
          s.i9_verified AS i9Verified,
          s.gateway_contact_id AS gatewayContactId,
          s.gateway_fund_account_id AS gatewayFundAccountId,
          s.bank_verification_status AS bankVerificationStatus
        FROM salary_structures s
        INNER JOIN employees e ON e.id = s.employee_id
        INNER JOIN departments d ON d.id = e.department_id
        {where}
        ORDER BY e.employee_code ASC
        """,
        params,
    )
    for r in rows:
        r["i9Verified"] = bool(r.get("i9Verified", True))
    return rows


@router.post("/payroll/structures", status_code=201)
def upsert_salary_structure(
    payload: SalaryStructurePayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    if payload.payType not in ("SALARIED_EXEMPT", "HOURLY_NON_EXEMPT"):
        raise HTTPException(status_code=400, detail="Invalid payType (SALARIED_EXEMPT or HOURLY_NON_EXEMPT).")
    if payload.payFrequency not in ("WEEKLY", "BIWEEKLY", "SEMIMONTHLY", "MONTHLY"):
        raise HTTPException(status_code=400, detail="Invalid payFrequency.")
    if payload.accountType not in ("CHECKING", "SAVINGS"):
        raise HTTPException(status_code=400, detail="Account type must be CHECKING or SAVINGS.")

    aba = re.sub(r"\D", "", payload.abaRoutingNumber.strip())
    if not is_valid_aba_routing_number(aba):
        raise HTTPException(
            status_code=400,
            detail="Invalid 9-digit US ABA routing number (checksum failed, e.g., 021000021).",
        )
    work_state = payload.workState.strip().upper()
    if not is_valid_us_state(work_state):
        raise HTTPException(status_code=400, detail=f"Invalid US state code ({work_state}).")

    existing = fetch_one(
        """
        SELECT id, account_holder_name, account_number_encrypted, account_number_masked,
               COALESCE(NULLIF(TRIM(aba_routing_number), ''), ifsc_routing_code) AS aba_routing_number,
               tax_pan_ssn_encrypted, tax_pan_ssn_masked,
               gateway_contact_id, gateway_fund_account_id, bank_verification_status
        FROM salary_structures WHERE employee_id = %s
        """,
        (payload.employeeId,),
    )
    emp = fetch_one(
        "SELECT id, CONCAT(first_name, ' ', last_name) AS fullName FROM employees WHERE id = %s AND deleted_at IS NULL",
        (payload.employeeId,),
    )
    if not emp:
        raise HTTPException(status_code=404, detail="Employee not found.")

    raw_acct = re.sub(r"\s+", "", payload.accountNumber or "")
    if not existing and len(raw_acct) < 4:
        raise HTTPException(status_code=400, detail="A valid US bank account number (4–17 digits) is required.")
    if raw_acct and not re.match(r"^\d{4,17}$", raw_acct):
        raise HTTPException(status_code=400, detail="US bank account number must be 4–17 digits.")

    ssn_raw = (payload.ssn or "").strip()
    if not existing and not is_valid_ssn(ssn_raw):
        raise HTTPException(status_code=400, detail="A valid US SSN (XXX-XX-XXXX) is required.")
    if ssn_raw and not is_valid_ssn(ssn_raw):
        raise HTTPException(status_code=400, detail="Invalid US SSN format (expected XXX-XX-XXXX).")

    acc_enc = encrypt_sensitive_field(raw_acct) if raw_acct else existing["account_number_encrypted"]
    acc_masked = mask_bank_account_number(raw_acct) if raw_acct else existing["account_number_masked"]
    ssn_enc = encrypt_sensitive_field(ssn_raw) if ssn_raw else existing["tax_pan_ssn_encrypted"]
    ssn_masked = mask_ssn(ssn_raw) if ssn_raw else existing["tax_pan_ssn_masked"]

    holder = (payload.accountHolderName or (existing or {}).get("account_holder_name") or emp["fullName"]).strip()
    comp = calculate_compensation(
        payload.baseSalary,
        payload.bonusStipend,
        payload.otherAllowances,
        payload.retirement401kDeduction,
        payload.taxDeduction,
        payload.healthInsuranceDeduction,
    )

    bank_changed = bool(
        not existing
        or raw_acct
        or existing["aba_routing_number"] != aba
    )
    ver_status = "UNVERIFIED" if bank_changed else existing["bank_verification_status"]
    contact_id = None if bank_changed else existing["gateway_contact_id"]
    fund_acct_id = None if bank_changed else existing["gateway_fund_account_id"]

    if payload.verificationProof:
        vp = payload.verificationProof
        if verify_bank_verification_proof(
            payload.employeeId, aba, acc_masked, vp.contactId, vp.fundAccountId, vp.signature
        ):
            ver_status = "MICRO_DEPOSIT_VERIFIED"
            contact_id = vp.contactId
            fund_acct_id = vp.fundAccountId

    with get_db_cursor(dictionary=False) as (_, cursor):
        if existing:
            cursor.execute(
                """
                UPDATE salary_structures
                SET pay_type = %s, pay_frequency = %s,
                    base_salary = %s, hra = %s, special_allowances = %s,
                    pf_deduction = %s, health_insurance_deduction = %s,
                    tax_deduction = %s, net_payable = %s,
                    account_holder_name = %s, bank_name = %s,
                    account_number_encrypted = %s, account_number_masked = %s,
                    aba_routing_number = %s, ifsc_routing_code = %s, account_type = %s,
                    tax_pan_ssn_encrypted = %s, tax_pan_ssn_masked = %s,
                    work_state = %s, i9_verified = %s,
                    gateway_contact_id = %s, gateway_fund_account_id = %s,
                    bank_verification_status = %s, updated_at = CURRENT_TIMESTAMP
                WHERE employee_id = %s
                """,
                (
                    payload.payType, payload.payFrequency,
                    payload.baseSalary, payload.bonusStipend, payload.otherAllowances,
                    payload.retirement401kDeduction, payload.healthInsuranceDeduction,
                    payload.taxDeduction, comp["netPayable"],
                    holder, payload.bankName.strip(),
                    acc_enc, acc_masked,
                    aba, aba, payload.accountType,
                    ssn_enc, ssn_masked,
                    work_state, 1 if payload.i9Verified else 0,
                    contact_id, fund_acct_id, ver_status,
                    payload.employeeId,
                ),
            )
        else:
            cursor.execute(
                """
                INSERT INTO salary_structures (
                  employee_id, pay_type, pay_frequency,
                  base_salary, hra, special_allowances,
                  pf_deduction, health_insurance_deduction, tax_deduction, net_payable,
                  account_holder_name, bank_name, account_number_encrypted, account_number_masked,
                  aba_routing_number, ifsc_routing_code, account_type,
                  tax_pan_ssn_encrypted, tax_pan_ssn_masked, work_state, i9_verified,
                  gateway_contact_id, gateway_fund_account_id, bank_verification_status
                ) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                """,
                (
                    payload.employeeId, payload.payType, payload.payFrequency,
                    payload.baseSalary, payload.bonusStipend, payload.otherAllowances,
                    payload.retirement401kDeduction, payload.healthInsuranceDeduction,
                    payload.taxDeduction, comp["netPayable"],
                    holder, payload.bankName.strip(), acc_enc, acc_masked,
                    aba, aba, payload.accountType,
                    ssn_enc, ssn_masked, work_state, 1 if payload.i9Verified else 0,
                    contact_id, fund_acct_id, ver_status,
                ),
            )

    write_audit_log(
        request=request,
        user=user,
        module="PAYROLL",
        action_type="UPSERT_COMPENSATION",
        target_entity=f"employee#{payload.employeeId}",
        change_summary=(
            f"Saved US compensation structure ({payload.payType}, {work_state}, Net ${comp['netPayable']:,.2f}, "
            f"ABA {aba}, Bank {acc_masked}, SSN {ssn_masked})."
        ),
    )
    return {
        "employeeId": payload.employeeId,
        "grossEarnings": comp["grossEarnings"],
        "totalDeductions": comp["totalDeductions"],
        "netPayable": comp["netPayable"],
        "accountNumberMasked": acc_masked,
        "abaRoutingNumber": aba,
        "ssnMasked": ssn_masked,
        "workState": work_state,
        "bankVerificationStatus": ver_status,
    }


@router.post("/payroll/verify-bank")
async def verify_bank(
    payload: VerifyBankPayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    try:
        result = await verify_employee_bank_account(
            employee_id=payload.employeeId,
            account_holder_name=payload.accountHolderName,
            bank_name=payload.bankName,
            account_number=payload.accountNumber,
            aba_routing_number=payload.abaRoutingNumber,
        )
    except ValueError as exc:
        code = str(exc)
        if code == "EMPLOYEE_NOT_FOUND":
            raise HTTPException(status_code=404, detail="Employee not found.") from exc
        if code == "INVALID_ABA_ROUTING_NUMBER":
            raise HTTPException(status_code=400, detail="Invalid 9-digit US ABA routing number.") from exc
        raise HTTPException(status_code=400, detail="Valid US bank account number and ABA routing are required.") from exc

    write_audit_log(
        request=request,
        user=user,
        module="PAYROLL",
        action_type="VERIFY_BANK_ACH",
        target_entity=f"employee#{payload.employeeId}",
        change_summary=(
            f"US ACH bank verification via {result['provider']}: {result['bankVerificationStatus']} "
            f"(ABA {result['abaRoutingNumber']}, Account {result['accountNumberMasked']})."
        ),
    )
    return result


# =============================================================================
# PAY STUBS, US TAX PAYROLL RUN & MAKER-CHECKER APPROVAL
# =============================================================================
@router.get("/payroll/payslips")
def list_payslips(
    month: int | None = Query(default=None),
    year: int | None = Query(default=None),
    paginated: bool = Query(default=False),
    page: int = Query(default=1, ge=1),
    pageSize: int = Query(default=50, ge=1, le=200),
    user: dict[str, Any] = Depends(
        require_roles("SUPER_ADMIN", "HR_MANAGER", "REPORTING_MANAGER", "EMPLOYEE")
    ),
) -> Any:
    where: list[str] = ["e.deleted_at IS NULL"]
    params: list[Any] = []
    if not is_hr_or_admin(user):
        where.append("p.employee_id = %s")
        params.append(user["employeeId"] or -1)
    if month is not None and 1 <= month <= 12:
        where.append("p.month = %s")
        params.append(month)
    if year is not None and 2020 <= year <= 2040:
        where.append("p.year = %s")
        params.append(year)

    where_sql = f"WHERE {' AND '.join(where)}"
    rows = fetch_all(
        f"""
        SELECT
          p.id,
          p.employee_id AS employeeId,
          e.employee_code AS employeeCode,
          CONCAT(e.first_name, ' ', e.last_name) AS employeeName,
          d.name AS departmentName,
          p.month,
          p.year,
          p.gross_earnings AS grossEarnings,
          p.total_deductions AS totalDeductions,
          p.net_payable AS netPayable,
          p.lop_days AS lopDays,
          p.reimbursement_amount AS reimbursementAmount,
          p.federal_tax_deduction AS federalTaxDeduction,
          p.state_tax_deduction AS stateTaxDeduction,
          p.social_security_deduction AS socialSecurityDeduction,
          p.medicare_deduction AS medicareDeduction,
          p.retirement_401k_deduction AS retirement401kDeduction,
          p.health_insurance_deduction AS healthInsuranceDeduction,
          p.overtime_hours AS overtimeHours,
          p.overtime_pay AS overtimePay,
          COALESCE(p.work_state, s.work_state, 'TX') AS workState,
          p.payment_status AS paymentStatus,
          p.approval_status AS approvalStatus,
          p.approved_by AS approvedBy,
          p.approved_at AS approvedAt,
          p.paid_at AS paidAt,
          COALESCE(p.account_holder_name, s.account_holder_name, CONCAT(e.first_name, ' ', e.last_name)) AS accountHolderName,
          COALESCE(p.bank_name, s.bank_name) AS bankName,
          COALESCE(p.account_number_masked, s.account_number_masked) AS accountNumberMasked,
          COALESCE(p.aba_routing_number, s.aba_routing_number, s.ifsc_routing_code) AS abaRoutingNumber,
          COALESCE(p.ssn_masked, s.tax_pan_ssn_masked) AS ssnMasked,
          COALESCE(s.bank_verification_status, 'UNVERIFIED') AS bankVerificationStatus,
          p.payout_mode AS payoutMode,
          p.gateway_payout_id AS gatewayPayoutId,
          COALESCE(p.trace_number, p.utr_number) AS traceNumber,
          p.disbursement_status AS disbursementStatus,
          p.disbursed_at AS disbursedAt
        FROM payslips p
        INNER JOIN employees e ON e.id = p.employee_id
        INNER JOIN departments d ON d.id = e.department_id
        LEFT JOIN salary_structures s ON s.employee_id = p.employee_id
        {where_sql}
        ORDER BY p.year DESC, p.month DESC, e.employee_code ASC
        """,
        params,
    )
    return paginate_list(rows, page, pageSize) if paginated else rows


@router.post("/payroll/run", status_code=201)
def run_monthly_payroll(
    payload: PayrollRunPayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    policy = get_policy_configuration()
    days_in_month = calendar.monthrange(payload.year, payload.month)[1]
    tax_year = str(payload.year)
    require_approval = payload.requireApproval if payload.requireApproval is not None else True
    initial_approval = "PENDING_APPROVAL" if require_approval else "APPROVED"

    structures = fetch_all(
        """
        SELECT
          s.employee_id, s.base_salary, s.hra, s.special_allowances,
          s.pf_deduction, s.health_insurance_deduction, s.tax_deduction,
          s.account_holder_name, s.bank_name, s.account_number_masked,
          COALESCE(NULLIF(TRIM(s.aba_routing_number), ''), s.ifsc_routing_code) AS aba_routing_number,
          s.tax_pan_ssn_masked, s.work_state,
          CONCAT(e.first_name, ' ', e.last_name) AS employee_name
        FROM salary_structures s
        INNER JOIN employees e ON e.id = s.employee_id
        WHERE e.employment_status IN ('ACTIVE', 'ON_NOTICE') AND e.deleted_at IS NULL
        """
    )

    if not structures:
        return {
            "month": payload.month,
            "year": payload.year,
            "generatedCount": 0,
            "skippedCount": 0,
            "approvalStatus": initial_approval,
        }

    # Unpaid absence / LOP days in this month
    lop_rows = fetch_all(
        """
        SELECT employee_id,
               SUM(CASE WHEN status = 'ABSENT' THEN 1.0 WHEN status = 'HALF_DAY' THEN 0.5 ELSE 0.0 END) AS lop_days
        FROM attendance_logs
        WHERE YEAR(attendance_date) = %s AND MONTH(attendance_date) = %s
        GROUP BY employee_id
        """,
        (payload.year, payload.month),
    )
    lop_by_emp = {int(r["employee_id"]): float(r["lop_days"] or 0.0) for r in lop_rows}

    # W-4 elections for this calendar tax year
    w4_rows = fetch_all(
        """
        SELECT employee_id, filing_status, work_state, step2_multiple_jobs,
               step3_dependents_credit, step4a_other_income, step4b_deductions,
               step4c_extra_withholding, retirement_401k_pct, health_insurance_monthly
        FROM tax_declarations
        WHERE fiscal_year = %s
        """,
        (tax_year,),
    )
    w4_by_emp = {int(r["employee_id"]): r for r in w4_rows}

    generated = 0
    skipped = 0
    total_reimb_settled = 0.0

    with get_db_cursor(dictionary=True) as (_, cursor):
        for s in structures:
            emp_id = int(s["employee_id"])
            cursor.execute(
                "SELECT id FROM payslips WHERE employee_id = %s AND month = %s AND year = %s",
                (emp_id, payload.month, payload.year),
            )
            if cursor.fetchone():
                skipped += 1
                continue

            lop_days = min(float(days_in_month), lop_by_emp.get(emp_id, 0.0))
            proration = max(0.0, (days_in_month - lop_days) / float(days_in_month))

            base = float(s["base_salary"]) * proration
            bonus = float(s["hra"]) * proration
            other = float(s["special_allowances"]) * proration
            earned_salary = round(base + bonus + other, 2)

            cursor.execute(
                """
                SELECT id, amount FROM reimbursement_claims
                WHERE employee_id = %s AND status = 'APPROVED' AND payslip_id IS NULL
                """,
                (emp_id,),
            )
            reimb_rows = cursor.fetchall()
            reimb_ids = [int(r["id"]) for r in reimb_rows]
            reimb_total = round(sum(float(r["amount"]) for r in reimb_rows), 2)

            gross_earnings = round(earned_salary + reimb_total, 2)
            w4 = w4_by_emp.get(emp_id)
            work_state = str((w4 or {}).get("work_state") or s.get("work_state") or "TX").upper()
            k401_pct = float(w4["retirement_401k_pct"]) if w4 else float(policy["retirement401kDefaultPct"])
            health_ins = (
                float(w4["health_insurance_monthly"])
                if w4
                else float(s.get("health_insurance_deduction") or 250.0)
            )
            k401_ded = round(min(23_500.0 / 12.0, earned_salary * (k401_pct / 100.0)), 2)

            tax_est = _compute_us_tax_summary(
                annual_gross=earned_salary * 12.0,
                filing_status=str((w4 or {}).get("filing_status") or "SINGLE"),
                work_state=work_state,
                step2_multiple_jobs=bool((w4 or {}).get("step2_multiple_jobs", False)),
                step3_dependents_credit=float((w4 or {}).get("step3_dependents_credit", 0.0)),
                step4a_other_income=float((w4 or {}).get("step4a_other_income", 0.0)),
                step4b_deductions=float((w4 or {}).get("step4b_deductions", 0.0)),
                step4c_extra_withholding=float((w4 or {}).get("step4c_extra_withholding", 0.0)),
                retirement_401k_pct=k401_pct,
                health_insurance_monthly=health_ins,
                policy=policy,
            )

            fed_ded = tax_est["monthlyFederalTax"]
            state_ded = tax_est["monthlyStateTax"]
            ss_ded = tax_est["monthlySocialSecurity"]
            med_ded = tax_est["monthlyMedicare"]
            total_deductions = round(fed_ded + state_ded + ss_ded + med_ded + k401_ded + health_ins, 2)
            net_payable = round(max(0.0, gross_earnings - total_deductions), 2)

            cursor.execute(
                """
                INSERT INTO payslips (
                  employee_id, month, year, gross_earnings, total_deductions, net_payable,
                  lop_days, reimbursement_amount,
                  federal_tax_deduction, state_tax_deduction, social_security_deduction,
                  medicare_deduction, retirement_401k_deduction, health_insurance_deduction,
                  work_state, payment_status, approval_status,
                  account_holder_name, bank_name, account_number_masked,
                  aba_routing_number, ifsc_routing_code, ssn_masked,
                  payout_mode, disbursement_status
                ) VALUES (
                  %s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,
                  'PROCESSED',%s,%s,%s,%s,%s,%s,%s,'ACH','PENDING'
                )
                """,
                (
                    emp_id, payload.month, payload.year, gross_earnings, total_deductions, net_payable,
                    lop_days, reimb_total,
                    fed_ded, state_ded, ss_ded, med_ded, k401_ded, health_ins,
                    work_state, initial_approval,
                    s.get("account_holder_name") or s["employee_name"],
                    s["bank_name"],
                    s["account_number_masked"],
                    s["aba_routing_number"],
                    s["aba_routing_number"],
                    s["tax_pan_ssn_masked"],
                ),
            )
            payslip_id = int(cursor.lastrowid)

            if reimb_ids:
                ph = ",".join(["%s"] * len(reimb_ids))
                cursor.execute(
                    f"UPDATE reimbursement_claims SET status = 'PAID', payslip_id = %s, updated_at = CURRENT_TIMESTAMP WHERE id IN ({ph})",
                    [payslip_id, *reimb_ids],
                )
                total_reimb_settled += reimb_total

            generated += 1

    write_audit_log(
        request=request,
        user=user,
        module="PAYROLL",
        action_type="RUN_US_PAYROLL_BATCH",
        target_entity=f"{payload.year}-{payload.month:02d}",
        change_summary=(
            f"Generated {generated} US pay stub(s) (skipped {skipped}) for {payload.year}-{payload.month:02d} "
            f"with W-4 Federal/State/FICA/401(k), settled ${total_reimb_settled:,.2f} reimbursements, approval={initial_approval}."
        ),
    )
    return {
        "month": payload.month,
        "year": payload.year,
        "generatedCount": generated,
        "skippedCount": skipped,
        "reimbursementsSettled": round(total_reimb_settled, 2),
        "approvalStatus": initial_approval,
    }


@router.post("/payroll/payslips/approve")
def approve_payslips(
    payload: ApprovePayslipsPayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    decision = payload.decision.strip().upper()
    if decision not in ("APPROVED", "REJECTED"):
        raise HTTPException(status_code=400, detail="Decision must be APPROVED or REJECTED.")

    u_row = fetch_one("SELECT totp_enabled, totp_secret FROM users WHERE user_id = %s", (user["userId"],))
    if u_row and u_row.get("totp_enabled") and u_row.get("totp_secret"):
        if not payload.totpCode or not pyotp.TOTP(str(u_row["totp_secret"])).verify(payload.totpCode.strip(), valid_window=1):
            raise HTTPException(status_code=401, detail="Valid 2FA authenticator code is required to approve payroll.")

    sql = "UPDATE payslips SET approval_status = %s, approved_by = %s, approved_at = %s WHERE month = %s AND year = %s"
    params: list[Any] = [decision, user["userId"], now_utc_mysql(), payload.month, payload.year]
    if payload.payslipIds:
        ph = ",".join(["%s"] * len(payload.payslipIds))
        sql += f" AND id IN ({ph})"
        params.extend(payload.payslipIds)

    with get_db_cursor(dictionary=False) as (_, cursor):
        cursor.execute(sql, params)
        updated = cursor.rowcount

    write_audit_log(
        request=request,
        user=user,
        module="PAYROLL",
        action_type="APPROVE_PAYROLL_BATCH",
        target_entity=f"{payload.year}-{payload.month:02d}",
        change_summary=f"Maker-Checker payroll decision={decision} for {updated} pay stub(s).",
    )
    return {"decision": decision, "updatedCount": updated}


@router.get("/payroll/payslips/{payslip_id}/pdf")
def download_payslip_pdf(
    payslip_id: int,
    user: dict[str, Any] = Depends(
        require_roles("SUPER_ADMIN", "HR_MANAGER", "REPORTING_MANAGER", "EMPLOYEE")
    ),
):
    row = fetch_one(
        """
        SELECT p.id, p.employee_id AS employeeId, e.employee_code AS employeeCode,
               CONCAT(e.first_name, ' ', e.last_name) AS employeeName,
               d.name AS departmentName, p.month, p.year,
               p.gross_earnings AS grossEarnings, p.total_deductions AS totalDeductions,
               p.net_payable AS netPayable, p.payment_status AS paymentStatus,
               p.federal_tax_deduction AS federalTaxDeduction, p.state_tax_deduction AS stateTaxDeduction,
               p.social_security_deduction AS socialSecurityDeduction, p.medicare_deduction AS medicareDeduction,
               p.retirement_401k_deduction AS retirement401kDeduction, p.health_insurance_deduction AS healthInsuranceDeduction,
               COALESCE(p.work_state, s.work_state, 'TX') AS workState,
               COALESCE(p.bank_name, s.bank_name) AS bankName,
               COALESCE(p.account_number_masked, s.account_number_masked) AS accountNumberMasked,
               COALESCE(p.aba_routing_number, s.aba_routing_number, s.ifsc_routing_code) AS abaRoutingNumber,
               COALESCE(p.ssn_masked, s.tax_pan_ssn_masked) AS ssnMasked,
               p.payout_mode AS payoutMode, COALESCE(p.trace_number, p.utr_number) AS traceNumber
        FROM payslips p
        INNER JOIN employees e ON e.id = p.employee_id
        INNER JOIN departments d ON d.id = e.department_id
        LEFT JOIN salary_structures s ON s.employee_id = p.employee_id
        WHERE p.id = %s
        """,
        (payslip_id,),
    )
    if not row:
        raise HTTPException(status_code=404, detail="Pay stub not found.")
    if not is_hr_or_admin(user) and int(row["employeeId"]) != int(user["employeeId"] or -1):
        raise HTTPException(status_code=403, detail="You can only download your own pay stubs.")

    pdf_bytes = generate_payslip_pdf(row, get_company_settings())
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="PayStub_{row["employeeCode"]}_{row["year"]}_{int(row["month"]):02d}.pdf"',
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.post("/payroll/payslips/email-batch")
def email_payslips_batch(
    payload: EmailPayslipsPayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    rows = fetch_all(
        """
        SELECT p.id, p.net_payable, e.email, CONCAT(e.first_name, ' ', e.last_name) AS name
        FROM payslips p
        INNER JOIN employees e ON e.id = p.employee_id
        WHERE p.month = %s AND p.year = %s AND e.deleted_at IS NULL
        """,
        (payload.month, payload.year),
    )
    for r in rows:
        enqueue_job(
            "SEND_EMAIL",
            {
                "to_email": r["email"],
                "subject": f"Northstar HR Pay Stub Ready — {payload.year}-{payload.month:02d}",
                "html_body": (
                    f"<p>Hi {r['name']}, your official US pay stub for <b>{payload.year}-{payload.month:02d}</b> "
                    f"(Net Pay: <b>${float(r['net_payable']):,.2f}</b>) is ready in the Northstar HR portal.</p>"
                ),
            },
        )
    outcome = process_pending_jobs(limit=50)
    write_audit_log(
        request=request,
        user=user,
        module="PAYROLL",
        action_type="EMAIL_PAYSLIPS",
        target_entity=f"{payload.year}-{payload.month:02d}",
        change_summary=f"Queued {len(rows)} pay stub email notification(s) (processed={outcome['processed']}).",
    )
    return {"queued": len(rows), **outcome}


# =============================================================================
# DIRECT DEPOSIT DISBURSEMENTS, WEBHOOKS & NACHA / ACH EXPORTS
# =============================================================================
@router.post("/payroll/disburse")
async def disburse_payroll(
    payload: DisburseGatewayPayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    try:
        result = await disburse_payslips_via_gateway(
            month=payload.month,
            year=payload.year,
            payout_mode=payload.payoutMode,
            payslip_ids=payload.payslipIds,
        )
    except ValueError as exc:
        code = str(exc)
        if code == "INVALID_PAYOUT_MODE":
            raise HTTPException(status_code=400, detail="Payout mode must be ACH, SAME_DAY_ACH, or WIRE.") from exc
        if code == "NO_PAYSLIPS_FOR_PERIOD":
            raise HTTPException(status_code=404, detail="No pay stubs found for this period.") from exc
        raise HTTPException(status_code=400, detail=code) from exc

    write_audit_log(
        request=request,
        user=user,
        module="PAYROLL",
        action_type="DISBURSE_ACH_BATCH",
        target_entity=f"{payload.year}-{payload.month:02d}",
        change_summary=(
            f"Disbursed payroll via {result['provider']} ({result['payoutMode']}): "
            f"processed={result['summary']['processed']}, skipped={result['summary']['skipped']}, failed={result['summary']['failed']}."
        ),
    )
    return result


@router.post("/payroll/webhook")
async def payout_webhook(request: Request) -> dict[str, Any]:
    raw_bytes = await request.body()
    raw_body = raw_bytes.decode("utf-8", errors="replace")
    sig = (
        request.headers.get("x-northstar-signature")
        or request.headers.get("stripe-signature")
        or request.headers.get("x-signature")
    )
    provider_hint = request.headers.get("x-payout-provider", "SANDBOX")
    ok, msg = verify_payout_webhook_request(raw_body=raw_body, provider_hint=provider_hint, signature_header=sig)
    if not ok:
        raise HTTPException(status_code=401, detail=msg)

    try:
        body = await request.json()
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Invalid JSON webhook body.") from exc

    payout_id = str(body.get("gatewayPayoutId") or body.get("payout_id") or "").strip()
    event_status = str(body.get("status") or body.get("event") or "").strip()
    trace = body.get("traceNumber") or body.get("trace_number") or body.get("utr")
    if not payout_id or not event_status:
        raise HTTPException(status_code=400, detail="gatewayPayoutId and status are required.")

    return apply_payout_webhook_update(
        gateway_payout_id=payout_id,
        event_status=event_status,
        trace_number=str(trace) if trace else None,
    )


@router.get("/payroll/export-ach-csv")
@router.get("/payroll/export-neft-csv")
def export_ach_csv(
    month: int = Query(..., ge=1, le=12),
    year: int = Query(..., ge=2020, le=2040),
    _user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
):
    try:
        out = export_corporate_ach_csv_for_period(month, year)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail="No pay stubs found for this period.") from exc
    return PlainTextResponse(
        content=out["csv"],
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{out["fileName"]}"', "Cache-Control": "no-store"},
    )


@router.get("/payroll/export-nacha")
def export_nacha_file(
    month: int = Query(..., ge=1, le=12),
    year: int = Query(..., ge=2020, le=2040),
    _user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
):
    company = get_company_settings()
    try:
        out = export_nacha_ach_file_for_period(
            month, year, company_name=company["companyName"], ein=company["ein"]
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail="No pay stubs found for this period.") from exc
    return PlainTextResponse(
        content=out["content"],
        media_type="text/plain; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{out["fileName"]}"', "Cache-Control": "no-store"},
    )


# =============================================================================
# US STATUTORY FILINGS (IRS FORM 941 CSV, FORM W-2 CSV, FORM W-4 & W-2 PDF)
# =============================================================================
@router.get("/payroll/statutory/form941")
def export_form_941_csv(
    month: int = Query(..., ge=1, le=12),
    year: int = Query(..., ge=2020, le=2040),
    _user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
):
    rows = fetch_all(
        """
        SELECT e.employee_code AS employeeCode, CONCAT(e.first_name, ' ', e.last_name) AS employeeName,
               COALESCE(p.work_state, 'TX') AS workState,
               p.gross_earnings AS grossEarnings, p.federal_tax_deduction AS federalTax,
               p.social_security_deduction AS socialSecurity, p.medicare_deduction AS medicare
        FROM payslips p
        INNER JOIN employees e ON e.id = p.employee_id
        WHERE p.month = %s AND p.year = %s
        ORDER BY e.employee_code ASC
        """,
        (month, year),
    )
    if not rows:
        raise HTTPException(status_code=404, detail="No pay stubs found for this period.")
    company = get_company_settings()
    quarter = f"Q{((month - 1) // 3) + 1} {year} ({year}-{month:02d})"
    csv_text = build_form_941_csv(rows, quarter, company["legalEntityName"], company["ein"])
    return PlainTextResponse(
        content=csv_text,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="IRS_Form_941_{year}_{month:02d}.csv"',
            "Cache-Control": "no-store",
        },
    )


@router.get("/payroll/statutory/w2-csv")
def export_w2_annual_csv(
    year: int = Query(..., ge=2020, le=2040),
    _user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
):
    rows = fetch_all(
        """
        SELECT e.employee_code AS employeeCode, CONCAT(e.first_name, ' ', e.last_name) AS employeeName,
               MAX(COALESCE(p.ssn_masked, s.tax_pan_ssn_masked)) AS ssnMasked,
               MAX(COALESCE(p.work_state, s.work_state, 'TX')) AS workState,
               SUM(p.gross_earnings) AS ytdGross,
               SUM(p.federal_tax_deduction) AS ytdFederalTax,
               SUM(p.state_tax_deduction) AS ytdStateTax,
               SUM(p.social_security_deduction) AS ytdSocialSecurity,
               SUM(p.medicare_deduction) AS ytdMedicare,
               SUM(p.retirement_401k_deduction) AS ytd401k
        FROM payslips p
        INNER JOIN employees e ON e.id = p.employee_id
        LEFT JOIN salary_structures s ON s.employee_id = p.employee_id
        WHERE p.year = %s
        GROUP BY e.id, e.employee_code, e.first_name, e.last_name
        ORDER BY e.employee_code ASC
        """,
        (year,),
    )
    if not rows:
        raise HTTPException(status_code=404, detail=f"No pay stubs found for tax year {year}.")
    company = get_company_settings()
    csv_text = build_w2_csv(rows, year, company["legalEntityName"], company["ein"])
    return PlainTextResponse(
        content=csv_text,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="IRS_Form_W2_{year}.csv"',
            "Cache-Control": "no-store",
        },
    )


@router.get("/payroll/tax-declarations")
def list_w4_elections(
    taxYear: str = Query(default=""),
    user: dict[str, Any] = Depends(
        require_roles("SUPER_ADMIN", "HR_MANAGER", "REPORTING_MANAGER", "EMPLOYEE")
    ),
) -> list[dict[str, Any]]:
    yr = taxYear.strip() or _current_tax_year()
    where = "WHERE t.fiscal_year = %s AND e.deleted_at IS NULL"
    params: list[Any] = [yr]
    if not is_hr_or_admin(user):
        where += " AND t.employee_id = %s"
        params.append(user["employeeId"] or -1)

    rows = fetch_all(
        f"""
        SELECT t.id, t.employee_id AS employeeId, e.employee_code AS employeeCode,
               CONCAT(e.first_name, ' ', e.last_name) AS employeeName,
               t.fiscal_year AS taxYear, t.filing_status AS filingStatus,
               t.work_state AS workState, t.step2_multiple_jobs AS step2MultipleJobs,
               t.step3_dependents_credit AS step3DependentsCredit,
               t.step4a_other_income AS step4aOtherIncome,
               t.step4b_deductions AS step4bDeductions,
               t.step4c_extra_withholding AS step4cExtraWithholding,
               t.retirement_401k_pct AS retirement401kPct,
               t.health_insurance_monthly AS healthInsuranceMonthly,
               t.verification_status AS verificationStatus,
               COALESCE(s.base_salary, 0) * 12 AS annualBase
        FROM tax_declarations t
        INNER JOIN employees e ON e.id = t.employee_id
        LEFT JOIN salary_structures s ON s.employee_id = t.employee_id
        {where}
        ORDER BY e.employee_code ASC
        """,
        params,
    )
    policy = get_policy_configuration()
    for r in rows:
        r["step2MultipleJobs"] = bool(r.get("step2MultipleJobs", False))
        est = _compute_us_tax_summary(
            annual_gross=float(r.get("annualBase") or 0),
            filing_status=str(r.get("filingStatus") or "SINGLE"),
            work_state=str(r.get("workState") or "TX"),
            step2_multiple_jobs=r["step2MultipleJobs"],
            step3_dependents_credit=float(r.get("step3DependentsCredit") or 0),
            step4a_other_income=float(r.get("step4aOtherIncome") or 0),
            step4b_deductions=float(r.get("step4bDeductions") or 0),
            step4c_extra_withholding=float(r.get("step4cExtraWithholding") or 0),
            retirement_401k_pct=float(r.get("retirement401kPct") or 5.0),
            health_insurance_monthly=float(r.get("healthInsuranceMonthly") or 250.0),
            policy=policy,
        )
        r["estimatedAnnualFederalTax"] = est["annualFederalTax"]
        r["estimatedAnnualStateTax"] = est["annualStateTax"]
        r["estimatedMonthlyTotalTax"] = est["monthlyTotalTax"]
    return rows


@router.post("/payroll/tax-declarations", status_code=201)
def upsert_w4_election(
    payload: W4ElectionPayload,
    request: Request,
    user: dict[str, Any] = Depends(
        require_roles("SUPER_ADMIN", "HR_MANAGER", "REPORTING_MANAGER", "EMPLOYEE")
    ),
) -> dict[str, Any]:
    target_emp_id = payload.employeeId if (is_hr_or_admin(user) and payload.employeeId) else user["employeeId"]
    if not target_emp_id:
        raise HTTPException(status_code=400, detail="Employee ID is required.")
    status = payload.filingStatus.strip().upper()
    if status not in ("SINGLE", "MARRIED_FILING_JOINTLY", "HEAD_OF_HOUSEHOLD"):
        raise HTTPException(status_code=400, detail="Invalid W-4 filingStatus.")
    work_state = payload.workState.strip().upper()
    if not is_valid_us_state(work_state):
        raise HTTPException(status_code=400, detail="Invalid US state code.")

    ver = (
        payload.verificationStatus.strip().upper()
        if (is_hr_or_admin(user) and payload.verificationStatus in ("PENDING", "VERIFIED", "REJECTED"))
        else "VERIFIED" if is_hr_or_admin(user) else "PENDING"
    )

    with get_db_cursor(dictionary=False) as (_, cursor):
        cursor.execute(
            """
            INSERT INTO tax_declarations (
              employee_id, fiscal_year, tax_regime,
              filing_status, work_state, step2_multiple_jobs,
              step3_dependents_credit, step4a_other_income, step4b_deductions,
              step4c_extra_withholding, retirement_401k_pct, health_insurance_monthly,
              verification_status
            ) VALUES (%s,%s,'NEW',%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
            ON DUPLICATE KEY UPDATE
              filing_status = VALUES(filing_status),
              work_state = VALUES(work_state),
              step2_multiple_jobs = VALUES(step2_multiple_jobs),
              step3_dependents_credit = VALUES(step3_dependents_credit),
              step4a_other_income = VALUES(step4a_other_income),
              step4b_deductions = VALUES(step4b_deductions),
              step4c_extra_withholding = VALUES(step4c_extra_withholding),
              retirement_401k_pct = VALUES(retirement_401k_pct),
              health_insurance_monthly = VALUES(health_insurance_monthly),
              verification_status = VALUES(verification_status),
              updated_at = CURRENT_TIMESTAMP
            """,
            (
                int(target_emp_id),
                payload.taxYear.strip(),
                status,
                work_state,
                1 if payload.step2MultipleJobs else 0,
                payload.step3DependentsCredit,
                payload.step4aOtherIncome,
                payload.step4bDeductions,
                payload.step4cExtraWithholding,
                payload.retirement401kPct,
                payload.healthInsuranceMonthly,
                ver,
            ),
        )

    sal = fetch_one("SELECT base_salary FROM salary_structures WHERE employee_id = %s", (int(target_emp_id),))
    annual_gross = float(sal["base_salary"]) * 12.0 if sal else 120_000.0
    est = _compute_us_tax_summary(
        annual_gross=annual_gross,
        filing_status=status,
        work_state=work_state,
        step2_multiple_jobs=payload.step2MultipleJobs,
        step3_dependents_credit=payload.step3DependentsCredit,
        step4a_other_income=payload.step4aOtherIncome,
        step4b_deductions=payload.step4bDeductions,
        step4c_extra_withholding=payload.step4cExtraWithholding,
        retirement_401k_pct=payload.retirement401kPct,
        health_insurance_monthly=payload.healthInsuranceMonthly,
    )

    write_audit_log(
        request=request,
        user=user,
        module="PAYROLL",
        action_type="SAVE_W4_ELECTION",
        target_entity=f"employee#{target_emp_id} ({payload.taxYear})",
        change_summary=f"Saved Form W-4 ({status}, {work_state}, 401(k) {payload.retirement401kPct}%).",
    )
    return {"employeeId": int(target_emp_id), "taxYear": payload.taxYear, "verificationStatus": ver, **est}


@router.get("/payroll/tax-declarations/w2-pdf")
@router.get("/payroll/tax-declarations/form16-pdf")
def download_w2_summary_pdf(
    employeeId: int | None = Query(default=None),
    taxYear: str = Query(default=""),
    user: dict[str, Any] = Depends(
        require_roles("SUPER_ADMIN", "HR_MANAGER", "REPORTING_MANAGER", "EMPLOYEE")
    ),
):
    target_emp_id = employeeId if (is_hr_or_admin(user) and employeeId) else user["employeeId"]
    if not target_emp_id:
        raise HTTPException(status_code=400, detail="Employee ID is required.")
    yr = taxYear.strip() or _current_tax_year()
    yr_int = int(yr[:4]) if yr[:4].isdigit() else datetime.date.today().year

    emp = fetch_one(
        "SELECT id, employee_code AS employeeCode, first_name AS firstName, last_name AS lastName FROM employees WHERE id = %s",
        (int(target_emp_id),),
    )
    if not emp:
        raise HTTPException(status_code=404, detail="Employee not found.")

    sal = fetch_one(
        "SELECT tax_pan_ssn_masked AS ssnMasked, work_state AS workState FROM salary_structures WHERE employee_id = %s",
        (int(target_emp_id),),
    )
    w4 = fetch_one(
        "SELECT filing_status AS filingStatus, work_state AS workState FROM tax_declarations WHERE employee_id = %s AND fiscal_year = %s",
        (int(target_emp_id), yr),
    )
    ytd = fetch_one(
        """
        SELECT COALESCE(SUM(gross_earnings), 0) AS ytdGross,
               COALESCE(SUM(federal_tax_deduction), 0) AS ytdFederalTax,
               COALESCE(SUM(state_tax_deduction), 0) AS ytdStateTax,
               COALESCE(SUM(social_security_deduction), 0) AS ytdSocialSecurity,
               COALESCE(SUM(medicare_deduction), 0) AS ytdMedicare,
               COALESCE(SUM(retirement_401k_deduction), 0) AS ytd401k,
               COALESCE(SUM(net_payable), 0) AS ytdNet
        FROM payslips
        WHERE employee_id = %s AND year = %s
        """,
        (int(target_emp_id), yr_int),
    )
    ytd_gross = float((ytd or {}).get("ytdGross", 0))
    ytd_401k = float((ytd or {}).get("ytd401k", 0))
    summary = {
        "ssnMasked": (sal or {}).get("ssnMasked") or "•••-••-0000",
        "workState": (w4 or {}).get("workState") or (sal or {}).get("workState") or "TX",
        "filingStatus": (w4 or {}).get("filingStatus") or "SINGLE",
        "ytdGross": ytd_gross,
        "box1Wages": max(0.0, round(ytd_gross - ytd_401k, 2)),
        "box3SsWages": min(ytd_gross, 176_100.0),
        "ytdFederalTax": float((ytd or {}).get("ytdFederalTax", 0)),
        "ytdStateTax": float((ytd or {}).get("ytdStateTax", 0)),
        "ytdSocialSecurity": float((ytd or {}).get("ytdSocialSecurity", 0)),
        "ytdMedicare": float((ytd or {}).get("ytdMedicare", 0)),
        "ytd401k": ytd_401k,
        "ytdNet": float((ytd or {}).get("ytdNet", 0)),
    }
    pdf_bytes = generate_w2_summary_pdf(emp, summary, yr, get_company_settings())
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="IRS_Form_W2_{emp["employeeCode"]}_{yr}.pdf"',
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.patch("/payroll/payslips/{payslip_id}/status")
def update_payslip_status(
    payslip_id: int,
    payload: PayslipStatusPayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    if payload.paymentStatus not in ("DRAFT", "PROCESSED", "PAID"):
        raise HTTPException(status_code=400, detail="Invalid paymentStatus")
    paid_at = now_utc_mysql() if payload.paymentStatus == "PAID" else None
    with get_db_cursor(dictionary=True) as (_, cursor):
        cursor.execute(
            "UPDATE payslips SET payment_status = %s, paid_at = COALESCE(%s, paid_at), updated_at = CURRENT_TIMESTAMP WHERE id = %s",
            (payload.paymentStatus, paid_at, payslip_id),
        )
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="Pay stub not found.")
        cursor.execute("SELECT id, payment_status AS paymentStatus, paid_at AS paidAt FROM payslips WHERE id = %s", (payslip_id,))
        updated = serialize_row(cursor.fetchone())
    write_audit_log(
        request=request,
        user=user,
        module="PAYROLL",
        action_type="UPDATE_PAYSLIP_STATUS",
        target_entity=f"payslip#{payslip_id}",
        change_summary=f"Updated pay stub #{payslip_id} payment status to {payload.paymentStatus}.",
    )
    return updated


# =============================================================================
# EXPENSE REIMBURSEMENTS
# =============================================================================
@router.get("/reimbursements")
def list_reimbursements(
    user: dict[str, Any] = Depends(
        require_roles("SUPER_ADMIN", "HR_MANAGER", "REPORTING_MANAGER", "EMPLOYEE")
    )
) -> list[dict[str, Any]]:
    where = "WHERE e.deleted_at IS NULL AND r.employee_id = %s" if not is_hr_or_admin(user) else "WHERE e.deleted_at IS NULL"
    params = (user["employeeId"] or -1,) if not is_hr_or_admin(user) else ()
    return fetch_all(
        f"""
        SELECT r.id, r.employee_id AS employeeId, e.employee_code AS employeeCode,
               CONCAT(e.first_name, ' ', e.last_name) AS employeeName,
               d.name AS departmentName, r.category, r.amount, r.claim_date AS claimDate,
               r.description, r.status, r.payslip_id AS payslipId, r.created_at AS createdAt
        FROM reimbursement_claims r
        INNER JOIN employees e ON e.id = r.employee_id
        INNER JOIN departments d ON d.id = e.department_id
        {where}
        ORDER BY r.created_at DESC, r.id DESC
        """,
        params,
    )


@router.post("/reimbursements", status_code=201)
def create_reimbursement(
    payload: ReimbursementCreatePayload,
    request: Request,
    user: dict[str, Any] = Depends(
        require_roles("SUPER_ADMIN", "HR_MANAGER", "REPORTING_MANAGER", "EMPLOYEE")
    ),
) -> dict[str, Any]:
    if payload.category not in ("TRAVEL", "EQUIPMENT", "MEALS", "LEARNING", "INTERNET", "OTHER"):
        raise HTTPException(status_code=400, detail="Invalid reimbursement category.")
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", payload.claimDate):
        raise HTTPException(status_code=400, detail="claimDate must be YYYY-MM-DD.")
    target_emp_id = payload.employeeId if is_hr_or_admin(user) else int(user["employeeId"] or -1)
    with get_db_cursor(dictionary=True) as (_, cursor):
        cursor.execute(
            """
            INSERT INTO reimbursement_claims (employee_id, category, amount, claim_date, description, status)
            VALUES (%s, %s, %s, %s, %s, 'PENDING')
            """,
            (target_emp_id, payload.category, payload.amount, payload.claimDate, payload.description.strip()),
        )
        rid = int(cursor.lastrowid)
        cursor.execute("SELECT id, employee_id AS employeeId, category, amount, claim_date AS claimDate, description, status FROM reimbursement_claims WHERE id = %s", (rid,))
        created = serialize_row(cursor.fetchone())
    write_audit_log(
        request=request,
        user=user,
        module="PAYROLL",
        action_type="SUBMIT_REIMBURSEMENT",
        target_entity=f"reimbursement#{rid}",
        change_summary=f"Submitted {payload.category} expense claim of ${payload.amount:,.2f}.",
    )
    return created


@router.patch("/reimbursements/{claim_id}")
def decide_reimbursement(
    claim_id: int,
    payload: ReimbursementDecisionPayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    if payload.status not in ("APPROVED", "PAID", "REJECTED"):
        raise HTTPException(status_code=400, detail="Invalid reimbursement decision.")
    with get_db_cursor(dictionary=True) as (_, cursor):
        cursor.execute(
            "UPDATE reimbursement_claims SET status = %s, updated_at = CURRENT_TIMESTAMP WHERE id = %s",
            (payload.status, claim_id),
        )
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="Reimbursement claim not found.")
        cursor.execute("SELECT id, status FROM reimbursement_claims WHERE id = %s", (claim_id,))
        updated = serialize_row(cursor.fetchone())
    write_audit_log(
        request=request,
        user=user,
        module="PAYROLL",
        action_type="DECIDE_REIMBURSEMENT",
        target_entity=f"reimbursement#{claim_id}",
        change_summary=f"Updated expense claim #{claim_id} status to {payload.status}.",
    )
    return updated
