"""
Production Server-Side PDF Generation Engine (ReportLab — US Letter & USD):
  - Official US Pay Stub PDF (Gross, Federal, State, Social Security, Medicare, 401(k), Health, Net, ACH Trace)
  - Formal US At-Will Offer Letter PDF (Annual Salary, Signing Bonus, Form I-9 / E-Verify)
  - Employment Verification & Separation / COBRA Summary PDF
  - Annual IRS Form W-2 Wage & Tax Statement Summary PDF
"""
from __future__ import annotations

import io
import pathlib
from typing import Any

from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.platypus import Image, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

LOGO_PATH = pathlib.Path(__file__).resolve().parent.parent / "public" / "company-logo.png"
MONTH_NAMES = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
]


def _fmt_usd(val: Any) -> str:
    try:
        return f"${float(val):,.2f}"
    except (TypeError, ValueError):
        return "$0.00"


def _build_letterhead(company: dict[str, Any], right_lines: list[str]) -> list[Any]:
    styles = getSampleStyleSheet()
    sub_style = ParagraphStyle(
        "LHSub", parent=styles["Normal"], fontSize=8.5, leading=12, textColor=colors.HexColor("#475569")
    )
    right_style = ParagraphStyle(
        "LHRight", parent=styles["Normal"], fontSize=8.5, leading=12, alignment=2, textColor=colors.HexColor("#334155")
    )

    left_cells: list[Any] = []
    if LOGO_PATH.exists():
        img = Image(str(LOGO_PATH), width=1.05 * inch, height=0.6 * inch)
        left_cells.append(img)

    ein = company.get("ein") or company.get("gstin") or "84-3921048"
    state_id = company.get("stateTaxId") or company.get("tanNumber") or ""
    suta = company.get("sutaAccountNumber") or company.get("pfEstablishmentCode") or ""

    left_text = Paragraph(
        f"<b>{company.get('companyName', 'Northstar HR')}</b><br/>"
        f"{company.get('legalEntityName', 'Northstar People Technologies, Inc.')}<br/>"
        f"{company.get('registeredAddress', '500 Congress Ave, Suite 1400, Austin, TX 78701')}<br/>"
        f"EIN: {ein} | State Tax ID: {state_id} | SUTA: {suta}",
        sub_style,
    )
    right_para = Paragraph("<br/>".join(right_lines), right_style)

    if left_cells:
        header_tbl = Table([[left_cells[0], left_text, right_para]], colWidths=[1.2 * inch, 3.9 * inch, 1.9 * inch])
    else:
        header_tbl = Table([[left_text, right_para]], colWidths=[5.1 * inch, 1.9 * inch])

    header_tbl.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LINEBELOW", (0, 0), (-1, -1), 1.5, colors.HexColor("#0f172a")),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
            ]
        )
    )
    return [header_tbl, Spacer(1, 0.25 * inch)]


def generate_payslip_pdf(payslip: dict[str, Any], company: dict[str, Any]) -> bytes:
    buf = io.BytesIO()
    doc = SimpleDocTemplate(
        buf, pagesize=letter, leftMargin=0.75 * inch, rightMargin=0.75 * inch, topMargin=0.65 * inch, bottomMargin=0.65 * inch
    )
    styles = getSampleStyleSheet()
    month_idx = max(1, min(12, int(payslip.get("month", 1))))
    period_label = f"{MONTH_NAMES[month_idx - 1]} {payslip.get('year', '')}"

    story = _build_letterhead(
        company,
        [
            "<b>OFFICIAL EARNINGS STATEMENT</b>",
            f"Pay Period: <b>{period_label}</b>",
            f"Pay Stub ID: #{payslip.get('id', '')}",
            f"Status: {payslip.get('paymentStatus', 'DRAFT')}",
        ],
    )

    info_data = [
        ["Employee Name", str(payslip.get("employeeName", "")), "Employee ID", str(payslip.get("employeeCode", ""))],
        ["Department", str(payslip.get("departmentName", "")), "Work State", str(payslip.get("workState") or "TX")],
        ["Bank Name", str(payslip.get("bankName") or "Direct Deposit Bank"), "ABA Routing", str(payslip.get("abaRoutingNumber") or "—")],
        ["Account (Masked)", str(payslip.get("accountNumberMasked") or "—"), "SSN (Masked)", str(payslip.get("ssnMasked") or "—")],
        ["Payment Rail", str(payslip.get("payoutMode") or "ACH"), "ACH Trace #", str(payslip.get("traceNumber") or "Pending Settlement")],
    ]
    info_tbl = Table(info_data, colWidths=[1.35 * inch, 2.15 * inch, 1.3 * inch, 2.2 * inch])
    info_tbl.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (0, -1), colors.HexColor("#f1f5f9")),
                ("BACKGROUND", (2, 0), (2, -1), colors.HexColor("#f1f5f9")),
                ("FONTNAME", (0, 0), (0, -1), "Helvetica-Bold"),
                ("FONTNAME", (2, 0), (2, -1), "Helvetica-Bold"),
                ("FONTSIZE", (0, 0), (-1, -1), 8.5),
                ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#cbd5e1")),
                ("PADDING", (0, 0), (-1, -1), 5),
            ]
        )
    )
    story.extend([info_tbl, Spacer(1, 0.25 * inch)])

    money_data = [
        ["Earnings & Deductions Breakdown", "Current Period (USD)"],
        ["Gross Earnings (Base + Stipends + Overtime + Reimbursements)", _fmt_usd(payslip.get("grossEarnings", 0))],
        ["Federal Income Tax Withholding (Form W-4)", f"-{_fmt_usd(payslip.get('federalTaxDeduction', 0))}"],
        [f"State Income Tax ({payslip.get('workState') or 'TX'})", f"-{_fmt_usd(payslip.get('stateTaxDeduction', 0))}"],
        ["Social Security Tax (FICA OASDI — 6.2%)", f"-{_fmt_usd(payslip.get('socialSecurityDeduction', 0))}"],
        ["Medicare Tax (FICA HI — 1.45%+)", f"-{_fmt_usd(payslip.get('medicareDeduction', 0))}"],
        ["401(k) Retirement Pre-Tax Deferral", f"-{_fmt_usd(payslip.get('retirement401kDeduction', 0))}"],
        ["Health / Dental / Vision Insurance (Sec. 125)", f"-{_fmt_usd(payslip.get('healthInsuranceDeduction', 0))}"],
        ["Total Taxes & Deductions", f"-{_fmt_usd(payslip.get('totalDeductions', 0))}"],
        ["NET PAY DEPOSITED (USD)", _fmt_usd(payslip.get("netPayable", 0))],
    ]
    money_tbl = Table(money_data, colWidths=[4.9 * inch, 2.1 * inch])
    money_tbl.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#0f172a")),
                ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                ("BACKGROUND", (0, -2), (-1, -2), colors.HexColor("#f8fafc")),
                ("FONTNAME", (0, -2), (-1, -2), "Helvetica-Bold"),
                ("BACKGROUND", (0, -1), (-1, -1), colors.HexColor("#eff6ff")),
                ("FONTNAME", (0, -1), (-1, -1), "Helvetica-Bold"),
                ("TEXTCOLOR", (0, -1), (-1, -1), colors.HexColor("#1d4ed8")),
                ("ALIGN", (1, 0), (1, -1), "RIGHT"),
                ("FONTSIZE", (0, 0), (-1, -1), 9),
                ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#cbd5e1")),
                ("PADDING", (0, 0), (-1, -1), 6),
            ]
        )
    )
    story.extend([money_tbl, Spacer(1, 0.3 * inch)])
    story.append(
        Paragraph(
            "This is a computer-generated US earnings statement from the Northstar HR payroll ledger. Retain for IRS Form W-2 reconciliation.",
            ParagraphStyle("Footer", parent=styles["Normal"], fontSize=8, textColor=colors.HexColor("#64748b")),
        )
    )
    doc.build(story)
    return buf.getvalue()


def generate_offer_letter_pdf(offer: dict[str, Any], company: dict[str, Any]) -> bytes:
    buf = io.BytesIO()
    doc = SimpleDocTemplate(
        buf, pagesize=letter, leftMargin=0.75 * inch, rightMargin=0.75 * inch, topMargin=0.65 * inch, bottomMargin=0.65 * inch
    )
    styles = getSampleStyleSheet()
    body_style = ParagraphStyle("OfferBody", parent=styles["Normal"], fontSize=10, leading=15, textColor=colors.HexColor("#1e293b"))

    story = _build_letterhead(
        company,
        [
            "<b>AT-WILL OFFER OF EMPLOYMENT</b>",
            f"Offer Ref: <b>{offer.get('offerId', '')}</b>",
            f"Status: {offer.get('offerStatus', 'DRAFT')}",
            f"Valid Until: {offer.get('offerExpiryDate', '')}",
        ],
    )

    story.append(Paragraph(f"Dear <b>{offer.get('candidateName', '')}</b>,", body_style))
    story.append(Spacer(1, 0.15 * inch))
    classification = (offer.get("employmentClassification") or "AT_WILL_EXEMPT").replace("_", " ").title()
    story.append(
        Paragraph(
            f"We are pleased to offer you the position of <b>{offer.get('designation', '')}</b> "
            f"(Level <b>{offer.get('companyLevel', '')}</b>, {classification}) in the <b>{offer.get('departmentName', '')}</b> "
            f"department at <b>{company.get('legalEntityName', company.get('companyName', 'Northstar HR'))}</b> "
            f"(Work State: <b>{offer.get('workState', 'TX')}</b>), with an anticipated start date of <b>{offer.get('joiningDate', '')}</b>.",
            body_style,
        )
    )
    story.append(Spacer(1, 0.2 * inch))

    annual_base = float(offer.get("proposedAnnualSalary") or offer.get("proposedCtcBase") or 0)
    signing_bonus = float(offer.get("signingBonus") or offer.get("hraAllowance") or 0)
    total = annual_base + signing_bonus
    comp_tbl = Table(
        [
            ["Compensation Component", "Amount (USD)"],
            ["Annual Base Salary", _fmt_usd(annual_base)],
            ["Signing Bonus / Relocation Stipend", _fmt_usd(signing_bonus)],
            ["Total First-Year Cash Package", _fmt_usd(total)],
        ],
        colWidths=[4.7 * inch, 2.3 * inch],
    )
    comp_tbl.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#0f172a")),
                ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                ("FONTNAME", (0, -1), (-1, -1), "Helvetica-Bold"),
                ("BACKGROUND", (0, -1), (-1, -1), colors.HexColor("#f8fafc")),
                ("ALIGN", (1, 0), (1, -1), "RIGHT"),
                ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#cbd5e1")),
                ("PADDING", (0, 0), (-1, -1), 7),
            ]
        )
    )
    story.extend([comp_tbl, Spacer(1, 0.22 * inch)])
    story.append(
        Paragraph(
            "<b>At-Will Employment &amp; Federal Compliance:</b> Your employment with "
            f"{company.get('legalEntityName', 'Northstar People Technologies, Inc.')} is on an at-will basis, meaning either you or the Company "
            "may terminate the employment relationship at any time, with or without cause or advance notice. "
            "This offer is contingent upon completion of <b>USCIS Form I-9</b> employment eligibility verification (E-Verify), "
            "<b>IRS Form W-4</b>, Direct Deposit authorization, and our Proprietary Information &amp; Inventions Agreement via the "
            f"{company.get('companyName', 'Northstar HR')} Encrypted Document Vault. "
            f"Please confirm acceptance on or before <b>{offer.get('offerExpiryDate', '')}</b>.",
            body_style,
        )
    )
    story.append(Spacer(1, 0.45 * inch))
    story.append(Paragraph(f"Sincerely,<br/><b>People Operations — {company.get('companyName', 'Northstar HR')}</b>", body_style))
    doc.build(story)
    return buf.getvalue()


def generate_separation_summary_pdf(employee: dict[str, Any], offboarding: dict[str, Any], company: dict[str, Any]) -> bytes:
    buf = io.BytesIO()
    doc = SimpleDocTemplate(
        buf, pagesize=letter, leftMargin=0.75 * inch, rightMargin=0.75 * inch, topMargin=0.65 * inch, bottomMargin=0.65 * inch
    )
    styles = getSampleStyleSheet()
    body = ParagraphStyle("SepBody", parent=styles["Normal"], fontSize=10, leading=15, textColor=colors.HexColor("#1e293b"))

    story = _build_letterhead(
        company,
        [
            "<b>EMPLOYMENT VERIFICATION &amp; SEPARATION SUMMARY</b>",
            f"Employee ID: <b>{employee.get('employeeCode', '')}</b>",
            f"Separation Date: {offboarding.get('lastWorkingDay', '')}",
        ],
    )
    story.append(Paragraph("<b>CONFIRMATION OF EMPLOYMENT &amp; OFFBOARDING CLEARANCE</b>", body))
    story.append(Spacer(1, 0.18 * inch))
    story.append(
        Paragraph(
            f"This confirms that <b>{employee.get('firstName', '')} {employee.get('lastName', '')}</b> "
            f"(Employee ID: <b>{employee.get('employeeCode', '')}</b>) was employed with "
            f"<b>{company.get('legalEntityName', company.get('companyName', 'Northstar HR'))}</b> from "
            f"<b>{employee.get('dateOfJoining', '')}</b> through <b>{offboarding.get('lastWorkingDay', '')}</b> "
            f"in the role of <b>{employee.get('designation', '')}</b>.",
            body,
        )
    )
    story.append(Spacer(1, 0.18 * inch))

    cobra_status = "Issued / Dispatched" if offboarding.get("cobraNoticeSent") else "Scheduled within 14 days"
    final_pay_status = "Issued via ACH" if offboarding.get("finalPaycheckIssued") else "Scheduled per state final-pay law"
    pto_payout = _fmt_usd(offboarding.get("ptoPayoutAmount", 0))

    summary_tbl = Table(
        [
            ["US Offboarding Compliance Item", "Status / Value"],
            ["IT Asset & SSO Access Revocation", "Cleared" if offboarding.get("itClearance") else "Pending"],
            ["Finance & Corporate Expense Clearance", "Cleared" if offboarding.get("financeClearance") else "Pending"],
            ["HR & Benefits Administration Clearance", "Cleared" if offboarding.get("adminClearance") else "Pending"],
            ["COBRA Health Continuation Notice", cobra_status],
            ["Final Paycheck Status", final_pay_status],
            ["Accrued PTO Payout (USD)", pto_payout],
        ],
        colWidths=[4.2 * inch, 2.8 * inch],
    )
    summary_tbl.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#0f172a")),
                ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#cbd5e1")),
                ("PADDING", (0, 0), (-1, -1), 6),
            ]
        )
    )
    story.extend([summary_tbl, Spacer(1, 0.25 * inch)])
    story.append(
        Paragraph(
            "Your annual IRS Form W-2 will be made available electronically and mailed to your address on file by January 31 of the following tax year.",
            body,
        )
    )
    story.append(Spacer(1, 0.45 * inch))
    story.append(Paragraph(f"Authorized Representative,<br/><b>People Operations — {company.get('legalEntityName', '')}</b>", body))
    doc.build(story)
    return buf.getvalue()


def generate_w2_summary_pdf(
    employee: dict[str, Any],
    tax_summary: dict[str, Any],
    tax_year: str,
    company: dict[str, Any],
) -> bytes:
    buf = io.BytesIO()
    doc = SimpleDocTemplate(
        buf, pagesize=letter, leftMargin=0.75 * inch, rightMargin=0.75 * inch, topMargin=0.65 * inch, bottomMargin=0.65 * inch
    )
    styles = getSampleStyleSheet()
    ein = company.get("ein") or "84-3921048"
    story = _build_letterhead(
        company,
        [
            "<b>IRS FORM W-2 — WAGE &amp; TAX SUMMARY</b>",
            f"Tax Year: <b>{tax_year}</b>",
            f"Employer EIN: <b>{ein}</b>",
        ],
    )
    rows = [
        ["W-2 Box / Tax Particulars", "Amount / Value (USD)"],
        ["Employee", f"{employee.get('firstName', '')} {employee.get('lastName', '')} ({employee.get('employeeCode', '')})"],
        ["SSN (Masked) & Work State", f"{tax_summary.get('ssnMasked', '•••-••-0000')} | State: {tax_summary.get('workState', 'TX')}"],
        ["W-4 Filing Status", str(tax_summary.get("filingStatus", "SINGLE")).replace("_", " ")],
        ["Box 1 — Wages, Tips, Other Compensation", _fmt_usd(tax_summary.get("box1Wages", 0))],
        ["Box 2 — Federal Income Tax Withheld", _fmt_usd(tax_summary.get("ytdFederalTax", 0))],
        ["Box 3 — Social Security Wages", _fmt_usd(tax_summary.get("box3SsWages", 0))],
        ["Box 4 — Social Security Tax Withheld", _fmt_usd(tax_summary.get("ytdSocialSecurity", 0))],
        ["Box 5 — Medicare Wages and Tips", _fmt_usd(tax_summary.get("ytdGross", 0))],
        ["Box 6 — Medicare Tax Withheld", _fmt_usd(tax_summary.get("ytdMedicare", 0))],
        ["Box 12 (Code D) — 401(k) Elective Deferrals", _fmt_usd(tax_summary.get("ytd401k", 0))],
        ["Box 17 — State Income Tax Withheld", _fmt_usd(tax_summary.get("ytdStateTax", 0))],
        ["YTD Net Pay Deposited (ACH)", _fmt_usd(tax_summary.get("ytdNet", 0))],
    ]
    tbl = Table(rows, colWidths=[4.7 * inch, 2.3 * inch])
    tbl.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#0f172a")),
                ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                ("ALIGN", (1, 1), (1, -1), "RIGHT"),
                ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#cbd5e1")),
                ("PADDING", (0, 0), (-1, -1), 6),
            ]
        )
    )
    story.extend([tbl, Spacer(1, 0.3 * inch)])
    story.append(
        Paragraph(
            "Provisional IRS Form W-2 Wage and Tax Statement summary generated from Northstar HR payroll records.",
            ParagraphStyle("W2Note", parent=styles["Normal"], fontSize=8, textColor=colors.HexColor("#64748b")),
        )
    )
    doc.build(story)
    return buf.getvalue()
