"""Invented records for the screens that would otherwise open empty.

Every name, amount, date and contact here is made up for the public sample.
"""
from __future__ import annotations

import hashlib
import json
from datetime import date, datetime, time, timedelta
from decimal import Decimal

from sqlalchemy.orm import Session

from . import models

# name, category, unit, pack price, pack size, stock, reorder level, supplier
EXTRA_INGREDIENTS = [
    ("Dry pasta", "Ingredients", "g", 95, 500, 12000, 2000, 1),
    ("Mango puree", "Ingredients", "g", 180, 1000, 900, 1500, 3),
    ("Milk", "Ingredients", "ml", 98, 1000, 8000, 2000, 1),
    ("Banana", "Ingredients", "pc", 90, 20, 60, 20, 3),
    ("Pastry wrapper", "Ingredients", "pc", 60, 50, 150, 50, 1),
    ("Brown sugar", "Ingredients", "g", 75, 1000, 5000, 1000, 1),
    ("Tub with lid", "Packaging", "pc", 9, 1, 120, 40, 2),
    ("Ice candy sleeve", "Packaging", "pc", 1, 1, 400, 100, 2),
    ("Gift pouch", "Packaging", "pc", 14, 1, 80, 20, 2),
]

# sku, name, category, size, retail price, labor, utilities, recipe
EXTRA_PRODUCTS = [
    ("PASTA-1", "Tomato basil pasta", "Pasta", "1 tub", 220, 15, 6,
     [("Dry pasta", 120), ("Tomatoes", 150), ("Olive oil", 15), ("Tub with lid", 1)]),
    ("IC-MANGO", "Mango ice candy", "Ice Candy", "1 pc", 25, 2, 2,
     [("Mango puree", 30), ("Milk", 40), ("Ice candy sleeve", 1)]),
    ("CT-BANANA", "Banana candy turon", "Candy Turon", "1 pc", 35, 3, 2,
     [("Banana", 1), ("Pastry wrapper", 1), ("Brown sugar", 15)]),
    ("ADD-POUCH", "Gift pouch", "Add-ons & Packaging", "1 pc", 30, 0, 0, [("Gift pouch", 1)]),
]

# What the stall already received. Kitchen stock above excludes these units.
STALL_STOCK = {"PESTO-180": 12, "TOMATO-250": 10, "SANDWICH-1": 8, "PASTA-1": 6, "IC-MANGO": 30, "CT-BANANA": 20, "ADD-POUCH": 15}


def add_catalog(db: Session, today: date) -> None:
    db.add_all([
        models.Supplier(id=2, name="Sample packaging supplier", contact_person="Fictional supplier", email="packaging@example.invalid"),
        models.Supplier(id=3, name="Sample produce supplier", contact_person="Fictional supplier", email="produce@example.invalid"),
        models.CategoryOverheadRate(category="Pasta", labor_cost_per_unit=15, utility_cost_per_unit=6),
        models.CategoryOverheadRate(category="Ice Candy", labor_cost_per_unit=2, utility_cost_per_unit=2),
        models.CategoryOverheadRate(category="Candy Turon", labor_cost_per_unit=3, utility_cost_per_unit=2),
    ])
    db.flush()
    for row in db.query(models.RawIngredient).filter(models.RawIngredient.name.in_(("Jar", "Jar label"))):
        row.supplier_id = 2
    for row in db.query(models.RawIngredient).filter(models.RawIngredient.name.in_(("Tomatoes", "Lettuce"))):
        row.supplier_id = 3
    for number, (name, category, unit, price, size, stock, reorder, supplier) in enumerate(EXTRA_INGREDIENTS, 8):
        db.add(models.RawIngredient(id=number, name=name, category=category, unit=unit, price=price, net_weight=size, cost_per_gram_unit=price / size, available_stock=stock, reorder_level=reorder, supplier_id=supplier))
        db.flush()
        db.add(models.IngredientBatch(raw_ingredient_id=number, batch_code=f"SAMPLE-{number}", quantity=stock, expiry_date=(today + timedelta(days=30)).isoformat()))
    db.flush()
    ingredients = {row.name: row for row in db.query(models.RawIngredient)}
    for sku, name, category, size, price, labor, utility, recipe in EXTRA_PRODUCTS:
        db.add(models.ProductSKU(sku=sku, product_name=name, category=category, size=size, retail_price=price, reseller_price=price * .9, warehouse_stock=40, labor_cost=labor, utility_cost=utility))
        db.flush()
        item = models.Recipe(sku=sku, yield_weight=1, yield_unit="pc", portion_size=1, portion_unit="pc", notes="Fictional sample recipe. Illustrative quantities and costs.")
        db.add(item)
        db.flush()
        for ingredient, qty in recipe:
            raw = ingredients[ingredient]
            db.add(models.RecipeItem(recipe_id=item.id, ingredient_type="raw", raw_ingredient_id=raw.id, base_qty=qty, base_unit=raw.unit))
    db.flush()


def add_stall_stock(db: Session, event_id: int) -> None:
    db.add_all(models.MarketEventAllocation(event_id=event_id, sku=sku, quantity=quantity) for sku, quantity in STALL_STOCK.items())


def add_preorders(db: Session, form_id: int, today: date) -> None:
    """Two orders to review: one new, one already confirmed."""
    samples = [
        ("PO-SAMPLE-0001", "Sample customer A", "Pending", 3, "Pickup", None, {"PESTO-180": 2, "SANDWICH-1": 1}),
        ("PO-SAMPLE-0002", "Sample customer B", "Confirmed", 5, "Delivery", "Fictional street, Sample town", {"TOMATO-250": 3}),
    ]
    for reference, customer, status, days, method, address, lines in samples:
        items = [(db.get(models.ProductSKU, sku), quantity) for sku, quantity in lines.items()]
        order = models.Preorder(
            public_reference=reference, form_id=form_id, submission_reference=f"sample-{reference}",
            submission_fingerprint=hashlib.sha256(reference.encode()).hexdigest(),
            fulfillment_client_reference=f"PREORDER-{reference}", customer_name=customer,
            contact_email="customer@example.invalid", requested_fulfillment_date=today + timedelta(days=days),
            requested_fulfillment_time=time(10, 0), fulfillment_method=method, delivery_address=address,
            notes="Fictional sample order", status=status, payment_status="Unpaid",
            total_amount=sum(Decimal(str(product.retail_price)) * quantity for product, quantity in items),
        )
        db.add(order)
        db.flush()
        for product, quantity in items:
            price = Decimal(str(product.retail_price))
            db.add(models.PreorderItem(preorder_id=order.id, sku=product.sku, product_name_snapshot=product.product_name, size_snapshot=product.size, quantity=quantity, unit_price_snapshot=price, line_total_snapshot=price * quantity))
        steps = [("submitted_publicly", "public", None, "Pending")]
        if status != "Pending":
            steps.append(("status_transition", "internal", "Pending", status))
        for number, (action, source, before, after) in enumerate(steps, 1):
            internal = source == "internal"
            db.add(models.PreorderStatusHistory(preorder_id=order.id, sequence_number=number, action=action, source=source, from_status=before, to_status=after, from_payment_status="Unpaid" if internal else None, to_payment_status="Unpaid", actor_user_id=1 if internal else None, actor_username_snapshot="Sample Owner" if internal else None))


def add_timesheets(db: Session, today: date) -> None:
    """Waiting for approval, so the dashboard keeps using the standard labor cost."""
    for number, (days_ago, start, end) in enumerate(((1, 8, 16), (2, 9, 17), (3, 8, 13)), 1):
        day = today - timedelta(days=days_ago)
        db.add(models.TimesheetEntry(
            client_reference=f"sample-timesheet-{number}", employee_user_id=2, employee_name="Sample Staff",
            work_date=day.isoformat(),
            # Shifts keep the time on the clock, without a time zone.
            clock_in=datetime.combine(day, time(start)), clock_out=datetime.combine(day, time(end)),
            source="manual", review_status="Pending", notes="Fictional sample shift", imported_by_user_id=1,
        ))


def add_books(db: Session, today: date) -> None:
    """One closed month and one month in progress, with an entry at every review step."""
    db.add_all([
        models.ManualBookTemplate(name="Sample cash receipts book", book_type="Cash Receipts", columns_json=json.dumps(["Date", "Customer", "Reference", "Amount"]), created_by_user_id=1),
        models.ManualBookTemplate(name="Sample cash disbursements book", book_type="Cash Disbursements", columns_json=json.dumps(["Date", "Payee", "Reference", "Amount"]), created_by_user_id=1),
    ])
    first = today.replace(day=1)
    last_month = first - timedelta(days=1)
    receipt = "/sample-receipt.svg"
    # days ago, type, status, payee, category, amount, payment, reference, receipt
    current = [
        (0, "Sale", "For Review", "Sample weekend market", "Market Event POS", 3480, "Cash", "OR-SAMPLE-21", None),
        (0, "Expense", "For Review", "Sample produce supplier", "Raw Materials & Ingredients", 1260, "GCash", "SI-SAMPLE-14", receipt),
        (1, "Expense", "Needs Correction", "Sample delivery rider", "Transportation & Delivery", 180, "Cash", "", None),
        (2, "Sale", "Approved", "Sample wholesale buyer", "Wholesale Reseller", 2160, "Bank Transfer", "OR-SAMPLE-20", None),
        (3, "Sale", "Ready to Write", "Sample cafe", "Consignment Partner", 3357, "Bank Transfer", "OR-SAMPLE-19", None),
        (4, "Expense", "Ready to Write", "Sample packaging supplier", "Packaging & Labels", 940, "GCash", "SI-SAMPLE-13", receipt),
        (5, "Expense", "Written in Book", "Sample power company", "Kitchen Utilities (Power/Water)", 1875, "Bank Transfer", "SI-SAMPLE-12", receipt),
        (6, "Sale", "Written in Book", "Sample customer A", "Direct Retail Customer", 720, "Cash", "OR-SAMPLE-18", None),
    ]
    closed = [
        (3, "Sale", "Locked", "Sample weekend market", "Market Event POS", 5240, "Cash", "OR-SAMPLE-17", None),
        (8, "Sale", "Locked", "Sample grocery", "Consignment Partner", 4125, "Bank Transfer", "OR-SAMPLE-16", None),
        (9, "Expense", "Locked", "Sample pantry supplier", "Raw Materials & Ingredients", 2380, "GCash", "SI-SAMPLE-11", receipt),
        (15, "Expense", "Locked", "Sample packaging supplier", "Packaging & Labels", 860, "Cash", "SI-SAMPLE-10", receipt),
    ]
    dated = [(max(today - timedelta(days=ago), first), row) for ago, *row in current]
    dated += [(last_month - timedelta(days=ago), row) for ago, *row in closed]
    for line, (day, (kind, status, payee, category, amount, payment, reference, photo)) in enumerate(sorted(dated, key=lambda entry: entry[0]), 1):
        written = status in ("Written in Book", "Locked")
        entry = models.BookTransaction(
            transaction_type=kind, status=status, transaction_date=day, customer_or_payee=payee,
            description="Fictional sample entry", category=category,
            classification="Business Expense" if kind == "Expense" else "Owner Contribution",
            amount=amount, payment_method=payment, reference_number=reference, receipt_photo_url=photo,
            notes="[Needs Correction]: Please add the rider's receipt." if status == "Needs Correction" else "",
            created_by_user_id=2 if status in ("For Review", "Needs Correction") else 1,
            reviewed_by_user_id=1 if status not in ("For Review", "Needs Correction") else None,
            written_by_user_id=1 if written else None,
            written_book_type=("Cash Receipts Book" if kind == "Sale" else "Cash Disbursements Book") if written else None,
            written_page_number=1 if written else None, written_line_number=line if written else None,
            date_written=day if written else None,
        )
        db.add(entry)
        db.flush()
        db.add(models.BookTransactionAudit(transaction_id=entry.id, action="create", change_reason="Transaction created", performed_by_user_id=entry.created_by_user_id))
    sales = sum(row[4] for _, *row in closed if row[0] == "Sale")
    expenses = sum(row[4] for _, *row in closed if row[0] == "Expense")
    db.add(models.MonthlyBookClose(year_month=last_month.strftime("%Y-%m"), status="Locked", digital_sales_total=sales, digital_expenses_total=expenses, handwritten_sales_total=sales, handwritten_expenses_total=expenses, reconciliation_difference=0, locked_by_user_id=1, locked_at=datetime.combine(first, time(1, 0))))
