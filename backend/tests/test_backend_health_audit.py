import io
import os
import re
import unittest
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
from unittest.mock import patch

import openpyxl
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

os.environ.setdefault("JWT_SECRET", "test-only-jwt-secret-at-least-32-bytes")
os.environ["HH_DISABLE_EXTERNAL_NOTIFICATIONS"] = "1"

from app import auth, main, models, schemas
from app.database import Base, get_db
from app.routers import market_events as market_events_router
from app.services import books_excel_import_service, books_service
from app.services.costing_service import CostingService
from app.services.fifo_service import FifoService
from app.services.owner_dashboard_service import build_owner_weekly_dashboard
from app.time_utils import MANILA_TZ, manila_date_range_to_utc_naive, utc_naive_to_manila


def _make_workbook_bytes(headers, rows):
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.append(headers)
    for row in rows:
        ws.append(row)
    stream = io.BytesIO()
    wb.save(stream)
    return stream.getvalue()


class BackendHealthAuditTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(autocommit=False, autoflush=False, bind=self.engine)
        self.db = self.Session()

        self.owner = models.User(
            id=1,
            username="owner",
            hashed_password=auth.get_password_hash("owner-pass"),
            role="owner",
            is_active=True,
            hourly_rate=100.0,
        )
        self.staff = models.User(
            id=2,
            username="staff1",
            hashed_password=auth.get_password_hash("staff-pass"),
            role="staff",
            is_active=True,
            hourly_rate=75.0,
        )
        self.warehouse = models.Warehouse(id=1, name="Main Facility", is_active=True)
        self.db.add_all([self.owner, self.staff, self.warehouse])
        self.db.commit()

        self.active_user = self.owner

        def override_db():
            db = self.Session()
            try:
                yield db
            finally:
                db.close()

        app_ref = main.app
        app_ref.dependency_overrides[get_db] = override_db
        app_ref.dependency_overrides[auth.get_current_user] = lambda: self.active_user
        self.client = TestClient(app_ref)
        CostingService.clear_costing_cache()

    def tearDown(self):
        CostingService.clear_costing_cache()
        main.app.dependency_overrides.clear()
        self.client.close()
        self.db.close()
        self.engine.dispose()

    def _add_product(self, sku="S01-IND-SWT", name="Caramel Spread", category="Spreads & Sauces", price=250.0, stock=20):
        product = models.ProductSKU(
            sku=sku,
            product_name=name,
            category=category,
            size="Large",
            retail_price=price,
            reseller_price=200.0,
            cost_override=80.0,
            cost_per_unit=80.0,
            labor_cost=10.0,
            utility_cost=3.28,
            warehouse_stock=stock,
            is_active=True,
        )
        self.db.add(product)
        self.db.add(models.WarehouseStock(warehouse_id=1, sku=sku, quantity=float(stock)))
        self.db.commit()
        return product

    # ------------------------------------------------------------------
    # C1: PHT (Asia/Manila UTC+8) 00:00–07:59 boundary tests
    # ------------------------------------------------------------------
    def test_c1_pht_early_morning_sale_included_in_today_and_excluded_from_yesterday(self):
        product = self._add_product()
        event = models.MarketEvent(
            name="Midnight Pop-Up",
            event_date="2026-08-03",
            location="BGC",
            status="Active",
            is_deleted=False,
        )
        self.db.add(event)
        self.db.flush()

        # 2026-08-03 01:30 Asia/Manila == 2026-08-02 17:30 UTC (stored UTC-naive)
        sale_ts_utc_naive = datetime(2026, 8, 2, 17, 30, 0)
        sale = models.MarketEventSale(
            event_id=event.id,
            cashier_id=self.owner.id,
            client_reference="pht-midnight-sale-001",
            payment_method="Cash",
            subtotal_amount=Decimal("250.00"),
            total_amount=Decimal("250.00"),
            cash_received=Decimal("250.00"),
            timestamp=sale_ts_utc_naive,
        )
        sale.items.append(
            models.MarketEventSaleItem(
                sku=product.sku,
                quantity=1,
                price_snapshot=Decimal("250.00"),
                food_cost_snapshot=80.0,
                labor_cost_snapshot=10.0,
                utility_cost_snapshot=3.28,
                total_cost_snapshot=93.28,
                cost_status_snapshot="ok",
            )
        )
        self.db.add(sale)
        self.db.commit()

        # Summary for 2026-08-03 PHT must include the 01:30 PHT sale
        res_today = self.client.get(
            "/dashboard/summary?period=custom&date_from=2026-08-03&date_to=2026-08-03"
        )
        self.assertEqual(res_today.status_code, 200)
        data_today = res_today.json()
        self.assertEqual(data_today["analytics"]["market_sales"], 250.0)
        self.assertEqual(data_today["owner_weekly"]["kpis"]["weekly_net_sales"]["value"], 250.0)

        # Summary for 2026-08-02 PHT must NOT include the 2026-08-03 01:30 PHT sale
        res_prev = self.client.get(
            "/dashboard/summary?period=custom&date_from=2026-08-02&date_to=2026-08-02"
        )
        self.assertEqual(res_prev.status_code, 200)
        data_prev = res_prev.json()
        self.assertEqual(data_prev["analytics"]["market_sales"], 0.0)
        self.assertEqual(data_prev["owner_weekly"]["kpis"]["weekly_net_sales"]["value"], 0.0)

    def test_c1_market_analytics_uses_manila_hour_and_weekend(self):
        product = self._add_product()
        event = models.MarketEvent(
            name="Saturday Morning Market",
            event_date="2026-08-01",
            location="Makati",
            status="Completed",
            is_deleted=False,
        )
        self.db.add(event)
        self.db.flush()

        # 2026-08-01 (Saturday) 06:00 PHT == 2026-07-31 (Friday) 22:00 UTC
        sale = models.MarketEventSale(
            event_id=event.id,
            cashier_id=self.owner.id,
            client_reference="pht-saturday-6am-001",
            payment_method="Cash",
            subtotal_amount=Decimal("500.00"),
            total_amount=Decimal("500.00"),
            cash_received=Decimal("500.00"),
            timestamp=datetime(2026, 7, 31, 22, 0, 0),
        )
        sale.items.append(
            models.MarketEventSaleItem(
                sku=product.sku,
                quantity=2,
                price_snapshot=Decimal("250.00"),
            )
        )
        self.db.add(sale)
        self.db.commit()

        res = self.client.get("/market-events/analytics/summary")
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertEqual(body["hourly_sales"], [{"hour": "06:00", "sales": 500.0}])
        self.assertEqual(body["weekend_sales"], 500.0)
        self.assertEqual(body["weekday_sales"], 0.0)

    def test_c1_books_preorder_mrp_and_fifo_use_manila_date_between_00_and_08_pht(self):
        # 2026-08-01 02:00 PHT == 2026-07-31 18:00 UTC
        fake_manila_now = datetime(2026, 8, 1, 2, 0, 0, tzinfo=MANILA_TZ)

        # Books transaction in August 2026
        tx = models.BookTransaction(
            transaction_type="Sale",
            status="For Review",
            transaction_date=date(2026, 8, 1),
            customer_or_payee="Walk-in",
            description="Early August sale",
            category="Direct Retail Customer",
            classification="Business Expense",
            amount=Decimal("300.00"),
            payment_method="Cash",
            reference_number="R-1",
            created_by_user_id=self.owner.id,
        )
        self.db.add(tx)
        self.db.commit()

        with patch("app.services.books_service.manila_today", return_value=fake_manila_now.date()):
            stats = books_service.compute_dashboard_stats(self.db, None)
        self.assertEqual(stats.monthly_digital_sales, Decimal("300.00"))

        with patch("app.routers.books.manila_today", return_value=fake_manila_now.date()):
            reg_res = self.client.get("/books/reports/register")
        self.assertEqual(reg_res.status_code, 200)
        self.assertEqual(reg_res.json()["year_month"], "2026-08")

        # Public preorder rejects 2026-07-31 when Manila is already 2026-08-01 02:00 PHT
        self._add_product(sku="PRE-PHT-1")
        raw_token = "T" * 36
        import hashlib
        form = models.PreorderForm(
            name="PHT Test Form",
            token_hash=hashlib.sha256(raw_token.encode("utf-8")).hexdigest(),
            token_hint=raw_token[-8:],
            is_enabled=True,
            fulfillment_methods_json='["Pickup"]',
            payment_preferences_json='["Cash"]',
            extension_json="{}",
        )
        self.db.add(form)
        self.db.commit()

        with patch("app.routers.preorders.manila_today", return_value=fake_manila_now.date()):
            preorder_res = self.client.post(
                f"/preorders/public/{raw_token}",
                json={
                    "submission_reference": "ref-pht-midnight-0001",
                    "customer_name": "Maria",
                    "contact_phone": "09171234567",
                    "requested_fulfillment_date": "2026-07-31",
                    "requested_fulfillment_time": "10:00:00",
                    "fulfillment_method": "Pickup",
                    "items": [{"sku": "PRE-PHT-1", "quantity": 1}],
                },
            )
        self.assertEqual(preorder_res.status_code, 422)

        # Draft PO & FIFO batch code use 2026-08-01 Manila date
        sup = models.Supplier(name="Manila Dairy", contact_person="Ben", phone="123")
        self.db.add(sup)
        self.db.flush()
        ing = models.RawIngredient(
            name="Sugar",
            unit="g",
            price=50.0,
            net_weight=1000.0,
            available_stock=100.0,
            supplier_id=sup.id,
        )
        self.db.add(ing)
        self.db.commit()

        with patch("app.main.get_manila_now", return_value=fake_manila_now):
            po_res = self.client.post(
                "/mrp/draft-po",
                json={"supplier_id": sup.id, "items": [{"ingredient_id": ing.id, "quantity": 5}]},
            )
        self.assertEqual(po_res.status_code, 200)
        self.assertEqual(po_res.json()["date"], "2026-08-01")
        self.assertIn("20260801", po_res.json()["po_number"])

        with patch("app.services.fifo_service.manila_now", return_value=fake_manila_now):
            FifoService.adjust_ingredient_batches_on_manual(ing.id, 100.0, 150.0, self.owner.id, self.db)
            self.db.commit()
        batch = self.db.query(models.IngredientBatch).filter_by(raw_ingredient_id=ing.id).one()
        self.assertTrue(batch.batch_code.startswith("BATCH-MANUAL-IN-20260801-020000"))

    # ------------------------------------------------------------------
    # C2: Owner Dashboard Completed event closeout fallback without crash
    # ------------------------------------------------------------------
    def test_c2_owner_dashboard_handles_completed_event_without_itemized_sales(self):
        event = models.MarketEvent(
            name="Closeout Only Bazaar",
            event_date="2026-08-04",
            location="Alabang",
            status="Completed",
            is_deleted=False,
            initial_cash_balance=1000.0,
            actual_closing_cash=2500.0,
            cash_expenses=Decimal("200.00"),
            cash_refunds=Decimal("50.00"),
            gcash_sales=Decimal("400.00"),
            bpi_sales=Decimal("300.00"),
        )
        self.db.add(event)
        self.db.commit()

        dashboard = build_owner_weekly_dashboard(
            self.db,
            date(2026, 8, 3),
            date(2026, 8, 9),
            now=datetime(2026, 8, 5, 12, 0, tzinfo=MANILA_TZ),
        )
        # cash_rev = 2500 - 1000 + 200 + 50 = 1750; + gcash 400 + bpi 300 = 2450
        self.assertEqual(dashboard["kpis"]["weekly_net_sales"]["value"], 2450.0)

    # ------------------------------------------------------------------
    # C3: Suppliers contact_name & contact_person compatibility
    # ------------------------------------------------------------------
    def test_c3_suppliers_crud_persists_contact_person_and_returns_contact_name(self):
        create_res = self.client.post(
            "/suppliers",
            json={"name": "Pili Growers", "contact_name": "Mang Jose", "phone": "09170001111"},
        )
        self.assertEqual(create_res.status_code, 200)
        created = create_res.json()
        self.assertEqual(created["contact_name"], "Mang Jose")
        self.assertEqual(created["contact_person"], "Mang Jose")

        sup_id = created["id"]
        put_res = self.client.put(
            f"/suppliers/{sup_id}",
            json={"contact_name": "Ate Liza"},
        )
        self.assertEqual(put_res.status_code, 200)
        self.assertEqual(put_res.json()["contact_name"], "Ate Liza")
        self.assertEqual(put_res.json()["contact_person"], "Ate Liza")

        list_res = self.client.get("/suppliers")
        self.assertEqual(list_res.status_code, 200)
        self.assertEqual(list_res.json()[0]["contact_person"], "Ate Liza")
        self.assertEqual(list_res.json()[0]["contact_name"], "Ate Liza")

    # ------------------------------------------------------------------
    # C4: Preorder item edit, soft-archive, and default archive exclusion
    # ------------------------------------------------------------------
    def test_c4_preorder_items_edit_and_soft_archive_work_and_hide_archived(self):
        p1 = self._add_product(sku="PRE-A", name="Spread A", price=150.0)
        p2 = self._add_product(sku="PRE-B", name="Spread B", price=200.0)
        form = models.PreorderForm(
            name="Main Form",
            token_hash="a" * 64,
            token_hint="aaaaaaaa",
            is_enabled=True,
        )
        self.db.add(form)
        self.db.flush()
        po = models.Preorder(
            public_reference="HH-TESTARCHIVE01",
            form_id=form.id,
            submission_reference="sub-ref-c4-01",
            submission_fingerprint="b" * 64,
            fulfillment_client_reference="PREORDER-HH-TESTARCHIVE01",
            customer_name="Juan",
            contact_phone="09181112222",
            requested_fulfillment_date=date(2026, 8, 10),
            requested_fulfillment_time=time(10, 0),
            fulfillment_method="Pickup",
            status="Pending",
            payment_status="Unpaid",
            total_amount=Decimal("150.00"),
        )
        self.db.add(po)
        self.db.flush()
        self.db.add(
            models.PreorderItem(
                preorder_id=po.id,
                sku=p1.sku,
                product_name_snapshot=p1.product_name,
                size_snapshot=p1.size,
                quantity=1,
                unit_price_snapshot=Decimal("150.00"),
                line_total_snapshot=Decimal("150.00"),
            )
        )
        self.db.commit()

        patch_res = self.client.patch(
            f"/preorders/{po.id}/items",
            json={"items": [{"sku": p2.sku, "quantity": 2}, {"sku": p2.sku, "quantity": 1}]},
        )
        self.assertEqual(patch_res.status_code, 200)
        self.assertEqual(Decimal(str(patch_res.json()["total_amount"])), Decimal("600.00"))

        arch_res = self.client.post(
            f"/preorders/{po.id}/archive?hard_delete=false",
            json={"reason": "Customer requested cancellation"},
        )
        self.assertEqual(arch_res.status_code, 200)
        self.assertEqual(arch_res.json()["status"], "success")

        default_list = self.client.get("/preorders")
        self.assertEqual(default_list.status_code, 200)
        self.assertEqual(default_list.json()["total"], 0)

        with_archived = self.client.get("/preorders?include_archived=true")
        self.assertEqual(with_archived.status_code, 200)
        self.assertEqual(with_archived.json()["total"], 1)

    # ------------------------------------------------------------------
    # C5: Books Excel Import preserves Particulars & Ref No, validates dates/locks
    # ------------------------------------------------------------------
    def test_c5_books_excel_import_preserves_columns_and_enforces_dates_and_locks(self):
        good_xlsx = _make_workbook_bytes(
            ["Date", "Type", "Particulars", "Description", "Category", "Amount", "Payment Method", "Ref No"],
            [["2026-08-05", "Sale", "Sari-Sari Store", "5 jars", "Direct Retail Customer", 1250, "GCash", "GC-9988"]],
        )
        batch = books_excel_import_service.commit_spreadsheet_import(
            self.db, good_xlsx, "aug.xlsx", None, self.owner
        )
        self.assertEqual(batch.successful_rows, 1)
        tx = self.db.query(models.BookTransaction).filter_by(import_batch_id=batch.id).one()
        self.assertEqual(tx.customer_or_payee, "Sari-Sari Store")
        self.assertEqual(tx.reference_number, "GC-9988")

        bad_date_xlsx = _make_workbook_bytes(
            ["Date", "Type", "Particulars", "Amount"],
            [["not-a-date", "Sale", "Someone", 100]],
        )
        from fastapi import HTTPException
        with self.assertRaises(HTTPException) as bad_exc:
            books_excel_import_service.commit_spreadsheet_import(
                self.db, bad_date_xlsx, "bad.xlsx", None, self.owner
            )
        self.assertEqual(bad_exc.exception.status_code, 400)

        self.db.add(models.MonthlyBookClose(year_month="2026-07", status="Locked"))
        self.db.commit()
        locked_xlsx = _make_workbook_bytes(
            ["Date", "Type", "Particulars", "Amount"],
            [["2026-07-15", "Expense", "Vendor", 500]],
        )
        with self.assertRaises(HTTPException) as lock_exc:
            books_excel_import_service.commit_spreadsheet_import(
                self.db, locked_xlsx, "locked.xlsx", None, self.owner
            )
        self.assertEqual(lock_exc.exception.status_code, 400)

    # ------------------------------------------------------------------
    # C6: Logout revokes token, refresh slides expiry & uses Lax, startup skips PG
    # ------------------------------------------------------------------
    def test_c6_auth_cookie_sliding_refresh_logout_and_pg_startup_skip(self):
        # COOKIE_SECURE defaults to True in CI/production, so exercise auth cookies over HTTPS.
        with TestClient(main.app, base_url="https://testserver") as https_client:
            login_res = https_client.post("/login", json={"username": "owner", "password": "owner-pass"})
            self.assertEqual(login_res.status_code, 200)
            set_cookie_login = login_res.headers.get("set-cookie", "").lower()
            self.assertIn("samesite=lax", set_cookie_login)

            db_tok = self.db.query(models.RefreshToken).filter_by(username="owner").first()
            # Backdate slightly to assert refresh slides forward
            db_tok.expires_at = datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(days=5)
            self.db.commit()

            ref_res = https_client.post("/auth/refresh")
            self.assertEqual(ref_res.status_code, 200)
            self.assertIn("samesite=lax", ref_res.headers.get("set-cookie", "").lower())
            self.db.expire_all()
            db_tok_after = self.db.query(models.RefreshToken).filter_by(id=db_tok.id).one()
            self.assertGreater(db_tok_after.expires_at, datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(days=10))

            logout_res = https_client.post("/auth/logout")
            self.assertEqual(logout_res.status_code, 200)
            self.db.expire_all()
            self.assertTrue(self.db.query(models.RefreshToken).filter_by(id=db_tok.id).one().is_revoked)

            ref_after_logout = https_client.post("/auth/refresh")
            self.assertEqual(ref_after_logout.status_code, 401)
            https_client.cookies.set("hh_refresh_token", db_tok.token)
            replay_after_logout = https_client.post("/auth/refresh")
            self.assertEqual(replay_after_logout.status_code, 401)

        # Startup sync skips when get_db is overridden or Postgres is active
        with patch.object(main, "SessionLocal") as mock_session:
            main.sync_warehouse_stocks_on_startup()
            mock_session.assert_not_called()

    def test_c6_public_preorder_sends_email_in_background_without_detached_error(self):
        self._add_product(sku="PRE-BG-1")
        raw_token = "B" * 36
        import hashlib
        form = models.PreorderForm(
            name="BG Email Form",
            token_hash=hashlib.sha256(raw_token.encode("utf-8")).hexdigest(),
            token_hint=raw_token[-8:],
            is_enabled=True,
            fulfillment_methods_json='["Pickup"]',
            payment_preferences_json='["Cash"]',
            extension_json="{}",
        )
        self.db.add(form)
        self.db.commit()

        captured = {}
        with patch("app.services.email_service.send_preorder_emails") as mock_send:
            mock_send.side_effect = lambda snap: captured.setdefault("ref", snap.public_reference)
            res = self.client.post(
                f"/preorders/public/{raw_token}",
                json={
                    "submission_reference": "ref-bg-email-0001",
                    "customer_name": "Elena",
                    "contact_email": "elena@example.com",
                    "requested_fulfillment_date": (date.today() + timedelta(days=3)).isoformat(),
                    "requested_fulfillment_time": "10:00:00",
                    "fulfillment_method": "Pickup",
                    "items": [{"sku": "PRE-BG-1", "quantity": 2}],
                },
            )
        self.assertEqual(res.status_code, 201)
        self.assertEqual(captured.get("ref"), res.json()["public_reference"])

    # ------------------------------------------------------------------
    # H2: Consignment & Reseller stock/deletion integrity
    # ------------------------------------------------------------------
    def test_h2_consignment_negative_qty_duplicate_sku_paid_delete_and_reseller_batch_anchor(self):
        p = self._add_product(sku="CON-SKU-1", stock=10)
        partner = models.ConsignmentPartner(id=1, name="Sample Store", discount_rate=0.10)
        self.db.add(partner)
        self.db.commit()

        # Negative quantity rejected (422)
        neg_res = self.client.post(
            "/consignment/deliveries",
            json={
                "partner_id": 1,
                "delivery_date": "2026-08-05",
                "items": [{"sku": p.sku, "target_qty": -5, "outlet": "Sample Store"}],
            },
        )
        self.assertEqual(neg_res.status_code, 422)

        # Duplicate SKUs summing to > warehouse_stock rejected atomically
        dup_res = self.client.post(
            "/consignment/deliveries",
            json={
                "partner_id": 1,
                "delivery_date": "2026-08-05",
                "items": [
                    {"sku": p.sku, "target_qty": 6, "outlet": "Sample Store"},
                    {"sku": p.sku, "target_qty": 6, "outlet": "Sample Store"},
                ],
            },
        )
        self.assertEqual(dup_res.status_code, 400)

        # Partial sold delivery delete restores only unsold/unpulled units
        ok_res = self.client.post(
            "/consignment/deliveries",
            json={
                "partner_id": 1,
                "delivery_date": "2026-08-05",
                "items": [{"sku": p.sku, "target_qty": 8, "outlet": "Sample Store"}],
            },
        )
        self.assertEqual(ok_res.status_code, 200)
        del_id = ok_res.json()["id"]
        item_id = ok_res.json()["items"][0]["id"]

        # 3 sold, 1 pulled out -> 4 remaining restorable
        self.client.put(
            f"/consignment/delivery-items/{item_id}",
            json={"units_sold": 3, "qty_pulled_out": 1},
        )
        del_res = self.client.delete(f"/consignment/deliveries/{del_id}")
        self.assertEqual(del_res.status_code, 200)
        self.db.expire_all()
        self.assertEqual(self.db.get(models.ProductSKU, p.sku).warehouse_stock, 2 + 4)

        # Paid delivery cannot be deleted
        ok2 = self.client.post(
            "/consignment/deliveries",
            json={
                "partner_id": 1,
                "delivery_date": "2026-08-06",
                "items": [{"sku": p.sku, "target_qty": 2, "outlet": "Sample Store"}],
            },
        ).json()
        self.client.post(f"/consignment/deliveries/{ok2['id']}/pay?payment_date=2026-08-07")
        paid_del_res = self.client.delete(f"/consignment/deliveries/{ok2['id']}")
        self.assertEqual(paid_del_res.status_code, 409)

        # Reseller order #1 deletion must not wipe ProductionBatch for Invoice #10
        o1 = models.ResellerOrder(id=1, reseller_name="R1", order_date="2026-08-05", grand_total=200.0)
        o10 = models.ResellerOrder(id=10, reseller_name="R10", order_date="2026-08-05", grand_total=200.0)
        self.db.add_all([o1, o10])
        self.db.flush()
        self.db.add_all([
            models.ResellerOrderItem(order_id=1, sku=p.sku, quantity=1, price_snapshot=200.0),
            models.ResellerOrderItem(order_id=10, sku=p.sku, quantity=1, price_snapshot=200.0),
            models.ProductionBatch(batch_date="2026-08-05", sku=p.sku, qty_produced=0, qty_delivered=1, notes="Reseller sale to R1 - Invoice #1"),
            models.ProductionBatch(batch_date="2026-08-05", sku=p.sku, qty_produced=0, qty_delivered=1, notes="Reseller sale to R10 - Invoice #10"),
        ])
        self.db.commit()

        reseller_del = self.client.delete("/resellers/orders/1")
        self.assertEqual(reseller_del.status_code, 200)
        remaining_batches = self.db.query(models.ProductionBatch).filter(
            models.ProductionBatch.notes.like("%Invoice #10")
        ).all()
        self.assertEqual(len(remaining_batches), 1)

    # ------------------------------------------------------------------
    # H3: GET /market-events calls build_unit_cost_snapshots at most once
    # ------------------------------------------------------------------
    def test_h3_list_market_events_computes_cost_snapshots_once_for_owner_and_zero_for_staff(self):
        p = self._add_product(sku="ME-N1-1")
        for idx in range(5):
            ev = models.MarketEvent(
                name=f"Bazaar {idx}",
                event_date="2026-08-05",
                location="QC",
                status="Active",
                is_deleted=False,
            )
            ev.allocations.append(models.MarketEventAllocation(sku=p.sku, quantity=5))
            self.db.add(ev)
        self.db.commit()

        with patch.object(
            market_events_router,
            "build_unit_cost_snapshots",
            wraps=market_events_router.build_unit_cost_snapshots,
        ) as spy_snapshots:
            res_owner = self.client.get("/market-events")
            self.assertEqual(res_owner.status_code, 200)
            self.assertEqual(len(res_owner.json()), 5)
            self.assertEqual(spy_snapshots.call_count, 1)

            spy_snapshots.reset_mock()
            self.active_user = self.staff
            res_staff = self.client.get("/market-events")
            self.assertEqual(res_staff.status_code, 200)
            self.assertEqual(spy_snapshots.call_count, 0)

    # ------------------------------------------------------------------
    # H4: CORS config allows Vercel previews via regex and never '*'
    # ------------------------------------------------------------------
    def test_h4_cors_settings_and_vercel_preview_regex(self):
        with patch.dict(os.environ, {"ALLOWED_ORIGINS": "", "ALLOWED_ORIGIN_REGEX": ""}, clear=False):
            origins, regex = main._resolve_cors_settings("production")
            self.assertEqual(origins, ["https://food-operations-erp-demo.vercel.app"])
            self.assertNotIn("*", origins)
            self.assertRegex("https://food-operations-erp-demo-git-fix-abc123.vercel.app", regex)
            self.assertNotRegex("https://evil-app.vercel.app", regex)

            dev_origins, _ = main._resolve_cors_settings("development")
            self.assertNotIn("*", dev_origins)
            self.assertIn("http://localhost:3000", dev_origins)

    # ------------------------------------------------------------------
    # H5: Sanitized errors, validation, and GiftSet zero-stock sync
    # ------------------------------------------------------------------
    def test_h5_sanitized_errors_recipe_item_validation_task_date_and_gift_set_stock(self):
        # 1. MarketEvent 500 does not leak raw error text
        ev = models.MarketEvent(name="Err Event", event_date="2026-08-05", location="QC", status="Draft", is_deleted=False)
        self.db.add(ev)
        self.db.commit()
        with patch.object(market_events_router, "compute_event_stats", side_effect=RuntimeError("db password=secret")):
            err_res = self.client.put(f"/market-events/{ev.id}", json={"notes": "test"})
        self.assertEqual(err_res.status_code, 500)
        self.assertNotIn("secret", err_res.text)

        # 2. RecipeItem update rejects base_qty <= 0
        p = self._add_product(sku="COST-1")
        ing = models.RawIngredient(name="Salt", unit="g", price=20.0, net_weight=1000.0, available_stock=500.0)
        self.db.add(ing)
        self.db.flush()
        rec = models.Recipe(sku=p.sku, yield_weight=100.0, yield_unit="g", portion_size=100.0, portion_unit="g")
        self.db.add(rec)
        self.db.flush()
        ri = models.RecipeItem(recipe_id=rec.id, ingredient_type="raw", raw_ingredient_id=ing.id, base_qty=10.0, base_unit="g")
        self.db.add(ri)
        self.db.commit()

        bad_ri = self.client.put(f"/costing/recipe-items/{ri.id}", json={"base_qty": 0})
        self.assertEqual(bad_ri.status_code, 400)

        # 3. Cleaning task completion rejects non-YYYY-MM-DD date_done
        task = models.CleaningTask(task_name="Mop Floor", frequency="Daily")
        self.db.add(task)
        self.db.commit()
        bad_task = self.client.post(f"/tasks/cleaning/{task.id}/complete?date_done=not-a-date")
        self.assertEqual(bad_task.status_code, 400)

        # 4. GiftSet starts at warehouse_stock=0 and syncs Main Facility mirror
        gs_res = self.client.post(
            "/gift-sets",
            json={
                "name": "Holiday Box",
                "retail_price": 500.0,
                "reseller_price": 420.0,
                "packaging_cost": 30.0,
                "items": [{"sku": p.sku, "quantity": 1}],
            },
        )
        self.assertEqual(gs_res.status_code, 200)
        gs_id = gs_res.json()["id"]
        gs_sku = self.db.get(models.ProductSKU, f"GS-{gs_id}")
        self.assertEqual(gs_sku.warehouse_stock, 0)
        mirror = self.db.query(models.WarehouseStock).filter_by(warehouse_id=1, sku=f"GS-{gs_id}").one()
        self.assertEqual(mirror.quantity, 0.0)

    # ------------------------------------------------------------------
    # H1: Owner RBAC hardening & Staff workflow preservation
    # ------------------------------------------------------------------
    def _real_jwt_headers(self, user: models.User) -> dict:
        token = auth.create_access_token(data={"sub": user.username, "id": user.id, "role": user.role})
        return {"Authorization": f"Bearer {token}"}

    def test_h1_owner_routes_reject_unauthenticated_and_staff_but_allow_owner(self):
        main.app.dependency_overrides.pop(auth.get_current_user, None)
        main.app.dependency_overrides.pop(auth.require_owner, None)

        tx = models.BookTransaction(
            transaction_type="Sale",
            status="For Review",
            transaction_date=date(2026, 8, 5),
            customer_or_payee="Walk-in",
            description="Sample entry",
            category="Direct Retail Customer",
            classification="Business Expense",
            amount=Decimal("250.00"),
            payment_method="Cash",
            reference_number="RBAC-1",
            created_by_user_id=self.staff.id,
        )
        form = models.PreorderForm(
            name="RBAC Preorder Form",
            token_hash="c" * 64,
            token_hint="cccccccc",
            is_enabled=True,
            fulfillment_methods_json='["Pickup"]',
            payment_preferences_json='["Cash"]',
            extension_json='{"disabled_skus": []}',
        )
        self.db.add_all([tx, form])
        self.db.commit()

        staff_headers = self._real_jwt_headers(self.staff)
        owner_headers = self._real_jwt_headers(self.owner)
        xlsx_bytes = _make_workbook_bytes(
            ["Date", "Type", "Payee/Customer", "Category", "Amount"],
            [["2026-08-05", "Sale", "Customer", "Direct Retail Customer", 100.0]],
        )

        # Unauthenticated requests must be rejected (401/403 HTTPBearer) and staff must receive 403
        owner_only_calls = [
            ("POST", f"/books/transactions/{tx.id}/review", {"json": {"action": "approve"}}),
            ("POST", f"/books/transactions/{tx.id}/mark-written", {
                "json": {
                    "written_book_type": "Cash Receipts Book",
                    "written_page_number": 1,
                    "written_line_number": 1,
                    "date_written": "2026-08-05",
                }
            }),
            ("POST", "/books/templates", {
                "json": {
                    "name": "Template A",
                    "book_type": "Cash Receipts",
                    "columns_json": "[]",
                    "is_active": True,
                }
            }),
            ("POST", "/books/monthly-closing/lock", {"json": {"year_month": "2026-07"}}),
            ("POST", "/books/monthly-closing/reopen", {"json": {"year_month": "2026-07", "reopen_reason": "Owner audit fix"}}),
            ("POST", "/books/import/preview", {"files": {"file": ("import.xlsx", xlsx_bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")}}),
            ("POST", "/books/import/commit", {"files": {"file": ("import.xlsx", xlsx_bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")}}),
            ("POST", "/books/import/1/rollback", {}),
            ("GET", "/books/reports/register?year_month=2026-08", {}),
            ("GET", "/timesheets/calculator", {}),
            ("POST", "/timesheets/calculator/upload", {"files": {"file": ("calc.xlsx", xlsx_bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")}}),
            ("GET", f"/preorders/forms/{form.id}/disabled-skus", {}),
            ("PATCH", f"/preorders/forms/{form.id}/disabled-skus", {"json": {"disabled_skus": ["SKU-X"]}}),
        ]

        for method, url, kwargs in owner_only_calls:
            unauth_res = self.client.request(method, url, **kwargs)
            self.assertIn(unauth_res.status_code, (401, 403), f"Unauth {method} {url} -> {unauth_res.status_code}")

            staff_res = self.client.request(method, url, headers=staff_headers, **kwargs)
            self.assertEqual(staff_res.status_code, 403, f"Staff {method} {url} -> {staff_res.status_code} ({staff_res.text})")

        # Direct service-level guard check for Books review/mark-written
        from fastapi import HTTPException
        with self.assertRaises(HTTPException) as rev_ctx:
            books_service.review_transaction(
                self.db,
                tx.id,
                schemas.BookReviewRequest(action="approve"),
                self.staff,
            )
        self.assertEqual(rev_ctx.exception.status_code, 403)

        with self.assertRaises(HTTPException) as wr_ctx:
            books_service.mark_written_in_book(
                self.db,
                tx.id,
                schemas.BookMarkWrittenRequest(
                    written_book_type="Cash Receipts Book",
                    written_page_number=2,
                    written_line_number=3,
                    date_written=date(2026, 8, 5),
                ),
                self.staff,
            )
        self.assertEqual(wr_ctx.exception.status_code, 403)

        # Owner succeeds on hardened routes
        self.assertEqual(
            self.client.post(f"/books/transactions/{tx.id}/review", headers=owner_headers, json={"action": "approve"}).status_code,
            200,
        )
        self.assertEqual(
            self.client.post(
                f"/books/transactions/{tx.id}/mark-written",
                headers=owner_headers,
                json={
                    "written_book_type": "Cash Receipts Book",
                    "written_page_number": 2,
                    "written_line_number": 3,
                    "date_written": "2026-08-05",
                },
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client.post("/books/monthly-closing/lock", headers=owner_headers, json={"year_month": "2026-08"}).status_code,
            200,
        )
        self.assertEqual(
            self.client.post(
                "/books/monthly-closing/reopen",
                headers=owner_headers,
                json={"year_month": "2026-08", "reopen_reason": "Owner verification test"},
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client.get("/books/reports/register?year_month=2026-08", headers=owner_headers).status_code,
            200,
        )
        self.assertEqual(
            self.client.get(f"/preorders/forms/{form.id}/disabled-skus", headers=owner_headers).status_code,
            200,
        )
        patch_disabled = self.client.patch(
            f"/preorders/forms/{form.id}/disabled-skus",
            headers=owner_headers,
            json={"disabled_skus": ["SKU-OFF"]},
        )
        self.assertEqual(patch_disabled.status_code, 200)
        self.assertEqual(patch_disabled.json(), ["SKU-OFF"])

        # The public build answers with its synthetic examples instead of a payroll workbook.
        calc_owner_res = self.client.get("/timesheets/calculator", headers=owner_headers)
        self.assertEqual(calc_owner_res.status_code, 200)

    def test_h1_staff_endpoints_remain_accessible(self):
        main.app.dependency_overrides.pop(auth.get_current_user, None)
        main.app.dependency_overrides.pop(auth.require_owner, None)
        staff_headers = self._real_jwt_headers(self.staff)

        for url in [
            "/market-events",
            "/products",
            "/raw-ingredients",
            "/inventory-transactions",
            "/warehouses/stocks",
            "/preorders",
            "/tasks/cleaning",
            "/tasks/maintenance",
            "/timesheets",
            "/books/transactions",
            "/books/dashboard",
            "/books/ready-to-write",
            "/books/templates",
        ]:
            res = self.client.get(url, headers=staff_headers)
            self.assertEqual(res.status_code, 200, f"Staff GET {url} -> {res.status_code} ({res.text})")

        # Staff can still create manual timesheet and Books transactions
        import base64
        from PIL import Image
        proof_buf = io.BytesIO()
        Image.new("RGB", (32, 32), "green").save(proof_buf, format="PNG")
        proof_data_url = f"data:image/png;base64,{base64.b64encode(proof_buf.getvalue()).decode('ascii')}"

        ts_res = self.client.post(
            "/timesheets/manual",
            headers=staff_headers,
            json={
                "client_reference": "staff-manual-h1-1",
                "work_date": "2026-08-05",
                "clock_in": "2026-08-05T08:00:00",
                "clock_out": "2026-08-05T17:00:00",
                "proof_image_data": proof_data_url,
                "proof_image_type": "image/png",
                "notes": "Morning shift",
            },
        )
        self.assertEqual(ts_res.status_code, 200, ts_res.text)

        bk_res = self.client.post(
            "/books/transactions",
            headers=staff_headers,
            json={
                "transaction_type": "Sale",
                "transaction_date": "2026-08-05",
                "customer_or_payee": "Walk-in",
                "description": "1x Spread",
                "category": "Direct Retail Customer",
                "classification": "Business Expense",
                "amount": 250.0,
                "payment_method": "Cash",
                "reference_number": "STF-1",
            },
        )
        self.assertEqual(bk_res.status_code, 200, bk_res.text)

    # ------------------------------------------------------------------
    # M1 & M2: Immutable dashboard COGS, unpaid preorders, deleted events, Vercel cache
    # ------------------------------------------------------------------
    def test_m1_m2_analytics_cost_snapshots_deleted_event_collectibles_and_vercel_cache(self):
        p = self._add_product(sku="M2-SKU-1", price=200.0, stock=30)
        p.cost_per_unit = 99.0  # Mutated later after historical snapshots were recorded
        self.db.commit()

        active_ev = models.MarketEvent(
            name="Active Event M2",
            event_date="2026-08-05",
            location="QC",
            status="Active",
            is_deleted=False,
        )
        deleted_ev = models.MarketEvent(
            name="Deleted Event M2",
            event_date="2026-08-05",
            location="QC",
            status="Cancelled",
            is_deleted=True,
        )
        self.db.add_all([active_ev, deleted_ev])
        self.db.flush()

        # Paid sale on active event (snapshot total_cost=30.0, qty=2 -> COGS=60.0)
        paid_sale = models.MarketEventSale(
            event_id=active_ev.id,
            payment_method="Cash",
            subtotal_amount=400.0,
            total_amount=400.0,
            timestamp=datetime(2026, 8, 5, 4, 0, 0),
        )
        paid_sale.items.append(
            models.MarketEventSaleItem(
                sku=p.sku,
                quantity=2,
                price_snapshot=200.0,
                food_cost_snapshot=25.0,
                total_cost_snapshot=30.0,
            )
        )

        # Unpaid preorder on active event (excluded from weekly_net_sales, included in pending_collectibles)
        unpaid_po_sale = models.MarketEventSale(
            event_id=active_ev.id,
            payment_method="GCash",
            is_preorder=True,
            preorder_payment_status="Unpaid",
            subtotal_amount=200.0,
            total_amount=200.0,
            timestamp=datetime(2026, 8, 5, 5, 0, 0),
        )
        unpaid_po_sale.items.append(
            models.MarketEventSaleItem(
                sku=p.sku,
                quantity=1,
                price_snapshot=200.0,
                food_cost_snapshot=25.0,
                total_cost_snapshot=30.0,
            )
        )

        # Pautang on a soft-deleted event (must NOT count in pending_collectibles)
        deleted_sale = models.MarketEventSale(
            event_id=deleted_ev.id,
            payment_method="Pautang",
            subtotal_amount=500.0,
            total_amount=500.0,
            timestamp=datetime(2026, 8, 5, 6, 0, 0),
        )

        # Wholesale order with immutable cost snapshot (total_cost_snapshot=27.0, qty=2 -> COGS=54.0)
        r_order = models.ResellerOrder(
            reseller_name="Snapshot Buyer",
            order_date="2026-08-05",
            subtotal=300.0,
            grand_total=300.0,
            is_paid=True,
        )
        r_order.items.append(
            models.ResellerOrderItem(
                sku=p.sku,
                quantity=2,
                price_snapshot=150.0,
                food_cost_snapshot=22.0,
                total_cost_snapshot=27.0,
            )
        )

        self.db.add_all([paid_sale, unpaid_po_sale, deleted_sale, r_order])
        self.db.commit()

        weekly = build_owner_weekly_dashboard(
            self.db,
            date(2026, 8, 5),
            date(2026, 8, 5),
            now=datetime(2026, 8, 5, 18, 0, tzinfo=MANILA_TZ),
        )
        # Net sales = 400 (paid market) + 300 (wholesale) = 700 (excludes 200 unpaid preorder)
        self.assertEqual(weekly["kpis"]["weekly_net_sales"]["value"], 700.0)
        # Pending collectibles = 200 (unpaid preorder on active event; excludes 500 on deleted event)
        self.assertEqual(weekly["kpis"]["pending_collectibles"]["value"], 200.0)

        # GET /dashboard/summary uses immutable snapshots (60 + 30 market + 54 wholesale = 144), not mutated cost_per_unit=99
        summary = self.client.get("/dashboard/summary?period=custom&date_from=2026-08-05&date_to=2026-08-05")
        self.assertEqual(summary.status_code, 200)
        self.assertAlmostEqual(summary.json()["analytics"]["combined_cogs"], 144.0, places=2)

        # CostingService bypasses in-memory cache on Vercel serverless
        CostingService.clear_costing_cache()
        with patch.dict(os.environ, {"VERCEL": "1"}, clear=False):
            CostingService.set_analysis_cache({"stale": True})
            self.assertIsNone(CostingService.get_analysis_cache())

    # ------------------------------------------------------------------
    # M3: Reseller id.desc tiebreaker, recurring staff assignment, Excel size cap
    # ------------------------------------------------------------------
    def test_m3_reseller_tiebreaker_recurring_staff_assignment_and_excel_size_limits(self):
        self._add_product(sku="M3-SKU-1", price=150.0, stock=30)

        # 1. Reseller orders on same date sort deterministically by id desc
        o1 = models.ResellerOrder(reseller_name="First", order_date="2026-08-05", subtotal=100.0, grand_total=100.0, is_paid=True)
        o2 = models.ResellerOrder(reseller_name="Second", order_date="2026-08-05", subtotal=100.0, grand_total=100.0, is_paid=True)
        self.db.add_all([o1, o2])
        self.db.commit()

        res_list = self.client.get("/resellers/orders?limit=10")
        self.assertEqual(res_list.status_code, 200)
        ids = [o["id"] for o in res_list.json()]
        self.assertEqual(ids[:2], [o2.id, o1.id])

        # 2. Staff creating a recurring Market Event keeps staff_text on future occurrences
        self.active_user = self.staff
        rec_res = self.client.post(
            "/market-events",
            json={
                "name": "Weekly Pop-Up",
                "event_date": "2026-08-05",
                "location": "Makati",
                "status": "Draft",
                "staff_assigned": "",
                "recurrence": "weekly",
                "recurrence_count": 3,
                "allocations": [],
            },
        )
        self.assertEqual(rec_res.status_code, 200, rec_res.text)
        events = self.db.query(models.MarketEvent).filter_by(name="Weekly Pop-Up").all()
        self.assertEqual(len(events), 3)
        for ev in events:
            self.assertIn("staff1", ev.staff_assigned or "")

        # 3. Oversized Excel upload (>10 MB) returns 413 on Books and Timesheets calculator
        self.active_user = self.owner
        too_big = b"0" * (10 * 1024 * 1024 + 16)
        bk_big = self.client.post(
            "/books/import/preview",
            files={"file": ("huge.xlsx", too_big, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
        )
        self.assertEqual(bk_big.status_code, 413)

        ts_big = self.client.post(
            "/timesheets/calculator/upload",
            files={"file": ("huge.xlsx", too_big, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
        )
        self.assertEqual(ts_big.status_code, 413)


if __name__ == "__main__":
    unittest.main()
