import os
import unittest
from decimal import Decimal
from unittest.mock import patch

os.environ.setdefault("JWT_SECRET", "test-only-jwt-secret-at-least-32-bytes")

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app import auth, models
from app.database import Base, get_db
from app.main import app


class BackupExportTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(bind=self.engine)
        self.user = models.User(id=1, username="backup-owner", role="owner", is_active=True, hashed_password="private-password-hash")
        with self.sessions() as db:
            db.add(self.user)
            db.add(models.ProductSKU(sku="BACKUP-SKU", product_name="Backup Product", category="Spreads & Sauces", size="100g", retail_price=125.5, reseller_price=100, warehouse_stock=0))
            db.flush()
            db.add(models.Recipe(sku="BACKUP-SKU", yield_weight=1000, portion_size=100, notes="Keep these recipe instructions"))
            db.add(models.OverheadConfig(category="utility", particular="Electricity", cost_per_month=1000))
            db.add(models.CategoryOverheadRate(category="Spreads & Sauces", labor_cost_per_unit=5, utility_cost_per_unit=2))
            event = models.MarketEvent(name="Backup Event", event_date="2026-10-15", location="Test Venue", status="Active")
            db.add(event)
            db.flush()
            sale = models.MarketEventSale(event_id=event.id, payment_method="Cash", total_amount=Decimal("125.50"), subtotal_amount=Decimal("125.50"), client_reference="backup-test-reference")
            sale.items.append(models.MarketEventSaleItem(sku="BACKUP-SKU", quantity=1, price_snapshot=Decimal("125.50"), total_cost_snapshot=40))
            db.add(sale)
            db.commit()

        self.current_role = "owner"
        app.dependency_overrides[auth.get_current_user] = lambda: models.User(id=1, username="backup-owner", role=self.current_role, is_active=True)
        def get_test_db():
            with self.sessions() as db:
                yield db
        app.dependency_overrides[get_db] = get_test_db
        self.client = TestClient(app, raise_server_exceptions=False)

    def tearDown(self):
        self.client.close()
        app.dependency_overrides.clear()
        self.engine.dispose()

    def test_export_handles_current_recipe_overhead_and_decimal_fields(self):
        response = self.client.get("/backup")
        self.assertEqual(response.status_code, 200, response.text)
        data = response.json()
        self.assertEqual(data["recipes"][0]["notes"], "Keep these recipe instructions")
        self.assertEqual(data["overhead_configs"][0]["cost_per_month"], 1000)
        self.assertEqual(data["category_overhead_rates"][0]["labor_cost_per_unit"], 5)
        self.assertEqual(Decimal(str(data["market_event_sale_items"][0]["price_snapshot"])), Decimal("125.50"))
        self.assertEqual(data["market_event_sale_items"][0]["total_cost_snapshot"], 40)
        self.assertIn("attachment", response.headers["content-disposition"])

    def test_all_business_tables_are_covered_and_credentials_are_excluded(self):
        response = self.client.get("/backup")
        self.assertEqual(response.status_code, 200)
        data = response.json()
        excluded = {"refresh_tokens", "login_rate_limits", "push_subscriptions"}
        self.assertEqual(set(data) - {"_backup_metadata"}, set(Base.metadata.tables) - excluded)
        self.assertTrue(excluded.isdisjoint(data))
        self.assertNotIn("hashed_password", data["users"][0])
        self.assertNotIn("private-password-hash", response.text)

    def test_staff_is_forbidden_and_export_does_not_write_into_the_checkout(self):
        self.current_role = "staff"
        self.assertEqual(self.client.get("/backup").status_code, 403)
        self.current_role = "owner"
        with patch("app.main.os.makedirs") as makedirs:
            response = self.client.get("/backup")
        self.assertEqual(response.status_code, 200)
        makedirs.assert_not_called()


if __name__ == "__main__":
    unittest.main()
