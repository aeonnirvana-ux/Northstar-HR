"""
MySQL 8.4 connection pooling, safe parameterized query execution, and ACID transaction helpers.
"""
from __future__ import annotations

import datetime
import decimal
import math
from contextlib import contextmanager
from typing import Any, Iterator

from mysql.connector import pooling

from backend.config import get_settings

_pool: pooling.MySQLConnectionPool | None = None


def get_mysql_config() -> dict[str, Any]:
    settings = get_settings()
    return {
        "host": settings.mysql_host,
        "port": settings.mysql_port,
        "user": settings.mysql_user,
        "password": settings.mysql_password,
        "database": settings.mysql_database,
        "charset": "utf8mb4",
        "collation": "utf8mb4_unicode_ci",
        "use_pure": True,
        "autocommit": False,
    }


def get_pool() -> pooling.MySQLConnectionPool:
    global _pool
    if _pool is None:
        settings = get_settings()
        cfg = get_mysql_config()
        _pool = pooling.MySQLConnectionPool(
            pool_name="kestrel_hr_pool",
            pool_size=max(2, min(32, settings.mysql_pool_size)),
            pool_reset_session=True,
            **cfg,
        )
    return _pool


def reset_pool() -> None:
    global _pool
    _pool = None


def now_utc_mysql() -> str:
    """UTC timestamp formatted for MySQL DATETIME columns."""
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def now_utc_iso() -> str:
    """UTC timestamp in ISO-8601 format for JSON API responses."""
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def serialize_value(val: Any) -> Any:
    """Converts MySQL Python types (Decimal, date, datetime, timedelta, bytes) to JSON-ready values."""
    if val is None:
        return None
    if isinstance(val, decimal.Decimal):
        return float(val)
    if isinstance(val, datetime.datetime):
        return val.strftime("%Y-%m-%dT%H:%M:%SZ")
    if isinstance(val, datetime.date):
        return val.strftime("%Y-%m-%d")
    if isinstance(val, datetime.timedelta):
        total_seconds = int(val.total_seconds())
        hours = (total_seconds // 3600) % 24
        minutes = (total_seconds % 3600) // 60
        return f"{hours:02d}:{minutes:02d}"
    if isinstance(val, (bytes, bytearray)):
        return val.decode("utf-8", errors="replace")
    return val


def serialize_row(row: dict[str, Any] | None) -> dict[str, Any] | None:
    if row is None:
        return None
    return {k: serialize_value(v) for k, v in row.items()}


def serialize_rows(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [{k: serialize_value(v) for k, v in r.items()} for r in rows]


@contextmanager
def get_db_cursor(dictionary: bool = True) -> Iterator[tuple[Any, Any]]:
    """
    Yields (connection, cursor) inside an explicit transaction.
    Automatically commits on normal exit and rolls back on any exception.
    """
    conn = get_pool().get_connection()
    cursor = conn.cursor(dictionary=dictionary)
    try:
        yield conn, cursor
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        cursor.close()
        conn.close()


def fetch_one(sql: str, params: tuple[Any, ...] | list[Any] = ()) -> dict[str, Any] | None:
    with get_db_cursor(dictionary=True) as (_, cursor):
        cursor.execute(sql, tuple(params))
        return serialize_row(cursor.fetchone())


def fetch_all(sql: str, params: tuple[Any, ...] | list[Any] = ()) -> list[dict[str, Any]]:
    with get_db_cursor(dictionary=True) as (_, cursor):
        cursor.execute(sql, tuple(params))
        return serialize_rows(cursor.fetchall())


def execute_write(sql: str, params: tuple[Any, ...] | list[Any] = ()) -> tuple[int, int]:
    """Executes a parameterized write query and returns (rowcount, lastrowid)."""
    with get_db_cursor(dictionary=False) as (_, cursor):
        cursor.execute(sql, tuple(params))
        return cursor.rowcount, int(cursor.lastrowid or 0)


def check_db_health() -> dict[str, Any]:
    row = fetch_one("SELECT VERSION() AS version, DATABASE() AS db_name") or {
        "version": "unknown",
        "db_name": "unknown",
    }
    try:
        mig = fetch_one("SELECT version_num FROM alembic_version LIMIT 1")
        row["alembic_version"] = mig["version_num"] if mig else None
    except Exception:
        row["alembic_version"] = None
    return row


def paginate_list(items: list[Any], page: int, page_size: int) -> dict[str, Any]:
    """Wraps a list into a standard pagination envelope while preserving backwards compatibility."""
    safe_page = max(1, page)
    safe_size = max(1, min(200, page_size))
    total = len(items)
    total_pages = max(1, math.ceil(total / safe_size)) if total else 1
    start = (safe_page - 1) * safe_size
    return {
        "items": items[start : start + safe_size],
        "total": total,
        "page": safe_page,
        "pageSize": safe_size,
        "totalPages": total_pages,
    }
