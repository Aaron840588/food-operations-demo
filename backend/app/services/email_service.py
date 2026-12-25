import os
import json
import logging
import urllib.request
import urllib.error
from typing import Optional

import smtplib
from email.mime.text import MIMEText
from email.mime.multipart import MIMEMultipart

from ..database import PUBLIC_DEMO_MODE

logger = logging.getLogger("hh_backend.email_service")

RESEND_API_URL = "https://api.resend.com/emails"


def external_notifications_disabled() -> bool:
    # The public sample never sends email, whatever is configured.
    if PUBLIC_DEMO_MODE:
        return True
    return (os.getenv("HH_DISABLE_EXTERNAL_NOTIFICATIONS") or "").strip().lower() in {
        "1", "true", "yes", "on",
    }

def get_resend_api_key() -> Optional[str]:
    return os.getenv("RESEND_API_KEY") or None

def get_sender_email() -> str:
    return os.getenv("RESEND_FROM_EMAIL") or "Food Operations Pre-Orders <onboarding@resend.dev>"

def get_owner_notification_email() -> str:
    return (os.getenv("OWNER_NOTIFICATION_EMAIL") or "").strip()

def send_gmail_smtp_email(to_email: str, subject: str, html_body: str) -> bool:
    """Send email directly via Gmail SMTP. Tries port 465 SSL first, then port 587 STARTTLS."""
    try:
        gmail_user = (os.getenv("GMAIL_USER") or "").strip()
        raw_pass = os.getenv("GMAIL_APP_PASSWORD") or os.getenv("SMTP_PASSWORD") or ""
        gmail_pass = raw_pass.replace(" ", "").strip()
        if not gmail_user or not gmail_pass:
            return False

        recipients = [e.strip() for e in to_email.split(",") if e.strip()]
        if not recipients:
            return False

        msg = MIMEMultipart("alternative")
        msg["Subject"] = subject
        msg["From"] = f"Food Operations <{gmail_user}>"
        msg["To"] = ", ".join(recipients)
        msg.attach(MIMEText(html_body, "html"))

        # Try Port 465 SSL first (most reliable in serverless environments like Vercel)
        try:
            with smtplib.SMTP_SSL("smtp.gmail.com", 465, timeout=4) as server:
                server.login(gmail_user, gmail_pass)
                server.sendmail(gmail_user, recipients, msg.as_string())
                logger.info("Gmail SMTP_SSL (465) sent successfully.")
                return True
        except Exception as exc1:
            logger.warning("Gmail SMTP_SSL (465) failed (%s). Retrying via STARTTLS (587)...", type(exc1).__name__)
            try:
                with smtplib.SMTP("smtp.gmail.com", 587, timeout=4) as server:
                    server.starttls()
                    server.login(gmail_user, gmail_pass)
                    server.sendmail(gmail_user, recipients, msg.as_string())
                    logger.info("Gmail SMTP (587) sent successfully.")
                    return True
            except Exception as exc2:
                logger.error("Gmail SMTP dispatch failed. SSL: %s | TLS: %s", type(exc1).__name__, type(exc2).__name__)
                return False
    except Exception as exc:
        logger.error("Gmail SMTP dispatch failed cleanly (%s).", type(exc).__name__)
        return False

def send_resend_email(to_email: str, subject: str, html_body: str) -> bool:
    """Send an email using Resend HTTP API. Returns True if successfully sent."""
    api_key = get_resend_api_key()
    if not api_key:
        logger.info("RESEND_API_KEY not configured. Skipping email dispatch.")
        return False

    recipients = [e.strip() for e in to_email.split(",") if e.strip()]
    if not recipients:
        return False

    payload = {
        "from": get_sender_email(),
        "to": recipients,
        "subject": subject,
        "html": html_body,
    }

    try:
        data = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(
            RESEND_API_URL,
            data=data,
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
                "User-Agent": "Food Operations/2.8",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            resp_data = json.loads(resp.read().decode("utf-8"))
            logger.info("Resend email sent successfully. Resend ID: %s", resp_data.get("id"))
            return True
    except urllib.error.HTTPError as e:
        error_body = e.read().decode("utf-8") if e.fp else ""
        logger.error("Failed to send Resend email (HTTP %d).", e.code)

        # Handle Resend sandbox domain restriction by forwarding only if RESEND_SANDBOX_EMAIL is configured
        if e.code == 403 or "testing" in error_body.lower() or "validation_error" in error_body.lower():
            fallback_target = (os.getenv("RESEND_SANDBOX_EMAIL") or "").strip()
            if fallback_target and fallback_target not in recipients:
                logger.info("Resend Sandbox restriction active. Forwarding email alert to configured sandbox address.")
                return send_resend_email(fallback_target, f"[SANDBOX ALERT for {to_email}] {subject}", html_body)
        return False
    except Exception as exc:
        logger.error("Unexpected error sending Resend email (%s).", type(exc).__name__)
        return False

def send_gmail_webhook_email(to_email: str, subject: str, html_body: str) -> bool:
    """Send email via Google Apps Script HTTPS Webhook. Zero port blocks, sends from configured Gmail account."""
    webhook_url = os.getenv("GMAIL_WEBHOOK_URL")
    if not webhook_url:
        return False
    recipients = [e.strip() for e in to_email.split(",") if e.strip()]
    if not recipients:
        return False
    try:
        payload = json.dumps({
            "to": ", ".join(recipients),
            "subject": subject,
            "html": html_body,
        }).encode("utf-8")
        req = urllib.request.Request(
            webhook_url,
            data=payload,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            logger.info("Gmail Webhook email sent successfully.")
            return True
    except Exception as exc:
        logger.error("Gmail Webhook email dispatch failed (%s).", type(exc).__name__)
        return False

def dispatch_email(to_email: str, subject: str, html_body: str) -> bool:
    """Dispatch email using Google Webhook first, Gmail SMTP second, and Resend API third."""
    if external_notifications_disabled():
        logger.info("External notifications are disabled; skipping email dispatch.")
        return False
    if os.getenv("GMAIL_WEBHOOK_URL"):
        if send_gmail_webhook_email(to_email, subject, html_body):
            return True
    if os.getenv("GMAIL_APP_PASSWORD") or os.getenv("SMTP_PASSWORD"):
        if send_gmail_smtp_email(to_email, subject, html_body):
            return True
    return send_resend_email(to_email, subject, html_body)


def send_preorder_emails(preorder) -> dict:
    """Send both customer confirmation email and owner notification email for a newly placed preorder."""
    results = {"customer_email_sent": False, "owner_email_sent": False}

    if not preorder:
        return results

    # Format items table HTML
    items_rows = ""
    for item in (getattr(preorder, "items", []) or []):
        name = getattr(item, "product_name_snapshot", "Product Item")
        size = getattr(item, "size_snapshot", "")
        size_str = f" ({size})" if size else ""
        qty = getattr(item, "quantity", 1)
        price = float(getattr(item, "unit_price_snapshot", 0) or 0)
        line_total = float(getattr(item, "line_total_snapshot", 0) or 0)

        items_rows += f"""
        <tr>
            <td style="padding: 10px 12px; border-bottom: 1px solid #f1f5f9; font-weight: 600; color: #1e293b;">{name}{size_str}</td>
            <td style="padding: 10px 12px; border-bottom: 1px solid #f1f5f9; text-align: center; color: #475569;">{qty}</td>
            <td style="padding: 10px 12px; border-bottom: 1px solid #f1f5f9; text-align: right; font-family: monospace; color: #475569;">₱{price:,.2f}</td>
            <td style="padding: 10px 12px; border-bottom: 1px solid #f1f5f9; text-align: right; font-family: monospace; font-weight: 700; color: #0f172a;">₱{line_total:,.2f}</td>
        </tr>
        """

    total_amount = float(getattr(preorder, "total_amount", 0) or 0)
    customer_name = getattr(preorder, "customer_name", "Customer")
    contact_email = getattr(preorder, "contact_email", "")
    contact_phone = getattr(preorder, "contact_phone", "")
    public_ref = getattr(preorder, "public_reference", "PREORDER")

    ful_date_raw = str(getattr(preorder, "requested_fulfillment_date", ""))
    try:
        from datetime import datetime as _dt
        d_obj = _dt.strptime(ful_date_raw, "%Y-%m-%d")
        ful_date = d_obj.strftime("%A, %B %d, %Y")
    except Exception:
        ful_date = ful_date_raw

    ful_time_raw = str(getattr(preorder, "requested_fulfillment_time", ""))
    try:
        from datetime import datetime as _dt
        t_obj = _dt.strptime(ful_time_raw[:5], "%H:%M")
        ful_time = t_obj.strftime("%I:%M %p").lstrip("0")
    except Exception:
        ful_time = ful_time_raw

    ful_method = getattr(preorder, "fulfillment_method", "Pickup")
    address = getattr(preorder, "delivery_address", "")
    notes = getattr(preorder, "notes", "")

    # 1. Customer Confirmation Email
    if contact_email and "@" in contact_email:
        cust_html = f"""
        <!DOCTYPE html>
        <html>
        <head>
          <meta charset="utf-8">
          <style>
            body {{ font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #fcf8f2; color: #1e293b; margin: 0; padding: 20px; }}
            .container {{ max-width: 580px; margin: 0 auto; background: #ffffff; border-radius: 16px; border: 1px solid #ece5da; overflow: hidden; box-shadow: 0 4px 12px rgba(0,0,0,0.05); }}
            .header {{ background-color: #885625; padding: 24px; text-align: center; color: #ffffff; }}
            .header h1 {{ margin: 0; font-size: 22px; font-weight: 800; letter-spacing: 0.5px; }}
            .header p {{ margin: 4px 0 0 0; font-size: 13px; opacity: 0.9; }}
            .content {{ padding: 24px; }}
            .badge {{ display: inline-block; padding: 4px 12px; background-color: #fef3c7; color: #92400e; font-size: 11px; font-weight: 800; border-radius: 20px; text-transform: uppercase; margin-bottom: 16px; }}
            .meta-box {{ background-color: #f8fafc; border-radius: 12px; border: 1px solid #e2e8f0; padding: 16px; margin-bottom: 20px; }}
            .meta-item {{ font-size: 13px; margin-bottom: 6px; }}
            .meta-item strong {{ color: #0f172a; }}
            table {{ width: 100%; border-collapse: collapse; margin-top: 12px; font-size: 13px; }}
            th {{ background-color: #f1f5f9; color: #475569; text-transform: uppercase; font-size: 10px; font-weight: 800; padding: 8px 12px; text-align: left; }}
            .total-row {{ font-size: 16px; font-weight: 800; color: #885625; text-align: right; padding-top: 16px; border-top: 2px solid #885625; }}
            .footer {{ background-color: #f8fafc; padding: 16px; text-align: center; font-size: 12px; color: #64748b; border-top: 1px solid #e2e8f0; }}
          </style>
        </head>
        <body>
          <div class="container">
            <div class="header">
              <h1>Food Operations</h1>
              <p>Customer Pre-Order Receipt</p>
            </div>
            <div class="content">
              <span class="badge">Pre-Order Status: Pending (Kitchen Received)</span>
              <h2 style="margin: 0 0 8px 0; font-size: 18px; color: #0f172a;">Hi {customer_name},</h2>
              <p style="font-size: 14px; color: #475569; line-height: 1.5; margin-top: 0;">
                Thank you for your pre-order! We have received your order details and our kitchen team is preparing it for your requested date.
              </p>

              <div class="meta-box">
                <div class="meta-item"><strong>Reference Token:</strong> <span style="font-family: monospace; font-weight: 700; color: #885625;">#{public_ref}</span></div>
                <div class="meta-item"><strong>Requested Date:</strong> {ful_date} @ {ful_time}</div>
                <div class="meta-item"><strong>Fulfillment Method:</strong> {ful_method}</div>
                {f'<div class="meta-item"><strong>Delivery Address:</strong> {address}</div>' if address else ''}
                {f'<div class="meta-item"><strong>Contact Phone:</strong> {contact_phone}</div>' if contact_phone else ''}
                {f'<div class="meta-item"><strong>Notes:</strong> {notes}</div>' if notes else ''}
              </div>

              <h3 style="font-size: 14px; font-weight: 700; margin-bottom: 8px; color: #0f172a;">Order Items</h3>
              <table>
                <thead>
                  <tr>
                    <th>Product</th>
                    <th style="text-align: center;">Qty</th>
                    <th style="text-align: right;">Unit Price</th>
                    <th style="text-align: right;">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {items_rows}
                </tbody>
              </table>

              <div class="total-row">
                Total Amount: <span>₱{total_amount:,.2f}</span>
              </div>

              <div style="margin-top: 24px; padding: 12px; background: #fffbe0; border-radius: 8px; font-size: 12px; color: #744210;">
                <strong>What happens next?</strong> Our staff will reach out to confirm your pickup/delivery time and payment preferences.
              </div>
            </div>

            <div class="footer">
              Food Operations<br>
              Need help? Reply to this email or contact us directly.
            </div>
          </div>
        </body>
        </html>
        """
        results["customer_email_sent"] = dispatch_email(
            to_email=contact_email,
            subject=f"Your Pre-Order Confirmation #{public_ref}",
            html_body=cust_html,
        )

    # 2. Owner Notification Email
    owner_email = get_owner_notification_email()
    if owner_email:
        owner_html = f"""
        <!DOCTYPE html>
        <html>
        <head>
          <meta charset="utf-8">
          <style>
            body {{ font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f1f5f9; color: #0f172a; margin: 0; padding: 20px; }}
            .container {{ max-width: 580px; margin: 0 auto; background: #ffffff; border-radius: 16px; border: 1px solid #cbd5e1; overflow: hidden; }}
            .header {{ background-color: #0f172a; padding: 20px; color: #ffffff; text-align: center; }}
            .header h1 {{ margin: 0; font-size: 20px; font-weight: 800; }}
            .content {{ padding: 24px; }}
            .alert-banner {{ background-color: #dbeafe; border: 1px solid #93c5fd; color: #1e40af; padding: 12px 16px; border-radius: 8px; font-weight: 700; font-size: 13px; margin-bottom: 16px; }}
            table {{ width: 100%; border-collapse: collapse; font-size: 13px; margin-top: 12px; }}
            th {{ background-color: #f8fafc; color: #64748b; font-size: 10px; font-weight: 800; text-transform: uppercase; padding: 8px 12px; text-align: left; }}
          </style>
        </head>
        <body>
          <div class="container">
            <div class="header">
              <h1>🔔 New Customer Pre-Order</h1>
            </div>
            <div class="content">
              <div class="alert-banner">
                Reference #{public_ref} from {customer_name}
              </div>

              <p style="font-size: 13px; color: #334155; margin-bottom: 12px;">
                <strong>Customer Name:</strong> {customer_name}<br>
                <strong>Contact Phone:</strong> {contact_phone or 'N/A'}<br>
                <strong>Contact Email:</strong> {contact_email or 'N/A'}<br>
                <strong>Fulfillment:</strong> {ful_method} on {ful_date} @ {ful_time}<br>
                {f'<strong>Delivery Address:</strong> {address}<br>' if address else ''}
                {f'<strong>Customer Notes:</strong> {notes}<br>' if notes else ''}
              </p>

              <table>
                <thead>
                  <tr>
                    <th>Item</th>
                    <th style="text-align: center;">Qty</th>
                    <th style="text-align: right;">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {items_rows}
                </tbody>
              </table>

              <div style="font-size: 18px; font-weight: 800; color: #0f172a; text-align: right; margin-top: 16px;">
                Total Order Value: <span>₱{total_amount:,.2f}</span>
              </div>
            </div>
          </div>
        </body>
        </html>
        """
        results["owner_email_sent"] = dispatch_email(
            to_email=owner_email,
            subject=f"🔔 New Pre-Order #{public_ref} from {customer_name} (₱{total_amount:,.2f})",
            html_body=owner_html,
        )

    return results
