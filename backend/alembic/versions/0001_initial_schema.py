"""Initial 23-table MySQL 8.4 Kestrel HR baseline schema.

Revision ID: 0001_initial_schema
Revises:
Create Date: 2026-12-07 10:00:00
"""
from __future__ import annotations

import pathlib

from alembic import op
from sqlalchemy import text

from backend.config import get_settings

revision = "0001_initial_schema"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    schema_path = pathlib.Path(__file__).resolve().parents[2] / "sql" / "mysql_schema.sql"
    sql_text = schema_path.read_text(encoding="utf-8").replace("kestrel_hr", get_settings().mysql_database)
    non_comment = "\n".join(ln for ln in sql_text.splitlines() if not ln.strip().startswith("--"))
    conn = op.get_bind()
    for stmt in non_comment.split(";"):
        cleaned = stmt.strip()
        if cleaned and not cleaned.upper().startswith("CREATE DATABASE") and not cleaned.upper().startswith("USE "):
            conn.execute(text(cleaned))


def downgrade() -> None:
    pass
