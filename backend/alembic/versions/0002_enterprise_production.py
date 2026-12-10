"""Enterprise production tables and columns:
- vault_sessions, password_reset_tokens, login_attempts, tax_declarations, background_jobs
- users 2FA, lockout & must_change_password columns
- payslips Maker-Checker approval & itemized statutory/LOP/reimbursement columns
- soft deletes on employees & departments, CANCELLED leave status

Revision ID: 0002_enterprise_production
Revises: 0001_initial_schema
Create Date: 2026-12-10 12:00:00
"""
from __future__ import annotations

from alembic import op
from sqlalchemy import text

revision = "0002_enterprise_production"
down_revision = "0001_initial_schema"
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

    # 1. Persistent DB-backed Document Vault Sessions (replaces in-memory dict)
    conn.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS vault_sessions (
              token_hash CHAR(64) NOT NULL,
              folder_id INT UNSIGNED NOT NULL,
              employee_id INT UNSIGNED NOT NULL,
              user_id INT UNSIGNED NOT NULL,
              expires_at DATETIME NOT NULL,
              created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
              PRIMARY KEY (token_hash),
              KEY idx_vault_sessions_expires (expires_at),
              KEY idx_vault_sessions_folder (folder_id),
              CONSTRAINT fk_vault_sessions_folder FOREIGN KEY (folder_id) REFERENCES document_vault_folders(id) ON DELETE CASCADE,
              CONSTRAINT fk_vault_sessions_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
            """
        )
    )

    # 2. Single-use Password Reset Tokens
    conn.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS password_reset_tokens (
              id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
              token_hash CHAR(64) NOT NULL,
              user_id INT UNSIGNED NOT NULL,
              expires_at DATETIME NOT NULL,
              used_at DATETIME NULL,
              created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
              PRIMARY KEY (id),
              UNIQUE KEY uq_reset_token_hash (token_hash),
              KEY idx_reset_user (user_id),
              CONSTRAINT fk_reset_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
            """
        )
    )

    # 3. Persistent Login Attempts (rate limiting & brute-force lockout)
    conn.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS login_attempts (
              id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
              identifier VARCHAR(180) NOT NULL,
              ip_address VARCHAR(45) NOT NULL,
              succeeded TINYINT(1) NOT NULL DEFAULT 0,
              attempted_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
              PRIMARY KEY (id),
              KEY idx_login_attempts_id_time (identifier, attempted_at),
              KEY idx_login_attempts_ip_time (ip_address, attempted_at)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
            """
        )
    )

    # 4. Indian Income Tax (TDS) Declarations (Old vs New regime + Form 16)
    conn.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS tax_declarations (
              id INT UNSIGNED NOT NULL AUTO_INCREMENT,
              employee_id INT UNSIGNED NOT NULL,
              fiscal_year VARCHAR(16) NOT NULL,
              tax_regime ENUM('NEW', 'OLD') NOT NULL DEFAULT 'NEW',
              section_80c DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
              section_80d DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
              hra_exemption DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
              other_exemptions DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
              verification_status ENUM('PENDING', 'VERIFIED', 'REJECTED') NOT NULL DEFAULT 'PENDING',
              created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
              updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
              PRIMARY KEY (id),
              UNIQUE KEY uq_tax_decl_emp_fy (employee_id, fiscal_year),
              CONSTRAINT fk_tax_decl_emp FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
            """
        )
    )

    # 5. Persistent Background Jobs Queue (emails, accruals, sweeps)
    conn.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS background_jobs (
              id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
              job_type VARCHAR(80) NOT NULL,
              payload_json JSON NOT NULL,
              status ENUM('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED') NOT NULL DEFAULT 'QUEUED',
              attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
              last_error TEXT NULL,
              scheduled_for DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
              completed_at DATETIME NULL,
              created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
              updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
              PRIMARY KEY (id),
              KEY idx_jobs_status_sched (status, scheduled_for)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
            """
        )
    )

    # 6. Users table upgrades (2FA, lockout, force password change)
    for col, ddl in (
        ("must_change_password", "TINYINT(1) NOT NULL DEFAULT 0"),
        ("totp_secret", "VARCHAR(64) NULL"),
        ("totp_enabled", "TINYINT(1) NOT NULL DEFAULT 0"),
        ("failed_login_attempts", "SMALLINT UNSIGNED NOT NULL DEFAULT 0"),
        ("locked_until", "DATETIME NULL"),
    ):
        if not _has_column(conn, "users", col):
            conn.execute(text(f"ALTER TABLE users ADD COLUMN {col} {ddl}"))

    # 7. Payslips table upgrades (Maker-Checker approval + itemized LOP/reimbursement/statutory breakdown)
    for col, ddl in (
        ("approval_status", "ENUM('PENDING_APPROVAL', 'APPROVED', 'REJECTED') NOT NULL DEFAULT 'APPROVED'"),
        ("approved_by", "INT UNSIGNED NULL"),
        ("approved_at", "DATETIME NULL"),
        ("lop_days", "DECIMAL(5, 2) NOT NULL DEFAULT 0.00"),
        ("reimbursement_amount", "DECIMAL(12, 2) NOT NULL DEFAULT 0.00"),
        ("epf_deduction", "DECIMAL(12, 2) NOT NULL DEFAULT 0.00"),
        ("esi_deduction", "DECIMAL(12, 2) NOT NULL DEFAULT 0.00"),
        ("pt_deduction", "DECIMAL(12, 2) NOT NULL DEFAULT 0.00"),
        ("tds_deduction", "DECIMAL(12, 2) NOT NULL DEFAULT 0.00"),
    ):
        if not _has_column(conn, "payslips", col):
            conn.execute(text(f"ALTER TABLE payslips ADD COLUMN {col} {ddl}"))

    # 8. Reimbursements link to payslip_id
    if not _has_column(conn, "reimbursement_claims", "payslip_id"):
        conn.execute(text("ALTER TABLE reimbursement_claims ADD COLUMN payslip_id INT UNSIGNED NULL"))

    # 9. Soft deletes on employees & departments
    if not _has_column(conn, "employees", "deleted_at"):
        conn.execute(text("ALTER TABLE employees ADD COLUMN deleted_at DATETIME NULL"))
    if not _has_column(conn, "departments", "deleted_at"):
        conn.execute(text("ALTER TABLE departments ADD COLUMN deleted_at DATETIME NULL"))

    # 10. Expand leave_requests.status ENUM to support CANCELLED
    conn.execute(
        text(
            """
            ALTER TABLE leave_requests
            MODIFY COLUMN status ENUM('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED') NOT NULL DEFAULT 'PENDING'
            """
        )
    )


def downgrade() -> None:
    conn = op.get_bind()
    for tbl in ("background_jobs", "tax_declarations", "login_attempts", "password_reset_tokens", "vault_sessions"):
        conn.execute(text(f"DROP TABLE IF EXISTS {tbl}"))
