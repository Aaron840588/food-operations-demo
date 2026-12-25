import json
import os
import unittest
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

os.environ.setdefault("JWT_SECRET", "test-only-jwt-secret-at-least-32-bytes")
os.environ["HH_DISABLE_EXTERNAL_NOTIFICATIONS"] = "1"

from app import auth, models
from app.database import Base, get_db
from app.main import app
from app.services.costing_service import CostingService


class Phase2BackendAndRoutingTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        Base.metadata.create_all(self.engine)
        self.session_factory = sessionmaker(bind=self.engine)

        db = self.session_factory()
        self.owner = models.User(
            username="owner_phase2",
            hashed_password="unused",
            role="owner",
            is_active=True,
        )
        self.staff = models.User(
            username="staff_phase2",
            hashed_password="unused",
            role="staff",
            is_active=True,
        )
        db.add_all([self.owner, self.staff])
        db.commit()
        db.refresh(self.owner)
        db.refresh(self.staff)
        self.owner_id = self.owner.id
        self.staff_id = self.staff.id
        self.active_role = "owner"
        db.close()

        def override_db():
            session = self.session_factory()
            try:
                yield session
            finally:
                session.close()

        def current_actor():
            if self.active_role == "staff":
                return models.User(
                    id=self.staff_id,
                    username="staff_phase2",
                    role="staff",
                    is_active=True,
                )
            return models.User(
                id=self.owner_id,
                username="owner_phase2",
                role="owner",
                is_active=True,
            )

        app.dependency_overrides[get_db] = override_db
        app.dependency_overrides[auth.get_current_user] = current_actor
        app.dependency_overrides[auth.require_owner] = current_actor
        self.client = TestClient(app)
        CostingService.clear_costing_cache()

    def tearDown(self):
        CostingService.clear_costing_cache()
        app.dependency_overrides.clear()
        self.client.close()
        self.engine.dispose()

    def _seed_market_event(
        self,
        *,
        sku1_qty: int = 10,
        sku2_qty: int = 6,
        warehouse_qty: int = 20,
    ) -> int:
        db = self.session_factory()
        p1 = models.ProductSKU(
            sku="TALLY-YP-01",
            product_name="Caramel Spread",
            category="Sweet",
            size="Large",
            retail_price=200.0,
            reseller_price=160.0,
            cost_override=70.0,
            cost_per_unit=70.0,
            labor_cost=10.0,
            utility_cost=5.0,
            warehouse_stock=warehouse_qty,
            is_active=True,
        )
        p2 = models.ProductSKU(
            sku="TALLY-TPP-01",
            product_name="Tuna Pasta",
            category="Pasta",
            size="Solo",
            retail_price=150.0,
            reseller_price=120.0,
            cost_override=50.0,
            cost_per_unit=50.0,
            labor_cost=8.0,
            utility_cost=4.0,
            warehouse_stock=warehouse_qty,
            is_active=True,
        )
        db.add_all([p1, p2])
        db.commit()
        db.close()

        res = self.client.post(
            "/market-events",
            json={
                "name": "Phase 2 Tally Market",
                "event_date": "2026-08-08",
                "location": "Legazpi",
                "status": "Active",
                "allocations": [
                    {"sku": "TALLY-YP-01", "quantity": sku1_qty},
                    {"sku": "TALLY-TPP-01", "quantity": sku2_qty},
                ],
            },
        )
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()["id"]

    # ------------------------------------------------------------------
    # 1. Daily Tally Endpoint (POST /market-events/{event_id}/tally)
    # ------------------------------------------------------------------
    def test_daily_tally_computes_sales_preserves_warehouse_stock_and_is_idempotent(self):
        event_id = self._seed_market_event(sku1_qty=10, sku2_qty=6, warehouse_qty=20)
        # After event activation, warehouse stock is 20 - 10 = 10 and 20 - 6 = 14

        payload = {
            "client_reference": "tally-20260808-eod-1",
            "counted_at": "2026-08-08T09:30:00Z",
            "lines": [
                {"sku": "TALLY-YP-01", "remaining_count": 3},   # sold = 7 @ 200 = 1400
                {"sku": "TALLY-TPP-01", "remaining_count": 4},  # sold = 2 @ 150 = 300
            ],
            "payment_split": {
                "cash": 1000.0,
                "gcash": 500.0,
                "bank": 200.0,
            },
        }
        res = self.client.post(f"/market-events/{event_id}/tally", json=payload)
        self.assertEqual(res.status_code, 200, res.text)
        body = res.json()
        self.assertEqual(body["status"], "ok")
        self.assertEqual(body["client_reference"], "tally-20260808-eod-1")
        self.assertEqual(body["recorded_sales_count"], 3)
        self.assertEqual(body["total_sold_units"], 9)

        alloc_by_sku = {a["sku"]: a for a in body["allocations"]}
        self.assertEqual(alloc_by_sku["TALLY-YP-01"]["quantity"], 3)
        self.assertEqual(alloc_by_sku["TALLY-YP-01"]["sold_quantity"], 7)
        self.assertEqual(alloc_by_sku["TALLY-TPP-01"]["quantity"], 4)
        self.assertEqual(alloc_by_sku["TALLY-TPP-01"]["sold_quantity"], 2)

        # Unsold stock must NOT be returned to warehouse_stock during tally
        db = self.session_factory()
        p1 = db.query(models.ProductSKU).filter(models.ProductSKU.sku == "TALLY-YP-01").one()
        p2 = db.query(models.ProductSKU).filter(models.ProductSKU.sku == "TALLY-TPP-01").one()
        self.assertEqual(p1.warehouse_stock, 10)
        self.assertEqual(p2.warehouse_stock, 14)

        # Sales list must expose source="tally" and correct tenders totaling 1700.00
        sales_res = self.client.get(f"/market-events/{event_id}/sales")
        self.assertEqual(sales_res.status_code, 200, sales_res.text)
        sales = sales_res.json()
        self.assertEqual(len(sales), 3)
        self.assertTrue(all(s["source"] == "tally" for s in sales))
        self.assertAlmostEqual(sum(s["total_amount"] for s in sales), 1700.0, places=2)
        self.assertEqual(
            {s["payment_method"]: s["total_amount"] for s in sales},
            {"Cash": 1000.0, "GCash": 500.0, "BPI / Bank Transfer": 200.0},
        )
        db.close()

        # Weekly dashboard must recognize full 1700.00 across all split tenders without double-counting units
        summary_res = self.client.get(
            "/dashboard/summary",
            params={
                "period": "custom",
                "date_from": "2026-08-08",
                "date_to": "2026-08-08",
            },
        )
        self.assertEqual(summary_res.status_code, 200, summary_res.text)
        weekly = summary_res.json()["owner_weekly"]
        self.assertAlmostEqual(weekly["kpis"]["weekly_net_sales"]["value"], 1700.0, places=2)
        analysis_by_sku = {r["sku"]: r for r in weekly["product_analysis"]}
        self.assertEqual(analysis_by_sku["TALLY-YP-01"]["units_sold"], 7)
        self.assertEqual(analysis_by_sku["TALLY-TPP-01"]["units_sold"], 2)

        # Idempotent replay with the same client_reference must not double-count
        replay_res = self.client.post(f"/market-events/{event_id}/tally", json=payload)
        self.assertEqual(replay_res.status_code, 200, replay_res.text)
        replay_body = replay_res.json()
        self.assertEqual(replay_body["status"], "ok")
        self.assertEqual(replay_body["client_reference"], "tally-20260808-eod-1")
        self.assertEqual(replay_body["recorded_sales_count"], 3)
        self.assertEqual(replay_body["total_sold_units"], 9)

        sales_after_replay = self.client.get(f"/market-events/{event_id}/sales").json()
        self.assertEqual(len(sales_after_replay), 3)
        replay_allocs = {a["sku"]: a["quantity"] for a in replay_body["allocations"]}
        self.assertEqual(replay_allocs, {"TALLY-YP-01": 3, "TALLY-TPP-01": 4})

    def test_daily_tally_validation_guards_and_zero_sold_idempotency(self):
        event_id = self._seed_market_event(sku1_qty=5, sku2_qty=4, warehouse_qty=10)

        # remaining_count > available_qty -> 422
        over_res = self.client.post(
            f"/market-events/{event_id}/tally",
            json={
                "client_reference": "tally-over-1",
                "lines": [{"sku": "TALLY-YP-01", "remaining_count": 6}],
            },
        )
        self.assertEqual(over_res.status_code, 422, over_res.text)

        # Zero sold units records marker with 0 sales and replays cleanly
        zero_payload = {
            "client_reference": "tally-zero-1",
            "lines": [{"sku": "TALLY-YP-01", "remaining_count": 5}],
        }
        zero_res = self.client.post(f"/market-events/{event_id}/tally", json=zero_payload)
        self.assertEqual(zero_res.status_code, 200, zero_res.text)
        self.assertEqual(zero_res.json()["recorded_sales_count"], 0)
        self.assertEqual(zero_res.json()["total_sold_units"], 0)

        zero_replay = self.client.post(f"/market-events/{event_id}/tally", json=zero_payload)
        self.assertEqual(zero_replay.status_code, 200, zero_replay.text)
        self.assertEqual(zero_replay.json()["recorded_sales_count"], 0)
        self.assertEqual(zero_replay.json()["total_sold_units"], 0)

    # ------------------------------------------------------------------
    # 2. Bulk Stock Optimistic Concurrency Guard (expected_stock -> 409)
    # ------------------------------------------------------------------
    def test_expected_stock_optimistic_concurrency_on_products_and_ingredients(self):
        db = self.session_factory()
        prod = models.ProductSKU(
            sku="OCC-YP-01",
            product_name="OCC Caramel Spread",
            category="Sweet",
            size="Solo",
            retail_price=160.0,
            reseller_price=130.0,
            warehouse_stock=12,
            is_active=True,
        )
        ing = models.RawIngredient(
            name="OCC Sugar",
            category="Dry",
            unit="g",
            price=100.0,
            net_weight=1000.0,
            cost_per_gram_unit=0.1,
            available_stock=500.0,
            reorder_level=50.0,
        )
        db.add_all([prod, ing])
        db.commit()
        ing_id = ing.id
        db.close()

        # Stale expected_stock on PUT /products/{sku} -> 409 with exact payload
        stale_prod = self.client.put(
            "/products/OCC-YP-01",
            json={"warehouse_stock": 15, "expected_stock": 10},
        )
        self.assertEqual(stale_prod.status_code, 409, stale_prod.text)
        self.assertEqual(
            stale_prod.json(),
            {
                "detail": "Stock changed since you loaded this page. Refresh and try again.",
                "current_stock": 12,
            },
        )

        # Matching expected_stock as Staff succeeds (200)
        self.active_role = "staff"
        ok_prod = self.client.put(
            "/products/OCC-YP-01",
            json={"warehouse_stock": 15, "expected_stock": 12},
        )
        self.assertEqual(ok_prod.status_code, 200, ok_prod.text)
        self.assertEqual(ok_prod.json()["warehouse_stock"], 15)

        # Stale expected_stock on PUT /raw-ingredients/{id} -> 409 with exact payload
        stale_ing = self.client.put(
            f"/raw-ingredients/{ing_id}",
            json={"available_stock": 650.0, "expected_stock": 400.0},
        )
        self.assertEqual(stale_ing.status_code, 409, stale_ing.text)
        self.assertEqual(
            stale_ing.json(),
            {
                "detail": "Stock changed since you loaded this page. Refresh and try again.",
                "current_stock": 500.0,
            },
        )

        # Matching expected_stock as Staff succeeds (200)
        ok_ing = self.client.put(
            f"/raw-ingredients/{ing_id}",
            json={"available_stock": 650.0, "expected_stock": 500.0},
        )
        self.assertEqual(ok_ing.status_code, 200, ok_ing.text)
        self.assertEqual(ok_ing.json()["available_stock"], 650.0)

    # ------------------------------------------------------------------
    # 3. Public deployment routing
    # ------------------------------------------------------------------
    def test_vercel_json_serves_assets_before_api_and_pages(self):
        repo_root = Path(__file__).resolve().parents[2]
        config = json.loads((repo_root / "vercel.json").read_text(encoding="utf-8"))

        self.assertEqual(
            config["routes"],
            [
                {"handle": "filesystem"},
                {"src": "/api/(.*)", "dest": "backend/app/main.py"},
                {"src": "/(.*)", "dest": "frontend/$1"},
            ],
        )


if __name__ == "__main__":
    unittest.main()
