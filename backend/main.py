"""
Northstar HR — US Enterprise HRIS & Payroll Python FastAPI Backend Entrypoint (MySQL 8.4).
"""
from __future__ import annotations

from contextlib import asynccontextmanager
import asyncio
import os
import pathlib
import time
import uuid

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
import mysql.connector

from backend.config import get_settings
from backend.db import check_db_health
from backend.logging_config import logger, request_id_ctx
from backend.routers import assets_perf_exit, attendance_leave, auth_governance, employees_org, payroll
from backend.worker import run_worker_loop

settings = get_settings()

# Optional Sentry error tracking when SENTRY_DSN is configured
if settings.sentry_dsn.strip():
    try:
        import sentry_sdk  # type: ignore

        sentry_sdk.init(dsn=settings.sentry_dsn.strip(), environment=settings.environment)
        logger.info("Sentry SDK initialized for environment=%s", settings.environment)
    except Exception as exc:
        logger.warning("Sentry initialization skipped: %s", exc)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    current = get_settings()
    current.validate_production_readiness()
    logger.info(
        "Northstar HR API starting | env=%s | storage=%s | email=%s | docs=%s | worker=%s",
        current.environment,
        current.storage_provider,
        current.email_provider,
        current.api_docs_enabled,
        current.enable_background_worker,
    )
    stop_event = asyncio.Event()
    worker_task: asyncio.Task | None = None
    if current.enable_background_worker:
        worker_task = asyncio.create_task(run_worker_loop(stop_event))
    try:
        yield
    finally:
        if worker_task is not None:
            stop_event.set()
            try:
                await asyncio.wait_for(worker_task, timeout=5.0)
            except (asyncio.TimeoutError, asyncio.CancelledError):
                worker_task.cancel()
        logger.info("Northstar HR API shutting down")


app = FastAPI(
    title="Northstar HR — US Enterprise HRIS & Payroll API",
    version="4.0.0",
    description="US Enterprise Python FastAPI + MySQL 8.4 HRIS, W-4/FICA Payroll & ACH Backend",
    docs_url="/docs" if settings.api_docs_enabled else None,
    redoc_url="/redoc" if settings.api_docs_enabled else None,
    openapi_url="/openapi.json" if settings.api_docs_enabled else None,
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def request_context_and_security_middleware(request: Request, call_next):
    req_id = (request.headers.get("x-request-id") or "").strip()[:64] or uuid.uuid4().hex[:16]
    token = request_id_ctx.set(req_id)
    start_ts = time.perf_counter()

    try:
        # Enforce max request body size to protect against memory exhaustion
        content_len = request.headers.get("content-length")
        if content_len and content_len.isdigit():
            if int(content_len) > get_settings().max_request_body_bytes:
                resp = JSONResponse(
                    status_code=413,
                    content={"error": "Request payload exceeds maximum allowed size."},
                )
                resp.headers["X-Request-ID"] = req_id
                return resp

        response = await call_next(request)
        elapsed_ms = round((time.perf_counter() - start_ts) * 1000.0, 2)

        response.headers["X-Request-ID"] = req_id
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        if request.url.scheme == "https" or request.headers.get("x-forwarded-proto") == "https":
            response.headers.setdefault(
                "Strict-Transport-Security", "max-age=31536000; includeSubDomains"
            )

        logger.info(
            "http_request",
            extra={
                "method": request.method,
                "path": request.url.path,
                "status_code": response.status_code,
                "duration_ms": elapsed_ms,
            },
        )
        return response
    finally:
        request_id_ctx.reset(token)


@app.exception_handler(HTTPException)
async def http_exception_handler(_request: Request, exc: HTTPException) -> JSONResponse:
    detail = exc.detail if isinstance(exc.detail, str) else str(exc.detail)
    return JSONResponse(status_code=exc.status_code, content={"error": detail})


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(_request: Request, exc: RequestValidationError) -> JSONResponse:
    errors = exc.errors()
    first_msg = errors[0].get("msg", "Invalid request payload") if errors else "Invalid request payload"
    loc = errors[0].get("loc", []) if errors else []
    field = loc[-1] if loc else None
    msg = f"{field}: {first_msg}" if field and field != "body" else first_msg
    return JSONResponse(status_code=400, content={"error": msg})


@app.exception_handler(mysql.connector.Error)
async def mysql_exception_handler(_request: Request, exc: mysql.connector.Error) -> JSONResponse:
    errno = getattr(exc, "errno", None)
    if errno == 1062:
        return JSONResponse(
            status_code=409,
            content={"error": "A record with this unique identifier already exists."},
        )
    if errno in (1451, 1452):
        return JSONResponse(
            status_code=400,
            content={"error": "Referenced record does not exist or cannot be removed."},
        )
    if errno == 3819:
        return JSONResponse(
            status_code=400,
            content={"error": "Input violates database constraint."},
        )
    logger.error("MySQL error %s: %s", errno, exc)
    return JSONResponse(status_code=500, content={"error": "Database operation failed."})


@app.get("/api/health/live")
def health_live() -> dict[str, object]:
    return {"status": "alive", "backend": "fastapi", "environment": get_settings().environment}


@app.get("/api/health/ready")
def health_ready():
    try:
        db_info = check_db_health()
        return {
            "status": "ready",
            "backend": "fastapi",
            "database": "mysql",
            "environment": get_settings().environment,
            **db_info,
        }
    except Exception as exc:
        logger.error("Readiness probe failed: %s", exc)
        return JSONResponse(
            status_code=503,
            content={"status": "not_ready", "error": "Database unreachable"},
        )


@app.get("/api/health")
def health_check() -> dict[str, object]:
    db_info = check_db_health()
    return {
        "status": "ok",
        "backend": "fastapi",
        "database": "mysql",
        "environment": get_settings().environment,
        **db_info,
    }


# Mount all HRIS API routers under /api
app.include_router(auth_governance.router, prefix="/api", tags=["Auth & Governance"])
app.include_router(employees_org.router, prefix="/api", tags=["Employees, Org & Vault"])
app.include_router(attendance_leave.router, prefix="/api", tags=["Attendance & Leave"])
app.include_router(payroll.router, prefix="/api", tags=["Payroll & Payouts"])
app.include_router(assets_perf_exit.router, prefix="/api", tags=["Assets, Performance & Offboarding"])


@app.api_route("/api/{full_path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
async def unmatched_api(full_path: str) -> JSONResponse:
    return JSONResponse(status_code=404, content={"error": f"API endpoint not found: /api/{full_path}"})


# Optionally serve built React dist/ in production mode
DIST_DIR = pathlib.Path(__file__).resolve().parent.parent / "dist"
if (os.getenv("NODE_ENV") == "production" or settings.is_production) and DIST_DIR.exists():
    assets_dir = DIST_DIR / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}")
    async def serve_spa(full_path: str):
        candidate = (DIST_DIR / full_path).resolve()
        if full_path and DIST_DIR in candidate.parents and candidate.is_file():
            return FileResponse(str(candidate))
        return FileResponse(str(DIST_DIR / "index.html"))
