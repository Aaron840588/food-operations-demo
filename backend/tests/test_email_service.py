import os
import unittest
from unittest.mock import patch, MagicMock
from app.services.email_service import (
    dispatch_email,
    get_owner_notification_email,
    send_gmail_smtp_email,
    send_preorder_emails,
    send_resend_email,
)

class TestEmailService(unittest.TestCase):
    @patch("app.services.email_service.get_resend_api_key", return_value="re_test_key_12345")
    @patch("urllib.request.urlopen")
    def test_send_resend_email_success(self, mock_urlopen, mock_key):
        mock_resp = MagicMock()
        mock_resp.read.return_value = b'{"id": "msg_12345"}'
        mock_resp.__enter__.return_value = mock_resp
        mock_urlopen.return_value = mock_resp

        result = send_resend_email("test@example.com", "Test Subject", "<p>Hello</p>")
        self.assertTrue(result)

    @patch("app.services.email_service.get_resend_api_key", return_value=None)
    def test_send_resend_email_without_key_skips_gracefully(self, mock_key):
        result = send_resend_email("test@example.com", "Test Subject", "<p>Hello</p>")
        self.assertFalse(result)

    @patch("app.services.email_service.dispatch_email", return_value=True)
    def test_send_preorder_emails(self, mock_send):
        mock_item = MagicMock()
        mock_item.product_name_snapshot = "Pesto Spread"
        mock_item.size_snapshot = "200g"
        mock_item.quantity = 2
        mock_item.unit_price_snapshot = 250.0
        mock_item.line_total_snapshot = 500.0

        mock_preorder = MagicMock()
        mock_preorder.customer_name = "Maria Santos"
        mock_preorder.contact_email = "maria@example.com"
        mock_preorder.contact_phone = "09171234567"
        mock_preorder.public_reference = "PRE-8472"
        mock_preorder.requested_fulfillment_date = "2026-08-10"
        mock_preorder.requested_fulfillment_time = "14:00"
        mock_preorder.fulfillment_method = "Pickup"
        mock_preorder.total_amount = 500.0
        mock_preorder.items = [mock_item]

        with patch.dict(os.environ, {"OWNER_NOTIFICATION_EMAIL": "owner@example.com"}, clear=False):
            res = send_preorder_emails(mock_preorder)
        self.assertTrue(res["customer_email_sent"])
        self.assertTrue(res["owner_email_sent"])
        self.assertEqual(mock_send.call_count, 2)

    def test_email_helpers_have_no_hardcoded_personal_gmail_fallback(self):
        with patch.dict(
            os.environ,
            {
                "OWNER_NOTIFICATION_EMAIL": "",
                "GMAIL_USER": "",
                "GMAIL_APP_PASSWORD": "app-password",
                "SMTP_PASSWORD": "",
            },
            clear=False,
        ):
            self.assertEqual(get_owner_notification_email(), "")
            self.assertFalse(send_gmail_smtp_email("test@example.com", "Test", "<p>Body</p>"))

    @patch("app.services.email_service.send_gmail_webhook_email")
    @patch("app.services.email_service.send_gmail_smtp_email")
    @patch("app.services.email_service.send_resend_email")
    def test_dispatch_email_honors_external_notification_guard(self, mock_resend, mock_smtp, mock_webhook):
        with patch.dict(os.environ, {"HH_DISABLE_EXTERNAL_NOTIFICATIONS": "1"}, clear=False):
            result = dispatch_email("test@example.com", "Test", "<p>Test</p>")

        self.assertFalse(result)
        mock_webhook.assert_not_called()
        mock_smtp.assert_not_called()
        mock_resend.assert_not_called()

if __name__ == "__main__":
    unittest.main()
