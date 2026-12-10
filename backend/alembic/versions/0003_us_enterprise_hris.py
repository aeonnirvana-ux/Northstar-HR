"""US Enterprise HRIS & Payroll localization migration (Northstar HR).

Upgrades schema from Indian statutory HRIS to US Federal/State HRIS & Payroll:
- company_settings: EIN, State Tax Withholding ID, SUTA Account Number
- policy_configurations: US PTO/Sick/Floating quotas, 401(k), FICA (Social Security & Medicare), FUTA/SUTA, pay frequency
- salary_structures: US pay_type (Exempt/Non-Exempt), pay_frequency, ABA routing, account_type, encrypted SSN, work_state, I-9, 401(k)/health insurance
- payslips: Federal/State/Social Security/Medicare/401(k)/Health deductions, overtime, ACH/Same-Day ACH/Wire modes, ACH trace_number
- tax_declarations: Form W-4 withholding elections (filing status, work state, Step 2/3/4, 401(k) %, health insurance)
- leave_balances & leave_requests: PTO, Sick, Parental/FMLA, Bereavement, Jury Duty
- employee_documents: US onboarding compliance types (FORM_I9, FORM_W4, DIRECT_DEPOSIT_AUTH, NDA_IP_AGREEMENT, etc.)
- offboarding_records: COBRA notice, final paycheck issued, PTO payout

Revision ID: 0003_us_enterprise_hris
Revises: 0002_enterprise_production
Create Date: 2026-12-10 14:30:00
"""
from __future__ import annotations

from alembic import op
from sqlalchemy import text

revision = "0003_us_enterprise_hris"
down_revision = "0002_enterprise_production"
branch_labels = None
depends_on = None


def _has_column(conn, table_name: str, column_name: str) -> bool:
    row = conn.execute(
        text(
            """
            SELECT COUNT(*) FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :t AND COLUMN_NAME = :c
            """
        ),
        {"t": table_name, "c": column_name},
    ).scalar()
    return bool(row)


def upgrade() -> None:
    conn = op.get_bind()

    # 1. Company Settings: US EIN, State Tax Withholding ID, SUTA Account Number
    for col, ddl in (
        ("ein", "VARCHAR(32) NOT NULL DEFAULT ''"),
        ("state_tax_id", "VARCHAR(64) NOT NULL DEFAULT ''"),
        ("suta_account_number", "VARCHAR(64) NOT NULL DEFAULT ''"),
    ):
        if not _has_column(conn, "company_settings", col):
            conn.execute(text(f"ALTER TABLE company_settings ADD COLUMN {col} {ddl}"))

    # 2. Policy Configurations: US PTO/Sick/Floating + 401(k) + FICA + FUTA/SUTA + Pay Frequency
    for col, ddl in (
        ("pto_quota", "SMALLINT UNSIGNED NOT NULL DEFAULT 15"),
        ("floating_holiday_quota", "SMALLINT UNSIGNED NOT NULL DEFAULT 3"),
        ("retirement_401k_default_pct", "DECIMAL(5, 2) NOT NULL DEFAULT 5.00"),
        ("retirement_401k_employer_match_pct", "DECIMAL(5, 2) NOT NULL DEFAULT 4.00"),
        ("social_security_pct", "DECIMAL(5, 2) NOT NULL DEFAULT 6.20"),
        ("social_security_wage_base", "DECIMAL(12, 2) NOT NULL DEFAULT 176100.00"),
        ("medicare_pct", "DECIMAL(5, 2) NOT NULL DEFAULT 1.45"),
        ("additional_medicare_pct", "DECIMAL(5, 2) NOT NULL DEFAULT 0.90"),
        ("additional_medicare_threshold", "DECIMAL(12, 2) NOT NULL DEFAULT 200000.00"),
        ("futa_pct", "DECIMAL(5, 2) NOT NULL DEFAULT 0.60"),
        ("suta_pct", "DECIMAL(5, 2) NOT NULL DEFAULT 2.70"),
        ("default_state_tax_pct", "DECIMAL(5, 2) NOT NULL DEFAULT 4.50"),
        ("default_pay_frequency", "ENUM('WEEKLY', 'BIWEEKLY', 'SEMIMONTHLY', 'MONTHLY') NOT NULL DEFAULT 'BIWEEKLY'"),
    ):
        if not _has_column(conn, "policy_configurations", col):
            conn.execute(text(f"ALTER TABLE policy_configurations ADD COLUMN {col} {ddl}"))

    # 3. Leave Balances & Leave Requests: US Leave Categories
    for col, ddl in (
        ("pto_leave", "DECIMAL(5, 2) NOT NULL DEFAULT 15.00"),
        ("floating_leave", "DECIMAL(5, 2) NOT NULL DEFAULT 3.00"),
    ):
        if not _has_column(conn, "leave_balances", col):
            conn.execute(text(f"ALTER TABLE leave_balances ADD COLUMN {col} {ddl}"))

    conn.execute(
        text(
            """
            ALTER TABLE leave_requests
            MODIFY COLUMN leave_type ENUM(
                'PTO', 'SICK', 'FLOATING', 'PARENTAL_FMLA', 'BEREAVEMENT', 'JURY_DUTY',
                'CASUAL', 'EARNED'
            ) NOT NULL
            """
        )
    )

    # 4. Employee Documents: US Onboarding & Compliance Document Types
    conn.execute(
        text(
            """
            ALTER TABLE employee_documents
            MODIFY COLUMN doc_type ENUM(
                'FORM_I9', 'FORM_W4', 'GOVERNMENT_ID', 'DIRECT_DEPOSIT_AUTH',
                'OFFER_LETTER', 'NDA_IP_AGREEMENT', 'EDUCATIONAL_CERTIFICATE',
                'BIRTH_CERTIFICATE', 'TAX_ID', 'EXPERIENCE_LETTER'
            ) NOT NULL
            """
        )
    )

    # 5. Salary Structures: US Compensation, Banking (ABA), SSN, Work State, I-9
    for col, ddl in (
        ("pay_type", "ENUM('SALARIED_EXEMPT', 'HOURLY_NON_EXEMPT') NOT NULL DEFAULT 'SALARIED_EXEMPT'"),
        ("pay_frequency", "ENUM('WEEKLY', 'BIWEEKLY', 'SEMIMONTHLY', 'MONTHLY') NOT NULL DEFAULT 'MONTHLY'"),
        ("health_insurance_deduction", "DECIMAL(12, 2) NOT NULL DEFAULT 250.00"),
        ("aba_routing_number", "VARCHAR(16) NULL"),
        ("account_type", "ENUM('CHECKING', 'SAVINGS') NOT NULL DEFAULT 'CHECKING'"),
        ("work_state", "CHAR(2) NOT NULL DEFAULT 'TX'"),
        ("i9_verified", "TINYINT(1) NOT NULL DEFAULT 1"),
    ):
        if not _has_column(conn, "salary_structures", col):
            conn.execute(text(f"ALTER TABLE salary_structures ADD COLUMN {col} {ddl}"))

    conn.execute(
        text(
            """
            ALTER TABLE salary_structures
            MODIFY COLUMN bank_verification_status ENUM(
                'UNVERIFIED', 'MICRO_DEPOSIT_VERIFIED', 'PLAID_VERIFIED', 'PENNY_DROP_VERIFIED', 'FAILED'
            ) NOT NULL DEFAULT 'UNVERIFIED'
            """
        )
    )

    # 6. Payslips: US Tax Breakdown, Overtime, ACH Modes & Trace Number
    for col, ddl in (
        ("federal_tax_deduction", "DECIMAL(12, 2) NOT NULL DEFAULT 0.00"),
        ("state_tax_deduction", "DECIMAL(12, 2) NOT NULL DEFAULT 0.00"),
        ("social_security_deduction", "DECIMAL(12, 2) NOT NULL DEFAULT 0.00"),
        ("medicare_deduction", "DECIMAL(12, 2) NOT NULL DEFAULT 0.00"),
        ("retirement_401k_deduction", "DECIMAL(12, 2) NOT NULL DEFAULT 0.00"),
        ("health_insurance_deduction", "DECIMAL(12, 2) NOT NULL DEFAULT 0.00"),
        ("overtime_hours", "DECIMAL(6, 2) NOT NULL DEFAULT 0.00"),
        ("overtime_pay", "DECIMAL(12, 2) NOT NULL DEFAULT 0.00"),
        ("work_state", "CHAR(2) NULL"),
        ("aba_routing_number", "VARCHAR(16) NULL"),
        ("ssn_masked", "VARCHAR(32) NULL"),
        ("trace_number", "VARCHAR(64) NULL"),
    ):
        if not _has_column(conn, "payslips", col):
            conn.execute(text(f"ALTER TABLE payslips ADD COLUMN {col} {ddl}"))

    conn.execute(
        text(
            """
            ALTER TABLE payslips
            MODIFY COLUMN payout_mode ENUM('ACH', 'SAME_DAY_ACH', 'WIRE', 'IMPS', 'NEFT', 'RTGS') NOT NULL DEFAULT 'ACH'
            """
        )
    )

    # 7. Tax Declarations -> US Form W-4 Withholding Elections
    for col, ddl in (
        ("filing_status", "ENUM('SINGLE', 'MARRIED_FILING_JOINTLY', 'HEAD_OF_HOUSEHOLD') NOT NULL DEFAULT 'SINGLE'"),
        ("work_state", "CHAR(2) NOT NULL DEFAULT 'TX'"),
        ("step2_multiple_jobs", "TINYINT(1) NOT NULL DEFAULT 0"),
        ("step3_dependents_credit", "DECIMAL(12, 2) NOT NULL DEFAULT 0.00"),
        ("step4a_other_income", "DECIMAL(12, 2) NOT NULL DEFAULT 0.00"),
        ("step4b_deductions", "DECIMAL(12, 2) NOT NULL DEFAULT 0.00"),
        ("step4c_extra_withholding", "DECIMAL(12, 2) NOT NULL DEFAULT 0.00"),
        ("retirement_401k_pct", "DECIMAL(5, 2) NOT NULL DEFAULT 5.00"),
        ("health_insurance_monthly", "DECIMAL(10, 2) NOT NULL DEFAULT 250.00"),
    ):
        if not _has_column(conn, "tax_declarations", col):
            conn.execute(text(f"ALTER TABLE tax_declarations ADD COLUMN {col} {ddl}"))

    # 8. Offboarding Records: US COBRA, Final Paycheck & PTO Payout
    for col, ddl in (
        ("cobra_notice_sent", "TINYINT(1) NOT NULL DEFAULT 0"),
        ("final_paycheck_issued", "TINYINT(1) NOT NULL DEFAULT 0"),
        ("pto_payout_amount", "DECIMAL(12, 2) NOT NULL DEFAULT 0.00"),
    ):
        if not _has_column(conn, "offboarding_records", col):
            conn.execute(text(f"ALTER TABLE offboarding_records ADD COLUMN {col} {ddl}"))

    # 9. Offer Letters: At-Will Classification & Work State
    for col, ddl in (
        ("work_state", "CHAR(2) NOT NULL DEFAULT 'TX'"),
        ("employment_classification", "ENUM('AT_WILL_EXEMPT', 'AT_WILL_NON_EXEMPT') NOT NULL DEFAULT 'AT_WILL_EXEMPT'"),
    ):
        if not _has_column(conn, "offer_letters", col):
            conn.execute(text(f"ALTER TABLE offer_letters ADD COLUMN {col} {ddl}"))


def downgrade() -> None:
    pass
