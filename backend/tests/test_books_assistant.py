"""Unit test suite for Sales, Expenses & Books of Accounts Assistant."""

from datetime import date, datetime
from decimal import Decimal
import unittest

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from sqlalchemy.pool import StaticPool

from app.database import Base, get_db
from app import auth, models
from app.main import app


class BooksAssistantTest(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=self.engine)
        Base.metadata.create_all(bind=self.engine)
        self.db = TestingSessionLocal()

        def override_get_db():
            try:
                yield self.db
            finally:
                pass

        app.dependency_overrides[get_db] = override_get_db

        # Create test users
        self.owner_user = models.User(username="kat_owner", role="owner", hashed_password=auth.get_password_hash("testpass"))
        self.staff_user = models.User(username="staff_juan", role="staff", hashed_password=auth.get_password_hash("testpass"))
        self.db.add(self.owner_user)
        self.db.add(self.staff_user)
        self.db.commit()

        self.client = TestClient(app)
        self.owner_token = auth.create_access_token(data={"sub": "kat_owner", "role": "owner"})
        self.staff_token = auth.create_access_token(data={"sub": "staff_juan", "role": "staff"})

        self.owner_headers = {"Authorization": f"Bearer {self.owner_token}"}
        self.staff_headers = {"Authorization": f"Bearer {self.staff_token}"}

    def tearDown(self):
        self.client.close()
        self.db.close()
        Base.metadata.drop_all(bind=self.engine)
        app.dependency_overrides.clear()
        self.engine.dispose()

    def test_daily_transaction_lifecycle(self):
        """Staff creates sale/expense -> owner approves -> Marks Ready -> Marks Written."""
        # 1. Staff records sale
        sale_res = self.client.post(
            "/books/transactions",
            json={
                "transaction_type": "Sale",
                "transaction_date": str(date.today()),
                "customer_or_payee": "Walk-in Retail Customer",
                "description": "2x Chili Garlic Oil, 1x Pesto",
                "category": "Direct Retail Customer",
                "classification": "Business Expense",
                "amount": 650.00,
                "payment_method": "Cash",
                "reference_number": "POS-1001",
                "notes": "Morning sale",
            },
            headers=self.staff_headers,
        )
        self.assertEqual(sale_res.status_code, 200)
        tx = sale_res.json()
        tx_id = tx["id"]
        self.assertEqual(tx["status"], "For Review")
        self.assertEqual(float(tx["amount"]), 650.00)

        # 2. Owner reviews & approves
        approve_res = self.client.post(
            f"/books/transactions/{tx_id}/review",
            json={"action": "approve", "classification": "Business Expense"},
            headers=self.owner_headers,
        )
        self.assertEqual(approve_res.status_code, 200)
        self.assertEqual(approve_res.json()["status"], "Approved")

        # 3. Mark ready to write
        ready_res = self.client.post(
            f"/books/transactions/{tx_id}/review",
            json={"action": "mark_ready"},
            headers=self.owner_headers,
        )
        self.assertEqual(ready_res.status_code, 200)
        self.assertEqual(ready_res.json()["status"], "Ready to Write")

        # 4. Ready to write queue includes this entry
        queue_res = self.client.get("/books/ready-to-write", headers=self.owner_headers)
        self.assertEqual(queue_res.status_code, 200)
        self.assertTrue(any(t["id"] == tx_id for t in queue_res.json()))

        # 5. Owner records physical blue book page & line number
        written_res = self.client.post(
            f"/books/transactions/{tx_id}/mark-written",
            json={
                "written_book_type": "Cash Receipts Book",
                "written_page_number": 42,
                "written_line_number": 5,
                "date_written": str(date.today()),
            },
            headers=self.owner_headers,
        )
        self.assertEqual(written_res.status_code, 200)
        written_data = written_res.json()
        self.assertEqual(written_data["status"], "Written in Book")
        self.assertEqual(written_data["written_page_number"], 42)

    def test_monthly_closing_and_reopen_audit(self):
        """Test month locking gate and owner-only reopening with audit record."""
        ym = date.today().strftime("%Y-%m")

        # Lock month (should succeed when no unapproved items remain)
        lock_res = self.client.post(
            "/books/monthly-closing/lock",
            json={"year_month": ym},
            headers=self.owner_headers,
        )
        self.assertEqual(lock_res.status_code, 200)
        self.assertEqual(lock_res.json()["status"], "Locked")

        # Staff cannot reopen
        reopen_staff = self.client.post(
            "/books/monthly-closing/reopen",
            json={"year_month": ym, "reopen_reason": "Need to add late invoice"},
            headers=self.staff_headers,
        )
        self.assertEqual(reopen_staff.status_code, 403)

        # Owner reopens with reason
        reopen_owner = self.client.post(
            "/books/monthly-closing/reopen",
            json={"year_month": ym, "reopen_reason": "Owner correction for late supplier bill"},
            headers=self.owner_headers,
        )
        self.assertEqual(reopen_owner.status_code, 200)
        self.assertEqual(reopen_owner.json()["status"], "Open")
        self.assertEqual(reopen_owner.json()["reopen_reason"], "Owner correction for late supplier bill")

    def test_manual_book_template_configuration(self):
        """Test configurable blue book template creation."""
        tmpl_res = self.client.post(
            "/books/templates",
            json={
                "name": "Cash Disbursements Blue Book 2026",
                "book_type": "Cash Disbursements",
                "columns_json": '[{"name":"Date","field":"transaction_date"},{"name":"Voucher No","field":"reference_number"},{"name":"Payee","field":"customer_or_payee"},{"name":"Amount","field":"amount"}]',
                "is_active": True,
            },
            headers=self.owner_headers,
        )
        self.assertEqual(tmpl_res.status_code, 200)
        self.assertEqual(tmpl_res.json()["name"], "Cash Disbursements Blue Book 2026")


if __name__ == "__main__":
    unittest.main()
