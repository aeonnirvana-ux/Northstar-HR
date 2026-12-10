"""
Attendance Logs, Leave Balances, and Atomic Leave Approval Workflow routes.
"""
from __future__ import annotations

import re
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from backend.db import fetch_all, fetch_one, get_db_cursor, paginate_list, serialize_row
from backend.hris_logic import calculate_attendance_metrics, compute_inclusive_leave_days
from backend.jobs import enqueue_job
from backend.routers.auth_governance import get_policy_configuration
from backend.security import (
    get_current_user,
    get_direct_report_ids,
    is_hr_or_admin,
    require_roles,
    write_audit_log,
)

router = APIRouter()

ALLOWED_LEAVE_TYPES = {
    "PTO",
    "SICK",
    "FLOATING",
    "PARENTAL_FMLA",
    "BEREAVEMENT",
    "JURY_DUTY",
}

ALLOWED_LEAVE_COL = {
    "PTO": "pto_leave",
    "SICK": "sick_leave",
    "FLOATING": "floating_leave",
}


class AttendanceCreatePayload(BaseModel):
    employeeId: int = Field(..., gt=0)
    attendanceDate: str
    checkIn: str | None = None
    checkOut: str | None = None
    workMode: str
    status: str | None = None
    notes: str | None = Field(default=None, max_length=250)


class LeaveRequestCreatePayload(BaseModel):
    employeeId: int = Field(..., gt=0)
    leaveType: str
    startDate: str
    endDate: str
    reason: str = Field(..., min_length=3, max_length=300)
    excludeWeekends: bool = True


class LeaveDecisionPayload(BaseModel):
    status: str
    reviewedBy: int | None = None
    managerRemarks: str | None = Field(default=None, max_length=300)


class LeaveCancelPayload(BaseModel):
    reason: str | None = Field(default=None, max_length=250)


@router.get("/attendance")
def list_attendance(
    date: str = Query(default=""),
    status: str = Query(default=""),
    workMode: str = Query(default=""),
    paginated: bool = Query(default=False),
    page: int = Query(default=1, ge=1),
    pageSize: int = Query(default=50, ge=1, le=200),
    user: dict[str, Any] = Depends(get_current_user),
) -> Any:
    where: list[str] = ["e.deleted_at IS NULL"]
    params: list[Any] = []

    if user["role"] == "EMPLOYEE":
        where.append("a.employee_id = %s")
        params.append(user["employeeId"] or -1)
    elif user["role"] == "REPORTING_MANAGER":
        ids = list({user["employeeId"], *get_direct_report_ids(user["employeeId"])}) if user["employeeId"] else [-1]
        placeholders = ",".join(["%s"] * len(ids))
        where.append(f"a.employee_id IN ({placeholders})")
        params.extend(ids)

    if date.strip():
        where.append("a.attendance_date = %s")
        params.append(date.strip())
    if status.strip() in ("PRESENT", "ABSENT", "HALF_DAY", "LATE"):
        where.append("a.status = %s")
        params.append(status.strip())
    if workMode.strip() in ("ONSITE", "REMOTE", "HYBRID"):
        where.append("a.work_mode = %s")
        params.append(workMode.strip())

    where_sql = f"WHERE {' AND '.join(where)}" if where else ""
    rows = fetch_all(
        f"""
        SELECT
          a.id,
          a.employee_id AS employeeId,
          e.employee_code AS employeeCode,
          CONCAT(e.first_name, ' ', e.last_name) AS employeeName,
          d.name AS departmentName,
          a.attendance_date AS attendanceDate,
          TIME_FORMAT(a.check_in, '%H:%i') AS checkIn,
          TIME_FORMAT(a.check_out, '%H:%i') AS checkOut,
          a.work_mode AS workMode,
          a.total_hours AS totalHours,
          a.status,
          a.notes
        FROM attendance_logs a
        INNER JOIN employees e ON e.id = a.employee_id
        INNER JOIN departments d ON d.id = e.department_id
        {where_sql}
        ORDER BY a.attendance_date DESC, e.employee_code ASC
        """,
        params,
    )
    return paginate_list(rows, page, pageSize) if paginated else rows


@router.post("/attendance", status_code=201)
def upsert_attendance(
    payload: AttendanceCreatePayload,
    request: Request,
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", payload.attendanceDate):
        raise HTTPException(status_code=400, detail="Attendance date must be YYYY-MM-DD")
    if payload.workMode not in ("ONSITE", "REMOTE", "HYBRID"):
        raise HTTPException(status_code=400, detail="Invalid workMode")
    if payload.status and payload.status not in ("PRESENT", "ABSENT", "HALF_DAY", "LATE"):
        raise HTTPException(status_code=400, detail="Invalid status")

    target_emp_id = payload.employeeId
    if user["role"] == "EMPLOYEE":
        if not user["employeeId"]:
            raise HTTPException(status_code=403, detail="Employee profile is not linked to this account.")
        target_emp_id = int(user["employeeId"])
    elif user["role"] == "REPORTING_MANAGER":
        allowed = [user["employeeId"], *get_direct_report_ids(user["employeeId"])] if user["employeeId"] else []
        if target_emp_id not in allowed:
            raise HTTPException(
                status_code=403,
                detail="Managers can only record attendance for themselves or direct reports.",
            )

    try:
        metrics = calculate_attendance_metrics(payload.checkIn, payload.checkOut, payload.status)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    check_in_sql = f"{payload.checkIn}:00" if payload.checkIn and len(payload.checkIn) == 5 else payload.checkIn
    check_out_sql = f"{payload.checkOut}:00" if payload.checkOut and len(payload.checkOut) == 5 else payload.checkOut

    with get_db_cursor(dictionary=False) as (_, cursor):
        cursor.execute(
            """
            INSERT INTO attendance_logs (
              employee_id, attendance_date, check_in, check_out, work_mode, total_hours, status, notes
            ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
            ON DUPLICATE KEY UPDATE
              check_in = VALUES(check_in),
              check_out = VALUES(check_out),
              work_mode = VALUES(work_mode),
              total_hours = VALUES(total_hours),
              status = VALUES(status),
              notes = VALUES(notes),
              updated_at = CURRENT_TIMESTAMP
            """,
            (
                target_emp_id,
                payload.attendanceDate,
                check_in_sql,
                check_out_sql,
                payload.workMode,
                metrics["totalHours"],
                metrics["status"],
                payload.notes,
            ),
        )

    write_audit_log(
        request=request,
        user=user,
        module="ATTENDANCE",
        action_type="LOG_ATTENDANCE",
        target_entity=f"employee#{target_emp_id} ({payload.attendanceDate})",
        change_summary=f"Logged {metrics['status']} ({payload.workMode}, {metrics['totalHours']}h) on {payload.attendanceDate}.",
    )
    return {
        "employeeId": target_emp_id,
        "attendanceDate": payload.attendanceDate,
        "totalHours": metrics["totalHours"],
        "status": metrics["status"],
    }


@router.get("/leaves/balances")
def list_leave_balances(user: dict[str, Any] = Depends(get_current_user)) -> list[dict[str, Any]]:
    where: list[str] = []
    params: list[Any] = []
    if user["role"] == "EMPLOYEE":
        where.append("lb.employee_id = %s")
        params.append(user["employeeId"] or -1)
    elif user["role"] == "REPORTING_MANAGER":
        ids = list({user["employeeId"], *get_direct_report_ids(user["employeeId"])}) if user["employeeId"] else [-1]
        placeholders = ",".join(["%s"] * len(ids))
        where.append(f"lb.employee_id IN ({placeholders})")
        params.extend(ids)

    where_sql = f"WHERE {' AND '.join(where)}" if where else ""
    return fetch_all(
        f"""
        SELECT
          lb.id,
          lb.employee_id AS employeeId,
          e.employee_code AS employeeCode,
          CONCAT(e.first_name, ' ', e.last_name) AS employeeName,
          d.name AS departmentName,
          e.employment_status AS employmentStatus,
          lb.pto_leave AS ptoLeave,
          lb.sick_leave AS sickLeave,
          lb.floating_leave AS floatingLeave
        FROM leave_balances lb
        INNER JOIN employees e ON e.id = lb.employee_id
        INNER JOIN departments d ON d.id = e.department_id
        {where_sql}
        ORDER BY e.employee_code ASC
        """,
        params,
    )


@router.get("/leaves/requests")
def list_leave_requests(
    status: str = Query(default=""),
    paginated: bool = Query(default=False),
    page: int = Query(default=1, ge=1),
    pageSize: int = Query(default=50, ge=1, le=200),
    user: dict[str, Any] = Depends(get_current_user),
) -> Any:
    where: list[str] = ["e.deleted_at IS NULL"]
    params: list[Any] = []
    if user["role"] == "EMPLOYEE":
        where.append("lr.employee_id = %s")
        params.append(user["employeeId"] or -1)
    elif user["role"] == "REPORTING_MANAGER":
        ids = list({user["employeeId"], *get_direct_report_ids(user["employeeId"])}) if user["employeeId"] else [-1]
        placeholders = ",".join(["%s"] * len(ids))
        where.append(f"lr.employee_id IN ({placeholders})")
        params.extend(ids)

    if status.strip() in ("PENDING", "APPROVED", "REJECTED", "CANCELLED"):
        where.append("lr.status = %s")
        params.append(status.strip())

    where_sql = f"WHERE {' AND '.join(where)}" if where else ""
    rows = fetch_all(
        f"""
        SELECT
          lr.id,
          lr.employee_id AS employeeId,
          e.employee_code AS employeeCode,
          CONCAT(e.first_name, ' ', e.last_name) AS employeeName,
          d.name AS departmentName,
          lr.leave_type AS leaveType,
          lr.start_date AS startDate,
          lr.end_date AS endDate,
          lr.days_count AS daysCount,
          lr.reason,
          lr.status,
          lr.reviewed_by AS reviewedBy,
          CASE WHEN r.id IS NOT NULL THEN CONCAT(r.first_name, ' ', r.last_name) ELSE NULL END AS reviewerName,
          lr.manager_remarks AS managerRemarks,
          lr.created_at AS createdAt
        FROM leave_requests lr
        INNER JOIN employees e ON e.id = lr.employee_id
        INNER JOIN departments d ON d.id = e.department_id
        LEFT JOIN employees r ON r.id = lr.reviewed_by
        {where_sql}
        ORDER BY CASE WHEN lr.status = 'PENDING' THEN 0 ELSE 1 END, lr.created_at DESC
        """,
        params,
    )
    return paginate_list(rows, page, pageSize) if paginated else rows


@router.post("/leaves/requests", status_code=201)
def create_leave_request(
    payload: LeaveRequestCreatePayload,
    request: Request,
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    if payload.leaveType not in ALLOWED_LEAVE_TYPES:
        raise HTTPException(status_code=400, detail="Invalid US leaveType")

    target_emp_id = int(user["employeeId"]) if (user["role"] == "EMPLOYEE" and user["employeeId"]) else payload.employeeId
    if user["role"] == "REPORTING_MANAGER":
        allowed = [user["employeeId"], *get_direct_report_ids(user["employeeId"])] if user["employeeId"] else []
        if target_emp_id not in allowed:
            raise HTTPException(status_code=403, detail="You can only apply leave for yourself or your direct reports.")

    policy = get_policy_configuration()
    holiday_dates = {str(h.get("date")) for h in policy.get("holidays", []) if h.get("date")}
    try:
        days_count = compute_inclusive_leave_days(
            payload.startDate,
            payload.endDate,
            holiday_dates=holiday_dates,
            exclude_weekends=payload.excludeWeekends,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if days_count <= 0:
        raise HTTPException(
            status_code=400,
            detail="Selected date range contains 0 working days (only weekends or company holidays).",
        )

    overlap = fetch_one(
        """
        SELECT id, start_date AS startDate, end_date AS endDate, status
        FROM leave_requests
        WHERE employee_id = %s
          AND status IN ('PENDING', 'APPROVED')
          AND start_date <= %s
          AND end_date >= %s
        LIMIT 1
        """,
        (target_emp_id, payload.endDate, payload.startDate),
    )
    if overlap:
        raise HTTPException(
            status_code=409,
            detail=(
                f"Overlapping leave request #{overlap['id']} ({overlap['status']}: "
                f"{overlap['startDate']} to {overlap['endDate']}) already exists for this employee."
            ),
        )

    balance = fetch_one(
        "SELECT pto_leave, sick_leave, floating_leave FROM leave_balances WHERE employee_id = %s",
        (target_emp_id,),
    )
    if not balance:
        raise HTTPException(status_code=404, detail="Leave balance record not found for employee")

    col_key = ALLOWED_LEAVE_COL.get(payload.leaveType)
    if col_key:
        available = float(balance[col_key])
        if available < days_count:
            raise HTTPException(
                status_code=400,
                detail=f"Insufficient {payload.leaveType} balance ({available} days available, {days_count} requested).",
            )

    with get_db_cursor(dictionary=True) as (_, cursor):
        cursor.execute(
            """
            INSERT INTO leave_requests (
              employee_id, leave_type, start_date, end_date, days_count, reason, status
            ) VALUES (%s, %s, %s, %s, %s, %s, 'PENDING')
            """,
            (target_emp_id, payload.leaveType, payload.startDate, payload.endDate, days_count, payload.reason.strip()),
        )
        req_id = int(cursor.lastrowid)
        cursor.execute(
            """
            SELECT id, employee_id AS employeeId, leave_type AS leaveType,
                   start_date AS startDate, end_date AS endDate, days_count AS daysCount,
                   reason, status, reviewed_by AS reviewedBy, manager_remarks AS managerRemarks,
                   created_at AS createdAt, updated_at AS updatedAt
            FROM leave_requests WHERE id = %s
            """,
            (req_id,),
        )
        created = serialize_row(cursor.fetchone())

    write_audit_log(
        request=request,
        user=user,
        module="ATTENDANCE",
        action_type="APPLY_LEAVE",
        target_entity=f"Leave Request #{req_id} (employee#{target_emp_id})",
        change_summary=f"Submitted {days_count} day(s) of {payload.leaveType} leave ({payload.startDate} to {payload.endDate}).",
    )
    return created


@router.patch("/leaves/requests/{request_id}")
def decide_leave_request(
    request_id: int,
    payload: LeaveDecisionPayload,
    request: Request,
    user: dict[str, Any] = Depends(require_roles("SUPER_ADMIN", "HR_MANAGER", "REPORTING_MANAGER")),
) -> dict[str, Any]:
    if request_id <= 0:
        raise HTTPException(status_code=400, detail="Invalid leave request ID")
    if payload.status not in ("APPROVED", "REJECTED"):
        raise HTTPException(status_code=400, detail="Invalid leave decision")

    if user["role"] == "REPORTING_MANAGER":
        row = fetch_one("SELECT employee_id FROM leave_requests WHERE id = %s", (request_id,))
        if not row:
            raise HTTPException(status_code=404, detail="Leave request not found")
        direct_reports = get_direct_report_ids(user["employeeId"]) if user["employeeId"] else []
        if int(row["employee_id"]) not in direct_reports:
            raise HTTPException(
                status_code=403,
                detail="Reporting Managers can only approve or reject leave requests from their direct reports.",
            )

    reviewer_id = payload.reviewedBy or user["employeeId"] or 2

    with get_db_cursor(dictionary=True) as (_, cursor):
        cursor.execute(
            "SELECT id, employee_id, leave_type, days_count, status FROM leave_requests WHERE id = %s FOR UPDATE",
            (request_id,),
        )
        req_row = cursor.fetchone()
        if not req_row:
            raise HTTPException(status_code=404, detail="Leave request not found")
        if req_row["status"] != "PENDING":
            raise HTTPException(status_code=409, detail="Leave request has already been processed.")

        if payload.status == "APPROVED":
            col = ALLOWED_LEAVE_COL.get(req_row["leave_type"])
            if col:
                cursor.execute(
                    f"SELECT {col} AS bal FROM leave_balances WHERE employee_id = %s FOR UPDATE",
                    (req_row["employee_id"],),
                )
                bal_row = cursor.fetchone()
                if not bal_row or float(bal_row["bal"]) < float(req_row["days_count"]):
                    raise HTTPException(status_code=400, detail="Insufficient leave balance to approve this request.")
                cursor.execute(
                    f"UPDATE leave_balances SET {col} = {col} - %s, updated_at = CURRENT_TIMESTAMP WHERE employee_id = %s",
                    (req_row["days_count"], req_row["employee_id"]),
                )

        cursor.execute(
            """
            UPDATE leave_requests
            SET status = %s, reviewed_by = %s, manager_remarks = %s, updated_at = CURRENT_TIMESTAMP
            WHERE id = %s
            """,
            (payload.status, reviewer_id, payload.managerRemarks, request_id),
        )
        cursor.execute("SELECT * FROM leave_requests WHERE id = %s", (request_id,))
        updated = serialize_row(cursor.fetchone())
        cursor.execute(
            "SELECT email, CONCAT(first_name, ' ', last_name) AS name FROM employees WHERE id = %s",
            (req_row["employee_id"],),
        )
        emp_info = cursor.fetchone()

    if emp_info and emp_info.get("email"):
        enqueue_job(
            "SEND_EMAIL",
            {
                "to_email": emp_info["email"],
                "subject": f"Leave Request #{request_id} {payload.status}",
                "html_body": (
                    f"<p>Hi {emp_info['name']}, your {req_row['leave_type']} leave request (#{request_id}) "
                    f"has been <b>{payload.status}</b>.</p>"
                    + (f"<p>Remarks: {payload.managerRemarks}</p>" if payload.managerRemarks else "")
                ),
            },
        )

    write_audit_log(
        request=request,
        user=user,
        module="ATTENDANCE",
        action_type="APPROVE_LEAVE" if payload.status == "APPROVED" else "REJECT_LEAVE",
        target_entity=f"Leave Request #{request_id}",
        change_summary=(
            f"{payload.status} leave request #{request_id}"
            + (f' — "{payload.managerRemarks}"' if payload.managerRemarks else ".")
        ),
    )
    return updated


@router.post("/leaves/requests/{request_id}/cancel")
def cancel_leave_request(
    request_id: int,
    payload: LeaveCancelPayload,
    request: Request,
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    if request_id <= 0:
        raise HTTPException(status_code=400, detail="Invalid leave request ID")

    refunded_days = 0.0
    with get_db_cursor(dictionary=True) as (_, cursor):
        cursor.execute(
            "SELECT id, employee_id, leave_type, days_count, status FROM leave_requests WHERE id = %s FOR UPDATE",
            (request_id,),
        )
        req_row = cursor.fetchone()
        if not req_row:
            raise HTTPException(status_code=404, detail="Leave request not found")

        is_owner = user.get("employeeId") is not None and int(user["employeeId"]) == int(req_row["employee_id"])
        if not is_hr_or_admin(user) and not is_owner:
            raise HTTPException(status_code=403, detail="You can only cancel your own leave requests.")
        if req_row["status"] in ("REJECTED", "CANCELLED"):
            raise HTTPException(status_code=409, detail=f"Leave request is already {req_row['status']}.")
        if req_row["status"] == "APPROVED" and not is_hr_or_admin(user):
            raise HTTPException(
                status_code=403,
                detail="Approved leave requests can only be cancelled by HR or Admin for balance refund.",
            )

        if req_row["status"] == "APPROVED":
            col = ALLOWED_LEAVE_COL.get(req_row["leave_type"])
            if col:
                refunded_days = float(req_row["days_count"])
                cursor.execute(
                    f"UPDATE leave_balances SET {col} = {col} + %s, updated_at = CURRENT_TIMESTAMP WHERE employee_id = %s",
                    (refunded_days, req_row["employee_id"]),
                )

        remarks = payload.reason.strip() if payload.reason else "Cancelled by requester/HR"
        cursor.execute(
            """
            UPDATE leave_requests
            SET status = 'CANCELLED', manager_remarks = %s, updated_at = CURRENT_TIMESTAMP
            WHERE id = %s
            """,
            (remarks, request_id),
        )

    write_audit_log(
        request=request,
        user=user,
        module="ATTENDANCE",
        action_type="CANCEL_LEAVE",
        target_entity=f"Leave Request #{request_id}",
        change_summary=(
            f"Cancelled leave request #{request_id}"
            + (f" and refunded {refunded_days} day(s) to balance." if refunded_days > 0 else ".")
        ),
    )
    return {"id": request_id, "status": "CANCELLED", "refundedDays": refunded_days}
