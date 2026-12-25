import os
import unittest

from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

os.environ.setdefault("JWT_SECRET", "test-only-jwt-secret-at-least-32-bytes")
os.environ["HH_DISABLE_EXTERNAL_NOTIFICATIONS"] = "1"

from app import models, schemas
from app.database import Base
from app.routers.consignment import (
    get_consignment_analytics,
    record_consignment_delivery,
    update_consignment_partner,
)


class ConsignmentTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine)
        self.db = self.Session()
        self.user = models.User(
            username="owner",
            hashed_password="test-only",
            role="owner",
            is_active=True,
        )
        self.db.add_all([
            self.user,
            models.Warehouse(id=1, name="Main Facility"),
            models.ConsignmentPartner(id=1, name="Store A"),
        ])
        self.db.commit()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    def add_product(self, sku, stock):
        product = models.ProductSKU(
            sku=sku,
            product_name="Test Product " + sku,
            category="Spreads & Sauces",
            size="Mini",
            retail_price=100,
            reseller_price=90,
            warehouse_stock=stock,
        )
        self.db.add(product)
        self.db.add(models.WarehouseStock(
            warehouse_id=1,
            sku=sku,
            quantity=stock,
        ))
        self.db.commit()
        return product

    def test_record_consignment_delivery_insufficient_stock_fails(self):
        self.add_product("SKU-1", 5)
        payload = schemas.ConsignmentDeliveryCreate(
            partner_id=1,
            delivery_date="2026-07-16",
            dr_number="DR-101",
            items=[schemas.ProductionTargetBase(sku="SKU-1", target_qty=10, outlet="Consignment")]
        )

        with self.assertRaises(HTTPException) as raised:
            record_consignment_delivery(payload, self.db, self.user)

        self.assertEqual(raised.exception.status_code, 400)
        self.assertIn("Insufficient stock", raised.exception.detail)

    def test_record_consignment_delivery_success(self):
        product = self.add_product("SKU-1", 15)
        payload = schemas.ConsignmentDeliveryCreate(
            partner_id=1,
            delivery_date="2026-07-16",
            dr_number="DR-101",
            items=[schemas.ProductionTargetBase(sku="SKU-1", target_qty=10, outlet="Consignment")]
        )

        delivery = record_consignment_delivery(payload, self.db, self.user)

        self.db.refresh(product)
        self.assertEqual(product.warehouse_stock, 5)
        self.assertEqual(self.db.query(models.ConsignmentDelivery).count(), 1)
        self.assertEqual(self.db.query(models.ConsignmentItem).count(), 1)

    def test_record_consignment_delivery_generates_dr_number_when_blank(self):
        self.add_product("SKU-1", 15)
        payload = schemas.ConsignmentDeliveryCreate(
            partner_id=1,
            delivery_date="2026-07-16",
            dr_number="   ",
            items=[schemas.ProductionTargetBase(sku="SKU-1", target_qty=10, outlet="Consignment")]
        )

        delivery = record_consignment_delivery(payload, self.db, self.user)

        self.assertRegex(delivery.dr_number or "", r"^DR-20260716-\d{5}$")

    def test_record_consignment_delivery_snapshots_partner_discount_price(self):
        product = self.add_product("SKU-1", 15)
        product.retail_price = 245
        product.reseller_price = 210
        self.db.commit()
        payload = schemas.ConsignmentDeliveryCreate(
            partner_id=1,
            delivery_date="2026-08-03",
            dr_number="DR-SAMPLE-PRICE",
            items=[schemas.ProductionTargetBase(sku="SKU-1", target_qty=2, outlet="Consignment")],
        )

        delivery = record_consignment_delivery(payload, self.db, self.user)

        self.assertEqual(delivery.items[0].reseller_price_snapshot, 221)
        self.assertEqual(delivery.items[0].store_price_snapshot, 245)

    def test_partner_update_preserves_zero_discount_and_minimum(self):
        payload = schemas.ConsignmentPartnerBase(
            name="Store A",
            discount_rate=0,
            collection_frequency="Weekly",
            minimum_order_amount=0,
            is_active=True,
        )

        result = update_consignment_partner(1, payload, self.db, self.user)

        self.assertEqual(result.discount_rate, 0)
        self.assertEqual(result.minimum_order_amount, 0)

    def test_consignment_analytics_uses_recorded_delivery_values(self):
        product = self.add_product("SKU-1", 20)
        partner = self.db.get(models.ConsignmentPartner, 1)
        partner.collection_frequency = "Weekly"
        paid_delivery = models.ConsignmentDelivery(
            partner_id=1,
            delivery_date="2026-08-01",
            dr_number="DR-PAID",
            is_paid=True,
            payment_date="2026-08-05",
        )
        unpaid_delivery = models.ConsignmentDelivery(
            partner_id=1,
            delivery_date="2026-08-08",
            dr_number="DR-UNPAID",
            is_paid=False,
        )
        self.db.add_all([paid_delivery, unpaid_delivery])
        self.db.flush()
        self.db.add_all([
            models.ConsignmentItem(
                delivery_id=paid_delivery.id,
                sku=product.sku,
                qty_delivered=10,
                units_sold=8,
                qty_pulled_out=1,
                reseller_price_snapshot=90,
                store_price_snapshot=100,
                cost_per_unit_snapshot=50,
            ),
            models.ConsignmentItem(
                delivery_id=unpaid_delivery.id,
                sku=product.sku,
                qty_delivered=10,
                units_sold=4,
                qty_pulled_out=0,
                reseller_price_snapshot=90,
                store_price_snapshot=100,
                cost_per_unit_snapshot=50,
            ),
        ])
        self.db.commit()

        result = get_consignment_analytics(self.db, self.user)

        self.assertEqual(result.total_unsettled_value, 360)
        self.assertEqual(result.total_inventory_value, 630)
        self.assertEqual(result.pending_collections, 1)
        self.assertEqual(result.average_sell_thru_rate, 60)
        self.assertEqual(result.waste_rate, 5)
        self.assertEqual(result.partners[0].last_collection_date.isoformat(), "2026-08-05")
        self.assertEqual(result.partners[0].next_collection_date.isoformat(), "2026-08-12")
        self.assertEqual(result.top_products[0].units_sold, 12)
        self.assertEqual(result.top_products[0].partner_revenue, 1080)
        self.assertEqual(result.slow_movers[0].units_remaining, 7)

    def test_delete_consignment_delivery_restores_stock(self):
        from app.routers.consignment import delete_consignment_delivery
        product = self.add_product("SKU-1", 15)
        payload = schemas.ConsignmentDeliveryCreate(
            partner_id=1,
            delivery_date="2026-07-16",
            dr_number="DR-101",
            items=[schemas.ProductionTargetBase(sku="SKU-1", target_qty=10, outlet="Consignment")]
        )

        delivery = record_consignment_delivery(payload, self.db, self.user)
        self.db.refresh(product)
        self.assertEqual(product.warehouse_stock, 5)

        # Now delete the delivery
        response = delete_consignment_delivery(delivery.id, self.db, self.user)
        self.db.refresh(product)
        # Stock should be restored to 15!
        self.assertEqual(product.warehouse_stock, 15)
        self.assertEqual(self.db.query(models.ConsignmentDelivery).count(), 0)
        self.assertEqual(self.db.query(models.ConsignmentItem).count(), 0)

if __name__ == "__main__":
    unittest.main()
