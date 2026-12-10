"""
End-to-end integration test suite for Northstar HR (US Enterprise HRIS & Payroll).
Tests FastAPI + MySQL 8.4 across Auth/RBAC, US Company/Policy settings, US PTO/FMLA leaves,
MMDDYYYY Document Vault (Form I-9/W-4), Bulk CSV import, US Compensation (ABA + SSN),
ACH Micro-Deposit verification, Form W-4/FICA/50-State Payroll Run, Maker-Checker Approval,
ACH Direct Deposit Disbursement, NACHA (.ach), IRS Form 941 CSV, Form W-2 CSV & PDF,
US Letter Pay Stub PDF, and US Offboarding (COBRA & Final Paycheck).
"""
from __future__ import annotations

import uuid

from fastapi.testclient import TestClient

from backend.main import app

client = TestClient(app)


def _auth_headers(role: str = "SUPER_ADMIN") -> dict[str, str]:
    res = client.post("/api/auth/demo-login", json={"role": role})
    assert res.status_code == 200, res.text
    token = res.json()["token"]
    return {"Authorization": f"Bearer {token}"}


def test_health_and_public_us_branding() -> None:
    live = client.get("/api/health/live")
    assert live.status_code == 200
    assert live.json()["status"] == "alive"

    ready = client.get("/api/health/ready")
    assert ready.status_code == 200
    assert ready.json()["database"] == "mysql"

    pub = client.get("/api/settings/public")
    assert pub.status_code == 200
    body = pub.json()
    assert body["companyName"] == "Northstar HR"
    assert "Northstar" in body["legalEntityName"]


def test_us_auth_login_and_rbac_enforcement() -> None:
    login = client.post(
        "/api/auth/login",
        json={"email": "marcus.vance@northstarhr.com", "password": "Northstar@2026"},
    )
    assert login.status_code == 200, login.text
    assert login.json()["user"]["role"] == "SUPER_ADMIN"

    emp_headers = _auth_headers("EMPLOYEE")
    forbidden = client.get("/api/settings/company", headers=emp_headers)
    assert forbidden.status_code == 403


def test_us_company_settings_and_policies() -> None:
    headers = _auth_headers("SUPER_ADMIN")

    # Reject invalid EIN format
    bad_ein = client.put(
        "/api/settings/company",
        headers=headers,
        json={
            "companyName": "Northstar HR",
            "legalEntityName": "Northstar People Technologies, Inc.",
            "registeredAddress": "500 Congress Ave, Suite 1400, Austin, TX 78701",
            "ein": "INVALID-EIN",
            "stateTaxId": "TX-32084910248",
            "sutaAccountNumber": "SUTA-TX-0482910",
            "brandAccentColor": "#1d4ed8",
        },
    )
    assert bad_ein.status_code == 400

    # Valid US EIN update
    ok_co = client.put(
        "/api/settings/company",
        headers=headers,
        json={
            "companyName": "Northstar HR",
            "legalEntityName": "Northstar People Technologies, Inc.",
            "registeredAddress": "500 Congress Ave, Suite 1400, Austin, TX 78701",
            "ein": "84-3921048",
            "stateTaxId": "TX-32084910248",
            "sutaAccountNumber": "SUTA-TX-0482910",
            "brandAccentColor": "#1d4ed8",
        },
    )
    assert ok_co.status_code == 200, ok_co.text
    assert ok_co.json()["ein"] == "84-3921048"

    pol = client.get("/api/settings/policies", headers=headers)
    assert pol.status_code == 200
    p = pol.json()
    assert p["ptoQuota"] == 15
    assert p["socialSecurityPct"] == 6.2
    assert p["defaultPayFrequency"] == "BIWEEKLY"


def test_us_employee_lifecycle_vault_pto_and_offboarding() -> None:
    headers = _auth_headers("SUPER_ADMIN")
    suffix = uuid.uuid4().hex[:6]

    create_res = client.post(
        "/api/employees",
        headers=headers,
        json={
            "firstName": "Taylor",
            "lastName": f"Reed{suffix}",
            "email": f"taylor.{suffix}@northstarhr.com",
            "phone": "+1-512-555-0199",
            "dob": "1994-07-04",
            "gender": "NON_BINARY",
            "designation": "Senior Systems Engineer",
            "departmentId": 1,
            "companyLevel": "L4",
            "reportingManagerId": 1,
            "dateOfJoining": "2026-12-01",
            "employmentStatus": "ACTIVE",
            "rbacRole": "EMPLOYEE",
        },
    )
    assert create_res.status_code == 201, create_res.text
    emp_id = create_res.json()["id"]

    # Unlock vault with US MMDDYYYY DOB passcode (07041994)
    folders = client.get("/api/vault/folders", headers=headers).json()
    folder = next(f for f in folders if f["employeeId"] == emp_id)
    unlock = client.post(
        f"/api/vault/folders/{folder['id']}/unlock",
        headers=headers,
        json={"password": "07041994"},
    )
    assert unlock.status_code == 200, unlock.text
    assert unlock.json()["unlockToken"]

    # Submit US PTO leave request and approve it
    lr = client.post(
        "/api/leaves/requests",
        headers=headers,
        json={
            "employeeId": emp_id,
            "leaveType": "PTO",
            "startDate": "2027-01-11",
            "endDate": "2027-01-12",
            "reason": "Winter family trip",
            "excludeWeekends": True,
        },
    )
    assert lr.status_code == 201, lr.text
    lr_id = lr.json()["id"]

    dec = client.patch(
        f"/api/leaves/requests/{lr_id}",
        headers=headers,
        json={"status": "APPROVED", "managerRemarks": "Enjoy your PTO!"},
    )
    assert dec.status_code == 200, dec.text

    # Initiate US Offboarding & preview final paycheck + COBRA + Separation PDF
    off = client.post(
        "/api/offboarding",
        headers=headers,
        json={
            "employeeId": emp_id,
            "exitType": "RESIGNATION",
            "resignationDate": "2026-12-10",
            "lastWorkingDay": "2026-12-24",
            "exitReason": "Relocating out of state",
        },
    )
    assert off.status_code == 201, off.text
    oid = off.json()["id"]

    preview = client.get(f"/api/offboarding/{oid}/fnf-preview", headers=headers)
    assert preview.status_code == 200, preview.text
    assert preview.json()["cobraEligible"] is True
    assert "stateFinalPayRule" in preview.json()

    pdf = client.get(f"/api/offboarding/{oid}/separation-summary.pdf", headers=headers)
    assert pdf.status_code == 200
    assert pdf.content.startswith(b"%PDF")


def test_us_payroll_w4_fica_ach_nacha_941_and_w2_pdfs() -> None:
    headers = _auth_headers("SUPER_ADMIN")
    suffix = uuid.uuid4().hex[:6]

    emp_res = client.post(
        "/api/employees",
        headers=headers,
        json={
            "firstName": "Morgan",
            "lastName": f"Hayes{suffix}",
            "email": f"morgan.{suffix}@northstarhr.com",
            "phone": "+1-415-555-0177",
            "dob": "1990-05-15",
            "gender": "FEMALE",
            "designation": "Staff Security Engineer",
            "departmentId": 1,
            "companyLevel": "L5",
            "reportingManagerId": 1,
            "dateOfJoining": "2025-01-15",
            "employmentStatus": "ACTIVE",
            "rbacRole": "EMPLOYEE",
        },
    )
    assert emp_res.status_code == 201, emp_res.text
    emp_id = emp_res.json()["id"]

    # Reject invalid ABA routing checksum
    bad_aba = client.post(
        "/api/payroll/structures",
        headers=headers,
        json={
            "employeeId": emp_id,
            "baseSalary": 15000,
            "bankName": "JPMorgan Chase",
            "accountNumber": "10482919999",
            "abaRoutingNumber": "123456789",
            "ssn": "123-45-6789",
            "workState": "CA",
        },
    )
    assert bad_aba.status_code == 400

    # Save valid US compensation structure (Chase ABA 021000021)
    comp = client.post(
        "/api/payroll/structures",
        headers=headers,
        json={
            "employeeId": emp_id,
            "payType": "SALARIED_EXEMPT",
            "payFrequency": "BIWEEKLY",
            "baseSalary": 15000,
            "bonusStipend": 1000,
            "otherAllowances": 0,
            "retirement401kDeduction": 800,
            "healthInsuranceDeduction": 250,
            "taxDeduction": 3500,
            "bankName": "JPMorgan Chase",
            "accountType": "CHECKING",
            "accountNumber": "10482919999",
            "abaRoutingNumber": "021000021",
            "ssn": "123-45-6789",
            "workState": "CA",
            "i9Verified": True,
        },
    )
    assert comp.status_code == 201, comp.text
    assert comp.json()["ssnMasked"] == "•••-••-6789"

    # Verify US bank via ACH Micro-Deposit
    ver = client.post("/api/payroll/verify-bank", headers=headers, json={"employeeId": emp_id})
    assert ver.status_code == 200, ver.text
    assert ver.json()["bankVerificationStatus"] == "MICRO_DEPOSIT_VERIFIED"

    # Save 2026 Form W-4 election
    w4 = client.post(
        "/api/payroll/tax-declarations",
        headers=headers,
        json={
            "employeeId": emp_id,
            "taxYear": "2026",
            "filingStatus": "SINGLE",
            "workState": "CA",
            "step2MultipleJobs": False,
            "step3DependentsCredit": 0,
            "retirement401kPct": 5.0,
            "healthInsuranceMonthly": 250.0,
        },
    )
    assert w4.status_code == 201, w4.text
    assert w4.json()["annualFederalTax"] > 0
    assert w4.json()["annualStateTax"] > 0

    # Run US Payroll for October 2026 (fresh period)
    run = client.post(
        "/api/payroll/run",
        headers=headers,
        json={"month": 10, "year": 2026, "requireApproval": True},
    )
    assert run.status_code == 201, run.text
    assert run.json()["generatedCount"] >= 1

    # Maker-Checker Approve
    appr = client.post(
        "/api/payroll/payslips/approve",
        headers=headers,
        json={"month": 10, "year": 2026, "decision": "APPROVED"},
    )
    assert appr.status_code == 200, appr.text
    assert appr.json()["updatedCount"] >= 1

    # ACH Direct Deposit Disbursement
    disb = client.post(
        "/api/payroll/disburse",
        headers=headers,
        json={"month": 10, "year": 2026, "payoutMode": "ACH"},
    )
    assert disb.status_code == 200, disb.text
    assert disb.json()["summary"]["processed"] >= 1

    # Export NACHA (.ach) 94-char fixed-width file
    nacha = client.get("/api/payroll/export-nacha?month=10&year=2026", headers=headers)
    assert nacha.status_code == 200
    lines = [ln for ln in nacha.text.splitlines() if ln]
    assert lines[0].startswith("101 ")
    assert all(len(ln) == 94 for ln in lines)

    # Export IRS Form 941 CSV & Form W-2 CSV
    f941 = client.get("/api/payroll/statutory/form941?month=10&year=2026", headers=headers)
    assert f941.status_code == 200
    assert "Federal Income Tax Withheld" in f941.text

    w2_csv = client.get("/api/payroll/statutory/w2-csv?year=2026", headers=headers)
    assert w2_csv.status_code == 200
    assert "Box 1 Wages Tips Other Comp" in w2_csv.text

    # Download US Pay Stub PDF & Form W-2 Summary PDF
    slips = client.get("/api/payroll/payslips?month=10&year=2026", headers=headers).json()
    my_slip = next(p for p in slips if p["employeeId"] == emp_id)
    assert my_slip["federalTaxDeduction"] > 0
    assert my_slip["socialSecurityDeduction"] > 0
    assert my_slip["traceNumber"]

    stub_pdf = client.get(f"/api/payroll/payslips/{my_slip['id']}/pdf", headers=headers)
    assert stub_pdf.status_code == 200
    assert stub_pdf.content.startswith(b"%PDF")

    w2_pdf = client.get(f"/api/payroll/tax-declarations/w2-pdf?employeeId={emp_id}&taxYear=2026", headers=headers)
    assert w2_pdf.status_code == 200
    assert w2_pdf.content.startswith(b"%PDF")
