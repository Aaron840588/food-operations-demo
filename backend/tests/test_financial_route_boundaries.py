import os
import unittest

os.environ.setdefault("JWT_SECRET", "test-only-jwt-secret-at-least-32-bytes")

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app import auth, models
from app.database import Base, get_db
from app.main import app


class FinancialRouteBoundaryTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(bind=self.engine)
        self.role = "owner"
        with self.sessions() as db:
            db.add(models.ProductSKU(sku="BOUNDARY-SKU", product_name="Test Spread", category="Spreads & Sauces", size="100g", retail_price=100, reseller_price=90, warehouse_stock=0))
            db.add(models.ConsignmentPartner(id=1, name="Test Store"))
            db.flush()
            delivery = models.ConsignmentDelivery(id=1, partner_id=1, delivery_date="2026-10-15", dr_number="TEST-DR", is_paid=False)
            delivery.items.append(models.ConsignmentItem(sku="BOUNDARY-SKU", qty_delivered=2, units_sold=1, qty_pulled_out=0, reseller_price_snapshot=90, cost_per_unit_snapshot=30, store_price_snapshot=100))
            order = models.ResellerOrder(id=1, reseller_name="Test Reseller", order_date="2026-10-15", subtotal=100, grand_total=90)
            order.items.append(models.ResellerOrderItem(sku="BOUNDARY-SKU", quantity=1, price_snapshot=90, total_cost_snapshot=30))
            db.add_all([delivery, order])
            db.commit()
        def get_test_db():
            with self.sessions() as db:
                yield db
        app.dependency_overrides[get_db] = get_test_db
        app.dependency_overrides[auth.get_current_user] = lambda: models.User(id=99, username="test-user", role=self.role, is_active=True)
        self.client = TestClient(app, raise_server_exceptions=False)

    def tearDown(self):
        self.client.close()
        app.dependency_overrides.clear()
        self.engine.dispose()

    def test_unpaid_route_is_not_captured_as_a_delivery_id(self):
        response = self.client.get("/consignment/deliveries/unpaid")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual([delivery["id"] for delivery in response.json()], [1])

    def test_staff_cannot_read_owner_consignment_financials(self):
        self.role = "staff"
        for path in ("/consignment/partners", "/consignment/analytics", "/consignment/partners/1/deliveries", "/consignment/deliveries/1", "/consignment/deliveries/unpaid"):
            with self.subTest(path=path):
                self.assertEqual(self.client.get(path).status_code, 403)

    def test_staff_cannot_access_wholesale_orders_but_can_read_cashier_discount_tiers(self):
        self.role = "staff"
        for path in ("/resellers/orders", "/resellers/orders/1"):
            with self.subTest(path=path):
                self.assertEqual(self.client.get(path).status_code, 403)
        self.assertEqual(self.client.post("/resellers/orders/1/pay").status_code, 403)
        self.assertEqual(self.client.get("/resellers/discount-tiers").status_code, 200)

    def test_owner_financial_details_remain_available(self):
        delivery = self.client.get("/consignment/deliveries/1")
        self.assertEqual(delivery.status_code, 200, delivery.text)
        self.assertEqual(delivery.json()["items"][0]["cost_per_unit_snapshot"], 30)
        order = self.client.get("/resellers/orders/1")
        self.assertEqual(order.status_code, 200, order.text)
        self.assertEqual(order.json()["grand_total"], 90)


if __name__ == "__main__":
    unittest.main()
