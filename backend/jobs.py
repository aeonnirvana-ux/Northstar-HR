"""
Persistent MySQL-backed Background Job Queue & Scheduled Maintenance Tasks:
  - SEND_EMAIL: delivers emails via backend.email_service with retry tracking
  - EXPIRE_OFFERS: transitions past-expiry SENT/DRAFT offers to DECLINED
  - PRUNE_SESSIONS: removes expired auth sessions, vault sessions, and reset tokens
  - MONTHLY_LEAVE_ACCRUAL: credits monthly earned leave accruals for active employees
"""
from __future__ import annotations

import json
from typing import Any

from backend.db import fetch_all, get_db_cursor, now_utc_mysql
from backend.email_service import send_email
from backend.logging_config import logger


def enqueue_job(job_type: str, payload: dict[str, Any]) -> int:
    with get_db_cursor(dictionary=False) as (_, cursor):
        cursor.execute(
            """
            INSERT INTO background_jobs (job_type, payload_json, status, scheduled_for)
            VALUES (%s, %s, 'QUEUED', CURRENT_TIMESTAMP)
            """,
            (job_type, json.dumps(payload)),
        )
        return int(cursor.lastrowid)


def _execute_single_job(job_type: str, payload: dict[str, Any]) -> dict[str, Any]:
    if job_type == "SEND_EMAIL":
        return send_email(
            to_email=payload["to_email"],
            subject=payload["subject"],
            html_body=payload["html_body"],
            text_body=payload.get("text_body"),
        )

    if job_type == "PRUNE_SESSIONS":
        now_str = now_utc_mysql()
        with get_db_cursor(dictionary=False) as (_, cursor):
            cursor.execute("DELETE FROM sessions WHERE expires_at <= %s", (now_str,))
            s_del = cursor.rowcount
            cursor.execute("DELETE FROM vault_sessions WHERE expires_at <= %s", (now_str,))
            v_del = cursor.rowcount
            cursor.execute("DELETE FROM password_reset_tokens WHERE expires_at <= %s", (now_str,))
            r_del = cursor.rowcount
        return {"prunedSessions": s_del, "prunedVaultSessions": v_del, "prunedResetTokens": r_del}

    if job_type == "EXPIRE_OFFERS":
        with get_db_cursor(dictionary=False) as (_, cursor):
            cursor.execute(
                """
                UPDATE offer_letters
                SET offer_status = 'DECLINED', updated_at = CURRENT_TIMESTAMP
                WHERE offer_status IN ('DRAFT', 'SENT') AND offer_expiry_date < CURDATE()
                """
            )
            expired = cursor.rowcount
        return {"expiredOffers": expired}

    if job_type == "MONTHLY_LEAVE_ACCRUAL":
        pto_increment = float(payload.get("ptoIncrement", payload.get("earnedIncrement", 1.25)))
        with get_db_cursor(dictionary=False) as (_, cursor):
            cursor.execute(
                """
                UPDATE leave_balances lb
                INNER JOIN employees e ON e.id = lb.employee_id
                SET lb.pto_leave = lb.pto_leave + %s, lb.updated_at = CURRENT_TIMESTAMP
                WHERE e.employment_status = 'ACTIVE' AND e.deleted_at IS NULL
                """,
                (pto_increment,),
            )
            credited = cursor.rowcount
        return {"creditedEmployees": credited, "ptoIncrement": pto_increment}

    raise ValueError(f"Unknown job_type: {job_type}")


def process_pending_jobs(limit: int = 25) -> dict[str, int]:
    """Processes due QUEUED jobs safely with row-level locking."""
    processed = 0
    failed = 0
    now_str = now_utc_mysql()

    jobs = fetch_all(
        """
        SELECT id, job_type, payload_json, attempts
        FROM background_jobs
        WHERE status = 'QUEUED' AND scheduled_for <= %s
        ORDER BY id ASC
        LIMIT %s
        """,
        (now_str, limit),
    )

    for job in jobs:
        job_id = int(job["id"])
        with get_db_cursor(dictionary=False) as (_, cursor):
            cursor.execute(
                "UPDATE background_jobs SET status = 'RUNNING', attempts = attempts + 1, updated_at = CURRENT_TIMESTAMP WHERE id = %s AND status = 'QUEUED'",
                (job_id,),
            )
            if cursor.rowcount == 0:
                continue

        try:
            raw_payload = job["payload_json"]
            payload = json.loads(raw_payload) if isinstance(raw_payload, str) else (raw_payload or {})
            _execute_single_job(job["job_type"], payload)
            with get_db_cursor(dictionary=False) as (_, cursor):
                cursor.execute(
                    "UPDATE background_jobs SET status = 'COMPLETED', completed_at = %s, last_error = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = %s",
                    (now_utc_mysql(), job_id),
                )
            processed += 1
        except Exception as exc:
            logger.error("Background job #%s (%s) failed: %s", job_id, job["job_type"], exc)
            next_status = "FAILED" if int(job["attempts"]) + 1 >= 3 else "QUEUED"
            with get_db_cursor(dictionary=False) as (_, cursor):
                cursor.execute(
                    "UPDATE background_jobs SET status = %s, last_error = %s, updated_at = CURRENT_TIMESTAMP WHERE id = %s",
                    (next_status, str(exc)[:500], job_id),
                )
            failed += 1

    return {"processed": processed, "failed": failed}
