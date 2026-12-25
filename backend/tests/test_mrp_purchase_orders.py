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


class MrpPurchaseOrderTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(bind=self.engine)
        self.current_user = models.User(id=1, username="owner", role="owner", is_active=True)
        with self.sessions() as db:
            db.add_all([
                models.Supplier(id=1, name="Test Vendor", contact_person="Vendor Contact", phone="test-phone", email="vendor@example.invalid"),
                models.Supplier(id=2, name="Other Vendor"),
            ])
            db.flush()
            db.add(models.RawIngredient(id=1, name="Test Flour", unit="g", price=200, net_weight=1000, cost_per_gram_unit=0.2, available_stock=100, reorder_level=200, supplier_id=1))
            db.commit()

        def get_test_db():
            with self.sessions() as db:
                yield db

        app.dependency_overrides[get_db] = get_test_db
        app.dependency_overrides[auth.get_current_user] = lambda: self.current_user
        self.client = TestClient(app, raise_server_exceptions=False)

    def tearDown(self):
        self.client.close()
        app.dependency_overrides.clear()
        self.engine.dispose()

    def draft(self, **overrides):
        payload = {"supplier_id": 1, "items": [{"ingredient_id": 1, "quantity": 100}]}
        payload.update(overrides)
        return self.client.post("/mrp/draft-po", json=payload)

    def test_staff_forecast_keeps_operational_data_and_redacts_purchase_cost(self):
        owner = self.client.get("/mrp/projections")
        self.assertEqual(owner.status_code, 200)
        self.assertEqual(owner.json()[0]["cost_per_unit"], 200)
        self.current_user.role = "staff"
        response = self.client.get("/mrp/projections")
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("cost_per_unit", response.json()[0])
        self.assertEqual(response.json()[0]["available_stock"], 100)

    def test_staff_cannot_read_purchase_order_prices(self):
        self.current_user.role = "staff"
        self.assertEqual(self.draft().status_code, 403)

    def test_owner_draft_uses_supplier_contact_and_whole_packs(self):
        response = self.draft()
        self.assertEqual(response.status_code, 200, response.text)
        result = response.json()
        self.assertEqual(result["supplier_contact"], "test-phone")
        # 100 g is still one 1,000 g pack at the supplier.
        self.assertEqual(result["items"][0]["amount_per_pack"], 1000)
        self.assertEqual(result["items"][0]["packs_to_buy"], 1)
        self.assertEqual(result["items"][0]["subtotal"], 200)
        self.assertEqual(result["grand_total"], 200)
        with self.sessions() as db:
            self.assertEqual(db.get(models.RawIngredient, 1).available_stock, 100)

    def test_unknown_supplier_or_ingredient_is_rejected(self):
        self.assertEqual(self.draft(supplier_id=999).status_code, 404)
        self.assertEqual(self.draft(items=[{"ingredient_id": 999, "quantity": 1}]).status_code, 404)

    def test_supplier_mismatch_and_duplicate_items_are_rejected(self):
        self.assertEqual(self.draft(supplier_id=2).status_code, 400)
        self.assertEqual(self.draft(items=[{"ingredient_id": 1, "quantity": 1}] * 2).status_code, 400)

    def test_nonpositive_or_nonfinite_quantities_are_rejected(self):
        for quantity in (0, -1, "NaN", "Infinity"):
            with self.subTest(quantity=quantity):
                self.assertEqual(self.draft(items=[{"ingredient_id": 1, "quantity": quantity}]).status_code, 422)

    def test_missing_cost_configuration_is_explained(self):
        with self.sessions() as db:
            db.get(models.RawIngredient, 1).net_weight = 0
            db.commit()
        response = self.draft()
        self.assertEqual(response.status_code, 400)
        self.assertIn("package", response.json()["detail"].lower())


if __name__ == "__main__":
    unittest.main()
