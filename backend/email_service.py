"""
Transactional Email Service supporting:
  - CONSOLE (dev default: logs structured message & records delivery)
  - SMTP (STARTTLS via smtplib)
  - RESEND (Resend HTTPS API via httpx)
"""
from __future__ import annotations

import base64
from email.message import EmailMessage
import smtplib
from typing import Any

import httpx

from backend.config import get_settings
from backend.logging_config import logger


def send_email(
    *,
    to_email: str,
    subject: str,
    html_body: str,
    text_body: str | None = None,
    attachments: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """
    Sends an email via the configured EMAIL_PROVIDER (CONSOLE | SMTP | RESEND).
    `attachments`: list of { "filename": str, "content": bytes, "mime_type": str }.
    """
    settings = get_settings()
    provider = settings.email_provider
    plain = text_body or subject

    if provider == "SMTP":
        if not settings.smtp_host:
            raise RuntimeError("EMAIL_PROVIDER=SMTP requires SMTP_HOST")
        msg = EmailMessage()
        msg["From"] = settings.email_from
        msg["To"] = to_email
        msg["Subject"] = subject
        msg.set_content(plain)
        msg.add_alternative(html_body, subtype="html")
        for att in attachments or []:
            maintype, _, subtype = (att.get("mime_type") or "application/octet-stream").partition("/")
            msg.add_attachment(
                att["content"],
                maintype=maintype,
                subtype=subtype or "octet-stream",
                filename=att["filename"],
            )
        with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=20) as server:
            server.ehlo()
            server.starttls()
            if settings.smtp_user and settings.smtp_password:
                server.login(settings.smtp_user, settings.smtp_password)
            server.send_message(msg)
        logger.info("Sent SMTP email to %s | subject=%s", to_email, subject)
        return {"provider": "SMTP", "to": to_email, "subject": subject, "delivered": True}

    if provider == "RESEND":
        if not settings.resend_api_key:
            raise RuntimeError("EMAIL_PROVIDER=RESEND requires RESEND_API_KEY")
        payload: dict[str, Any] = {
            "from": settings.email_from,
            "to": [to_email],
            "subject": subject,
            "html": html_body,
            "text": plain,
        }
        if attachments:
            payload["attachments"] = [
                {
                    "filename": a["filename"],
                    "content": base64.b64encode(a["content"]).decode("ascii"),
                }
                for a in attachments
            ]
        with httpx.Client(timeout=20.0) as client:
            res = client.post(
                "https://api.resend.com/emails",
                headers={"Authorization": f"Bearer {settings.resend_api_key}"},
                json=payload,
            )
            res.raise_for_status()
            data = res.json()
        logger.info("Sent Resend email to %s | id=%s", to_email, data.get("id"))
        return {"provider": "RESEND", "to": to_email, "subject": subject, "delivered": True, "id": data.get("id")}

    # CONSOLE dev mode
    logger.info(
        "[EMAIL:CONSOLE] to=%s | subject=%s | attachments=%d",
        to_email,
        subject,
        len(attachments or []),
    )
    return {"provider": "CONSOLE", "to": to_email, "subject": subject, "delivered": True}


def build_welcome_email(
    display_name: str,
    email: str,
    temp_password: str,
    login_url: str,
    company_name: str = "Northstar HR",
    accent_color: str = "#0071e3",
) -> tuple[str, str]:
    brand = (company_name or "Northstar HR").strip()
    color = accent_color if accent_color and accent_color.startswith("#") else "#0071e3"
    subject = f"Welcome to {brand} — Your Account is Ready"
    html = f"""
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 560px; margin: 0 auto; color: #0f172a;">
      <h2 style="margin-bottom: 8px;">Welcome aboard, {display_name}!</h2>
      <p>Your {brand} employee portal account has been provisioned.</p>
      <p><strong>Email:</strong> {email}<br/><strong>Temporary Password:</strong> <code>{temp_password}</code></p>
      <p>You will be prompted to set a new personal password on your first sign-in.</p>
      <p><a href="{login_url}" style="display:inline-block;padding:10px 18px;background:{color};color:#fff;text-decoration:none;border-radius:8px;font-weight:600;">Sign In to {brand}</a></p>
    </div>
    """
    return subject, html


def build_password_reset_email(
    display_name: str,
    reset_token: str,
    reset_url: str,
    company_name: str = "Northstar HR",
    accent_color: str = "#0071e3",
) -> tuple[str, str]:
    brand = (company_name or "Northstar HR").strip()
    color = accent_color if accent_color and accent_color.startswith("#") else "#0071e3"
    subject = f"{brand} — Password Reset Request"
    html = f"""
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 560px; margin: 0 auto; color: #0f172a;">
      <h2>Reset Your Password</h2>
      <p>Hi {display_name}, use the reset code below within 30 minutes to choose a new password:</p>
      <p style="font-family: monospace; font-size: 16px; background: #f1f5f9; padding: 12px; border-radius: 8px;">{reset_token}</p>
      <p><a href="{reset_url}" style="color:{color};">Open Password Reset</a></p>
      <p style="font-size:12px;color:#64748b;">If you did not request this, you can safely ignore this email.</p>
    </div>
    """
    return subject, html
