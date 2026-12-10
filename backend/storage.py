"""
Pluggable Document Object Storage Adapter:
  - SQL_BLOB: stores binary payload in MySQL document_blobs (default local)
  - LOCAL: stores binary payload in HRIS_UPLOADS_DIR
  - S3: stores binary payload in S3 / Cloudflare R2 / MinIO / GCS S3-compat using SigV4
        and generates short-lived presigned download URLs.
"""
from __future__ import annotations

import base64
import datetime
import hashlib
import hmac
import pathlib
from typing import Any
from urllib.parse import quote

import httpx

from backend.config import get_settings
from backend.db import fetch_one
from backend.hris_logic import decrypt_binary_blob, encrypt_binary_blob
from backend.logging_config import logger


def _sign(key: bytes, msg: str) -> bytes:
    return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).digest()


def _get_signature_key(secret_key: str, date_stamp: str, region: str, service: str = "s3") -> bytes:
    k_date = _sign(("AWS4" + secret_key).encode("utf-8"), date_stamp)
    k_region = _sign(k_date, region)
    k_service = _sign(k_region, service)
    return _sign(k_service, "aws4_request")


def _s3_host_and_url(bucket: str, region: str, endpoint_url: str, object_key: str) -> tuple[str, str, str]:
    encoded_key = quote(object_key.lstrip("/"), safe="/")
    if endpoint_url:
        base = endpoint_url.rstrip("/")
        host = base.split("://", 1)[-1].split("/", 1)[0]
        canonical_uri = f"/{bucket}/{encoded_key}"
        full_url = f"{base}/{bucket}/{encoded_key}"
    else:
        host = f"{bucket}.s3.{region}.amazonaws.com"
        canonical_uri = f"/{encoded_key}"
        full_url = f"https://{host}/{encoded_key}"
    return host, canonical_uri, full_url


def s3_put_object(object_key: str, data: bytes, content_type: str) -> str:
    settings = get_settings()
    if not (settings.s3_bucket and settings.s3_access_key_id and settings.s3_secret_access_key):
        raise RuntimeError("S3 storage selected but S3_BUCKET / credentials are not configured.")

    now = datetime.datetime.now(datetime.timezone.utc)
    amz_date = now.strftime("%Y%m%dT%H%M%SZ")
    date_stamp = now.strftime("%Y%m%d")
    payload_hash = hashlib.sha256(data).hexdigest()

    host, canonical_uri, full_url = _s3_host_and_url(
        settings.s3_bucket, settings.s3_region, settings.s3_endpoint_url, object_key
    )
    use_aws_sse = not bool(settings.s3_endpoint_url.strip())
    if use_aws_sse:
        canonical_headers = (
            f"content-type:{content_type}\n"
            f"host:{host}\n"
            f"x-amz-content-sha256:{payload_hash}\n"
            f"x-amz-date:{amz_date}\n"
            f"x-amz-server-side-encryption:AES256\n"
        )
        signed_headers = "content-type;host;x-amz-content-sha256;x-amz-date;x-amz-server-side-encryption"
    else:
        canonical_headers = (
            f"content-type:{content_type}\n"
            f"host:{host}\n"
            f"x-amz-content-sha256:{payload_hash}\n"
            f"x-amz-date:{amz_date}\n"
        )
        signed_headers = "content-type;host;x-amz-content-sha256;x-amz-date"
    canonical_request = f"PUT\n{canonical_uri}\n\n{canonical_headers}\n{signed_headers}\n{payload_hash}"

    credential_scope = f"{date_stamp}/{settings.s3_region}/s3/aws4_request"
    string_to_sign = (
        f"AWS4-HMAC-SHA256\n{amz_date}\n{credential_scope}\n"
        f"{hashlib.sha256(canonical_request.encode('utf-8')).hexdigest()}"
    )
    signing_key = _get_signature_key(settings.s3_secret_access_key, date_stamp, settings.s3_region)
    signature = hmac.new(signing_key, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()

    auth_header = (
        f"AWS4-HMAC-SHA256 Credential={settings.s3_access_key_id}/{credential_scope}, "
        f"SignedHeaders={signed_headers}, Signature={signature}"
    )

    req_headers = {
        "Content-Type": content_type,
        "x-amz-content-sha256": payload_hash,
        "x-amz-date": amz_date,
        "Authorization": auth_header,
    }
    if use_aws_sse:
        req_headers["x-amz-server-side-encryption"] = "AES256"

    with httpx.Client(timeout=30.0) as client:
        res = client.put(
            full_url,
            content=data,
            headers=req_headers,
        )
        res.raise_for_status()
    return object_key


def generate_s3_presigned_get_url(object_key: str, expires_seconds: int | None = None) -> str:
    settings = get_settings()
    expiry = expires_seconds or settings.s3_presigned_expiry_seconds
    now = datetime.datetime.now(datetime.timezone.utc)
    amz_date = now.strftime("%Y%m%dT%H%M%SZ")
    date_stamp = now.strftime("%Y%m%d")

    host, canonical_uri, full_url = _s3_host_and_url(
        settings.s3_bucket, settings.s3_region, settings.s3_endpoint_url, object_key
    )
    credential_scope = f"{date_stamp}/{settings.s3_region}/s3/aws4_request"
    credential = quote(f"{settings.s3_access_key_id}/{credential_scope}", safe="")
    canonical_qs = (
        f"X-Amz-Algorithm=AWS4-HMAC-SHA256"
        f"&X-Amz-Credential={credential}"
        f"&X-Amz-Date={amz_date}"
        f"&X-Amz-Expires={expiry}"
        f"&X-Amz-SignedHeaders=host"
    )
    canonical_request = f"GET\n{canonical_uri}\n{canonical_qs}\nhost:{host}\n\nhost\nUNSIGNED-PAYLOAD"
    string_to_sign = (
        f"AWS4-HMAC-SHA256\n{amz_date}\n{credential_scope}\n"
        f"{hashlib.sha256(canonical_request.encode('utf-8')).hexdigest()}"
    )
    signing_key = _get_signature_key(settings.s3_secret_access_key, date_stamp, settings.s3_region)
    signature = hmac.new(signing_key, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{full_url}?{canonical_qs}&X-Amz-Signature={signature}"


def store_document_object(
    cursor: Any,
    *,
    document_id: int,
    storage_key: str,
    mime_type: str,
    buffer: bytes,
) -> dict[str, Any]:
    """
    Persists a document binary according to STORAGE_PROVIDER (SQL_BLOB | LOCAL | S3)
    and records metadata + SHA-256 checksum in document_blobs.
    """
    settings = get_settings()
    provider = settings.storage_provider
    sha256_checksum = hashlib.sha256(buffer).hexdigest()
    content_b64 = ""

    if provider == "S3":
        s3_key = f"vault/{storage_key}"
        s3_put_object(s3_key, buffer, mime_type)
        storage_key = s3_key
        logger.info("Uploaded document #%s to S3 (%s)", document_id, s3_key)
    elif provider == "LOCAL":
        uploads_dir = pathlib.Path(settings.uploads_dir).resolve()
        uploads_dir.mkdir(parents=True, exist_ok=True)
        target = (uploads_dir / pathlib.Path(storage_key).name).resolve()
        if uploads_dir not in target.parents:
            raise ValueError("Invalid local storage key")
        target.write_bytes(encrypt_binary_blob(buffer))
    else:
        content_b64 = base64.b64encode(encrypt_binary_blob(buffer)).decode("ascii")

    cursor.execute(
        """
        INSERT INTO document_blobs (
          document_id, storage_provider, storage_key, mime_type,
          file_size, content_base64, sha256_checksum
        ) VALUES (%s, %s, %s, %s, %s, %s, %s)
        ON DUPLICATE KEY UPDATE
          storage_provider = VALUES(storage_provider),
          storage_key = VALUES(storage_key),
          mime_type = VALUES(mime_type),
          file_size = VALUES(file_size),
          content_base64 = VALUES(content_base64),
          sha256_checksum = VALUES(sha256_checksum),
          updated_at = CURRENT_TIMESTAMP
        """,
        (document_id, provider, storage_key, mime_type, len(buffer), content_b64, sha256_checksum),
    )
    return {
        "storageProvider": provider,
        "storageKey": storage_key,
        "sha256Checksum": sha256_checksum,
        "fileSize": len(buffer),
    }


def retrieve_document_object(document_id: int) -> dict[str, Any] | None:
    row = fetch_one(
        """
        SELECT document_id AS documentId, storage_provider AS storageProvider,
               storage_key AS storageKey, mime_type AS mimeType, file_size AS fileSize,
               content_base64 AS contentBase64, sha256_checksum AS sha256Checksum
        FROM document_blobs
        WHERE document_id = %s
        """,
        (document_id,),
    )
    if not row:
        return None

    provider = row["storageProvider"]
    if provider == "S3":
        return {
            **row,
            "buffer": None,
            "presignedUrl": generate_s3_presigned_get_url(row["storageKey"]),
        }
    if provider == "LOCAL":
        uploads_dir = pathlib.Path(get_settings().uploads_dir).resolve()
        target = (uploads_dir / pathlib.Path(row["storageKey"]).name).resolve()
        if uploads_dir in target.parents and target.exists():
            return {**row, "buffer": decrypt_binary_blob(target.read_bytes()), "presignedUrl": None}
        return None

    raw_bytes = base64.b64decode(row["contentBase64"]) if row.get("contentBase64") else b""
    return {
        **row,
        "buffer": decrypt_binary_blob(raw_bytes) if raw_bytes else b"",
        "presignedUrl": None,
    }
