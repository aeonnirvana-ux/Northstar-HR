"""
Centralized, type-safe application configuration with production fail-fast validation.
"""
from __future__ import annotations

import hashlib
import os
import re
from functools import lru_cache
from typing import Literal

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    # Environment & Runtime
    environment: Literal["development", "staging", "production"] = Field(
        default="development", alias="ENVIRONMENT"
    )
    app_base_url: str = Field(default="http://localhost:5173", alias="APP_BASE_URL")
    backend_port: int = Field(default=8000, alias="BACKEND_PORT")
    log_level: str = Field(default="INFO", alias="LOG_LEVEL")
    max_request_body_bytes: int = Field(default=26_214_400, alias="MAX_REQUEST_BODY_BYTES")  # 25 MB
    enable_background_worker: bool = Field(default=True, alias="ENABLE_BACKGROUND_WORKER")
    background_worker_interval_seconds: int = Field(
        default=30, alias="BACKGROUND_WORKER_INTERVAL_SECONDS"
    )

    # Feature / Security Guards
    enable_demo_login: bool | None = Field(default=None, alias="ENABLE_DEMO_LOGIN")
    enable_clear_sample_data: bool | None = Field(default=None, alias="ENABLE_CLEAR_SAMPLE_DATA")
    enable_api_docs: bool | None = Field(default=None, alias="ENABLE_API_DOCS")
    allow_unverified_sandbox_webhooks: bool | None = Field(
        default=None, alias="ALLOW_UNVERIFIED_SANDBOX_WEBHOOKS"
    )

    # CORS
    allowed_origins: str = Field(
        default=(
            "http://localhost:5173,https://localhost:5173,"
            "http://127.0.0.1:5173,https://127.0.0.1:5173,"
            "http://localhost:5174,http://127.0.0.1:5174,"
            "http://localhost:3000,http://127.0.0.1:3000,"
            "https://northstarhr.com,https://www.northstarhr.com"
        ),
        alias="ALLOWED_ORIGINS",
    )

    # MySQL 8.4
    mysql_host: str = Field(default="127.0.0.1", alias="MYSQL_HOST")
    mysql_port: int = Field(default=3306, alias="MYSQL_PORT")
    mysql_user: str = Field(default="northstar_app", alias="MYSQL_USER")
    mysql_password: str = Field(default="", alias="MYSQL_PASSWORD")
    mysql_database: str = Field(default="northstar_hr", alias="MYSQL_DATABASE")
    mysql_pool_size: int = Field(default=12, alias="MYSQL_POOL_SIZE")

    # Cryptography & Signing Secrets
    hris_encryption_key: str = Field(default="", alias="HRIS_ENCRYPTION_KEY")
    app_signing_secret: str = Field(default="", alias="APP_SIGNING_SECRET")

    # Rate Limiting & Lockout
    login_rate_limit_max_attempts: int = Field(default=5, alias="LOGIN_RATE_LIMIT_MAX_ATTEMPTS")
    login_rate_limit_window_seconds: int = Field(default=900, alias="LOGIN_RATE_LIMIT_WINDOW_SECONDS")
    session_ttl_hours: int = Field(default=24, alias="SESSION_TTL_HOURS")
    vault_session_ttl_minutes: int = Field(default=15, alias="VAULT_SESSION_TTL_MINUTES")

    # US Payout Gateway (Sandbox | Stripe Treasury | Modern Treasury)
    payout_gateway_provider: str = Field(default="SANDBOX", alias="PAYOUT_GATEWAY_PROVIDER")
    stripe_treasury_api_key: str = Field(default="", alias="STRIPE_TREASURY_API_KEY")
    stripe_financial_account_id: str = Field(default="", alias="STRIPE_FINANCIAL_ACCOUNT_ID")
    stripe_webhook_secret: str = Field(default="", alias="STRIPE_WEBHOOK_SECRET")
    modern_treasury_api_key: str = Field(default="", alias="MODERN_TREASURY_API_KEY")
    modern_treasury_org_id: str = Field(default="", alias="MODERN_TREASURY_ORG_ID")
    modern_treasury_webhook_secret: str = Field(default="", alias="MODERN_TREASURY_WEBHOOK_SECRET")

    # Email / Notifications
    email_provider: Literal["CONSOLE", "SMTP", "RESEND"] = Field(default="CONSOLE", alias="EMAIL_PROVIDER")
    email_from: str = Field(default="Northstar HR <noreply@northstarhr.com>", alias="EMAIL_FROM")
    smtp_host: str = Field(default="", alias="SMTP_HOST")
    smtp_port: int = Field(default=587, alias="SMTP_PORT")
    smtp_user: str = Field(default="", alias="SMTP_USER")
    smtp_password: str = Field(default="", alias="SMTP_PASSWORD")
    resend_api_key: str = Field(default="", alias="RESEND_API_KEY")

    # Object Storage (SQL_BLOB | LOCAL | S3)
    storage_provider: Literal["SQL_BLOB", "LOCAL", "S3"] = Field(
        default="SQL_BLOB", alias="STORAGE_PROVIDER"
    )
    uploads_dir: str = Field(default="./data/uploads", alias="HRIS_UPLOADS_DIR")
    s3_bucket: str = Field(default="", alias="S3_BUCKET")
    s3_region: str = Field(default="us-east-1", alias="S3_REGION")
    s3_endpoint_url: str = Field(default="", alias="S3_ENDPOINT_URL")
    s3_access_key_id: str = Field(default="", alias="S3_ACCESS_KEY_ID")
    s3_secret_access_key: str = Field(default="", alias="S3_SECRET_ACCESS_KEY")
    s3_presigned_expiry_seconds: int = Field(default=300, alias="S3_PRESIGNED_EXPIRY_SECONDS")

    # Observability
    sentry_dsn: str = Field(default="", alias="SENTRY_DSN")

    @property
    def is_production(self) -> bool:
        return self.environment == "production"

    @property
    def demo_login_allowed(self) -> bool:
        if self.is_production:
            return False
        return True if self.enable_demo_login is None else self.enable_demo_login

    @property
    def clear_sample_data_allowed(self) -> bool:
        if self.is_production:
            return False
        return True if self.enable_clear_sample_data is None else self.enable_clear_sample_data

    @property
    def api_docs_enabled(self) -> bool:
        if self.enable_api_docs is not None:
            return self.enable_api_docs
        return not self.is_production

    @property
    def unverified_webhooks_allowed(self) -> bool:
        if self.is_production:
            return False
        return True if self.allow_unverified_sandbox_webhooks is None else self.allow_unverified_sandbox_webhooks

    @property
    def cors_origins_list(self) -> list[str]:
        return [o.strip() for o in self.allowed_origins.split(",") if o.strip()]

    @property
    def signing_secret_bytes(self) -> bytes:
        if self.app_signing_secret.strip():
            return self.app_signing_secret.strip().encode("utf-8")
        if self.hris_encryption_key.strip():
            return hashlib.sha256(
                f"kestrel-signing:{self.hris_encryption_key.strip()}".encode("utf-8")
            ).digest()
        if self.is_production:
            raise RuntimeError("APP_SIGNING_SECRET or HRIS_ENCRYPTION_KEY is mandatory in production.")
        return hashlib.sha256(b"kestrel-dev-signing-secret-local-only").digest()

    @property
    def sqlalchemy_mysql_url(self) -> str:
        from urllib.parse import quote_plus

        pwd = quote_plus(self.mysql_password)
        return (
            f"mysql+mysqlconnector://{self.mysql_user}:{pwd}"
            f"@{self.mysql_host}:{self.mysql_port}/{self.mysql_database}?charset=utf8mb4"
        )

    def validate_production_readiness(self) -> None:
        if self.is_production:
            if not re.match(r"^[0-9a-fA-F]{64}$", self.hris_encryption_key.strip()):
                raise RuntimeError(
                    "FATAL: HRIS_ENCRYPTION_KEY must be a valid 64-char hex string (32 bytes) in production."
                )
            if not self.mysql_password:
                raise RuntimeError("FATAL: MYSQL_PASSWORD must be configured in production.")


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()


def reload_settings() -> Settings:
    get_settings.cache_clear()
    return get_settings()
