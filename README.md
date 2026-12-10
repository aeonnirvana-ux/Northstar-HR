# Northstar HR — US Enterprise HRIS & Payroll Platform

Production-ready US Enterprise HRIS, IRS/State Payroll, ACH Direct Deposit, Encrypted Document Vault, and Governance suite built with **React 19 + TypeScript + Tailwind CSS + Motion** and **Python 3.12 FastAPI + MySQL 8.4 + Alembic**.

> **Company Profile:** Northstar People Technologies, Inc. (Austin, TX · EIN `84-3921048`)

---

## US Enterprise Features

- **US Payroll & Tax Engine:**
  - 2026 IRS Pub 15-T Federal Income Tax progressive brackets & **Form W-4** withholding elections (Single / Married Filing Jointly / Head of Household, Step 2–4, 401(k) %, Section 125 Health Insurance).
  - **FICA** (Social Security 6.2% up to $176,100 wage base + Medicare 1.45% + 0.9% Additional Medicare over $200,000) & **50-State + DC** income tax withholding.
  - **FLSA Exempt / Non-Exempt** classification, Bi-Weekly / Semi-Monthly / Monthly / Weekly pay cycles, and Maker-Checker approval with optional TOTP 2FA.
- **US Banking & ACH Direct Deposit:**
  - 9-digit **ABA Routing Number** checksum validation, Checking/Savings account types, AES-256-GCM encrypted SSN & bank account numbers.
  - **ACH Micro-Deposit / Plaid** bank verification, **ACH / Same-Day ACH / Fedwire** disbursements with 15-digit **NACHA ACH Trace Numbers**.
  - **Standard 94-char NACHA (.ach) PPD** file export & Corporate Bank ACH CSV export.
- **US Statutory & HR Compliance:**
  - **IRS Form 941** quarterly worksheet CSV, **IRS Form W-2** annual CSV & official US Letter **Form W-2 Summary PDF**.
  - Official **US Letter** Pay Stub PDFs (USD), **At-Will Offer Letter** PDFs (Form I-9 / E-Verify), and **Separation & COBRA Summary** PDFs with state final-paycheck rules.
  - US Leave Engine (**PTO, Sick, Floating Holidays, Parental/FMLA, Bereavement, Jury Duty**) & **US Federal Holidays**.
  - DOB (`MMDDYYYY`) Encrypted Document Vault for **Form I-9**, **Form W-4**, **Direct Deposit Auth**, and **NDA/IP Agreements**.

---

## Quick Start (Local Development)

### 1. Backend (Python 3.12 + MySQL 8.4)
```bash
.venv\Scripts\alembic.exe upgrade head
.venv\Scripts\python.exe -m backend.seed
.venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8000 --reload
```

### 2. Frontend (Node.js 22+)
```bash
npm.cmd install --legacy-peer-deps
npm.cmd run dev
```
Open **http://localhost:5173** (API docs at **http://127.0.0.1:8000/docs**).

**Demo Login Credentials (Dev Mode):**
- **Super Admin (HR Director):** `marcus.vance@northstarhr.com` / `Northstar@2026`
- Or use the 1-click **Quick Role Switcher** (automatically disabled when `ENVIRONMENT=production`).

---

## Verification
```bash
.venv\Scripts\python.exe -m pytest -v backend/tests/test_api.py
npm.cmd run lint
npm.cmd run build
```
