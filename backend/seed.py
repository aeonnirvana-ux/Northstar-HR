"""
Idempotent MySQL 8.4 database seeder for Northstar HR (US Enterprise HRIS & Payroll).
Seeds 6 departments, 10 US employees across TX/CA/NY/WA/IL/MA, US onboarding docs (I-9, W-4),
attendance logs, US PTO/Sick/Floating leave balances, AES-256-GCM encrypted US bank (ABA) & SSN
compensation structures, Form W-4 elections, US pay stubs with Federal/State/FICA/401(k)/ACH traces,
reimbursements, assets, licenses, performance reviews & KPIs, offboarding, at-will offer letters,
leadership, DOB (MMDDYYYY) vault folders, RBAC demo users, US company settings & policies, and audit logs.
"""
from __future__ import annotations

import json
import os

from dotenv import load_dotenv
import mysql.connector

from backend.hris_logic import (
    calculate_us_fica,
    encrypt_sensitive_field,
    estimate_annual_us_federal_tax,
    estimate_annual_us_state_tax,
    format_dob_to_vault_password,
    generate_deterministic_ach_trace,
    hash_vault_password,
    mask_bank_account_number,
    mask_ssn,
)

load_dotenv()


def seed_demo_data(conn: mysql.connector.MySQLConnection) -> None:
    cur = conn.cursor(dictionary=True)

    # 1. Departments
    departments = [
        (1, "ENG", "Engineering", "CC-100"),
        (2, "PRD", "Product", "CC-200"),
        (3, "DES", "Design", "CC-300"),
        (4, "FIN", "Finance", "CC-400"),
        (5, "HR", "People Operations", "CC-500"),
        (6, "OPS", "Operations", "CC-600"),
    ]
    cur.executemany(
        "INSERT IGNORE INTO departments (id, code, name, cost_center) VALUES (%s, %s, %s, %s)",
        departments,
    )

    # 2. Employees (10 US profiles)
    employees = [
        (1, "EMP-101", "Elena", "Rostova", "elena.rostova@northstarhr.com", "+1-512-555-0101", "1986-04-14", "FEMALE", "VP of Engineering", 1, "L6", None, "2024-07-15", "ACTIVE", "ADMIN"),
        (2, "EMP-102", "Marcus", "Vance", "marcus.vance@northstarhr.com", "+1-512-555-0102", "1988-09-22", "MALE", "Director of People Ops", 5, "L6", None, "2024-08-01", "ACTIVE", "HR_MANAGER"),
        (3, "EMP-103", "Priya", "Nair", "priya.nair@northstarhr.com", "+1-415-555-0103", "1991-02-11", "FEMALE", "Staff Backend Architect", 1, "L5", 1, "2024-10-05", "ACTIVE", "TEAM_LEAD"),
        (4, "EMP-104", "Daniel", "Okafor", "daniel.okafor@northstarhr.com", "+1-212-555-0104", "1993-07-30", "MALE", "Principal Product Manager", 2, "L5", 1, "2025-01-12", "ACTIVE", "TEAM_LEAD"),
        (5, "EMP-105", "Hannah", "Lindqvist", "hannah.lindqvist@northstarhr.com", "+1-206-555-0105", "1994-11-18", "FEMALE", "Lead Product Designer", 3, "L4", 4, "2025-03-02", "ACTIVE", "EMPLOYEE"),
        (6, "EMP-106", "Kenji", "Takahashi", "kenji.takahashi@northstarhr.com", "+1-415-555-0106", "1992-05-09", "MALE", "Senior Frontend Engineer", 1, "L4", 3, "2025-05-18", "ON_NOTICE", "EMPLOYEE"),
        (7, "EMP-107", "Sofia", "Alvarez", "sofia.alvarez@northstarhr.com", "+1-312-555-0107", "1990-01-25", "FEMALE", "Corporate Controller", 4, "L5", 2, "2025-02-10", "ACTIVE", "HR_MANAGER"),
        (8, "EMP-108", "Noah", "Patel", "noah.patel@northstarhr.com", "+1-617-555-0108", "1995-08-04", "MALE", "Site Reliability Engineer", 1, "L3", 3, "2025-06-15", "ACTIVE", "EMPLOYEE"),
        (9, "EMP-109", "Claire", "Bennett", "claire.bennett@northstarhr.com", "+1-512-555-0109", "1993-12-12", "FEMALE", "Operations Manager", 6, "L4", 2, "2025-04-01", "ACTIVE", "EMPLOYEE"),
        (10, "EMP-110", "Devon", "Carter", "devon.carter@northstarhr.com", "+1-404-555-0110", "1991-06-21", "MALE", "Account Executive", 6, "L3", 9, "2024-09-01", "EXITED", "EMPLOYEE"),
    ]
    cur.executemany(
        """
        INSERT IGNORE INTO employees (
          id, employee_code, first_name, last_name, email, phone, dob, gender,
          designation, department_id, company_level, reporting_manager_id,
          date_of_joining, employment_status, rbac_role
        ) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
        """,
        employees,
    )

    # 3. Company Settings (Northstar HR — US Delaware C-Corp HQ in Austin, TX)
    cur.execute(
        """
        INSERT INTO company_settings (
          id, company_name, legal_entity_name, registered_address,
          gstin, tan_number, pf_establishment_code,
          ein, state_tax_id, suta_account_number, brand_accent_color
        ) VALUES (
          1, 'Northstar HR', 'Northstar People Technologies, Inc.',
          '500 Congress Ave, Suite 1400, Austin, TX 78701',
          '84-3921048', 'TX-32084910248', 'SUTA-TX-0482910',
          '84-3921048', 'TX-32084910248', 'SUTA-TX-0482910', '#1d4ed8'
        )
        ON DUPLICATE KEY UPDATE
          company_name = VALUES(company_name),
          legal_entity_name = VALUES(legal_entity_name),
          registered_address = VALUES(registered_address),
          ein = VALUES(ein),
          state_tax_id = VALUES(state_tax_id),
          suta_account_number = VALUES(suta_account_number)
        """
    )

    # 4. US Policy Configurations & Federal Holidays
    us_holidays = [
        {"id": "hol-1", "date": "2026-01-01", "name": "New Year's Day", "type": "FEDERAL"},
        {"id": "hol-2", "date": "2026-01-19", "name": "Martin Luther King Jr. Day", "type": "FEDERAL"},
        {"id": "hol-3", "date": "2026-02-16", "name": "Presidents' Day", "type": "FEDERAL"},
        {"id": "hol-4", "date": "2026-05-25", "name": "Memorial Day", "type": "FEDERAL"},
        {"id": "hol-5", "date": "2026-06-19", "name": "Juneteenth National Independence Day", "type": "FEDERAL"},
        {"id": "hol-6", "date": "2026-07-03", "name": "Independence Day (Observed)", "type": "FEDERAL"},
        {"id": "hol-7", "date": "2026-09-07", "name": "Labor Day", "type": "FEDERAL"},
        {"id": "hol-8", "date": "2026-11-26", "name": "Thanksgiving Day", "type": "FEDERAL"},
        {"id": "hol-9", "date": "2026-11-27", "name": "Day After Thanksgiving", "type": "COMPANY"},
        {"id": "hol-10", "date": "2026-12-25", "name": "Christmas Day", "type": "FEDERAL"},
    ]
    cur.execute(
        """
        INSERT INTO policy_configurations (
          id, casual_leave_quota, sick_leave_quota, earned_leave_quota,
          pto_quota, floating_holiday_quota,
          retirement_401k_default_pct, retirement_401k_employer_match_pct,
          social_security_pct, social_security_wage_base,
          medicare_pct, additional_medicare_pct, additional_medicare_threshold,
          futa_pct, suta_pct, default_state_tax_pct, default_pay_frequency,
          holidays_json
        ) VALUES (
          1, 3, 7, 15,
          15, 3,
          5.00, 4.00,
          6.20, 176100.00,
          1.45, 0.90, 200000.00,
          0.60, 2.70, 4.50, 'BIWEEKLY',
          %s
        )
        ON DUPLICATE KEY UPDATE
          pto_quota = VALUES(pto_quota),
          sick_leave_quota = VALUES(sick_leave_quota),
          floating_holiday_quota = VALUES(floating_holiday_quota),
          holidays_json = VALUES(holidays_json)
        """,
        (json.dumps(us_holidays),),
    )

    # 5. Leave Balances (US PTO / Sick / Floating)
    for emp in employees:
        emp_id = emp[0]
        is_exited = emp[13] == "EXITED"
        pto = 0.0 if is_exited else 15.0
        sick = 0.0 if is_exited else 7.0
        flt = 0.0 if is_exited else 3.0
        cur.execute(
            """
            INSERT IGNORE INTO leave_balances (
              employee_id, pto_leave, sick_leave, floating_leave, casual_leave, earned_leave
            ) VALUES (%s, %s, %s, %s, %s, %s)
            """,
            (emp_id, pto, sick, flt, flt, pto),
        )

    # 6. Leave Requests
    cur.executemany(
        """
        INSERT IGNORE INTO leave_requests (
          id, employee_id, leave_type, start_date, end_date, days_count, reason, status, reviewed_by, manager_remarks
        ) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
        """,
        [
            (1, 5, "PTO", "2026-12-21", "2026-12-24", 4.0, "Holiday travel to Seattle", "PENDING", None, None),
            (2, 8, "SICK", "2026-12-08", "2026-12-09", 2.0, "Medical recovery", "APPROVED", 3, "Approved — feel better soon."),
            (3, 9, "FLOATING", "2026-12-18", "2026-12-18", 1.0, "Personal floating holiday", "PENDING", None, None),
        ],
    )

    # 7. Attendance Logs
    cur.executemany(
        """
        INSERT IGNORE INTO attendance_logs (
          employee_id, attendance_date, check_in, check_out, work_mode, total_hours, status, notes
        ) VALUES (%s,%s,%s,%s,%s,%s,%s,%s)
        """,
        [
            (1, "2026-12-09", "08:55:00", "17:45:00", "HYBRID", 8.83, "PRESENT", "Austin HQ"),
            (2, "2026-12-09", "09:00:00", "17:30:00", "ONSITE", 8.50, "PRESENT", "Austin HQ"),
            (3, "2026-12-09", "09:10:00", "18:10:00", "REMOTE", 9.00, "PRESENT", "San Francisco (PT)"),
            (4, "2026-12-09", "09:42:00", "18:00:00", "REMOTE", 8.30, "LATE", "NYC client sync"),
            (5, "2026-12-09", "09:05:00", "17:35:00", "REMOTE", 8.50, "PRESENT", "Seattle (PT)"),
            (8, "2026-12-09", "09:00:00", "13:00:00", "REMOTE", 4.00, "HALF_DAY", "Half-day medical"),
        ],
    )

    # 8. Leadership Roles
    cur.executemany(
        """
        INSERT IGNORE INTO leadership_roles (
          employee_id, department_head, reporting_manager, performance_reviewer, assigned_reviewer_id
        ) VALUES (%s,%s,%s,%s,%s)
        """,
        [
            (1, 1, 1, 1, None),
            (2, 1, 1, 1, None),
            (3, 0, 1, 1, 1),
            (4, 1, 1, 1, 1),
            (5, 0, 0, 0, 4),
            (6, 0, 0, 0, 3),
            (7, 1, 0, 1, 2),
            (8, 0, 0, 0, 3),
            (9, 1, 1, 1, 2),
            (10, 0, 0, 0, 9),
        ],
    )

    # 9. US Salary Structures (Monthly Base USD, 401(k), Health, Checksum-Valid ABA Routing, Encrypted SSN, Work State)
    # Checksum-valid US ABA Routing Numbers:
    # 021000021 (JPMorgan Chase), 026009593 (Bank of America), 121000248 (Wells Fargo), 021000089 (Citibank)
    comp_profiles = [
        (1, "TX", 18500.0, 1500.0, 500.0, "JPMorgan Chase", "10482910001", "021000021", "111-22-3301", "MARRIED_FILING_JOINTLY", 6.0, 350.0, "MICRO_DEPOSIT_VERIFIED"),
        (2, "TX", 15500.0, 1000.0, 400.0, "JPMorgan Chase", "10482910002", "021000021", "111-22-3302", "SINGLE", 5.0, 250.0, "MICRO_DEPOSIT_VERIFIED"),
        (3, "CA", 16000.0, 1200.0, 300.0, "Bank of America", "00401992003", "026009593", "111-22-3303", "SINGLE", 6.0, 275.0, "MICRO_DEPOSIT_VERIFIED"),
        (4, "NY", 15000.0, 1000.0, 300.0, "Citibank", "20084910004", "021000089", "111-22-3304", "HEAD_OF_HOUSEHOLD", 5.0, 300.0, "MICRO_DEPOSIT_VERIFIED"),
        (5, "WA", 12500.0, 600.0, 250.0, "Wells Fargo", "30192840005", "121000248", "111-22-3305", "SINGLE", 5.0, 225.0, "MICRO_DEPOSIT_VERIFIED"),
        (6, "CA", 13000.0, 500.0, 200.0, "Bank of America", "00401992006", "026009593", "111-22-3306", "SINGLE", 4.0, 250.0, "MICRO_DEPOSIT_VERIFIED"),
        (7, "IL", 14200.0, 800.0, 300.0, "JPMorgan Chase", "10482910007", "021000021", "111-22-3307", "MARRIED_FILING_JOINTLY", 5.0, 300.0, "MICRO_DEPOSIT_VERIFIED"),
        (8, "MA", 11200.0, 400.0, 200.0, "Citibank", "20084910008", "021000089", "111-22-3308", "SINGLE", 5.0, 225.0, "UNVERIFIED"),
        (9, "TX", 10800.0, 400.0, 200.0, "Wells Fargo", "30192840009", "121000248", "111-22-3309", "SINGLE", 4.0, 250.0, "MICRO_DEPOSIT_VERIFIED"),
    ]
    emp_names = {e[0]: f"{e[2]} {e[3]}" for e in employees}

    for (emp_id, state, base, bonus, other, bank, acct, aba, ssn, filing, k401_pct, health, ver_st) in comp_profiles:
        gross = base + bonus + other
        k401_m = round(gross * (k401_pct / 100.0), 2)
        annual_gross = gross * 12.0
        annual_pretax = (k401_m + health) * 12.0
        fed_m = round(estimate_annual_us_federal_tax(annual_gross, filing, annual_pretax_deductions=annual_pretax) / 12.0, 2)
        st_m = round(estimate_annual_us_state_tax(max(0.0, annual_gross - annual_pretax), state) / 12.0, 2)
        fica = calculate_us_fica(annual_gross)
        tax_m = round(fed_m + st_m + fica["monthlySocialSecurity"] + fica["monthlyMedicare"], 2)
        net = round(max(0.0, gross - k401_m - health - tax_m), 2)

        cur.execute(
            """
            INSERT IGNORE INTO salary_structures (
              employee_id, pay_type, pay_frequency, base_salary, hra, special_allowances,
              pf_deduction, health_insurance_deduction, tax_deduction, net_payable,
              account_holder_name, bank_name, account_number_encrypted, account_number_masked,
              aba_routing_number, ifsc_routing_code, account_type,
              tax_pan_ssn_encrypted, tax_pan_ssn_masked, work_state, i9_verified,
              gateway_contact_id, gateway_fund_account_id, bank_verification_status
            ) VALUES (
              %s,'SALARIED_EXEMPT','BIWEEKLY',%s,%s,%s,%s,%s,%s,%s,
              %s,%s,%s,%s,%s,%s,'CHECKING',%s,%s,%s,1,%s,%s,%s
            )
            """,
            (
                emp_id, base, bonus, other, k401_m, health, tax_m, net,
                emp_names[emp_id], bank, encrypt_sensitive_field(acct), mask_bank_account_number(acct),
                aba, aba, encrypt_sensitive_field(ssn), mask_ssn(ssn), state,
                f"cp_sbx_seed{emp_id:04d}" if ver_st != "UNVERIFIED" else None,
                f"ba_sbx_seed{emp_id:04d}" if ver_st != "UNVERIFIED" else None,
                ver_st,
            ),
        )

        # Seed Form W-4 Election for 2026
        cur.execute(
            """
            INSERT IGNORE INTO tax_declarations (
              employee_id, fiscal_year, tax_regime, filing_status, work_state,
              step2_multiple_jobs, step3_dependents_credit, step4a_other_income,
              step4b_deductions, step4c_extra_withholding,
              retirement_401k_pct, health_insurance_monthly, verification_status
            ) VALUES (%s, '2026', 'NEW', %s, %s, 0, %s, 0, 0, 0, %s, %s, 'VERIFIED')
            """,
            (emp_id, filing, state, 2000.0 if filing != "SINGLE" else 0.0, k401_pct, health),
        )

        # Seed November 2026 PAID US Pay Stub
        trace_num = generate_deterministic_ach_trace(aba, emp_id, "2026-11-30T15:00:00Z")
        cur.execute(
            """
            INSERT IGNORE INTO payslips (
              employee_id, month, year, gross_earnings, total_deductions, net_payable,
              federal_tax_deduction, state_tax_deduction, social_security_deduction,
              medicare_deduction, retirement_401k_deduction, health_insurance_deduction,
              work_state, payment_status, approval_status, paid_at,
              account_holder_name, bank_name, account_number_masked,
              aba_routing_number, ifsc_routing_code, ssn_masked,
              payout_mode, gateway_payout_id, trace_number, utr_number,
              disbursement_status, disbursed_at
            ) VALUES (
              %s, 11, 2026, %s, %s, %s,
              %s, %s, %s, %s, %s, %s,
              %s, 'PAID', 'APPROVED', '2026-11-30 15:00:00',
              %s, %s, %s, %s, %s, %s,
              'ACH', %s, %s, %s, 'PROCESSED', '2026-11-30 15:00:00'
            )
            """,
            (
                emp_id, gross, round(k401_m + health + tax_m, 2), net,
                fed_m, st_m, fica["monthlySocialSecurity"], fica["monthlyMedicare"], k401_m, health,
                state, emp_names[emp_id], bank, mask_bank_account_number(acct),
                aba, aba, mask_ssn(ssn),
                f"ach_sbx_nov26_{emp_id:03d}", trace_num, trace_num,
            ),
        )

    # 10. Reimbursements
    cur.executemany(
        """
        INSERT IGNORE INTO reimbursement_claims (
          id, employee_id, category, amount, claim_date, description, status
        ) VALUES (%s,%s,%s,%s,%s,%s,%s)
        """,
        [
            (1, 3, "TRAVEL", 640.00, "2026-12-04", "Round-trip SFO-AUS flight for architecture summit", "APPROVED"),
            (2, 5, "EQUIPMENT", 289.50, "2026-12-06", "Ergonomic mechanical keyboard & USB-C dock", "PENDING"),
            (3, 4, "MEALS", 142.75, "2026-12-07", "Enterprise customer dinner in Manhattan", "PENDING"),
        ],
    )

    # 11. Hardware Assets & Software Licenses
    cur.executemany(
        """
        INSERT IGNORE INTO company_assets (
          id, asset_tag, category, model_name, serial_number, assigned_to_employee_id, assigned_date, condition_status, allocation_status
        ) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)
        """,
        [
            (1, "NS-MBP-001", "LAPTOP", "MacBook Pro 16\" M4 Max", "C02NS1001A", 1, "2024-07-15", "EXCELLENT", "ASSIGNED"),
            (2, "NS-MBP-002", "LAPTOP", "MacBook Pro 14\" M4 Pro", "C02NS1002B", 3, "2024-10-05", "EXCELLENT", "ASSIGNED"),
            (3, "NS-MON-003", "MONITOR", "Apple Studio Display 27\"", "C02NS1003C", 5, "2025-03-02", "GOOD", "ASSIGNED"),
            (4, "NS-MBP-004", "LAPTOP", "MacBook Pro 14\" M4 Pro", "C02NS1004D", 6, "2025-05-18", "GOOD", "ASSIGNED"),
            (5, "NS-MBP-005", "LAPTOP", "MacBook Air 15\" M4", "C02NS1005E", None, None, "EXCELLENT", "AVAILABLE"),
        ],
    )
    cur.executemany(
        """
        INSERT IGNORE INTO software_licenses (
          id, software_name, vendor, license_key_masked, monthly_cost, assigned_to_employee_id, status, assigned_date
        ) VALUES (%s,%s,%s,%s,%s,%s,%s,%s)
        """,
        [
            (1, "GitHub Enterprise Cloud", "GitHub", "GHE-••••-9812", 21.00, 3, "ACTIVE", "2024-10-05"),
            (2, "Figma Organization", "Figma", "FIG-••••-4410", 45.00, 5, "ACTIVE", "2025-03-02"),
            (3, "Okta Workforce Identity", "Okta", "OKT-••••-7721", 16.00, 6, "ACTIVE", "2025-05-18"),
            (4, "Linear Enterprise", "Linear", "LIN-••••-3309", 14.00, 4, "ACTIVE", "2025-01-12"),
        ],
    )

    # 12. Performance Reviews & KPIs
    cur.executemany(
        """
        INSERT IGNORE INTO performance_reviews (
          id, employee_id, reviewer_id, cycle_name, cycle_type, kpi_score, self_review_notes, manager_feedback, promotion_recommended, status
        ) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
        """,
        [
            (1, 3, 1, "Q4 2026", "QUARTERLY", 4.80, "Led multi-region US-East/US-West failover migration with 99.99% uptime.", "Exceptional technical leadership and mentorship.", 1, "FINALIZED"),
            (2, 5, 4, "Q4 2026", "QUARTERLY", 4.50, "Delivered Northstar Design System v3 across all HRIS workflows.", "Strong craft and velocity across product squads.", 0, "SUBMITTED"),
        ],
    )
    cur.executemany(
        """
        INSERT IGNORE INTO kpis (id, review_id, employee_id, title, target_metric, achieved_metric, weight_pct, score)
        VALUES (%s,%s,%s,%s,%s,%s,%s,%s)
        """,
        [
            (1, 1, 3, "API p99 Latency Reduction", "< 120ms", "84ms", 60, 4.90),
            (2, 1, 3, "SOC 2 Type II Controls", "100% pass", "100% pass", 40, 4.70),
            (3, 2, 5, "Design System Adoption", "90% screens", "96% screens", 100, 4.50),
        ],
    )

    # 13. Offboarding Record (Kenji Takahashi — US CA final paycheck & COBRA tracking)
    cur.execute(
        """
        INSERT IGNORE INTO offboarding_records (
          id, employee_id, exit_type, resignation_date, last_working_day, exit_reason,
          it_clearance, finance_clearance, admin_clearance,
          cobra_notice_sent, final_paycheck_issued, pto_payout_amount, status
        ) VALUES (
          1, 6, 'RESIGNATION', '2026-12-01', '2026-12-15', 'Relocating to graduate school program',
          1, 0, 0, 1, 0, 4199.35, 'IN_PROGRESS'
        )
        """
    )

    # 14. US At-Will Offer Letters
    cur.executemany(
        """
        INSERT IGNORE INTO offer_letters (
          id, offer_id, candidate_name, candidate_email, phone, designation,
          department_id, company_level, reporting_manager_id,
          proposed_ctc_base, hra_allowance, joining_date, offer_expiry_date,
          offer_status, work_state, employment_classification
        ) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
        """,
        [
            (1, "OFR-2026-001", "Maya Lin", "maya.lin@example.com", "+1-415-555-0188", "Senior Distributed Systems Engineer", 1, "L4", 3, 185000.0, 15000.0, "2027-01-12", "2026-12-28", "SENT", "CA", "AT_WILL_EXEMPT"),
            (2, "OFR-2026-002", "Liam Gallagher", "liam.g@example.com", "+1-512-555-0194", "People Operations Specialist", 5, "L3", 2, 92000.0, 5000.0, "2027-01-05", "2026-12-24", "ACCEPTED", "TX", "AT_WILL_EXEMPT"),
        ],
    )

    # 15. Encrypted Document Vault Folders (DOB MMDDYYYY) & US Onboarding Compliance Docs
    for emp in employees:
        emp_id, emp_code, first_name, last_name, _, _, dob = emp[0], emp[1], emp[2], emp[3], emp[4], emp[5], emp[6]
        vault_pw = format_dob_to_vault_password(dob)
        cur.execute(
            """
            INSERT IGNORE INTO document_vault_folders (folder_id, employee_id, encryption_hash, is_locked)
            VALUES (%s, %s, %s, 1)
            """,
            (f"VLT-{emp_code}", emp_id, hash_vault_password(vault_pw)),
        )
        cur.execute(
            """
            INSERT IGNORE INTO employee_documents (
              employee_id, doc_type, document_name, file_url, mime_type, verification_status, remarks
            ) VALUES
              (%s, 'FORM_I9', %s, %s, 'application/pdf', 'VERIFIED', 'E-Verify Employment Eligibility Confirmed'),
              (%s, 'FORM_W4', %s, %s, 'application/pdf', 'VERIFIED', '2026 IRS Form W-4 Withholding Certificate')
            """,
            (
                emp_id, f"USCIS Form I-9 — {first_name} {last_name}.pdf", f"https://vault.northstarhr.com/docs/{emp_code.lower()}-i9.pdf",
                emp_id, f"IRS Form W-4 — {first_name} {last_name}.pdf", f"https://vault.northstarhr.com/docs/{emp_code.lower()}-w4.pdf",
            ),
        )

    # 16. RBAC Demo Users (Password: Northstar@2026)
    demo_pw_hash = hash_vault_password("Northstar@2026")
    cur.executemany(
        """
        INSERT IGNORE INTO users (user_id, employee_id, display_name, email, password_hash, role, is_active)
        VALUES (%s,%s,%s,%s,%s,%s,1)
        """,
        [
            (1, 2, "Marcus Vance", "marcus.vance@northstarhr.com", demo_pw_hash, "SUPER_ADMIN"),
            (2, 7, "Sofia Alvarez", "sofia.alvarez@northstarhr.com", demo_pw_hash, "HR_MANAGER"),
            (3, 3, "Priya Nair", "priya.nair@northstarhr.com", demo_pw_hash, "REPORTING_MANAGER"),
            (4, 5, "Hannah Lindqvist", "hannah.lindqvist@northstarhr.com", demo_pw_hash, "EMPLOYEE"),
        ],
    )

    # 17. Baseline Immutable Audit Log
    cur.execute(
        """
        INSERT INTO audit_logs (actor_user_id, actor_name, actor_role, module, action_type, target_entity, change_summary, ip_address)
        SELECT 1, 'Marcus Vance', 'SUPER_ADMIN', 'SYSTEM', 'BOOTSTRAP_US_WORKSPACE', 'Northstar HR',
               'Initialized Northstar HR US Enterprise HRIS & Payroll workspace (EIN 84-3921048, Austin TX).', '127.0.0.1'
        WHERE NOT EXISTS (SELECT 1 FROM audit_logs WHERE action_type = 'BOOTSTRAP_US_WORKSPACE')
        """
    )

    conn.commit()
    cur.close()
    print("Seeded Northstar HR US Enterprise HRIS & Payroll database successfully.")


def main() -> None:
    conn = mysql.connector.connect(
        host=os.getenv("MYSQL_HOST", "127.0.0.1"),
        port=int(os.getenv("MYSQL_PORT", "3306")),
        user=os.getenv("MYSQL_USER", "northstar_app"),
        password=os.getenv("MYSQL_PASSWORD", ""),
        database=os.getenv("MYSQL_DATABASE", "northstar_hr"),
        use_pure=True,
    )
    seed_demo_data(conn)
    conn.close()


if __name__ == "__main__":
    main()
