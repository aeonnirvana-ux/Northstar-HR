"""
Dashboard KPIs, Departments, Employees CRUD, Onboarding Documents,
Offer Letters Pipeline, Leadership Hierarchy, and DOB-Encrypted Document Vault.
"""
from __future__ import annotations

import datetime
import math
import pathlib
import re
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import RedirectResponse, Response
from pydantic import BaseModel, Field

from backend.config import get_settings
from backend.db import fetch_all, fetch_one, get_db_cursor, now_utc_iso, now_utc_mysql, paginate_list, serialize_row
from backend.hris_logic import (
    ALL_DOC_TYPES,
    build_summary_pdf,
    format_dob_to_vault_password,
    generate_next_employee_code,
    generate_next_offer_id,
    hash_vault_password,
    is_safe_document_url,
    verify_vault_password,
)
from backend.jobs import enqueue_job, process_pending_jobs
from backend.pdf_generator import generate_offer_letter_pdf
from backend.routers.auth_governance import get_company_settings, get_policy_configuration
from backend.security import (
    UPLOADS_DIR,
    create_vault_session,
    deactivate_user_for_employee,
    get_current_user,
    get_direct_report_ids,
    get_valid_vault_session,
    is_hr_or_admin,
    persist_uploaded_file,
    read_document_blob,
    require_roles,
    revoke_vault_session,
    save_document_blob,
    sync_user_role_from_employee_rbac,
    write_audit_log,
)

router = APIRouter()


class DepartmentCreatePayload(BaseModel):
    code: str = Field(..., min_length=2, max_length=20)
    name: str = Field(..., min_length=2, max_length=100)
    costCenter: str = Field(..., min_length=2, max_length=40)


class DepartmentUpdatePayload(BaseModel):
    code: str | None = Field(default=None, min_length=2, max_length=20)
    name: str | None = Field(default=None, min_length=2, max_length=100)
    costCenter: str | None = Field(default=None, min_length=2, max_length=40)


class UploadedOnboardingDoc(BaseModel):
    docType: str
    fileName: str = Field(..., min_length=1, max_length=160)
    mimeType: str = Field(..., min_length=1, max_length=80)
    base64Data: str = Field(..., min_length=4)


class EmployeeCreatePayload(BaseModel):
    firstName: str = Field(..., min_length=1, max_length=80)
    lastName: str = Field(..., min_length=1, max_length=80)
    email: str = Field(..., min_length=3, max_length=150)
    phone: str = Field(..., min_length=5, max_length=30)
    dob: str
    gender: str
    designation: str = Field(..., min_length=2, max_length=120)
    departmentId: int = Field(..., gt=0)
    companyLevel: str
    reportingManagerId: int | None = None
    dateOfJoining: str
    employmentStatus: str = "ACTIVE"
    rbacRole: str = "EMPLOYEE"
    sourceOfferId: int | None = None
    documents: list[UploadedOnboardingDoc] | None = Field(default=None, max_length=12)


class EmployeeUpdatePayload(BaseModel):
    firstName: str | None = Field(default=None, min_length=1, max_length=80)
    lastName: str | None = Field(default=None, min_length=1, max_length=80)
    email: str | None = Field(default=None, min_length=3, max_length=150)
    phone: str | None = Field(default=None, min_length=5, max_length=30)
    dob: str | None = None
    gender: str | None = None
    designation: str | None = Field(default=None, min_length=2, max_length=120)
    departmentId: int | None = Field(default=None, gt=0)
    companyLevel: str | None = None
    reportingManagerId: int | None = None
    dateOfJoining: str | None = None
    employmentStatus: str | None = None
    rbacRole: str | None = None


class DocumentCreatePayload(BaseModel):
    docType: str
    documentName: str = Field(..., min_length=2, max_length=160)
    fileUrl: str = Field(..., min_length=1)
    remarks: str | None = Field(default=None, max_length=300)


class DocumentVerifyPayload(BaseModel):
    verificationStatus: str
    verifiedBy: int | None = None
    remarks: str | None = Field(default=None, max_length=300)


class OfferCreatePayload(BaseModel):
    candidateName: str = Field(..., min_length=2, max_length=120)
    candidateEmail: str = Field(..., min_length=3, max_length=150)
    phone: str = Field(..., min_length=5, max_length=30)
    designation: str = Field(..., min_length=2, max_length=120)
    departmentId: int = Field(..., gt=0)
    companyLevel: str
    reportingManagerId: int | None = None
    proposedCtcBase: float = Field(..., ge=0)
    hraAllowance: float = Field(0.0, ge=0)
    joiningDate: str
    offerExpiryDate: str
    offerStatus: str = "DRAFT"


class OfferUpdatePayload(BaseModel):
    candidateName: str | None = None
    candidateEmail: str | None = None
    phone: str | None = None
    designation: str | None = None
    departmentId: int | None = None
    companyLevel: str | None = None
    reportingManagerId: int | None = None
    proposedCtcBase: float | None = None
    hraAllowance: float | None = None
    joiningDate: str | None = None
    offerExpiryDate: str | None = None
    offerStatus: str | None = None


class LeadershipReassignPayload(BaseModel):
    reportingManagerId: int | None = None
    assignedReviewerId: int | None = None
    departmentHead: bool | None = None
    reportingManager: bool | None = None
    performanceReviewer: bool | None = None


class VaultUnlockPayload(BaseModel):
    password: str = Field(..., min_length=1, max_length=64)
    accessedBy: str = Field(default="HR Admin", max_length=120)


class VaultPassphraseUpdatePayload(BaseModel):
    currentPassword: str = Field(..., min_length=4, max_length=64)
    newPassphrase: str = Field(..., min_length=8, max_length=64)


class VaultUploadPayload(BaseModel):
    docType: str
    documentName: str = Field(..., min_length=1, max_length=160)
    mimeType: str = Field(..., min_length=1, max_length=80)
    base64Data: str = Field(..., min_length=4)
    remarks: str | None = Field(default=None, max_length=300)


# =============================================================================
# TAB 1: DASHBOARD KPIs & ANALYTICS
# =============================================================================
@router.get("/dashboard")
def get_dashboard(
    year: int = Query(default=0),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    target_year = year if 2000 <= year <= 2100 else datetime.date.today().year
    scoped_ids: list[int] | None = None
    if user["role"] == "EMPLOYEE":
        scoped_ids = [int(user["employeeId"])] if user["employeeId"] else [-1]
    elif user["role"] == "REPORTING_MANAGER":
        reports = get_direct_report_ids(user["employeeId"]) if user["employeeId"] else []
        scoped_ids = list({int(user["employeeId"]), *reports}) if user["employeeId"] else [-1]

    if scoped_ids is not None:
        ph = ",".join(["%s"] * len(scoped_ids))
        id_filter = f"WHERE deleted_at IS NULL AND id IN ({ph})"
        doc_filter = f"WHERE employee_id IN ({ph})"
        emp_join_filter = f"AND e.deleted_at IS NULL AND e.id IN ({ph})"
        exit_filter = f"AND employee_id IN ({ph})"
        pending_filter = f"AND e.deleted_at IS NULL AND doc.employee_id IN ({ph})"
        params: list[Any] = list(scoped_ids)
    else:
        id_filter = "WHERE deleted_at IS NULL"
        doc_filter = ""
        emp_join_filter = "AND e.deleted_at IS NULL"
        exit_filter = ""
        pending_filter = "AND e.deleted_at IS NULL"
        params = []

    kpi_row = fetch_one(
        f"""
        SELECT
          COUNT(*) AS totalRegistered,
          COALESCE(SUM(CASE WHEN employment_status = 'ACTIVE' THEN 1 ELSE 0 END), 0) AS totalActive,
          COALESCE(SUM(CASE WHEN employment_status = 'ON_NOTICE' THEN 1 ELSE 0 END), 0) AS totalOnNotice,
          COALESCE(SUM(CASE WHEN employment_status = 'EXITED' THEN 1 ELSE 0 END), 0) AS totalExited
        FROM employees {id_filter}
        """,
        params,
    ) or {"totalRegistered": 0, "totalActive": 0, "totalOnNotice": 0, "totalExited": 0}

    doc_row = fetch_one(
        f"""
        SELECT
          COALESCE(SUM(CASE WHEN verification_status = 'PENDING' THEN 1 ELSE 0 END), 0) AS pendingDocuments,
          COALESCE(SUM(CASE WHEN verification_status = 'VERIFIED' THEN 1 ELSE 0 END), 0) AS verifiedDocuments
        FROM employee_documents {doc_filter}
        """,
        params,
    ) or {"pendingDocuments": 0, "verifiedDocuments": 0}

    dept_dist = fetch_all(
        f"""
        SELECT
          d.id AS departmentId,
          d.code AS code,
          d.name AS department,
          COUNT(e.id) AS total,
          COALESCE(SUM(CASE WHEN e.employment_status = 'ACTIVE' THEN 1 ELSE 0 END), 0) AS active,
          COALESCE(SUM(CASE WHEN e.employment_status = 'ON_NOTICE' THEN 1 ELSE 0 END), 0) AS onNotice,
          COALESCE(SUM(CASE WHEN e.employment_status = 'EXITED' THEN 1 ELSE 0 END), 0) AS exited
        FROM departments d
        LEFT JOIN employees e ON e.department_id = d.id {emp_join_filter}
        WHERE d.deleted_at IS NULL
        GROUP BY d.id, d.code, d.name
        ORDER BY active DESC, d.name ASC
        """,
        params,
    )
    for row in dept_dist:
        for k in ("total", "active", "onNotice", "exited"):
            row[k] = int(row[k])

    hired_rows = fetch_all(
        f"""
        SELECT DATE_FORMAT(date_of_joining, '%Y-%m') AS ym, COUNT(*) AS cnt
        FROM employees {id_filter}
        GROUP BY ym
        """,
        params,
    )
    exit_rows = fetch_all(
        f"""
        SELECT DATE_FORMAT(last_working_day, '%Y-%m') AS ym, COUNT(*) AS cnt
        FROM offboarding_records
        WHERE status = 'COMPLETED' {exit_filter}
        GROUP BY ym
        """,
        params,
    )
    hired_map = {r["ym"]: int(r["cnt"]) for r in hired_rows}
    exit_map = {r["ym"]: int(r["cnt"]) for r in exit_rows}

    month_labels = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    monthly_trends = [
        {
            "month": label,
            "ym": f"{target_year}-{idx:02d}",
            "hired": hired_map.get(f"{target_year}-{idx:02d}", 0),
            "exited": exit_map.get(f"{target_year}-{idx:02d}", 0),
        }
        for idx, label in enumerate(month_labels, start=1)
    ]

    pending_verifications = fetch_all(
        f"""
        SELECT
          doc.id,
          doc.employee_id AS employeeId,
          e.employee_code AS employeeCode,
          CONCAT(e.first_name, ' ', e.last_name) AS employeeName,
          d.name AS departmentName,
          doc.doc_type AS docType,
          doc.document_name AS documentName,
          doc.file_url AS fileUrl,
          doc.verification_status AS verificationStatus,
          doc.remarks,
          doc.created_at AS createdAt
        FROM employee_documents doc
        INNER JOIN employees e ON e.id = doc.employee_id
        INNER JOIN departments d ON d.id = e.department_id
        WHERE doc.verification_status = 'PENDING' {pending_filter}
        ORDER BY doc.created_at DESC, doc.id DESC
        """,
        params,
    )

    return {
        "kpis": {
            "totalActive": int(kpi_row["totalActive"]),
            "totalOnNotice": int(kpi_row["totalOnNotice"]),
            "totalExited": int(kpi_row["totalExited"]),
            "totalRegistered": int(kpi_row["totalRegistered"]),
            "pendingDocuments": int(doc_row["pendingDocuments"]),
            "verifiedDocuments": int(doc_row["verifiedDocuments"]),
        },
        "departmentDistribution": dept_dist,
        "monthlyTrends": monthly_trends,
        "pendingVerifications": pending_verifications,
    }


# =============================================================================
# DEPARTMENTS & EMPLOYEES
# =============================================================================
@router.get("/departments")
def list_departments(_user: dict[str, Any] = Depends(get_current_user)) -> list[dict[str, Any]]:
    return fetch_all(
        """
        SELECT id, code, name, cost_center AS costCenter,
               created_at AS createdAt, updated_at AS updatedAt
        FROM departments
        WHERE deleted_at IS NULL
        ORDER BY name ASC
        """
    )


@router.post("/departments", status_code=201)
def create_department(
    payload: DepartmentCreatePayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    code = payload.code.strip().upper()
    name = payload.name.strip()
    cc = payload.costCenter.strip().upper()
    dup = fetch_one(
        "SELECT id FROM departments WHERE (UPPER(code) = %s OR LOWER(name) = %s) AND deleted_at IS NULL",
        (code, name.lower()),
    )
    if dup:
        raise HTTPException(status_code=409, detail="A department with this code or name already exists.")
    with get_db_cursor(dictionary=True) as (_, cursor):
        cursor.execute(
            "INSERT INTO departments (code, name, cost_center) VALUES (%s, %s, %s)",
            (code, name, cc),
        )
        dept_id = int(cursor.lastrowid)
        cursor.execute(
            "SELECT id, code, name, cost_center AS costCenter, created_at AS createdAt, updated_at AS updatedAt FROM departments WHERE id = %s",
            (dept_id,),
        )
        created = serialize_row(cursor.fetchone())
    write_audit_log(
        request=request,
        user=user,
        module="DEPARTMENTS",
        action_type="CREATE_DEPARTMENT",
        target_entity=f"{code} ({name})",
        change_summary=f"Created department {name} ({code}, cost center {cc}).",
    )
    return created


@router.patch("/departments/{dept_id}")
def update_department(
    dept_id: int,
    payload: DepartmentUpdatePayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    data = payload.model_dump(exclude_unset=True)
    if not data:
        raise HTTPException(status_code=400, detail="No department fields provided.")
    fields: list[str] = []
    values: list[Any] = []
    if "code" in data and data["code"]:
        fields.append("code = %s")
        values.append(data["code"].strip().upper())
    if "name" in data and data["name"]:
        fields.append("name = %s")
        values.append(data["name"].strip())
    if "costCenter" in data and data["costCenter"]:
        fields.append("cost_center = %s")
        values.append(data["costCenter"].strip().upper())
    fields.append("updated_at = CURRENT_TIMESTAMP")
    with get_db_cursor(dictionary=True) as (_, cursor):
        cursor.execute(
            f"UPDATE departments SET {', '.join(fields)} WHERE id = %s AND deleted_at IS NULL",
            [*values, dept_id],
        )
        cursor.execute(
            "SELECT id, code, name, cost_center AS costCenter, created_at AS createdAt, updated_at AS updatedAt FROM departments WHERE id = %s AND deleted_at IS NULL",
            (dept_id,),
        )
        updated = serialize_row(cursor.fetchone())
        if not updated:
            raise HTTPException(status_code=404, detail="Department not found.")
    write_audit_log(
        request=request,
        user=user,
        module="DEPARTMENTS",
        action_type="UPDATE_DEPARTMENT",
        target_entity=f"{updated['code']} ({updated['name']})",
        change_summary=f"Updated department #{dept_id} ({updated['name']}).",
    )
    return updated


@router.delete("/departments/{dept_id}")
def delete_department(
    dept_id: int,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    emp_cnt = fetch_one(
        "SELECT COUNT(*) AS cnt FROM employees WHERE department_id = %s AND deleted_at IS NULL",
        (dept_id,),
    )
    if emp_cnt and int(emp_cnt["cnt"]) > 0:
        raise HTTPException(
            status_code=409,
            detail=f"Cannot delete department while {emp_cnt['cnt']} employee(s) remain assigned to it.",
        )
    with get_db_cursor(dictionary=False) as (_, cursor):
        cursor.execute(
            "UPDATE departments SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = %s AND deleted_at IS NULL",
            (dept_id,),
        )
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="Department not found.")
    write_audit_log(
        request=request,
        user=user,
        module="DEPARTMENTS",
        action_type="ARCHIVE_DEPARTMENT",
        target_entity=f"department#{dept_id}",
        change_summary=f"Soft-deleted unused department #{dept_id}.",
    )
    return {"deleted": True, "id": dept_id}


@router.get("/employees/all")
def list_all_employees(user: dict[str, Any] = Depends(get_current_user)) -> list[dict[str, Any]]:
    only_self = user["role"] == "EMPLOYEE"
    return fetch_all(
        f"""
        SELECT
          e.id,
          e.employee_code AS employeeCode,
          e.first_name AS firstName,
          e.last_name AS lastName,
          e.designation,
          e.department_id AS departmentId,
          d.name AS departmentName,
          e.company_level AS companyLevel,
          e.employment_status AS employmentStatus,
          e.rbac_role AS rbacRole
        FROM employees e
        INNER JOIN departments d ON d.id = e.department_id
        WHERE e.deleted_at IS NULL {"AND e.id = %s" if only_self else ""}
        ORDER BY e.employee_code ASC
        """,
        (user["employeeId"] or -1,) if only_self else (),
    )


@router.get("/employees")
def list_employees_paginated(
    page: int = Query(default=1, ge=1),
    pageSize: int = Query(default=8, ge=1, le=50),
    search: str = Query(default=""),
    departmentId: int = Query(default=0),
    status: str = Query(default=""),
    level: str = Query(default=""),
    sortBy: str = Query(default="employeeCode"),
    sortOrder: str = Query(default="asc"),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    sort_map = {
        "employeeCode": "e.employee_code",
        "firstName": "e.first_name",
        "department": "d.name",
        "companyLevel": "e.company_level",
        "dateOfJoining": "e.date_of_joining",
        "employmentStatus": "e.employment_status",
    }
    order_col = sort_map.get(sortBy, "e.employee_code")
    order_dir = "DESC" if sortOrder.lower() == "desc" else "ASC"

    where: list[str] = ["e.deleted_at IS NULL"]
    params: list[Any] = []
    if user["role"] == "EMPLOYEE":
        where.append("e.id = %s")
        params.append(user["employeeId"] or -1)
    if search.strip():
        p = f"%{search.strip()}%"
        where.append(
            "(e.employee_code LIKE %s OR e.first_name LIKE %s OR e.last_name LIKE %s OR e.email LIKE %s OR e.designation LIKE %s)"
        )
        params.extend([p, p, p, p, p])
    if departmentId > 0:
        where.append("e.department_id = %s")
        params.append(departmentId)
    if status.strip() in ("ACTIVE", "ON_NOTICE", "EXITED"):
        where.append("e.employment_status = %s")
        params.append(status.strip())
    if level.strip() in ("L1", "L2", "L3", "L4", "L5", "L6"):
        where.append("e.company_level = %s")
        params.append(level.strip())

    where_sql = f"WHERE {' AND '.join(where)}" if where else ""
    count_row = fetch_one(f"SELECT COUNT(*) AS total FROM employees e {where_sql}", params) or {"total": 0}
    total = int(count_row["total"])
    offset = (page - 1) * pageSize

    items = fetch_all(
        f"""
        SELECT
          e.id,
          e.employee_code AS employeeCode,
          e.first_name AS firstName,
          e.last_name AS lastName,
          e.email,
          e.phone,
          e.dob,
          e.gender,
          e.designation,
          e.department_id AS departmentId,
          d.name AS departmentName,
          d.code AS departmentCode,
          e.company_level AS companyLevel,
          e.reporting_manager_id AS reportingManagerId,
          CASE WHEN m.id IS NOT NULL THEN CONCAT(m.first_name, ' ', m.last_name) ELSE NULL END AS reportingManagerName,
          e.date_of_joining AS dateOfJoining,
          e.employment_status AS employmentStatus,
          e.rbac_role AS rbacRole,
          (SELECT COUNT(*) FROM employee_documents doc WHERE doc.employee_id = e.id AND doc.verification_status = 'PENDING') AS pendingDocsCount,
          (SELECT COUNT(*) FROM employee_documents doc WHERE doc.employee_id = e.id) AS totalDocsCount
        FROM employees e
        INNER JOIN departments d ON d.id = e.department_id
        LEFT JOIN employees m ON m.id = e.reporting_manager_id
        {where_sql}
        ORDER BY {order_col} {order_dir}
        LIMIT %s OFFSET %s
        """,
        [*params, pageSize, offset],
    )
    return {
        "items": items,
        "total": total,
        "page": page,
        "pageSize": pageSize,
        "totalPages": max(1, math.ceil(total / pageSize)),
    }


@router.post("/employees", status_code=201)
def create_employee(
    payload: EmployeeCreatePayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", payload.dob):
        raise HTTPException(status_code=400, detail="DOB must be YYYY-MM-DD")
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", payload.dateOfJoining):
        raise HTTPException(status_code=400, detail="Date of joining must be YYYY-MM-DD")
    if payload.gender not in ("MALE", "FEMALE", "NON_BINARY", "PREFER_NOT_TO_SAY"):
        raise HTTPException(status_code=400, detail="Invalid gender")
    if payload.companyLevel not in ("L1", "L2", "L3", "L4", "L5", "L6"):
        raise HTTPException(status_code=400, detail="Invalid companyLevel")

    persisted_files: list[dict[str, Any]] = []
    if payload.documents:
        for doc in payload.documents:
            if doc.docType not in ALL_DOC_TYPES:
                raise HTTPException(status_code=400, detail=f"Invalid document type: {doc.docType}")
            try:
                saved = persist_uploaded_file(doc.fileName, doc.mimeType, doc.base64Data)
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            persisted_files.append({"docType": doc.docType, **saved})

    try:
        dob_pw = format_dob_to_vault_password(payload.dob)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    vault_hash = hash_vault_password(dob_pw)
    policy = get_policy_configuration()

    with get_db_cursor(dictionary=True) as (_, cursor):
        cursor.execute("SELECT employee_code FROM employees")
        existing_codes = [r["employee_code"] for r in cursor.fetchall()]
        next_code = generate_next_employee_code(existing_codes)

        cursor.execute(
            """
            INSERT INTO employees (
              employee_code, first_name, last_name, email, phone, dob, gender,
              designation, department_id, company_level, reporting_manager_id,
              date_of_joining, employment_status, rbac_role
            ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            """,
            (
                next_code,
                payload.firstName.strip(),
                payload.lastName.strip(),
                payload.email.strip(),
                payload.phone.strip(),
                payload.dob,
                payload.gender,
                payload.designation.strip(),
                payload.departmentId,
                payload.companyLevel,
                payload.reportingManagerId,
                payload.dateOfJoining,
                payload.employmentStatus,
                payload.rbacRole,
            ),
        )
        new_id = int(cursor.lastrowid)

        cursor.execute(
            """
            INSERT INTO leave_balances (
              employee_id, pto_leave, sick_leave, floating_leave, casual_leave, earned_leave
            ) VALUES (%s, %s, %s, %s, %s, %s)
            """,
            (
                new_id,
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
            (new_id, payload.reportingManagerId),
        )
        if payload.reportingManagerId:
            cursor.execute(
                """
                INSERT INTO leadership_roles (employee_id, reporting_manager, performance_reviewer)
                VALUES (%s, 1, 1)
                ON DUPLICATE KEY UPDATE reporting_manager = 1, updated_at = CURRENT_TIMESTAMP
                """,
                (payload.reportingManagerId,),
            )

        folder_id = f"VLT-{next_code}"
        cursor.execute(
            "INSERT INTO document_vault_folders (folder_id, employee_id, encryption_hash, is_locked) VALUES (%s, %s, %s, 1)",
            (folder_id, new_id, vault_hash),
        )

        if persisted_files:
            for pf in persisted_files:
                cursor.execute(
                    """
                    INSERT INTO employee_documents (
                      employee_id, doc_type, document_name, file_url, stored_filename, mime_type, file_size,
                      verification_status, remarks
                    ) VALUES (%s, %s, %s, '', %s, %s, %s, 'PENDING', 'Uploaded during employee registration')
                    """,
                    (new_id, pf["docType"], pf["safeOriginalName"], pf["storedFilename"], pf["mimeType"], pf["fileSize"]),
                )
                doc_id = int(cursor.lastrowid)
                cursor.execute(
                    "UPDATE employee_documents SET file_url = %s WHERE id = %s",
                    (f"/api/vault/documents/{doc_id}/file", doc_id),
                )
                save_document_blob(
                    cursor,
                    document_id=doc_id,
                    storage_key=pf["storedFilename"],
                    mime_type=pf["mimeType"],
                    buffer=pf["buffer"],
                )
        else:
            cursor.execute(
                """
                INSERT INTO employee_documents (
                  employee_id, doc_type, document_name, file_url, mime_type, verification_status, remarks
                ) VALUES (%s, 'OFFER_LETTER', %s, %s, 'application/pdf', 'PENDING', 'Auto-created during onboarding registration')
                """,
                (
                    new_id,
                    f"Offer Letter — {payload.lastName.strip()}.pdf",
                    f"https://vault.northstarhr.com/docs/{next_code.lower()}-offer.pdf",
                ),
            )

        if payload.sourceOfferId:
            cursor.execute(
                """
                UPDATE offer_letters
                SET offer_status = 'CONVERTED_TO_EMPLOYEE',
                    converted_employee_id = %s,
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = %s
                """,
                (new_id, payload.sourceOfferId),
            )

    created = {
        "id": new_id,
        "employeeCode": next_code,
        "vaultFolderId": folder_id,
        "uploadedDocumentsCount": len(persisted_files),
    }
    write_audit_log(
        request=request,
        user=user,
        module="EMPLOYEES",
        action_type="CREATE_EMPLOYEE",
        target_entity=f"{next_code} ({payload.firstName.strip()} {payload.lastName.strip()})",
        change_summary=(
            f"Onboarded {payload.firstName.strip()} {payload.lastName.strip()} as {payload.designation.strip()} "
            f"({payload.companyLevel}) with {len(persisted_files)} uploaded documents and vault folder {folder_id}."
        ),
    )
    return created


@router.patch("/employees/{employee_id}")
def update_employee(
    employee_id: int,
    payload: EmployeeUpdatePayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    if employee_id <= 0:
        raise HTTPException(status_code=400, detail="Invalid employee ID")
    data = payload.model_dump(exclude_unset=True)
    if data.get("reportingManagerId") == employee_id:
        raise HTTPException(status_code=400, detail="An employee cannot report to themselves.")

    col_map = {
        "firstName": "first_name",
        "lastName": "last_name",
        "email": "email",
        "phone": "phone",
        "dob": "dob",
        "gender": "gender",
        "designation": "designation",
        "departmentId": "department_id",
        "companyLevel": "company_level",
        "reportingManagerId": "reporting_manager_id",
        "dateOfJoining": "date_of_joining",
        "employmentStatus": "employment_status",
        "rbacRole": "rbac_role",
    }
    fields: list[str] = []
    values: list[Any] = []
    for k, col in col_map.items():
        if k in data:
            fields.append(f"{col} = %s")
            values.append(data[k])

    with get_db_cursor(dictionary=True) as (_, cursor):
        if fields:
            fields.append("updated_at = CURRENT_TIMESTAMP")
            cursor.execute(
                f"UPDATE employees SET {', '.join(fields)} WHERE id = %s",
                [*values, employee_id],
            )
            if cursor.rowcount == 0:
                cursor.execute("SELECT id FROM employees WHERE id = %s", (employee_id,))
                if not cursor.fetchone():
                    raise HTTPException(status_code=404, detail="Employee not found")
        if "dob" in data and data["dob"]:
            new_hash = hash_vault_password(format_dob_to_vault_password(data["dob"]))
            cursor.execute(
                "UPDATE document_vault_folders SET encryption_hash = %s, updated_at = CURRENT_TIMESTAMP WHERE employee_id = %s",
                (new_hash, employee_id),
            )
        if "rbacRole" in data and data["rbacRole"]:
            sync_user_role_from_employee_rbac(cursor, employee_id, data["rbacRole"])
        cursor.execute(
            """
            SELECT id, employee_code AS employeeCode, first_name AS firstName, last_name AS lastName,
                   email, phone, dob, gender, designation, department_id AS departmentId,
                   company_level AS companyLevel, reporting_manager_id AS reportingManagerId,
                   date_of_joining AS dateOfJoining, employment_status AS employmentStatus,
                   rbac_role AS rbacRole, created_at AS createdAt, updated_at AS updatedAt
            FROM employees WHERE id = %s AND deleted_at IS NULL
            """,
            (employee_id,),
        )
        updated = serialize_row(cursor.fetchone())
        if not updated:
            raise HTTPException(status_code=404, detail="Employee not found")

    write_audit_log(
        request=request,
        user=user,
        module="EMPLOYEES",
        action_type="UPDATE_EMPLOYEE",
        target_entity=f"{updated['employeeCode']} ({updated['firstName']} {updated['lastName']})",
        change_summary=f"Updated employee profile fields for {updated['employeeCode']}.",
    )
    return updated


@router.delete("/employees/{employee_id}")
def soft_delete_employee(
    employee_id: int,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    if employee_id <= 0:
        raise HTTPException(status_code=400, detail="Invalid employee ID")
    if user.get("employeeId") == employee_id:
        raise HTTPException(status_code=400, detail="You cannot archive your own active employee profile.")

    with get_db_cursor(dictionary=True) as (_, cursor):
        cursor.execute(
            "SELECT id, employee_code, first_name, last_name FROM employees WHERE id = %s AND deleted_at IS NULL",
            (employee_id,),
        )
        emp = cursor.fetchone()
        if not emp:
            raise HTTPException(status_code=404, detail="Employee not found")
        cursor.execute(
            """
            UPDATE employees
            SET deleted_at = CURRENT_TIMESTAMP, employment_status = 'EXITED', updated_at = CURRENT_TIMESTAMP
            WHERE id = %s
            """,
            (employee_id,),
        )
        revoked_users = deactivate_user_for_employee(cursor, employee_id)

    write_audit_log(
        request=request,
        user=user,
        module="EMPLOYEES",
        action_type="ARCHIVE_EMPLOYEE",
        target_entity=f"{emp['employee_code']} ({emp['first_name']} {emp['last_name']})",
        change_summary=(
            f"Soft-deleted employee {emp['employee_code']} and deactivated {revoked_users} linked login account(s)."
        ),
    )
    return {"archived": True, "id": employee_id, "usersDeactivated": revoked_users}


@router.get("/employees/{employee_id}/documents")
def list_employee_documents(
    employee_id: int,
    user: dict[str, Any] = Depends(get_current_user),
) -> list[dict[str, Any]]:
    if employee_id <= 0:
        raise HTTPException(status_code=400, detail="Invalid employee ID")
    if user["role"] == "EMPLOYEE" and user["employeeId"] != employee_id:
        raise HTTPException(status_code=403, detail="Access denied to another employee documents.")
    if user["role"] == "REPORTING_MANAGER":
        allowed = [user["employeeId"], *get_direct_report_ids(user["employeeId"])] if user["employeeId"] else []
        if employee_id not in allowed:
            raise HTTPException(status_code=403, detail="Managers can only view documents for direct reports.")

    return fetch_all(
        """
        SELECT
          doc.id,
          doc.employee_id AS employeeId,
          doc.doc_type AS docType,
          doc.document_name AS documentName,
          doc.file_url AS fileUrl,
          doc.verification_status AS verificationStatus,
          doc.verified_by AS verifiedBy,
          CASE WHEN v.id IS NOT NULL THEN CONCAT(v.first_name, ' ', v.last_name) ELSE NULL END AS verifiedByName,
          doc.remarks,
          doc.created_at AS createdAt,
          doc.updated_at AS updatedAt
        FROM employee_documents doc
        LEFT JOIN employees v ON v.id = doc.verified_by
        WHERE doc.employee_id = %s
        ORDER BY doc.created_at DESC, doc.id DESC
        """,
        (employee_id,),
    )


@router.post("/employees/{employee_id}/documents", status_code=201)
def add_employee_document(
    employee_id: int,
    payload: DocumentCreatePayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    if employee_id <= 0:
        raise HTTPException(status_code=400, detail="Invalid employee ID")
    if payload.docType not in ALL_DOC_TYPES:
        raise HTTPException(status_code=400, detail="Invalid docType")
    if not is_safe_document_url(payload.fileUrl):
        raise HTTPException(status_code=400, detail="Document URL must be a valid https://, http://, or relative / path")

    with get_db_cursor(dictionary=True) as (_, cursor):
        cursor.execute(
            """
            INSERT INTO employee_documents (
              employee_id, doc_type, document_name, file_url, verification_status, remarks
            ) VALUES (%s, %s, %s, %s, 'PENDING', %s)
            """,
            (employee_id, payload.docType, payload.documentName.strip(), payload.fileUrl.strip(), payload.remarks),
        )
        doc_id = int(cursor.lastrowid)
        cursor.execute(
            """
            SELECT id, employee_id AS employeeId, doc_type AS docType, document_name AS documentName,
                   file_url AS fileUrl, verification_status AS verificationStatus,
                   verified_by AS verifiedBy, remarks, created_at AS createdAt, updated_at AS updatedAt
            FROM employee_documents WHERE id = %s
            """,
            (doc_id,),
        )
        created = serialize_row(cursor.fetchone())

    write_audit_log(
        request=request,
        user=user,
        module="DOCUMENT_VAULT",
        action_type="ADD_DOCUMENT",
        target_entity=f"employee#{employee_id} / {payload.documentName.strip()}",
        change_summary=f'Added {payload.docType} document "{payload.documentName.strip()}".',
    )
    return created


@router.patch("/documents/{doc_id}/verify")
def verify_document(
    doc_id: int,
    payload: DocumentVerifyPayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    if doc_id <= 0:
        raise HTTPException(status_code=400, detail="Invalid document ID")
    if payload.verificationStatus not in ("PENDING", "VERIFIED", "REJECTED"):
        raise HTTPException(status_code=400, detail="Invalid verification status")

    verifier = payload.verifiedBy or user["employeeId"] or 2
    with get_db_cursor(dictionary=True) as (_, cursor):
        cursor.execute(
            """
            UPDATE employee_documents
            SET verification_status = %s, verified_by = %s, remarks = %s, updated_at = CURRENT_TIMESTAMP
            WHERE id = %s
            """,
            (payload.verificationStatus, verifier, payload.remarks, doc_id),
        )
        cursor.execute(
            """
            SELECT id, employee_id AS employeeId, doc_type AS docType, document_name AS documentName,
                   file_url AS fileUrl, verification_status AS verificationStatus,
                   verified_by AS verifiedBy, remarks, created_at AS createdAt, updated_at AS updatedAt
            FROM employee_documents WHERE id = %s
            """,
            (doc_id,),
        )
        updated = serialize_row(cursor.fetchone())
        if not updated:
            raise HTTPException(status_code=404, detail="Document not found")

    write_audit_log(
        request=request,
        user=user,
        module="DOCUMENT_VAULT",
        action_type="VERIFY_DOCUMENT",
        target_entity=f"document#{doc_id} ({updated['documentName']})",
        change_summary=f'Marked document "{updated["documentName"]}" as {payload.verificationStatus}.',
    )
    return updated


# =============================================================================
# OFFER LETTERS
# =============================================================================
@router.get("/offers")
def list_offers(
    status: str = Query(default=""),
    search: str = Query(default=""),
    paginated: bool = Query(default=False),
    page: int = Query(default=1, ge=1),
    pageSize: int = Query(default=25, ge=1, le=200),
    _user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> Any:
    where: list[str] = []
    params: list[Any] = []
    if status.strip() in ("DRAFT", "SENT", "ACCEPTED", "DECLINED", "CONVERTED_TO_EMPLOYEE"):
        where.append("o.offer_status = %s")
        params.append(status.strip())
    if search.strip():
        p = f"%{search.strip()}%"
        where.append("(o.offer_id LIKE %s OR o.candidate_name LIKE %s OR o.candidate_email LIKE %s OR o.designation LIKE %s)")
        params.extend([p, p, p, p])

    where_sql = f"WHERE {' AND '.join(where)}" if where else ""
    rows = fetch_all(
        f"""
        SELECT
          o.id,
          o.offer_id AS offerId,
          o.candidate_name AS candidateName,
          o.candidate_email AS candidateEmail,
          o.phone,
          o.designation,
          o.department_id AS departmentId,
          d.name AS departmentName,
          d.code AS departmentCode,
          o.company_level AS companyLevel,
          o.reporting_manager_id AS reportingManagerId,
          CASE WHEN m.id IS NOT NULL THEN CONCAT(m.first_name, ' ', m.last_name) ELSE NULL END AS reportingManagerName,
          m.designation AS reportingManagerDesignation,
          o.proposed_ctc_base AS proposedCtcBase,
          o.hra_allowance AS hraAllowance,
          o.joining_date AS joiningDate,
          o.offer_expiry_date AS offerExpiryDate,
          o.offer_status AS offerStatus,
          o.converted_employee_id AS convertedEmployeeId,
          ce.employee_code AS convertedEmployeeCode,
          o.generated_at AS generatedAt
        FROM offer_letters o
        INNER JOIN departments d ON d.id = o.department_id
        LEFT JOIN employees m ON m.id = o.reporting_manager_id
        LEFT JOIN employees ce ON ce.id = o.converted_employee_id
        {where_sql}
        ORDER BY o.generated_at DESC, o.id DESC
        """,
        params,
    )
    return paginate_list(rows, page, pageSize) if paginated else rows


@router.post("/offers", status_code=201)
def create_offer(
    payload: OfferCreatePayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    with get_db_cursor(dictionary=True) as (_, cursor):
        cursor.execute("SELECT offer_id FROM offer_letters")
        next_offer_id = generate_next_offer_id([r["offer_id"] for r in cursor.fetchall()])
        cursor.execute(
            """
            INSERT INTO offer_letters (
              offer_id, candidate_name, candidate_email, phone, designation, department_id,
              company_level, reporting_manager_id, proposed_ctc_base, hra_allowance,
              joining_date, offer_expiry_date, offer_status, generated_at
            ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, CURRENT_TIMESTAMP)
            """,
            (
                next_offer_id,
                payload.candidateName.strip(),
                payload.candidateEmail.strip(),
                payload.phone.strip(),
                payload.designation.strip(),
                payload.departmentId,
                payload.companyLevel,
                payload.reportingManagerId,
                payload.proposedCtcBase,
                payload.hraAllowance,
                payload.joiningDate,
                payload.offerExpiryDate,
                payload.offerStatus,
            ),
        )
        new_id = int(cursor.lastrowid)

    write_audit_log(
        request=request,
        user=user,
        module="OFFER_LETTERS",
        action_type="CREATE_OFFER",
        target_entity=f"{next_offer_id} ({payload.candidateName.strip()})",
        change_summary=f"Generated offer letter {next_offer_id} for {payload.candidateName.strip()} ({payload.designation.strip()}, {payload.companyLevel}).",
    )
    return {"id": new_id, "offerId": next_offer_id}


@router.patch("/offers/{offer_pk}")
def update_offer(
    offer_pk: int,
    payload: OfferUpdatePayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    if offer_pk <= 0:
        raise HTTPException(status_code=400, detail="Invalid offer ID")
    data = payload.model_dump(exclude_unset=True)
    col_map = {
        "candidateName": "candidate_name",
        "candidateEmail": "candidate_email",
        "phone": "phone",
        "designation": "designation",
        "departmentId": "department_id",
        "companyLevel": "company_level",
        "reportingManagerId": "reporting_manager_id",
        "proposedCtcBase": "proposed_ctc_base",
        "hraAllowance": "hra_allowance",
        "joiningDate": "joining_date",
        "offerExpiryDate": "offer_expiry_date",
        "offerStatus": "offer_status",
    }
    fields: list[str] = []
    values: list[Any] = []
    for k, col in col_map.items():
        if k in data:
            fields.append(f"{col} = %s")
            values.append(data[k])
    if not fields:
        raise HTTPException(status_code=400, detail="No fields provided for update")
    fields.append("updated_at = CURRENT_TIMESTAMP")

    with get_db_cursor(dictionary=False) as (_, cursor):
        cursor.execute(f"UPDATE offer_letters SET {', '.join(fields)} WHERE id = %s", [*values, offer_pk])
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="Offer letter not found")

    write_audit_log(
        request=request,
        user=user,
        module="OFFER_LETTERS",
        action_type="UPDATE_OFFER",
        target_entity=f"offer_letters#{offer_pk}",
        change_summary=f"Updated offer letter #{offer_pk}" + (f" status to {data['offerStatus']}." if "offerStatus" in data else "."),
    )
    return {"id": offer_pk, "updated": True}


@router.get("/offers/{offer_pk}/pdf")
def download_offer_pdf(
    offer_pk: int,
    _user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
):
    offer = fetch_one(
        """
        SELECT o.id, o.offer_id AS offerId, o.candidate_name AS candidateName,
               o.candidate_email AS candidateEmail, o.designation, o.company_level AS companyLevel,
               o.proposed_ctc_base AS proposedCtcBase, o.hra_allowance AS hraAllowance,
               o.joining_date AS joiningDate, o.offer_expiry_date AS offerExpiryDate,
               o.offer_status AS offerStatus, d.name AS departmentName
        FROM offer_letters o
        INNER JOIN departments d ON d.id = o.department_id
        WHERE o.id = %s
        """,
        (offer_pk,),
    )
    if not offer:
        raise HTTPException(status_code=404, detail="Offer letter not found.")
    company = get_company_settings()
    pdf_bytes = generate_offer_letter_pdf(offer, company)
    filename = f"{offer['offerId']}.pdf"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.post("/offers/{offer_pk}/send")
def send_offer_email(
    offer_pk: int,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    offer = fetch_one(
        """
        SELECT o.id, o.offer_id AS offerId, o.candidate_name AS candidateName,
               o.candidate_email AS candidateEmail, o.designation, o.company_level AS companyLevel,
               o.proposed_ctc_base AS proposedCtcBase, o.hra_allowance AS hraAllowance,
               o.joining_date AS joiningDate, o.offer_expiry_date AS offerExpiryDate,
               d.name AS departmentName
        FROM offer_letters o
        INNER JOIN departments d ON d.id = o.department_id
        WHERE o.id = %s
        """,
        (offer_pk,),
    )
    if not offer:
        raise HTTPException(status_code=404, detail="Offer letter not found.")
    with get_db_cursor(dictionary=False) as (_, cursor):
        cursor.execute(
            "UPDATE offer_letters SET offer_status = 'SENT', updated_at = CURRENT_TIMESTAMP WHERE id = %s",
            (offer_pk,),
        )
    company = get_company_settings()
    settings = get_settings()
    html = (
        f"<p>Dear <b>{offer['candidateName']}</b>,</p>"
        f"<p>Please find your formal offer of employment (Ref: <b>{offer['offerId']}</b>) for the role of "
        f"<b>{offer['designation']}</b> ({offer['departmentName']}) at <b>{company['legalEntityName']}</b>.</p>"
        f"<p>Joining Date: {offer['joiningDate']} | Valid Until: {offer['offerExpiryDate']}</p>"
        f"<p><a href=\"{settings.app_base_url.rstrip('/')}/offers\">Review Offer Portal</a></p>"
    )
    enqueue_job(
        "SEND_EMAIL",
        {
            "to_email": offer["candidateEmail"],
            "subject": f"Offer of Employment — {offer['designation']} ({offer['offerId']})",
            "html_body": html,
        },
    )
    process_pending_jobs(limit=5)
    write_audit_log(
        request=request,
        user=user,
        module="OFFER_LETTERS",
        action_type="SEND_OFFER_EMAIL",
        target_entity=f"{offer['offerId']} ({offer['candidateEmail']})",
        change_summary=f"Dispatched formal offer {offer['offerId']} to {offer['candidateEmail']} and marked SENT.",
    )
    return {"sent": True, "offerId": offer["offerId"], "candidateEmail": offer["candidateEmail"]}


# =============================================================================
# LEADERSHIP & ORG HIERARCHY
# =============================================================================
@router.get("/leadership/overview")
def leadership_overview(
    _user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER", "REPORTING_MANAGER")),
) -> dict[str, Any]:
    raw_matrix = fetch_all(
        """
        SELECT
          e.id,
          e.employee_code AS employeeCode,
          CONCAT(e.first_name, ' ', e.last_name) AS employeeName,
          e.designation,
          e.department_id AS departmentId,
          d.name AS departmentName,
          d.code AS departmentCode,
          e.company_level AS companyLevel,
          e.employment_status AS employmentStatus,
          e.reporting_manager_id AS reportingManagerId,
          CASE WHEN m.id IS NOT NULL THEN CONCAT(m.first_name, ' ', m.last_name) ELSE NULL END AS reportingManagerName,
          m.employee_code AS reportingManagerCode,
          COALESCE(lr.department_head, 0) AS departmentHead,
          COALESCE(lr.reporting_manager, 0) AS reportingManager,
          COALESCE(lr.performance_reviewer, 0) AS performanceReviewer,
          COALESCE(
            lr.assigned_reviewer_id,
            (SELECT pr.reviewer_id FROM performance_reviews pr WHERE pr.employee_id = e.id ORDER BY pr.id DESC LIMIT 1)
          ) AS assignedReviewerId,
          (SELECT COUNT(*) FROM employees dr WHERE dr.reporting_manager_id = e.id AND dr.employment_status != 'EXITED') AS directReportsCount,
          (SELECT COUNT(*) FROM leadership_roles lr2
             INNER JOIN employees e2 ON e2.id = lr2.employee_id
             WHERE lr2.assigned_reviewer_id = e.id AND e2.employment_status != 'EXITED') AS assignedRevieweesCount
        FROM employees e
        INNER JOIN departments d ON d.id = e.department_id
        LEFT JOIN employees m ON m.id = e.reporting_manager_id
        LEFT JOIN leadership_roles lr ON lr.employee_id = e.id
        WHERE e.deleted_at IS NULL
        ORDER BY e.company_level DESC, e.employee_code ASC
        """
    )

    by_id = {int(r["id"]): r for r in raw_matrix}
    dept_head_by_dept: dict[int, dict[str, Any]] = {}
    for r in raw_matrix:
        if r["departmentHead"] == 1 and r["employmentStatus"] != "EXITED" and r["departmentId"] not in dept_head_by_dept:
            dept_head_by_dept[r["departmentId"]] = {
                "id": r["id"],
                "name": r["employeeName"],
                "code": r["employeeCode"],
            }

    matrix: list[dict[str, Any]] = []
    for r in raw_matrix:
        rev = by_id.get(int(r["assignedReviewerId"])) if r.get("assignedReviewerId") else None
        dh = dept_head_by_dept.get(r["departmentId"])
        matrix.append(
            {
                **r,
                "departmentHead": bool(r["departmentHead"]),
                "reportingManager": bool(r["reportingManager"]) or int(r["directReportsCount"]) > 0,
                "performanceReviewer": bool(r["performanceReviewer"]) or int(r["assignedRevieweesCount"]) > 0,
                "assignedReviewerName": rev["employeeName"] if rev else None,
                "assignedReviewerCode": rev["employeeCode"] if rev else None,
                "departmentHeadId": dh["id"] if dh else None,
                "departmentHeadName": dh["name"] if dh else None,
            }
        )

    key_people = [
        m
        for m in matrix
        if m["employmentStatus"] != "EXITED"
        and (m["departmentHead"] or m["reportingManager"] or m["performanceReviewer"])
    ]
    return {"keyPeople": key_people, "matrix": matrix}


@router.patch("/leadership/reassign/{employee_id}")
def reassign_leadership(
    employee_id: int,
    payload: LeadershipReassignPayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, bool]:
    if employee_id <= 0:
        raise HTTPException(status_code=400, detail="Invalid employee ID")
    data = payload.model_dump(exclude_unset=True)
    if data.get("reportingManagerId") == employee_id:
        raise HTTPException(status_code=400, detail="An employee cannot report to themselves.")
    if data.get("assignedReviewerId") == employee_id:
        raise HTTPException(status_code=400, detail="An employee cannot be their own performance reviewer.")

    with get_db_cursor(dictionary=True) as (_, cursor):
        cursor.execute("SELECT id FROM employees WHERE id = %s", (employee_id,))
        if not cursor.fetchone():
            raise HTTPException(status_code=404, detail="Employee not found")

        if "reportingManagerId" in data:
            cursor.execute(
                "UPDATE employees SET reporting_manager_id = %s, updated_at = CURRENT_TIMESTAMP WHERE id = %s",
                (data["reportingManagerId"], employee_id),
            )

        cursor.execute(
            """
            INSERT IGNORE INTO leadership_roles (
              employee_id, department_head, reporting_manager, performance_reviewer, assigned_reviewer_id
            ) VALUES (%s, 0, 0, 0, %s)
            """,
            (employee_id, data.get("assignedReviewerId")),
        )

        if "assignedReviewerId" in data:
            cursor.execute(
                "UPDATE leadership_roles SET assigned_reviewer_id = %s, updated_at = CURRENT_TIMESTAMP WHERE employee_id = %s",
                (data["assignedReviewerId"], employee_id),
            )
            if data["assignedReviewerId"] is not None:
                cursor.execute(
                    "UPDATE performance_reviews SET reviewer_id = %s, updated_at = CURRENT_TIMESTAMP WHERE employee_id = %s AND status != 'FINALIZED'",
                    (data["assignedReviewerId"], employee_id),
                )
                cursor.execute(
                    """
                    INSERT INTO leadership_roles (employee_id, performance_reviewer)
                    VALUES (%s, 1)
                    ON DUPLICATE KEY UPDATE performance_reviewer = 1, updated_at = CURRENT_TIMESTAMP
                    """,
                    (data["assignedReviewerId"],),
                )

        if data.get("reportingManagerId"):
            cursor.execute(
                """
                INSERT INTO leadership_roles (employee_id, reporting_manager)
                VALUES (%s, 1)
                ON DUPLICATE KEY UPDATE reporting_manager = 1, updated_at = CURRENT_TIMESTAMP
                """,
                (data["reportingManagerId"],),
            )

        for field_name, col_name in (
            ("departmentHead", "department_head"),
            ("reportingManager", "reporting_manager"),
            ("performanceReviewer", "performance_reviewer"),
        ):
            if field_name in data and data[field_name] is not None:
                cursor.execute(
                    f"UPDATE leadership_roles SET {col_name} = %s, updated_at = CURRENT_TIMESTAMP WHERE employee_id = %s",
                    (1 if data[field_name] else 0, employee_id),
                )

    write_audit_log(
        request=request,
        user=user,
        module="LEADERSHIP",
        action_type="REASSIGN_HIERARCHY",
        target_entity=f"employee#{employee_id}",
        change_summary=f"Updated leadership/reporting assignment for employee #{employee_id}.",
    )
    return {"updated": True}


# =============================================================================
# ENCRYPTED DOCUMENT VAULT (DOB DDMMYYYY GATE)
# =============================================================================
@router.get("/vault/folders")
def list_vault_folders(
    search: str = Query(default=""),
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER", "EMPLOYEE")),
) -> list[dict[str, Any]]:
    where: list[str] = ["e.deleted_at IS NULL"]
    params: list[Any] = []
    if user["role"] == "EMPLOYEE":
        if not user["employeeId"]:
            return []
        where.append("vf.employee_id = %s")
        params.append(user["employeeId"])
    if search.strip():
        p = f"%{search.strip()}%"
        where.append("(e.employee_code LIKE %s OR e.first_name LIKE %s OR e.last_name LIKE %s OR d.name LIKE %s)")
        params.extend([p, p, p, p])

    where_sql = f"WHERE {' AND '.join(where)}" if where else ""
    rows = fetch_all(
        f"""
        SELECT
          vf.id,
          vf.folder_id AS folderId,
          vf.employee_id AS employeeId,
          e.employee_code AS employeeCode,
          CONCAT(e.first_name, ' ', e.last_name) AS employeeName,
          e.designation,
          d.name AS departmentName,
          e.employment_status AS employmentStatus,
          vf.is_locked AS isLocked,
          vf.last_accessed_by AS lastAccessedBy,
          vf.last_accessed_at AS lastAccessedAt,
          (SELECT COUNT(*) FROM employee_documents doc WHERE doc.employee_id = e.id) AS documentCount,
          (SELECT COUNT(*) FROM employee_documents doc WHERE doc.employee_id = e.id AND doc.verification_status = 'PENDING') AS pendingCount,
          (SELECT COUNT(*) FROM employee_documents doc WHERE doc.employee_id = e.id AND doc.verification_status = 'VERIFIED') AS verifiedCount
        FROM document_vault_folders vf
        INNER JOIN employees e ON e.id = vf.employee_id
        INNER JOIN departments d ON d.id = e.department_id
        {where_sql}
        ORDER BY e.employee_code ASC
        """,
        params,
    )
    return [{**r, "isLocked": True} for r in rows]


@router.post("/vault/folders/{folder_pk}/unlock")
def unlock_vault_folder(
    folder_pk: int,
    payload: VaultUnlockPayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER", "EMPLOYEE")),
) -> dict[str, Any]:
    if folder_pk <= 0:
        raise HTTPException(status_code=400, detail="Invalid folder ID")

    folder = fetch_one(
        """
        SELECT vf.id, vf.folder_id AS folderId, vf.employee_id AS employeeId,
               vf.encryption_hash AS encryptionHash,
               e.employee_code AS employeeCode, CONCAT(e.first_name, ' ', e.last_name) AS employeeName,
               d.name AS departmentName, e.designation
        FROM document_vault_folders vf
        INNER JOIN employees e ON e.id = vf.employee_id
        INNER JOIN departments d ON d.id = e.department_id
        WHERE vf.id = %s
        """,
        (folder_pk,),
    )
    if not folder:
        raise HTTPException(status_code=404, detail="Vault folder not found")
    if not is_hr_or_admin(user) and int(folder["employeeId"]) != user["employeeId"]:
        raise HTTPException(status_code=403, detail="You can only unlock your own encrypted document folder.")
    if not verify_vault_password(payload.password, folder["encryptionHash"]):
        raise HTTPException(
            status_code=401,
            detail="Incorrect passcode. Enter the employee Date of Birth strictly in MMDDYYYY format.",
        )

    actor_label = f"{user['displayName']} ({user['role'].replace('_', ' ')})"
    accessed_mysql = now_utc_mysql()
    accessed_iso = now_utc_iso()
    with get_db_cursor(dictionary=False) as (_, cursor):
        cursor.execute(
            """
            UPDATE document_vault_folders
            SET is_locked = 0, last_accessed_by = %s, last_accessed_at = %s, updated_at = CURRENT_TIMESTAMP
            WHERE id = %s
            """,
            (actor_label, accessed_mysql, folder_pk),
        )

    unlock_token = create_vault_session(int(folder["id"]), int(folder["employeeId"]), int(user["userId"]))

    write_audit_log(
        request=request,
        user=user,
        module="DOCUMENT_VAULT",
        action_type="UNLOCK_FOLDER",
        target_entity=f"{folder['folderId']} ({folder['employeeName']})",
        change_summary=f"Unlocked encrypted DOB-protected vault folder for {folder['employeeName']} ({folder['employeeCode']}).",
    )

    documents = fetch_all(
        """
        SELECT
          doc.id,
          doc.employee_id AS employeeId,
          doc.doc_type AS docType,
          doc.document_name AS documentName,
          doc.file_url AS fileUrl,
          doc.mime_type AS mimeType,
          doc.file_size AS fileSize,
          doc.verification_status AS verificationStatus,
          doc.verified_by AS verifiedBy,
          CASE WHEN v.id IS NOT NULL THEN CONCAT(v.first_name, ' ', v.last_name) ELSE NULL END AS verifiedByName,
          doc.remarks,
          doc.created_at AS createdAt
        FROM employee_documents doc
        LEFT JOIN employees v ON v.id = doc.verified_by
        WHERE doc.employee_id = %s
        ORDER BY doc.created_at DESC, doc.id DESC
        """,
        (folder["employeeId"],),
    )

    return {
        "unlockToken": unlock_token,
        "folder": {
            "id": folder["id"],
            "folderId": folder["folderId"],
            "employeeId": folder["employeeId"],
            "employeeCode": folder["employeeCode"],
            "employeeName": folder["employeeName"],
            "departmentName": folder["departmentName"],
            "designation": folder["designation"],
            "isLocked": False,
            "lastAccessedBy": actor_label,
            "lastAccessedAt": accessed_iso,
        },
        "documents": documents,
    }


@router.post("/vault/folders/{folder_pk}/lock")
def lock_vault_folder(
    folder_pk: int,
    request: Request,
    _user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER", "EMPLOYEE")),
) -> dict[str, bool]:
    if folder_pk <= 0:
        raise HTTPException(status_code=400, detail="Invalid folder ID")
    revoke_vault_session(request, folder_id=folder_pk)
    with get_db_cursor(dictionary=False) as (_, cursor):
        cursor.execute(
            "UPDATE document_vault_folders SET is_locked = 1, updated_at = CURRENT_TIMESTAMP WHERE id = %s",
            (folder_pk,),
        )
    return {"locked": True}


@router.post("/vault/folders/{folder_pk}/passphrase")
def update_vault_folder_passphrase(
    folder_pk: int,
    payload: VaultPassphraseUpdatePayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER", "EMPLOYEE")),
) -> dict[str, Any]:
    """Replaces the default DOB unlock key with a strong custom vault passphrase."""
    if folder_pk <= 0:
        raise HTTPException(status_code=400, detail="Invalid folder ID")
    folder = fetch_one(
        """
        SELECT vf.id, vf.folder_id AS folderId, vf.employee_id AS employeeId,
               vf.encryption_hash AS encryptionHash,
               e.employee_code AS employeeCode, CONCAT(e.first_name, ' ', e.last_name) AS employeeName
        FROM document_vault_folders vf
        INNER JOIN employees e ON e.id = vf.employee_id
        WHERE vf.id = %s
        """,
        (folder_pk,),
    )
    if not folder:
        raise HTTPException(status_code=404, detail="Vault folder not found")
    if not is_hr_or_admin(user) and int(folder["employeeId"]) != user["employeeId"]:
        raise HTTPException(status_code=403, detail="You can only update the passphrase for your own vault folder.")
    if not verify_vault_password(payload.currentPassword, folder["encryptionHash"]):
        raise HTTPException(status_code=401, detail="Current vault password is incorrect.")

    new_hash = hash_vault_password(payload.newPassphrase.strip())
    with get_db_cursor(dictionary=False) as (_, cursor):
        cursor.execute(
            "UPDATE document_vault_folders SET encryption_hash = %s, is_locked = 1, updated_at = CURRENT_TIMESTAMP WHERE id = %s",
            (new_hash, folder_pk),
        )
    revoke_vault_session(request, folder_id=folder_pk)

    write_audit_log(
        request=request,
        user=user,
        module="DOCUMENT_VAULT",
        action_type="UPDATE_VAULT_PASSPHRASE",
        target_entity=f"{folder['folderId']} ({folder['employeeName']})",
        change_summary=f"Rotated encrypted vault folder passphrase for {folder['employeeName']} ({folder['employeeCode']}).",
    )
    return {"updated": True, "folderId": folder["folderId"]}


@router.post("/vault/folders/{folder_pk}/documents", status_code=201)
def upload_vault_document(
    folder_pk: int,
    payload: VaultUploadPayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER", "EMPLOYEE")),
) -> dict[str, Any]:
    if folder_pk <= 0:
        raise HTTPException(status_code=400, detail="Invalid folder ID")
    session = get_valid_vault_session(request)
    if not session or session["folderId"] != folder_pk:
        raise HTTPException(status_code=401, detail="Vault folder is locked. Unlock with employee DOB first.")
    if not is_hr_or_admin(user) and session["employeeId"] != user["employeeId"]:
        raise HTTPException(status_code=403, detail="You can only upload documents into your own vault folder.")
    if payload.docType not in ALL_DOC_TYPES:
        raise HTTPException(status_code=400, detail="Invalid docType")

    try:
        saved = persist_uploaded_file(payload.documentName, payload.mimeType, payload.base64Data)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    with get_db_cursor(dictionary=True) as (_, cursor):
        cursor.execute(
            """
            INSERT INTO employee_documents (
              employee_id, doc_type, document_name, file_url, stored_filename, mime_type, file_size,
              verification_status, remarks
            ) VALUES (%s, %s, %s, '', %s, %s, %s, 'PENDING', %s)
            """,
            (
                session["employeeId"],
                payload.docType,
                saved["safeOriginalName"],
                saved["storedFilename"],
                saved["mimeType"],
                saved["fileSize"],
                payload.remarks or "Uploaded via Encrypted Document Vault",
            ),
        )
        doc_id = int(cursor.lastrowid)
        cursor.execute(
            "UPDATE employee_documents SET file_url = %s WHERE id = %s",
            (f"/api/vault/documents/{doc_id}/file", doc_id),
        )
        save_document_blob(
            cursor,
            document_id=doc_id,
            storage_key=saved["storedFilename"],
            mime_type=saved["mimeType"],
            buffer=saved["buffer"],
        )
        cursor.execute(
            """
            SELECT id, employee_id AS employeeId, doc_type AS docType, document_name AS documentName,
                   file_url AS fileUrl, mime_type AS mimeType, file_size AS fileSize,
                   verification_status AS verificationStatus, remarks, created_at AS createdAt
            FROM employee_documents WHERE id = %s
            """,
            (doc_id,),
        )
        created = serialize_row(cursor.fetchone())

    write_audit_log(
        request=request,
        user=user,
        module="DOCUMENT_VAULT",
        action_type="UPLOAD_DOCUMENT",
        target_entity=f"employee#{session['employeeId']} / {saved['safeOriginalName']}",
        change_summary=f"Uploaded {payload.docType} ({saved['safeOriginalName']}, {saved['fileSize']} bytes) into MySQL document_blobs storage.",
    )
    return created


@router.get("/vault/documents/{doc_id}/file")
def serve_vault_document_file(
    doc_id: int,
    request: Request,
    download: str = Query(default="0"),
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER", "EMPLOYEE")),
):
    if doc_id <= 0:
        raise HTTPException(status_code=400, detail="Invalid document ID")
    session = get_valid_vault_session(request)
    if not session:
        raise HTTPException(status_code=401, detail="Vault access denied. Unlock folder first.")

    doc = fetch_one(
        """
        SELECT doc.id, doc.employee_id AS employeeId, doc.doc_type AS docType,
               doc.document_name AS documentName, doc.stored_filename AS storedFilename,
               doc.mime_type AS mimeType, doc.verification_status AS verificationStatus,
               doc.remarks, doc.created_at AS createdAt,
               e.employee_code AS employeeCode, CONCAT(e.first_name, ' ', e.last_name) AS employeeName
        FROM employee_documents doc
        INNER JOIN employees e ON e.id = doc.employee_id
        WHERE doc.id = %s
        """,
        (doc_id,),
    )
    if not doc or int(doc["employeeId"]) != session["employeeId"]:
        raise HTTPException(status_code=404, detail="Document not found in this unlocked folder.")
    if not is_hr_or_admin(user) and int(doc["employeeId"]) != user["employeeId"]:
        raise HTTPException(status_code=403, detail="Access denied to another employee document.")

    disposition = "attachment" if download == "1" else "inline"
    safe_name = re.sub(r"[^a-zA-Z0-9._ -]", "_", doc["documentName"])
    common_headers = {"X-Content-Type-Options": "nosniff", "Cache-Control": "no-store"}

    blob = read_document_blob(doc["id"])
    if blob:
        if blob.get("presignedUrl"):
            return RedirectResponse(url=blob["presignedUrl"], status_code=302, headers=common_headers)
        return Response(
            content=blob["buffer"],
            media_type=blob["mimeType"] or "application/octet-stream",
            headers={**common_headers, "Content-Disposition": f'{disposition}; filename="{safe_name}"'},
        )

    if doc.get("storedFilename"):
        target = (UPLOADS_DIR / pathlib.Path(doc["storedFilename"]).name).resolve()
        if UPLOADS_DIR in target.parents and target.exists():
            return Response(
                content=target.read_bytes(),
                media_type=doc.get("mimeType") or "application/octet-stream",
                headers={**common_headers, "Content-Disposition": f'{disposition}; filename="{safe_name}"'},
            )

    company = get_company_settings()
    pdf_bytes = build_summary_pdf(
        [
            f"{company['companyName'].upper()} — ENCRYPTED DOCUMENT VAULT RECORD",
            "----------------------------------------------------------------------",
            f"Legal Entity: {company['legalEntityName']}",
            f"Employee: {doc['employeeName']} ({doc['employeeCode']})",
            f"Document Title: {doc['documentName']}",
            f"Document Category: {doc['docType'].replace('_', ' ')}",
            f"Verification Status: {doc['verificationStatus']}",
            f"Recorded At: {doc['createdAt']}",
            f"Remarks: {doc.get('remarks') or 'Standard HR compliance filing'}",
            " ",
            "This verified vault copy was generated securely from the normalized MySQL archive.",
        ]
    )
    pdf_name = safe_name if safe_name.lower().endswith(".pdf") else f"{safe_name}.pdf"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={**common_headers, "Content-Disposition": f'{disposition}; filename="{pdf_name}"'},
    )
