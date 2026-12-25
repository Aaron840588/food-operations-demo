import os
import unittest
from datetime import datetime, timezone
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

os.environ.setdefault("JWT_SECRET", "test-only-jwt-secret-at-least-32-bytes")
os.environ["HH_DISABLE_EXTERNAL_NOTIFICATIONS"] = "1"

from app import auth, models
from app.database import Base, get_db
from app.main import RESET_TEST_DATA_CONFIRMATION_PHRASE, app
from app.services.costing_service import CostingService
from app.services.owner_dashboard_service import OWNER_PRODUCT_CATEGORIES, _business_category


class ProdSafetyAndAuditTests(unittest.TestCase):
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
            username="owner_safety",
            hashed_password="unused",
            role="owner",
            is_active=True,
        )
        db.add(self.owner)
        db.commit()
        db.refresh(self.owner)
        self.owner_id = self.owner.id
        db.close()

        def override_db():
            session = self.session_factory()
            try:
                yield session
            finally:
                session.close()

        def current_owner():
            return models.User(
                id=self.owner_id,
                username="owner_safety",
                role="owner",
                is_active=True,
            )

        app.dependency_overrides[get_db] = override_db
        app.dependency_overrides[auth.get_current_user] = current_owner
        app.dependency_overrides[auth.require_owner] = current_owner
        self.client = TestClient(app)
        CostingService.clear_costing_cache()

    def tearDown(self):
        CostingService.clear_costing_cache()
        app.dependency_overrides.clear()
        self.client.close()
        self.engine.dispose()

    def _seed_reset_probe_records(self) -> None:
        db = self.session_factory()
        prod = models.ProductSKU(
            sku="SAFE-YP-01",
            product_name="Safety Caramel Spread",
            category="Sweet",
            size="Large",
            retail_price=220.0,
            reseller_price=180.0,
            warehouse_stock=12,
            is_active=True,
        )
        db.add(prod)
        db.flush()
        db.add(
            models.InventoryTransaction(
                sku=prod.sku,
                transaction_type="receive",
                qty=12.0,
                user_id=self.owner_id,
                notes="Initial stock before reset probe",
            )
        )
        db.commit()
        db.close()

    def test_reset_test_data_blocked_in_production_preview_and_unset_env(self):
        self._seed_reset_probe_records()

        blocked_env_cases = [
            {"ENVIRONMENT": "production", "VERCEL_ENV": "", "ENV": "", "VERCEL": ""},
            {"ENVIRONMENT": "development", "VERCEL_ENV": "production", "ENV": "", "VERCEL": "1"},
            {"ENVIRONMENT": "development", "VERCEL_ENV": "preview", "ENV": "", "VERCEL": "1"},
            {"ENVIRONMENT": "", "VERCEL_ENV": "", "ENV": "", "VERCEL": "1"},
            {"ENVIRONMENT": "", "VERCEL_ENV": "", "ENV": "", "VERCEL": ""},
            {"ENVIRONMENT": "staging", "VERCEL_ENV": "", "ENV": "", "VERCEL": ""},
        ]

        for env_override in blocked_env_cases:
            with self.subTest(env=env_override), patch.dict(os.environ, env_override, clear=False):
                # Must return 403 even with valid phrase AND even with empty body
                res_with_phrase = self.client.post(
                    "/admin/reset-test-data",
                    json={"confirmation_phrase": RESET_TEST_DATA_CONFIRMATION_PHRASE},
                )
                self.assertEqual(res_with_phrase.status_code, 403, res_with_phrase.text)

                res_no_body = self.client.post("/admin/reset-test-data")
                self.assertEqual(res_no_body.status_code, 403, res_no_body.text)

        # Confirm seeded data remained completely untouched
        db = self.session_factory()
        self.assertEqual(db.query(models.InventoryTransaction).count(), 1)
        prod = db.query(models.ProductSKU).filter(models.ProductSKU.sku == "SAFE-YP-01").one()
        self.assertEqual(prod.warehouse_stock, 12)
        db.close()

    def test_reset_test_data_requires_typed_confirmation_phrase_in_dev_and_test(self):
        self._seed_reset_probe_records()

        test_env = {"ENVIRONMENT": "test", "VERCEL_ENV": "", "ENV": "", "VERCEL": ""}
        with patch.dict(os.environ, test_env, clear=False):
            # Missing body -> 400
            res_missing = self.client.post("/admin/reset-test-data")
            self.assertEqual(res_missing.status_code, 400, res_missing.text)

            # Wrong phrase -> 400
            res_wrong = self.client.post(
                "/admin/reset-test-data",
                json={"confirmation_phrase": "reset all"},
            )
            self.assertEqual(res_wrong.status_code, 400, res_wrong.text)

            db = self.session_factory()
            self.assertEqual(db.query(models.InventoryTransaction).count(), 1)
            db.close()

            # Exact phrase in development/test -> 200 and clears dynamic data
            res_ok = self.client.post(
                "/admin/reset-test-data",
                json={"confirmation_phrase": RESET_TEST_DATA_CONFIRMATION_PHRASE},
            )
            self.assertEqual(res_ok.status_code, 200, res_ok.text)

        db = self.session_factory()
        self.assertEqual(db.query(models.InventoryTransaction).count(), 0)
        prod = db.query(models.ProductSKU).filter(models.ProductSKU.sku == "SAFE-YP-01").one()
        self.assertEqual(prod.warehouse_stock, 0)
        db.close()

    def test_market_closeout_return_and_waste_populate_created_at_with_utc_timezone(self):
        db = self.session_factory()
        sku_code = "CLOSE-YP-01"
        db.add(
            models.ProductSKU(
                sku=sku_code,
                product_name="Closeout Caramel Spread",
                category="Spreads & Sauces",
                size="Large",
                retail_price=250.0,
                reseller_price=200.0,
                warehouse_stock=20,
                is_active=True,
            )
        )
        db.commit()
        db.close()

        # Create Active market event with allocation of 10 units
        create_res = self.client.post(
            "/market-events",
            json={
                "name": "Closeout Timestamp Market",
                "event_date": "2026-08-09",
                "location": "Salcedo",
                "status": "Active",
                "allocations": [{"sku": sku_code, "quantity": 10}],
            },
        )
        self.assertEqual(create_res.status_code, 200, create_res.text)
        event_id = create_res.json()["id"]

        # Close out event with 2 wasted units -> 8 unsold units returned
        close_res = self.client.put(
            f"/market-events/{event_id}",
            json={
                "status": "Completed",
                "actual_closing_cash": 0.0,
                "actual_cash_collected": 0.0,
                "actual_gcash_collected": 0.0,
                "actual_maya_collected": 0.0,
                "actual_bank_collected": 0.0,
                "actual_card_collected": 0.0,
                "cash_float": 0.0,
                "allocations": [
                    {
                        "sku": sku_code,
                        "quantity": 10,
                        "wasted_quantity": 2,
                        "waste_reason": "Damaged lid",
                    }
                ],
            },
        )
        self.assertEqual(close_res.status_code, 200, close_res.text)

        # Verify database rows have non-null created_at
        db = self.session_factory()
        txs = db.query(models.InventoryTransaction).all()
        return_tx = next(
            tx for tx in txs if "Unsold stock returned from closed Market Event" in (tx.notes or "")
        )
        waste_tx = next(
            tx for tx in txs if "Waste logged during closeout of Market Event" in (tx.notes or "")
        )
        self.assertIsNotNone(return_tx.created_at)
        self.assertIsNotNone(waste_tx.created_at)
        self.assertEqual(return_tx.qty, 8.0)
        self.assertEqual(waste_tx.qty, -2.0)
        db.close()

        # Verify API returns explicit UTC timezone on created_at
        list_res = self.client.get("/inventory-transactions")
        self.assertEqual(list_res.status_code, 200, list_res.text)
        rows = list_res.json()
        return_row = next(
            row for row in rows if "Unsold stock returned from closed Market Event" in (row["notes"] or "")
        )
        waste_row = next(
            row for row in rows if "Waste logged during closeout of Market Event" in (row["notes"] or "")
        )
        for row in (return_row, waste_row):
            self.assertIsNotNone(row["created_at"])
            self.assertTrue(
                row["created_at"].endswith("Z") or row["created_at"].endswith("+00:00"),
                f"Expected explicit UTC timezone suffix, got: {row['created_at']}",
            )
            parsed = datetime.fromisoformat(row["created_at"].replace("Z", "+00:00"))
            self.assertEqual(parsed.utcoffset(), timezone.utc.utcoffset(parsed))

    def test_inventory_transactions_sorted_created_at_desc_nulls_last_id_desc(self):
        db = self.session_factory()
        prod = models.ProductSKU(
            sku="SORT-YP-01",
            product_name="Sort Test Spread",
            category="Spreads & Sauces",
            size="Solo",
            retail_price=150.0,
            reseller_price=120.0,
            warehouse_stock=10,
            is_active=True,
        )
        db.add(prod)
        db.flush()

        t_old = datetime(2026, 8, 1, 9, 0, 0)
        t_tie = datetime(2026, 8, 2, 12, 0, 0)
        t_new = datetime(2026, 8, 3, 15, 30, 0)

        rows_to_insert = [
            models.InventoryTransaction(
                sku=prod.sku,
                transaction_type="receive",
                qty=1.0,
                notes="null_older_id",
                created_at=t_old,
            ),
            models.InventoryTransaction(
                sku=prod.sku,
                transaction_type="receive",
                qty=2.0,
                notes="old_timestamp",
                created_at=t_old,
            ),
            models.InventoryTransaction(
                sku=prod.sku,
                transaction_type="receive",
                qty=3.0,
                notes="tie_lower_id",
                created_at=t_tie,
            ),
            models.InventoryTransaction(
                sku=prod.sku,
                transaction_type="receive",
                qty=4.0,
                notes="tie_higher_id",
                created_at=t_tie,
            ),
            models.InventoryTransaction(
                sku=prod.sku,
                transaction_type="receive",
                qty=5.0,
                notes="newest_timestamp",
                created_at=t_new,
            ),
            models.InventoryTransaction(
                sku=prod.sku,
                transaction_type="receive",
                qty=6.0,
                notes="null_newer_id",
                created_at=t_old,
            ),
        ]
        db.add_all(rows_to_insert)
        db.commit()

        # Simulate legacy NULL timestamps already present in production database
        db.execute(
            text(
                "UPDATE inventory_transactions SET created_at = NULL "
                "WHERE notes IN ('null_older_id', 'null_newer_id')"
            )
        )
        db.commit()
        db.close()

        res = self.client.get("/inventory-transactions")
        self.assertEqual(res.status_code, 200, res.text)
        data = res.json()

        self.assertEqual(
            [row["notes"] for row in data],
            [
                "newest_timestamp",
                "tie_higher_id",
                "tie_lower_id",
                "old_timestamp",
                "null_newer_id",
                "null_older_id",
            ],
        )

        # Non-null rows carry explicit UTC timezone; legacy NULL rows serialize cleanly as None
        for row in data[:4]:
            self.assertIsNotNone(row["created_at"])
            self.assertTrue(
                row["created_at"].endswith("Z") or row["created_at"].endswith("+00:00"),
                f"Expected explicit UTC timezone on {row['notes']}: {row['created_at']}",
            )
        self.assertIsNone(data[4]["created_at"])
        self.assertIsNone(data[5]["created_at"])

    def test_owner_weekly_product_analysis_includes_pasta_category(self):
        self.assertIn("Pasta", OWNER_PRODUCT_CATEGORIES)

        db = self.session_factory()
        spread = models.ProductSKU(
            sku="S01-IND-01",
            product_name="Caramel Spread",
            category="Sweet",
            size="Large",
            retail_price=220.0,
            reseller_price=180.0,
            cost_override=70.0,
            cost_per_unit=70.0,
            labor_cost=10.0,
            utility_cost=5.0,
            warehouse_stock=10,
            is_active=True,
        )
        sandwich = models.ProductSKU(
            sku="W21-HF-SW-SVR",
            product_name="Pesto Chicken Labneh",
            category="Savory",
            size="Half",
            retail_price=180.0,
            reseller_price=150.0,
            cost_override=65.0,
            cost_per_unit=65.0,
            labor_cost=10.0,
            utility_cost=5.0,
            warehouse_stock=10,
            is_active=True,
        )
        pasta_bmc = models.ProductSKU(
            sku="P04-SL-PASTA",
            product_name="Bacon Mac & Cheese",
            category="Pasta Tub",
            size="Solo",
            retail_price=160.0,
            reseller_price=135.0,
            cost_override=48.29,
            cost_per_unit=48.29,
            labor_cost=8.0,
            utility_cost=4.0,
            warehouse_stock=15,
            is_active=True,
        )
        pasta_tpp = models.ProductSKU(
            sku="P01-SL-PASTA",
            product_name="Tuna Pasta",
            category="Pasta",
            size="Solo",
            retail_price=175.0,
            reseller_price=145.0,
            cost_override=55.0,
            cost_per_unit=55.0,
            labor_cost=8.0,
            utility_cost=4.0,
            warehouse_stock=15,
            is_active=True,
        )
        ice_candy = models.ProductSKU(
            sku="IC-MANGO-01",
            product_name="Mango Ice Candy",
            category="Ice Candy",
            size="Solo",
            retail_price=35.0,
            reseller_price=30.0,
            cost_override=12.0,
            cost_per_unit=12.0,
            warehouse_stock=20,
            is_active=True,
        )
        gift_set = models.ProductSKU(
            sku="GS-DUO-01",
            product_name="Pasta & Spread Gift Set",
            category="Gift Sets & Packages",
            size="Box",
            retail_price=500.0,
            reseller_price=420.0,
            cost_override=180.0,
            cost_per_unit=180.0,
            warehouse_stock=5,
            is_active=True,
        )
        db.add_all([spread, sandwich, pasta_bmc, pasta_tpp, ice_candy, gift_set])
        db.flush()

        # Verify direct category classification
        self.assertEqual(_business_category(spread), "Spreads & Sauces")
        self.assertEqual(_business_category(sandwich), "Sandwiches & Salads")
        self.assertEqual(_business_category(pasta_bmc), "Pasta")
        self.assertEqual(_business_category(pasta_tpp), "Pasta")
        self.assertEqual(_business_category(ice_candy), "Other")
        self.assertEqual(_business_category(gift_set), "Other")

        # Record a Pasta wholesale order in the target week so cost_by_category & units_sold are exercised
        order = models.ResellerOrder(
            reseller_name="Pasta Buyer",
            order_date="2026-07-29",
            subtotal=405.0,
            discount_amount=0.0,
            tax_amount=0.0,
            grand_total=405.0,
            is_paid=True,
        )
        order.items.append(
            models.ResellerOrderItem(
                sku=pasta_bmc.sku,
                quantity=3,
                price_snapshot=135.0,
                food_cost_snapshot=48.29,
                labor_cost_snapshot=8.0,
                utility_cost_snapshot=4.0,
                total_cost_snapshot=60.29,
                cost_status_snapshot="ok",
            )
        )
        db.add(order)
        db.commit()
        db.close()

        summary_res = self.client.get(
            "/dashboard/summary",
            params={
                "period": "custom",
                "date_from": "2026-07-27",
                "date_to": "2026-08-02",
            },
        )
        self.assertEqual(summary_res.status_code, 200, summary_res.text)
        weekly = summary_res.json()["owner_weekly"]
        by_sku = {row["sku"]: row for row in weekly["product_analysis"]}

        self.assertIn("P04-SL-PASTA", by_sku)
        self.assertIn("P01-SL-PASTA", by_sku)
        self.assertIn("S01-IND-01", by_sku)
        self.assertIn("W21-HF-SW-SVR", by_sku)
        self.assertNotIn("IC-MANGO-01", by_sku)
        self.assertNotIn("GS-DUO-01", by_sku)

        self.assertEqual(by_sku["P04-SL-PASTA"]["category"], "Pasta")
        self.assertEqual(by_sku["P01-SL-PASTA"]["category"], "Pasta")
        self.assertEqual(by_sku["P04-SL-PASTA"]["units_sold"], 3)
        self.assertEqual(by_sku["P04-SL-PASTA"]["weekly_net_sales"], 405.0)

        cost_categories = {row["category"]: row for row in weekly["cost_by_category"]}
        self.assertIn("Pasta", cost_categories)
        self.assertAlmostEqual(cost_categories["Pasta"]["food_cost"], 144.87, places=2)

        summary_categories = {row["category"] for row in summary_res.json()["category_averages"]}
        self.assertIn("Pasta", summary_categories)


if __name__ == "__main__":
    unittest.main()
