"""
Hardware Assets, Software Licenses, RBAC Role Updates,
Performance Reviews & KPIs, and ACID Offboarding Workflow routes.
"""
from __future__ import annotations

import calendar
import datetime
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field

from backend.db import fetch_all, fetch_one, get_db_cursor, now_utc_iso, now_utc_mysql, paginate_list, serialize_row
from backend.hris_logic import can_complete_offboarding, mask_sensitive_identifier
from backend.pdf_generator import generate_separation_summary_pdf
from backend.routers.auth_governance import get_company_settings
from backend.security import (
    deactivate_user_for_employee,
    get_assigned_reviewee_ids,
    get_current_user,
    get_direct_report_ids,
    require_roles,
    sync_user_role_from_employee_rbac,
    write_audit_log,
)

router = APIRouter()


class AssetCreatePayload(BaseModel):
    assetTag: str = Field(..., min_length=3, max_length=40)
    category: str
    modelName: str = Field(..., min_length=2, max_length=120)
    serialNumber: str = Field(..., min_length=3, max_length=80)
    assignedToEmployeeId: int | None = None
    conditionStatus: str = "EXCELLENT"


class AssetUpdatePayload(BaseModel):
    assignedToEmployeeId: int | None = None
    conditionStatus: str | None = None
    allocationStatus: str | None = None


class LicenseCreatePayload(BaseModel):
    softwareName: str = Field(..., min_length=2, max_length=100)
    vendor: str = Field(..., min_length=2, max_length=100)
    licenseKey: str = Field(..., min_length=4, max_length=80)
    monthlyCost: float = Field(..., ge=0)
    assignedToEmployeeId: int | None = None


class LicenseUpdatePayload(BaseModel):
    assignedToEmployeeId: int | None = None
    status: str | None = None


class RbacUpdatePayload(BaseModel):
    rbacRole: str


class KpiInput(BaseModel):
    title: str = Field(..., min_length=2, max_length=120)
    targetMetric: str = Field(..., min_length=1, max_length=80)
    achievedMetric: str = Field(..., min_length=1, max_length=80)
    weightPct: int = Field(..., ge=1, le=100)
    score: float = Field(..., ge=1.0, le=5.0)


class ReviewCreatePayload(BaseModel):
    employeeId: int = Field(..., gt=0)
    reviewerId: int = Field(..., gt=0)
    cycleName: str = Field(..., min_length=2, max_length=60)
    cycleType: str
    kpiScore: float = Field(..., ge=1.0, le=5.0)
    selfReviewNotes: str = Field(..., min_length=3, max_length=1000)
    managerFeedback: str = Field(..., min_length=3, max_length=1000)
    promotionRecommended: bool = False
    status: str = "SUBMITTED"
    kpis: list[KpiInput] | None = None


class ReviewUpdatePayload(BaseModel):
    kpiScore: float | None = Field(default=None, ge=1.0, le=5.0)
    selfReviewNotes: str | None = Field(default=None, min_length=3, max_length=1000)
    managerFeedback: str | None = Field(default=None, min_length=3, max_length=1000)
    promotionRecommended: bool | None = None
    status: str | None = None


class OffboardingCreatePayload(BaseModel):
    employeeId: int = Field(..., gt=0)
    exitType: str
    resignationDate: str
    lastWorkingDay: str
    exitReason: str = Field(..., min_length=3, max_length=500)


class OffboardingClearancePayload(BaseModel):
    itClearance: bool | None = None
    financeClearance: bool | None = None
    adminClearance: bool | None = None
    cobraNoticeSent: bool | None = None
    finalPaycheckIssued: bool | None = None


# =============================================================================
# ASSETS, LICENSES & RBAC
# =============================================================================
@router.get("/assets")
def list_assets(
    paginated: bool = Query(default=False),
    page: int = Query(default=1, ge=1),
    pageSize: int = Query(default=50, ge=1, le=200),
    user: dict[str, Any] = Depends(get_current_user),
) -> Any:
    where: list[str] = []
    params: list[Any] = []
    if user["role"] == "EMPLOYEE":
        where.append("a.assigned_to_employee_id = %s")
        params.append(user["employeeId"] or -1)
    elif user["role"] == "REPORTING_MANAGER":
        ids = list({user["employeeId"], *get_direct_report_ids(user["employeeId"])}) if user["employeeId"] else [-1]
        ph = ",".join(["%s"] * len(ids))
        where.append(f"a.assigned_to_employee_id IN ({ph})")
        params.extend(ids)

    where_sql = f"WHERE {' AND '.join(where)}" if where else ""
    rows = fetch_all(
        f"""
        SELECT
          a.id,
          a.asset_tag AS assetTag,
          a.category,
          a.model_name AS modelName,
          a.serial_number AS serialNumber,
          a.assigned_to_employee_id AS assignedToEmployeeId,
          CASE WHEN e.id IS NOT NULL THEN CONCAT(e.first_name, ' ', e.last_name) ELSE NULL END AS assignedEmployeeName,
          e.employee_code AS assignedEmployeeCode,
          a.assigned_date AS assignedDate,
          a.condition_status AS conditionStatus,
          a.allocation_status AS allocationStatus
        FROM company_assets a
        LEFT JOIN employees e ON e.id = a.assigned_to_employee_id
        {where_sql}
        ORDER BY a.asset_tag ASC
        """,
        params,
    )
    return paginate_list(rows, page, pageSize) if paginated else rows


@router.post("/assets", status_code=201)
def create_asset(
    payload: AssetCreatePayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    is_assigned = bool(payload.assignedToEmployeeId)
    today = now_utc_iso()[:10]
    with get_db_cursor(dictionary=True) as (_, cursor):
        cursor.execute(
            """
            INSERT INTO company_assets (
              asset_tag, category, model_name, serial_number, assigned_to_employee_id,
              assigned_date, condition_status, allocation_status
            ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
            """,
            (
                payload.assetTag.strip().upper(),
                payload.category,
                payload.modelName.strip(),
                payload.serialNumber.strip().upper(),
                payload.assignedToEmployeeId,
                today if is_assigned else None,
                payload.conditionStatus,
                "ASSIGNED" if is_assigned else "AVAILABLE",
            ),
        )
        aid = int(cursor.lastrowid)
        cursor.execute(
            """
            SELECT id, asset_tag AS assetTag, category, model_name AS modelName,
                   serial_number AS serialNumber, assigned_to_employee_id AS assignedToEmployeeId,
                   assigned_date AS assignedDate, condition_status AS conditionStatus,
                   allocation_status AS allocationStatus
            FROM company_assets WHERE id = %s
            """,
            (aid,),
        )
        created = serialize_row(cursor.fetchone())

    write_audit_log(
        request=request,
        user=user,
        module="ASSETS",
        action_type="CREATE_ASSET",
        target_entity=created["assetTag"],
        change_summary=f"Registered hardware asset {created['assetTag']} ({payload.modelName.strip()}).",
    )
    return created


@router.patch("/assets/{asset_id}")
def update_asset(
    asset_id: int,
    payload: AssetUpdatePayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    if asset_id <= 0:
        raise HTTPException(status_code=400, detail="Invalid asset ID")
    data = payload.model_dump(exclude_unset=True)
    fields: list[str] = []
    values: list[Any] = []
    today = now_utc_iso()[:10]

    if "assignedToEmployeeId" in data:
        emp_id = data["assignedToEmployeeId"]
        fields.append("assigned_to_employee_id = %s")
        values.append(emp_id)
        fields.append("assigned_date = %s")
        values.append(today if emp_id else None)
        if "allocationStatus" not in data:
            fields.append("allocation_status = %s")
            values.append("ASSIGNED" if emp_id else "RETURNED")
    if "conditionStatus" in data and data["conditionStatus"] is not None:
        fields.append("condition_status = %s")
        values.append(data["conditionStatus"])
    if "allocationStatus" in data and data["allocationStatus"] is not None:
        fields.append("allocation_status = %s")
        values.append(data["allocationStatus"])

    with get_db_cursor(dictionary=True) as (_, cursor):
        if fields:
            fields.append("updated_at = CURRENT_TIMESTAMP")
            cursor.execute(f"UPDATE company_assets SET {', '.join(fields)} WHERE id = %s", [*values, asset_id])
        cursor.execute(
            """
            SELECT id, asset_tag AS assetTag, category, model_name AS modelName,
                   serial_number AS serialNumber, assigned_to_employee_id AS assignedToEmployeeId,
                   assigned_date AS assignedDate, condition_status AS conditionStatus,
                   allocation_status AS allocationStatus
            FROM company_assets WHERE id = %s
            """,
            (asset_id,),
        )
        updated = serialize_row(cursor.fetchone())
        if not updated:
            raise HTTPException(status_code=404, detail="Asset not found")

    write_audit_log(
        request=request,
        user=user,
        module="ASSETS",
        action_type="UPDATE_ASSET",
        target_entity=updated["assetTag"],
        change_summary=f"Updated asset {updated['assetTag']} allocation status to {updated['allocationStatus']}.",
    )
    return updated


@router.get("/licenses")
def list_licenses(
    paginated: bool = Query(default=False),
    page: int = Query(default=1, ge=1),
    pageSize: int = Query(default=50, ge=1, le=200),
    user: dict[str, Any] = Depends(get_current_user),
) -> Any:
    where: list[str] = []
    params: list[Any] = []
    if user["role"] == "EMPLOYEE":
        where.append("l.assigned_to_employee_id = %s")
        params.append(user["employeeId"] or -1)
    elif user["role"] == "REPORTING_MANAGER":
        ids = list({user["employeeId"], *get_direct_report_ids(user["employeeId"])}) if user["employeeId"] else [-1]
        ph = ",".join(["%s"] * len(ids))
        where.append(f"l.assigned_to_employee_id IN ({ph})")
        params.extend(ids)

    where_sql = f"WHERE {' AND '.join(where)}" if where else ""
    rows = fetch_all(
        f"""
        SELECT
          l.id,
          l.software_name AS softwareName,
          l.vendor,
          l.license_key_masked AS licenseKeyMasked,
          l.monthly_cost AS monthlyCost,
          l.assigned_to_employee_id AS assignedToEmployeeId,
          CASE WHEN e.id IS NOT NULL THEN CONCAT(e.first_name, ' ', e.last_name) ELSE NULL END AS assignedEmployeeName,
          e.employee_code AS assignedEmployeeCode,
          l.status,
          l.assigned_date AS assignedDate
        FROM software_licenses l
        LEFT JOIN employees e ON e.id = l.assigned_to_employee_id
        {where_sql}
        ORDER BY l.software_name ASC, l.id ASC
        """,
        params,
    )
    return paginate_list(rows, page, pageSize) if paginated else rows


@router.post("/licenses", status_code=201)
def create_license(
    payload: LicenseCreatePayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    is_assigned = bool(payload.assignedToEmployeeId)
    today = now_utc_iso()[:10]
    with get_db_cursor(dictionary=True) as (_, cursor):
        cursor.execute(
            """
            INSERT INTO software_licenses (
              software_name, vendor, license_key_masked, monthly_cost,
              assigned_to_employee_id, status, assigned_date
            ) VALUES (%s, %s, %s, %s, %s, %s, %s)
            """,
            (
                payload.softwareName.strip(),
                payload.vendor.strip(),
                mask_sensitive_identifier(payload.licenseKey, 4),
                payload.monthlyCost,
                payload.assignedToEmployeeId,
                "ACTIVE" if is_assigned else "AVAILABLE",
                today if is_assigned else None,
            ),
        )
        lid = int(cursor.lastrowid)
        cursor.execute(
            """
            SELECT id, software_name AS softwareName, vendor, license_key_masked AS licenseKeyMasked,
                   monthly_cost AS monthlyCost, assigned_to_employee_id AS assignedToEmployeeId,
                   status, assigned_date AS assignedDate
            FROM software_licenses WHERE id = %s
            """,
            (lid,),
        )
        created = serialize_row(cursor.fetchone())

    write_audit_log(
        request=request,
        user=user,
        module="ASSETS",
        action_type="CREATE_LICENSE",
        target_entity=f"{payload.softwareName.strip()} ({payload.vendor.strip()})",
        change_summary=f"Added {payload.softwareName.strip()} license seat.",
    )
    return created


@router.patch("/licenses/{license_id}")
def update_license(
    license_id: int,
    payload: LicenseUpdatePayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    if license_id <= 0:
        raise HTTPException(status_code=400, detail="Invalid license ID")
    data = payload.model_dump(exclude_unset=True)
    fields: list[str] = []
    values: list[Any] = []
    today = now_utc_iso()[:10]

    assigned_val = data.get("assignedToEmployeeId") if "assignedToEmployeeId" in data else None
    status_val = data.get("status")

    if status_val in ("REVOKED", "AVAILABLE"):
        fields.extend(["status = %s", "assigned_to_employee_id = NULL", "assigned_date = NULL"])
        values.append(status_val)
    else:
        if "assignedToEmployeeId" in data:
            fields.extend(["assigned_to_employee_id = %s", "assigned_date = %s"])
            values.extend([assigned_val, today if assigned_val else None])
            if status_val is None:
                fields.append("status = %s")
                values.append("ACTIVE" if assigned_val else "REVOKED")
        if status_val is not None:
            fields.append("status = %s")
            values.append(status_val)

    with get_db_cursor(dictionary=True) as (_, cursor):
        if fields:
            fields.append("updated_at = CURRENT_TIMESTAMP")
            cursor.execute(f"UPDATE software_licenses SET {', '.join(fields)} WHERE id = %s", [*values, license_id])
        cursor.execute(
            """
            SELECT id, software_name AS softwareName, vendor, license_key_masked AS licenseKeyMasked,
                   monthly_cost AS monthlyCost, assigned_to_employee_id AS assignedToEmployeeId,
                   status, assigned_date AS assignedDate
            FROM software_licenses WHERE id = %s
            """,
            (license_id,),
        )
        updated = serialize_row(cursor.fetchone())
        if not updated:
            raise HTTPException(status_code=404, detail="License not found")

    write_audit_log(
        request=request,
        user=user,
        module="ASSETS",
        action_type="UPDATE_LICENSE",
        target_entity=f"license#{license_id} ({updated['softwareName']})",
        change_summary=f"Updated {updated['softwareName']} license seat status to {updated['status']}.",
    )
    return updated


@router.patch("/rbac/{employee_id}")
def update_rbac_role(
    employee_id: int,
    payload: RbacUpdatePayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    if employee_id <= 0:
        raise HTTPException(status_code=400, detail="Invalid employee ID")
    if payload.rbacRole not in ("ADMIN", "HR_MANAGER", "TEAM_LEAD", "EMPLOYEE"):
        raise HTTPException(status_code=400, detail="Invalid RBAC role")

    with get_db_cursor(dictionary=True) as (_, cursor):
        cursor.execute(
            "UPDATE employees SET rbac_role = %s, updated_at = CURRENT_TIMESTAMP WHERE id = %s AND deleted_at IS NULL",
            (payload.rbacRole, employee_id),
        )
        sync_user_role_from_employee_rbac(cursor, employee_id, payload.rbacRole)
        cursor.execute(
            """
            SELECT id, employee_code AS employeeCode, first_name AS firstName, last_name AS lastName,
                   rbac_role AS rbacRole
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
        module="SECURITY",
        action_type="UPDATE_RBAC_ROLE",
        target_entity=f"{updated['employeeCode']} ({updated['firstName']} {updated['lastName']})",
        change_summary=f"Changed employee access role to {payload.rbacRole}.",
    )
    return updated


# =============================================================================
# PERFORMANCE REVIEWS & KPIs
# =============================================================================
@router.get("/performance/reviews")
def list_performance_reviews(
    paginated: bool = Query(default=False),
    page: int = Query(default=1, ge=1),
    pageSize: int = Query(default=50, ge=1, le=200),
    user: dict[str, Any] = Depends(get_current_user),
) -> Any:
    where: list[str] = ["e.deleted_at IS NULL"]
    params: list[Any] = []
    if user["role"] == "EMPLOYEE":
        where.append("pr.employee_id = %s")
        params.append(user["employeeId"] or -1)
    elif user["role"] == "REPORTING_MANAGER":
        reviewees = (
            list({user["employeeId"], *get_assigned_reviewee_ids(user["employeeId"])})
            if user["employeeId"]
            else [-1]
        )
        ph = ",".join(["%s"] * len(reviewees))
        where.append(f"(pr.employee_id IN ({ph}) OR pr.reviewer_id = %s)")
        params.extend([*reviewees, user["employeeId"] or -1])

    where_sql = f"WHERE {' AND '.join(where)}" if where else ""
    reviews = fetch_all(
        f"""
        SELECT
          pr.id,
          pr.employee_id AS employeeId,
          e.employee_code AS employeeCode,
          CONCAT(e.first_name, ' ', e.last_name) AS employeeName,
          e.designation,
          d.name AS departmentName,
          e.company_level AS companyLevel,
          pr.reviewer_id AS reviewerId,
          CONCAT(r.first_name, ' ', r.last_name) AS reviewerName,
          pr.cycle_name AS cycleName,
          pr.cycle_type AS cycleType,
          pr.kpi_score AS kpiScore,
          pr.self_review_notes AS selfReviewNotes,
          pr.manager_feedback AS managerFeedback,
          pr.promotion_recommended AS promotionRecommended,
          pr.status,
          pr.created_at AS createdAt
        FROM performance_reviews pr
        INNER JOIN employees e ON e.id = pr.employee_id
        INNER JOIN departments d ON d.id = e.department_id
        INNER JOIN employees r ON r.id = pr.reviewer_id
        {where_sql}
        ORDER BY pr.created_at DESC, pr.id DESC
        """,
        params,
    )

    all_kpis = fetch_all(
        """
        SELECT id, review_id AS reviewId, employee_id AS employeeId,
               title, target_metric AS targetMetric, achieved_metric AS achievedMetric,
               weight_pct AS weightPct, score
        FROM kpis
        ORDER BY weight_pct DESC, id ASC
        """
    )
    by_rev: dict[int, list[dict[str, Any]]] = {}
    for k in all_kpis:
        by_rev.setdefault(int(k["reviewId"]), []).append(k)

    result_rows = [
        {**rev, "promotionRecommended": bool(rev["promotionRecommended"]), "kpis": by_rev.get(int(rev["id"]), [])}
        for rev in reviews
    ]
    return paginate_list(result_rows, page, pageSize) if paginated else result_rows


@router.post("/performance/reviews", status_code=201)
def create_performance_review(
    payload: ReviewCreatePayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER", "REPORTING_MANAGER")),
) -> dict[str, int]:
    if user["role"] == "REPORTING_MANAGER":
        assigned = get_assigned_reviewee_ids(user["employeeId"]) if user["employeeId"] else []
        if payload.employeeId not in assigned:
            raise HTTPException(
                status_code=403,
                detail="Reporting Managers can only submit reviews for their assigned reviewees or direct reports.",
            )

    eff_reviewer = int(user["employeeId"]) if (user["role"] == "REPORTING_MANAGER" and user["employeeId"]) else payload.reviewerId
    if payload.employeeId == eff_reviewer:
        raise HTTPException(status_code=400, detail="Employee and reviewer must be different people.")

    with get_db_cursor(dictionary=False) as (_, cursor):
        cursor.execute(
            """
            INSERT INTO performance_reviews (
              employee_id, reviewer_id, cycle_name, cycle_type, kpi_score,
              self_review_notes, manager_feedback, promotion_recommended, status
            ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
            """,
            (
                payload.employeeId,
                eff_reviewer,
                payload.cycleName.strip(),
                payload.cycleType,
                payload.kpiScore,
                payload.selfReviewNotes.strip(),
                payload.managerFeedback.strip(),
                1 if payload.promotionRecommended else 0,
                payload.status,
            ),
        )
        review_id = int(cursor.lastrowid)
        if payload.kpis:
            for kpi in payload.kpis:
                cursor.execute(
                    """
                    INSERT INTO kpis (review_id, employee_id, title, target_metric, achieved_metric, weight_pct, score)
                    VALUES (%s, %s, %s, %s, %s, %s, %s)
                    """,
                    (
                        review_id,
                        payload.employeeId,
                        kpi.title.strip(),
                        kpi.targetMetric.strip(),
                        kpi.achievedMetric.strip(),
                        kpi.weightPct,
                        kpi.score,
                    ),
                )

    write_audit_log(
        request=request,
        user=user,
        module="PERFORMANCE",
        action_type="CREATE_REVIEW",
        target_entity=f"review#{review_id} (employee#{payload.employeeId})",
        change_summary=f"Submitted {payload.cycleName} review (score {payload.kpiScore}/5.0) for employee #{payload.employeeId}.",
    )
    return {"id": review_id}


@router.patch("/performance/reviews/{review_id}")
def update_performance_review(
    review_id: int,
    payload: ReviewUpdatePayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER", "REPORTING_MANAGER")),
) -> dict[str, Any]:
    if review_id <= 0:
        raise HTTPException(status_code=400, detail="Invalid review ID")

    if user["role"] == "REPORTING_MANAGER":
        existing = fetch_one("SELECT employee_id, reviewer_id FROM performance_reviews WHERE id = %s", (review_id,))
        if not existing:
            raise HTTPException(status_code=404, detail="Performance review not found")
        assigned = get_assigned_reviewee_ids(user["employeeId"]) if user["employeeId"] else []
        if int(existing["reviewer_id"]) != user["employeeId"] and int(existing["employee_id"]) not in assigned:
            raise HTTPException(status_code=403, detail="You can only update reviews for your assigned reviewees.")

    data = payload.model_dump(exclude_unset=True)
    fields: list[str] = []
    values: list[Any] = []
    if "kpiScore" in data:
        fields.append("kpi_score = %s")
        values.append(data["kpiScore"])
    if "selfReviewNotes" in data:
        fields.append("self_review_notes = %s")
        values.append(data["selfReviewNotes"])
    if "managerFeedback" in data:
        fields.append("manager_feedback = %s")
        values.append(data["managerFeedback"])
    if "promotionRecommended" in data:
        fields.append("promotion_recommended = %s")
        values.append(1 if data["promotionRecommended"] else 0)
    if "status" in data:
        fields.append("status = %s")
        values.append(data["status"])

    with get_db_cursor(dictionary=True) as (_, cursor):
        if fields:
            fields.append("updated_at = CURRENT_TIMESTAMP")
            cursor.execute(f"UPDATE performance_reviews SET {', '.join(fields)} WHERE id = %s", [*values, review_id])
        cursor.execute(
            """
            SELECT id, employee_id AS employeeId, reviewer_id AS reviewerId,
                   cycle_name AS cycleName, cycle_type AS cycleType, kpi_score AS kpiScore,
                   self_review_notes AS selfReviewNotes, manager_feedback AS managerFeedback,
                   promotion_recommended AS promotionRecommended, status
            FROM performance_reviews WHERE id = %s
            """,
            (review_id,),
        )
        updated = serialize_row(cursor.fetchone())
        if not updated:
            raise HTTPException(status_code=404, detail="Performance review not found")
        updated["promotionRecommended"] = bool(updated["promotionRecommended"])

    write_audit_log(
        request=request,
        user=user,
        module="PERFORMANCE",
        action_type="UPDATE_REVIEW",
        target_entity=f"review#{review_id}",
        change_summary=f"Updated performance review #{review_id}" + (f" status to {data['status']}." if "status" in data else "."),
    )
    return updated


# =============================================================================
# OFFBOARDING & ATOMIC ACID COMPLETION
# =============================================================================
@router.get("/offboarding")
def list_offboarding(
    _user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> list[dict[str, Any]]:
    rows = fetch_all(
        """
        SELECT
          o.id,
          o.employee_id AS employeeId,
          e.employee_code AS employeeCode,
          CONCAT(e.first_name, ' ', e.last_name) AS employeeName,
          e.designation,
          d.name AS departmentName,
          e.employment_status AS employmentStatus,
          o.exit_type AS exitType,
          o.resignation_date AS resignationDate,
          o.last_working_day AS lastWorkingDay,
          o.exit_reason AS exitReason,
          o.it_clearance AS itClearance,
          o.finance_clearance AS financeClearance,
          o.admin_clearance AS adminClearance,
          o.cobra_notice_sent AS cobraNoticeSent,
          o.final_paycheck_issued AS finalPaycheckIssued,
          o.pto_payout_amount AS ptoPayoutAmount,
          o.status,
          o.completed_at AS completedAt,
          (SELECT COUNT(*) FROM company_assets a WHERE a.assigned_to_employee_id = o.employee_id) AS assignedAssetsCount,
          (SELECT COUNT(*) FROM software_licenses l WHERE l.assigned_to_employee_id = o.employee_id AND l.status = 'ACTIVE') AS activeLicensesCount
        FROM offboarding_records o
        INNER JOIN employees e ON e.id = o.employee_id
        INNER JOIN departments d ON d.id = e.department_id
        ORDER BY CASE WHEN o.status = 'IN_PROGRESS' THEN 0 ELSE 1 END, o.last_working_day ASC
        """
    )
    return [
        {
            **r,
            "itClearance": bool(r["itClearance"]),
            "financeClearance": bool(r["financeClearance"]),
            "adminClearance": bool(r["adminClearance"]),
            "cobraNoticeSent": bool(r.get("cobraNoticeSent", False)),
            "finalPaycheckIssued": bool(r.get("finalPaycheckIssued", False)),
        }
        for r in rows
    ]


@router.post("/offboarding", status_code=201)
def initiate_offboarding(
    payload: OffboardingCreatePayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, int]:
    with get_db_cursor(dictionary=True) as (_, cursor):
        cursor.execute("SELECT id, employment_status FROM employees WHERE id = %s FOR UPDATE", (payload.employeeId,))
        emp = cursor.fetchone()
        if not emp:
            raise HTTPException(status_code=404, detail="Employee not found")
        if emp["employment_status"] == "EXITED":
            raise HTTPException(status_code=400, detail="Employee has already exited the organization.")

        cursor.execute(
            """
            INSERT INTO offboarding_records (
              employee_id, exit_type, resignation_date, last_working_day, exit_reason,
              it_clearance, finance_clearance, admin_clearance, status
            ) VALUES (%s, %s, %s, %s, %s, 0, 0, 0, 'IN_PROGRESS')
            """,
            (payload.employeeId, payload.exitType, payload.resignationDate, payload.lastWorkingDay, payload.exitReason.strip()),
        )
        oid = int(cursor.lastrowid)
        cursor.execute(
            "UPDATE employees SET employment_status = 'ON_NOTICE', updated_at = CURRENT_TIMESTAMP WHERE id = %s",
            (payload.employeeId,),
        )

    write_audit_log(
        request=request,
        user=user,
        module="OFFBOARDING",
        action_type="INITIATE_OFFBOARDING",
        target_entity=f"employee#{payload.employeeId} ({payload.exitType})",
        change_summary=f"Initiated {payload.exitType} offboarding for employee #{payload.employeeId}; last working day {payload.lastWorkingDay}.",
    )
    return {"id": oid}


@router.patch("/offboarding/{offboarding_id}/clearance")
def update_offboarding_clearance(
    offboarding_id: int,
    payload: OffboardingClearancePayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    if offboarding_id <= 0:
        raise HTTPException(status_code=400, detail="Invalid offboarding ID")
    data = payload.model_dump(exclude_unset=True)
    fields: list[str] = []
    values: list[Any] = []
    for key, col in (
        ("itClearance", "it_clearance"),
        ("financeClearance", "finance_clearance"),
        ("adminClearance", "admin_clearance"),
        ("cobraNoticeSent", "cobra_notice_sent"),
        ("finalPaycheckIssued", "final_paycheck_issued"),
    ):
        if key in data and data[key] is not None:
            fields.append(f"{col} = %s")
            values.append(1 if data[key] else 0)

    with get_db_cursor(dictionary=True) as (_, cursor):
        cursor.execute(
            "SELECT id FROM offboarding_records WHERE id = %s AND status = 'IN_PROGRESS' FOR UPDATE",
            (offboarding_id,),
        )
        if not cursor.fetchone():
            raise HTTPException(status_code=404, detail="Active offboarding record not found")

        if fields:
            fields.append("updated_at = CURRENT_TIMESTAMP")
            cursor.execute(
                f"UPDATE offboarding_records SET {', '.join(fields)} WHERE id = %s AND status = 'IN_PROGRESS'",
                [*values, offboarding_id],
            )
        cursor.execute(
            """
            SELECT id, employee_id AS employeeId, exit_type AS exitType,
                   resignation_date AS resignationDate, last_working_day AS lastWorkingDay,
                   exit_reason AS exitReason, it_clearance AS itClearance,
                   finance_clearance AS financeClearance, admin_clearance AS adminClearance,
                   cobra_notice_sent AS cobraNoticeSent, final_paycheck_issued AS finalPaycheckIssued,
                   pto_payout_amount AS ptoPayoutAmount,
                   status, completed_at AS completedAt
            FROM offboarding_records WHERE id = %s
            """,
            (offboarding_id,),
        )
        updated = serialize_row(cursor.fetchone())
        updated["itClearance"] = bool(updated["itClearance"])
        updated["financeClearance"] = bool(updated["financeClearance"])
        updated["adminClearance"] = bool(updated["adminClearance"])
        updated["cobraNoticeSent"] = bool(updated.get("cobraNoticeSent", False))
        updated["finalPaycheckIssued"] = bool(updated.get("finalPaycheckIssued", False))

    write_audit_log(
        request=request,
        user=user,
        module="OFFBOARDING",
        action_type="UPDATE_CLEARANCE",
        target_entity=f"offboarding#{offboarding_id}",
        change_summary=(
            f"Updated offboarding clearances for record #{offboarding_id} "
            f"(IT={updated['itClearance']}, Finance={updated['financeClearance']}, Admin={updated['adminClearance']})."
        ),
    )
    return updated


@router.post("/offboarding/{offboarding_id}/complete")
def complete_offboarding(
    offboarding_id: int,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    if offboarding_id <= 0:
        raise HTTPException(status_code=400, detail="Invalid offboarding ID")

    with get_db_cursor(dictionary=True) as (_, cursor):
        cursor.execute(
            """
            SELECT id, employee_id, it_clearance, finance_clearance, admin_clearance, status
            FROM offboarding_records WHERE id = %s FOR UPDATE
            """,
            (offboarding_id,),
        )
        rec = cursor.fetchone()
        if not rec:
            raise HTTPException(status_code=404, detail="Offboarding record not found")
        if rec["status"] == "COMPLETED":
            raise HTTPException(status_code=409, detail="Offboarding is already completed.")
        if not can_complete_offboarding(rec["it_clearance"], rec["finance_clearance"], rec["admin_clearance"]):
            raise HTTPException(
                status_code=400,
                detail="All three department clearances (IT, Finance, Admin) must be verified before completing offboarding.",
            )

        emp_id = int(rec["employee_id"])
        cursor.execute(
            "UPDATE offboarding_records SET status = 'COMPLETED', completed_at = %s, updated_at = CURRENT_TIMESTAMP WHERE id = %s",
            (now_utc_mysql(), offboarding_id),
        )
        cursor.execute(
            "UPDATE employees SET employment_status = 'EXITED', updated_at = CURRENT_TIMESTAMP WHERE id = %s",
            (emp_id,),
        )
        cursor.execute(
            """
            UPDATE company_assets
            SET assigned_to_employee_id = NULL, allocation_status = 'RETURNED', updated_at = CURRENT_TIMESTAMP
            WHERE assigned_to_employee_id = %s
            """,
            (emp_id,),
        )
        assets_returned = cursor.rowcount
        cursor.execute(
            """
            UPDATE software_licenses
            SET assigned_to_employee_id = NULL, status = 'REVOKED', updated_at = CURRENT_TIMESTAMP
            WHERE assigned_to_employee_id = %s AND status = 'ACTIVE'
            """,
            (emp_id,),
        )
        licenses_revoked = cursor.rowcount
        cursor.execute(
            """
            UPDATE leave_balances
            SET pto_leave = 0, sick_leave = 0, floating_leave = 0,
                casual_leave = 0, earned_leave = 0, updated_at = CURRENT_TIMESTAMP
            WHERE employee_id = %s
            """,
            (emp_id,),
        )
        users_deactivated = deactivate_user_for_employee(cursor, emp_id)

    result = {
        "completed": True,
        "employeeId": emp_id,
        "assetsReturned": assets_returned,
        "licensesRevoked": licenses_revoked,
        "usersDeactivated": users_deactivated,
    }
    write_audit_log(
        request=request,
        user=user,
        module="OFFBOARDING",
        action_type="COMPLETE_OFFBOARDING",
        target_entity=f"employee#{emp_id}",
        change_summary=(
            f"Completed ACID offboarding for employee #{emp_id}: "
            f"returned {assets_returned} assets, revoked {licenses_revoked} licenses, "
            f"deactivated {users_deactivated} login account(s) & revoked active sessions, marked EXITED."
        ),
    )
    return result


@router.get("/offboarding/{offboarding_id}/fnf-preview")
def offboarding_fnf_preview(
    offboarding_id: int,
    _user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
) -> dict[str, Any]:
    rec = fetch_one(
        """
        SELECT o.id, o.employee_id AS employeeId, o.resignation_date AS resignationDate,
               o.last_working_day AS lastWorkingDay, o.status,
               e.employee_code AS employeeCode, CONCAT(e.first_name, ' ', e.last_name) AS employeeName,
               e.date_of_joining AS dateOfJoining
        FROM offboarding_records o
        INNER JOIN employees e ON e.id = o.employee_id
        WHERE o.id = %s
        """,
        (offboarding_id,),
    )
    if not rec:
        raise HTTPException(status_code=404, detail="Offboarding record not found.")

    emp_id = int(rec["employeeId"])
    sal = fetch_one(
        "SELECT base_salary, hra, special_allowances, work_state FROM salary_structures WHERE employee_id = %s",
        (emp_id,),
    )
    bal = fetch_one(
        "SELECT pto_leave FROM leave_balances WHERE employee_id = %s",
        (emp_id,),
    )
    reimb = fetch_one(
        """
        SELECT COALESCE(SUM(amount), 0) AS unpaid_reimb
        FROM reimbursement_claims
        WHERE employee_id = %s AND status = 'APPROVED' AND payslip_id IS NULL
        """,
        (emp_id,),
    )

    base = float(sal["base_salary"]) if sal else 0.0
    monthly_gross = (base + float(sal["hra"]) + float(sal["special_allowances"])) if sal else 0.0
    work_state = str((sal or {}).get("work_state") or "TX").upper()
    lwd = datetime.date.fromisoformat(str(rec["lastWorkingDay"])[:10])
    doj = datetime.date.fromisoformat(str(rec["dateOfJoining"])[:10])
    days_in_month = calendar.monthrange(lwd.year, lwd.month)[1]

    prorated_salary = round(monthly_gross * (lwd.day / float(days_in_month)), 2)
    pto_days = float(bal["pto_leave"]) if bal else 0.0
    # US business-day PTO payout rate (monthly base / 21.67 working days)
    pto_payout = round(pto_days * (base / 21.67), 2)
    unpaid_reimbursements = round(float(reimb["unpaid_reimb"]) if reimb else 0.0, 2)
    tenure_years = max(0.0, (lwd - doj).days / 365.25)

    state_final_pay_rule = (
        "Same-day final paycheck required upon involuntary termination (CA Labor Code §201)."
        if work_state == "CA"
        else "Final paycheck due by next scheduled payday (or within 6 days for involuntary termination in TX)."
    )

    total_final = round(prorated_salary + pto_payout + unpaid_reimbursements, 2)
    return {
        "offboardingId": offboarding_id,
        "employeeId": emp_id,
        "employeeCode": rec["employeeCode"],
        "employeeName": rec["employeeName"],
        "workState": work_state,
        "dateOfJoining": rec["dateOfJoining"],
        "lastWorkingDay": rec["lastWorkingDay"],
        "tenureYears": round(tenure_years, 2),
        "proratedFinalSalary": prorated_salary,
        "ptoDays": pto_days,
        "ptoPayout": pto_payout,
        "unpaidApprovedReimbursements": unpaid_reimbursements,
        "cobraEligible": True,
        "stateFinalPayRule": state_final_pay_rule,
        "totalFinalPayable": total_final,
    }


@router.get("/offboarding/{offboarding_id}/separation-summary.pdf")
@router.get("/offboarding/{offboarding_id}/relieving-letter.pdf")
def download_separation_summary_pdf(
    offboarding_id: int,
    _user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER")),
):
    rec = fetch_one(
        """
        SELECT o.id, o.employee_id AS employeeId, o.last_working_day AS lastWorkingDay, o.status,
               o.it_clearance AS itClearance, o.finance_clearance AS financeClearance,
               o.admin_clearance AS adminClearance, o.cobra_notice_sent AS cobraNoticeSent,
               o.final_paycheck_issued AS finalPaycheckIssued, o.pto_payout_amount AS ptoPayoutAmount,
               e.employee_code AS employeeCode, e.first_name AS firstName, e.last_name AS lastName,
               e.designation, e.date_of_joining AS dateOfJoining
        FROM offboarding_records o
        INNER JOIN employees e ON e.id = o.employee_id
        WHERE o.id = %s
        """,
        (offboarding_id,),
    )
    if not rec:
        raise HTTPException(status_code=404, detail="Offboarding record not found.")

    pdf_bytes = generate_separation_summary_pdf(rec, rec, get_company_settings())
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="Separation_COBRA_Summary_{rec["employeeCode"]}.pdf"',
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )
