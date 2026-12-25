from collections import defaultdict
from fastapi import APIRouter, Depends, HTTPException
from decimal import Decimal, ROUND_HALF_UP
from datetime import date, datetime, timedelta
import logging
from sqlalchemy import func, or_, update
from sqlalchemy.orm import Session, selectinload, joinedload
from typing import List, Dict, Optional
from ..database import get_db
from .. import models, schemas, auth
from ..services.cost_snapshot_service import build_unit_cost_snapshots
from ..time_utils import manila_today

router = APIRouter(prefix="/consignment", tags=["Consignment Partners"], dependencies=[Depends(auth.require_owner)])
logger = logging.getLogger("hh_backend.consignment")


def calculate_partner_unit_price(retail_price: float, discount_rate: float) -> float:
    """Return the whole-peso partner price used for immutable delivery snapshots."""
    price = Decimal(str(retail_price or 0)) * (Decimal("1") - Decimal(str(discount_rate or 0)))
    return float(price.quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def generate_system_dr_number(delivery: models.ConsignmentDelivery) -> str:
    delivery_date_key = str(delivery.delivery_date).replace("-", "")
    return f"DR-{delivery_date_key}-{delivery.id:05d}"


def consignment_item_out(item: models.ConsignmentItem, include_finance: bool) -> schemas.ConsignmentItemOut:
    """
    Describe a delivered SKU. Only owners receive its cost and profit; everything
    else is needed to record sales and settle a delivery.
    """
    qty = item.qty_delivered
    sold = item.units_sold or 0
    pulled = item.qty_pulled_out or 0
    reseller_price = item.reseller_price_snapshot or 0.0
    cost = item.cost_per_unit_snapshot or 0.0
    revenue = sold * reseller_price
    finance = {
        "cost_per_unit_snapshot": cost,
        "net_profit": round(revenue - (qty * cost), 2),
    } if include_finance else {}

    return schemas.ConsignmentItemOut(
        id=item.id,
        sku=item.sku,
        product_name=item.product.product_name if item.product else item.sku,
        size=item.product.size if item.product else '',
        qty_delivered=qty,
        units_sold=sold,
        qty_pulled_out=pulled,
        reseller_price_snapshot=reseller_price,
        store_price_snapshot=item.store_price_snapshot or 0.0,
        efficiency_rate=round((sold / qty * 100) if qty > 0 else 0.0, 2),
        food_waste_percentage=round((pulled / qty * 100) if qty > 0 else 0.0, 2),
        sales_revenue=round(revenue, 2),
        notes=item.notes,
        **finance
    )


def _parse_iso_date(value: Optional[str]) -> Optional[date]:
    if not value:
        return None
    try:
        return datetime.strptime(str(value), "%Y-%m-%d").date()
    except (TypeError, ValueError):
        return None


def _collection_interval_days(frequency: Optional[str]) -> int:
    normalized = (frequency or "").strip().lower()
    if "biweek" in normalized or "fortnight" in normalized:
        return 14
    if "month" in normalized:
        return 30
    return 7


def _summarize_partner(partner: models.ConsignmentPartner) -> Dict[str, object]:
    total_delivered = 0
    total_sold = 0
    total_pulled = 0
    inventory_value = 0.0
    unsettled_value = 0.0
    pending_collections = 0
    paid_dates: List[date] = []

    for delivery in partner.deliveries:
        if delivery.is_paid:
            paid_date = _parse_iso_date(delivery.payment_date)
            if paid_date:
                paid_dates.append(paid_date)
        else:
            pending_collections += 1

        for item in delivery.items:
            delivered = int(item.qty_delivered or 0)
            sold = int(item.units_sold or 0)
            pulled = int(item.qty_pulled_out or 0)
            remaining = max(delivered - sold - pulled, 0)
            partner_price = float(item.reseller_price_snapshot or 0)
            total_delivered += delivered
            total_sold += sold
            total_pulled += pulled
            inventory_value += remaining * partner_price
            if not delivery.is_paid:
                unsettled_value += sold * partner_price

    sell_thru_rate = (total_sold / total_delivered * 100.0) if total_delivered else 0.0
    waste_rate = (total_pulled / total_delivered * 100.0) if total_delivered else 0.0
    last_collection_date = max(paid_dates) if paid_dates else None
    next_collection_date = (
        last_collection_date + timedelta(days=_collection_interval_days(partner.collection_frequency))
        if last_collection_date
        else None
    )
    return {
        "total_delivered": total_delivered,
        "total_sold": total_sold,
        "total_pulled": total_pulled,
        "total_remaining": max(total_delivered - total_sold - total_pulled, 0),
        "sell_thru_rate": round(sell_thru_rate, 2),
        "waste_rate": round(waste_rate, 2),
        "inventory_value": round(inventory_value, 2),
        "unsettled_value": round(unsettled_value, 2),
        "pending_collections": pending_collections,
        "last_collection_date": last_collection_date,
        "next_collection_date": next_collection_date,
    }

# ----------------------------------------------------
# PARTNER CRUD ENDPOINTS
# ----------------------------------------------------
@router.get("/partners", response_model=List[schemas.ConsignmentPartnerOut])
def get_all_partners(db: Session = Depends(get_db)):
    """
    Returns a list of all B2B consignment partners with aggregate sales metrics.
    Optimized using selectinload to prevent N+1 queries.
    """
    partners = db.query(models.ConsignmentPartner).options(
        selectinload(models.ConsignmentPartner.deliveries).selectinload(models.ConsignmentDelivery.items)
    ).all()
    output = []

    for partner in partners:
        summary = _summarize_partner(partner)
        output.append(schemas.ConsignmentPartnerOut(
            id=partner.id,
            name=partner.name,
            discount_rate=partner.discount_rate,
            collection_frequency=partner.collection_frequency,
            minimum_order_amount=partner.minimum_order_amount,
            is_active=partner.is_active,
            total_deliveries_count=len(partner.deliveries),
            average_efficiency_rate=summary["sell_thru_rate"],
            average_waste_percentage=summary["waste_rate"],
            total_inventory_value=summary["inventory_value"],
            unsettled_value=summary["unsettled_value"],
            pending_collections=summary["pending_collections"],
            last_collection_date=summary["last_collection_date"],
            next_collection_date=summary["next_collection_date"],
        ))

    return output


@router.get("/analytics", response_model=schemas.ConsignmentAnalyticsOut)
def get_consignment_analytics(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    """Return analytics calculated only from recorded consignment activity."""
    partners = db.query(models.ConsignmentPartner).options(
        selectinload(models.ConsignmentPartner.deliveries)
        .selectinload(models.ConsignmentDelivery.items)
        .selectinload(models.ConsignmentItem.product)
    ).all()

    partner_rows = []
    product_totals: Dict[str, Dict[str, object]] = {}
    total_delivered = 0
    total_sold = 0
    total_pulled = 0
    total_inventory_value = 0.0
    total_unsettled_value = 0.0
    pending_collections = 0

    for partner in partners:
        summary = _summarize_partner(partner)
        total_delivered += int(summary["total_delivered"])
        total_sold += int(summary["total_sold"])
        total_pulled += int(summary["total_pulled"])
        total_inventory_value += float(summary["inventory_value"])
        total_unsettled_value += float(summary["unsettled_value"])
        pending_collections += int(summary["pending_collections"])

        partner_rows.append(schemas.ConsignmentAnalyticsPartnerOut(
            id=partner.id,
            name=partner.name,
            total_delivered=summary["total_delivered"],
            total_sold=summary["total_sold"],
            total_remaining=summary["total_remaining"],
            total_pulled_out=summary["total_pulled"],
            sell_thru_rate=summary["sell_thru_rate"],
            waste_rate=summary["waste_rate"],
            inventory_value=summary["inventory_value"],
            unsettled_value=summary["unsettled_value"],
            pending_collections=summary["pending_collections"],
            last_collection_date=summary["last_collection_date"],
            next_collection_date=summary["next_collection_date"],
        ))

        for delivery in partner.deliveries:
            delivery_date = _parse_iso_date(delivery.delivery_date)
            for item in delivery.items:
                delivered = int(item.qty_delivered or 0)
                sold = int(item.units_sold or 0)
                pulled = int(item.qty_pulled_out or 0)
                remaining = max(delivered - sold - pulled, 0)
                partner_price = float(item.reseller_price_snapshot or 0)
                row = product_totals.setdefault(item.sku, {
                    "sku": item.sku,
                    "product_name": item.product.product_name if item.product else item.sku,
                    "units_delivered": 0,
                    "units_sold": 0,
                    "units_remaining": 0,
                    "qty_pulled_out": 0,
                    "partner_revenue": 0.0,
                    "inventory_value": 0.0,
                    "oldest_open_delivery_date": None,
                })
                row["units_delivered"] += delivered
                row["units_sold"] += sold
                row["units_remaining"] += remaining
                row["qty_pulled_out"] += pulled
                row["partner_revenue"] += sold * partner_price
                row["inventory_value"] += remaining * partner_price
                if remaining > 0 and delivery_date:
                    oldest = row["oldest_open_delivery_date"]
                    if oldest is None or delivery_date < oldest:
                        row["oldest_open_delivery_date"] = delivery_date

    today = manila_today()
    product_rows = []
    for row in product_totals.values():
        delivered = int(row["units_delivered"])
        oldest = row["oldest_open_delivery_date"]
        product_rows.append(schemas.ConsignmentAnalyticsProductOut(
            sku=str(row["sku"]),
            product_name=str(row["product_name"]),
            units_delivered=delivered,
            units_sold=int(row["units_sold"]),
            units_remaining=int(row["units_remaining"]),
            qty_pulled_out=int(row["qty_pulled_out"]),
            sell_thru_rate=round((int(row["units_sold"]) / delivered * 100.0) if delivered else 0.0, 2),
            partner_revenue=round(float(row["partner_revenue"]), 2),
            inventory_value=round(float(row["inventory_value"]), 2),
            oldest_open_delivery_date=oldest,
            days_on_hand=max((today - oldest).days, 0) if oldest else 0,
        ))

    top_products = sorted(
        (row for row in product_rows if row.units_sold > 0),
        key=lambda row: (row.units_sold, row.partner_revenue),
        reverse=True,
    )[:5]
    slow_movers = sorted(
        (row for row in product_rows if row.units_remaining > 0),
        key=lambda row: (row.days_on_hand, row.inventory_value),
        reverse=True,
    )[:5]

    return schemas.ConsignmentAnalyticsOut(
        total_unsettled_value=round(total_unsettled_value, 2),
        total_inventory_value=round(total_inventory_value, 2),
        average_sell_thru_rate=round((total_sold / total_delivered * 100.0) if total_delivered else 0.0, 2),
        waste_rate=round((total_pulled / total_delivered * 100.0) if total_delivered else 0.0, 2),
        pending_collections=pending_collections,
        partners=partner_rows,
        top_products=top_products,
        slow_movers=slow_movers,
    )

@router.put("/partners/{partner_id}", response_model=schemas.ConsignmentPartnerOut)
def update_consignment_partner(
    partner_id: int,
    payload: schemas.ConsignmentPartnerBase,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.require_owner)
):
    partner = db.query(models.ConsignmentPartner).filter(models.ConsignmentPartner.id == partner_id).first()
    if not partner:
        raise HTTPException(status_code=404, detail="Consignment partner not found")

    partner.name = payload.name
    partner.discount_rate = payload.discount_rate
    if payload.collection_frequency:
        partner.collection_frequency = payload.collection_frequency
    if payload.minimum_order_amount is not None:
        partner.minimum_order_amount = payload.minimum_order_amount

    if payload.is_active is not None:
        partner.is_active = payload.is_active

    db.commit()
    db.refresh(partner)
    summary = _summarize_partner(partner)

    return schemas.ConsignmentPartnerOut(
        id=partner.id,
        name=partner.name,
        discount_rate=partner.discount_rate,
        collection_frequency=partner.collection_frequency,
        minimum_order_amount=partner.minimum_order_amount,
        is_active=partner.is_active,
        total_deliveries_count=len(partner.deliveries),
        average_efficiency_rate=summary["sell_thru_rate"],
        average_waste_percentage=summary["waste_rate"],
        total_inventory_value=summary["inventory_value"],
        unsettled_value=summary["unsettled_value"],
        pending_collections=summary["pending_collections"],
        last_collection_date=summary["last_collection_date"],
        next_collection_date=summary["next_collection_date"],
    )

@router.get("/partners/{partner_id}/deliveries", response_model=List[schemas.ConsignmentDeliveryOut])
def get_partner_deliveries(partner_id: int, limit: int = 10, skip: int = 0, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    """
    Retrieves all delivery logs for a specific partner.
    """
    deliveries = db.query(models.ConsignmentDelivery).options(
        joinedload(models.ConsignmentDelivery.items).joinedload(models.ConsignmentItem.product)
    ).filter(
        models.ConsignmentDelivery.partner_id == partner_id
    ).order_by(models.ConsignmentDelivery.delivery_date.desc())\
     .offset(skip)\
     .limit(limit)\
     .all()

    partner = db.query(models.ConsignmentPartner).filter(models.ConsignmentPartner.id == partner_id).first()
    partner_name = partner.name if partner else "Unknown"

    output = []
    for d in deliveries:
        items_out = [consignment_item_out(item, current_user.role == "owner") for item in d.items]

        output.append(schemas.ConsignmentDeliveryOut(
            id=d.id,
            partner_name=partner_name,
            delivery_date=d.delivery_date,
            dr_number=d.dr_number,
            is_paid=d.is_paid,
            payment_date=d.payment_date,
            items=items_out
        ))

    return output

@router.post("/deliveries", response_model=schemas.ConsignmentDeliveryOut)
def record_consignment_delivery(payload: schemas.ConsignmentDeliveryCreate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    """
    Logs a new delivery to a consignment partner.
    Deducts delivered items from warehouse stock.
    """
    partner = db.query(models.ConsignmentPartner).filter(models.ConsignmentPartner.id == payload.partner_id).first()
    if not partner:
        raise HTTPException(status_code=404, detail="Consignment partner not found")

    manual_dr_number = (payload.dr_number or "").strip() or None

    # 1. Check for duplicate DR number if provided
    if manual_dr_number:
        existing = db.query(models.ConsignmentDelivery).filter(
            models.ConsignmentDelivery.dr_number == manual_dr_number
        ).first()
        if existing:
            raise HTTPException(
                status_code=400,
                detail=f"A consignment delivery with DR number '{manual_dr_number}' already exists."
            )

    # 2. Aggregate duplicate SKUs and pre-validate product records
    if not payload.items:
        raise HTTPException(status_code=400, detail="Delivery must contain at least one item.")

    requested_by_sku: Dict[str, int] = defaultdict(int)
    for item in payload.items:
        sku_key = (item.sku or "").strip()
        if not sku_key or item.target_qty <= 0:
            raise HTTPException(status_code=422, detail="Delivery items require a valid SKU and positive quantity.")
        requested_by_sku[sku_key] += int(item.target_qty)

    products_by_sku: Dict[str, models.ProductSKU] = {}
    for sku in sorted(requested_by_sku):
        product = db.query(models.ProductSKU).filter(models.ProductSKU.sku == sku).first()
        if not product:
            raise HTTPException(status_code=400, detail=f"Product with SKU '{sku}' not found.")
        products_by_sku[sku] = product

    cost_snapshots = build_unit_cost_snapshots(
        db,
        [products_by_sku[sku] for sku in sorted(requested_by_sku)],
    )

    try:
        # 3. Add delivery record
        db_delivery = models.ConsignmentDelivery(
            partner_id=payload.partner_id,
            delivery_date=payload.delivery_date,
            dr_number=manual_dr_number,
            is_paid=False
        )
        db.add(db_delivery)
        db.flush() # Generate ID for db_delivery

        # Keep a delivery reference even when the operator does not have a
        # paper DR number to enter yet. The database ID makes this stable and
        # collision-free; an operator may still replace it with the official
        # receipt number through the existing edit control.
        if not db_delivery.dr_number:
            db_delivery.dr_number = generate_system_dr_number(db_delivery)

        # 4. Atomically deduct warehouse stock and log transactions in deterministic SKU order
        for sku in sorted(requested_by_sku):
            requested_qty = requested_by_sku[sku]
            product = products_by_sku[sku]

            result = db.execute(
                update(models.ProductSKU)
                .where(
                    models.ProductSKU.sku == sku,
                    func.coalesce(models.ProductSKU.warehouse_stock, 0) >= requested_qty,
                )
                .values(
                    warehouse_stock=func.coalesce(models.ProductSKU.warehouse_stock, 0) - requested_qty
                )
                .execution_options(synchronize_session=False)
            )
            if result.rowcount != 1:
                db.rollback()
                db.expire(product)
                refreshed = db.query(models.ProductSKU).filter(models.ProductSKU.sku == sku).first()
                available = refreshed.warehouse_stock or 0 if refreshed else 0
                raise HTTPException(
                    status_code=400,
                    detail=f"Insufficient stock for SKU '{sku}'. Available: {available}, Required: {requested_qty}.",
                )

            # Log finished goods stock deduction transaction
            tx = models.InventoryTransaction(
                sku=sku,
                transaction_type="consignment_deduct",
                qty=float(-requested_qty),
                user_id=current_user.id,
                batch_reference=f"DELIVERY-{db_delivery.id}",
                notes=f"Deducted for consignment delivery #{db_delivery.id} to {partner.name} under DR #{db_delivery.dr_number}."
            )
            db.add(tx)

            # Calculate snapshots
            # Consignment pricing is partner-specific. Do not reuse the generic
            # reseller catalog price: the partner's configured discount from
            # SRP is the authoritative price for this delivery. Whole-peso,
            # half-up rounding matches the owner tracker (for example,
            # PHP 245 less 10% becomes PHP 221, not PHP 220).
            reseller_price = calculate_partner_unit_price(
                product.retail_price,
                partner.discount_rate,
            )

            cost_unit = product.cost_per_unit or 0.0
            cost_snapshot = cost_snapshots[sku]

            db_item = models.ConsignmentItem(
                delivery_id=db_delivery.id,
                sku=sku,
                qty_delivered=requested_qty,
                units_sold=0,
                qty_pulled_out=0,
                reseller_price_snapshot=reseller_price,
                cost_per_unit_snapshot=cost_unit,
                food_cost_snapshot=cost_snapshot.food_cost,
                labor_cost_snapshot=cost_snapshot.labor_cost,
                utility_cost_snapshot=cost_snapshot.utility_cost,
                total_cost_snapshot=cost_snapshot.total_cost,
                cost_status_snapshot=cost_snapshot.status,
                store_price_snapshot=product.retail_price,
                notes="Logged delivery"
            )
            db.add(db_item)

            # Log delivery run record in production batches with unique DR/delivery reference
            batch_log = models.ProductionBatch(
                batch_date=payload.delivery_date,
                sku=sku,
                qty_produced=0,
                qty_delivered=requested_qty,
                notes=f"Consignment delivery #{db_delivery.id} to {partner.name} - DR #{db_delivery.dr_number}"
            )
            db.add(batch_log)

        db.flush()

        # 5. Synchronize warehouse stocks table for Pasig main facility (ID: 1)
        from ..database import sync_warehouse_stock_for_main_facility
        for sku in sorted(requested_by_sku):
            db.expire(products_by_sku[sku])
            sync_warehouse_stock_for_main_facility(db, sku=sku)

        db.commit()
        db.refresh(db_delivery)
    except Exception as e:
        db.rollback()
        if isinstance(e, HTTPException):
            raise e
        logger.error("Consignment delivery transaction failed (%s).", type(e).__name__)
        raise HTTPException(
            status_code=500,
            detail="Unable to save the consignment delivery. Please try again later.",
        ) from e

    # Return full delivery details
    return get_delivery_details(db_delivery.id, db, current_user)


@router.get("/deliveries/{delivery_id:int}", response_model=schemas.ConsignmentDeliveryOut)
def get_delivery_details(delivery_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    """
    Returns specific delivery record details.
    """
    d = db.query(models.ConsignmentDelivery).filter(models.ConsignmentDelivery.id == delivery_id).first()
    if not d:
        raise HTTPException(status_code=404, detail="Delivery record not found")

    partner_name = d.partner.name
    items_out = [consignment_item_out(item, current_user.role == "owner") for item in d.items]

    return schemas.ConsignmentDeliveryOut(
        id=d.id,
        partner_name=partner_name,
        delivery_date=d.delivery_date,
        dr_number=d.dr_number,
        is_paid=d.is_paid,
        payment_date=d.payment_date,
        items=items_out
    )

@router.put("/deliveries/{delivery_id}", response_model=schemas.ConsignmentDeliveryOut)
def update_consignment_delivery(delivery_id: int, dr_number: str, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    """
    Updates the DR / tracking receipt number of a consignment delivery run.
    """
    d = db.query(models.ConsignmentDelivery).filter(models.ConsignmentDelivery.id == delivery_id).first()
    if not d:
        raise HTTPException(status_code=404, detail="Delivery record not found")
    normalized_dr_number = dr_number.strip()
    replacement = normalized_dr_number or generate_system_dr_number(d)
    existing = db.query(models.ConsignmentDelivery).filter(
        models.ConsignmentDelivery.dr_number == replacement,
        models.ConsignmentDelivery.id != delivery_id,
    ).first()
    if existing:
        raise HTTPException(
            status_code=400,
            detail=f"A consignment delivery with DR number '{replacement}' already exists.",
        )
    d.dr_number = replacement
    db.commit()
    db.refresh(d)
    return get_delivery_details(delivery_id, db, current_user)

@router.put("/delivery-items/{item_id}", response_model=schemas.ConsignmentItemOut)
def update_delivery_item(item_id: int, payload: schemas.ConsignmentItemUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    """
    Updates the sold and pulled-out (waste) count for a delivered SKU.
    """
    item = db.query(models.ConsignmentItem).filter(models.ConsignmentItem.id == item_id).first()
    if not item:
        raise HTTPException(status_code=404, detail="Delivery item record not found")

    target_sold = payload.units_sold if payload.units_sold is not None else (item.units_sold or 0)
    target_pulled = payload.qty_pulled_out if payload.qty_pulled_out is not None else (item.qty_pulled_out or 0)

    if target_sold < 0 or target_pulled < 0:
        raise HTTPException(status_code=400, detail="Quantities cannot be negative")

    if (target_sold + target_pulled) > item.qty_delivered:
        raise HTTPException(status_code=400, detail="Sum of sold and pulled-out items cannot exceed quantity delivered")

    item.units_sold = target_sold

    if payload.qty_pulled_out is not None:
        old_pulled = item.qty_pulled_out or 0
        new_pulled = target_pulled
        item.qty_pulled_out = new_pulled

        # Log pullouts delta to transactions as waste write-off
        diff = new_pulled - old_pulled
        if diff != 0:
            tx = models.InventoryTransaction(
                sku=item.sku,
                transaction_type="waste",
                qty=float(-diff),
                user_id=current_user.id,
                batch_reference=f"DELIVERY-{item.delivery_id}",
                notes=f"Consignment pullout waste write-off for delivery #{item.delivery_id}."
            )
            db.add(tx)

    if payload.notes is not None:
        item.notes = payload.notes

    db.commit()
    db.refresh(item)

    return consignment_item_out(item, current_user.role == "owner")

@router.post("/deliveries/{delivery_id}/pay")
def mark_delivery_paid(delivery_id: int, payment_date: str, db: Session = Depends(get_db)):
    """
    Marks a delivery run as settled/paid on a specific date.
    """
    parsed_payment_date = _parse_iso_date(payment_date)
    if parsed_payment_date is None:
        raise HTTPException(status_code=400, detail="payment_date must use YYYY-MM-DD.")

    d = db.query(models.ConsignmentDelivery).filter(models.ConsignmentDelivery.id == delivery_id).first()
    if not d:
        raise HTTPException(status_code=404, detail="Delivery record not found")

    try:
        d.is_paid = True
        d.payment_date = parsed_payment_date.isoformat()
        db.commit()
    except Exception as e:
        db.rollback()
        logger.error("Marking consignment delivery paid failed (%s).", type(e).__name__)
        raise HTTPException(status_code=500, detail="Unable to mark delivery as paid.") from e
    return {"message": f"Delivery #{delivery_id} marked as PAID on {d.payment_date}"}

@router.get("/deliveries/unpaid", response_model=List[schemas.ConsignmentDeliveryOut])
def get_unpaid_deliveries(db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    """
    Retrieves all unpaid delivery logs across all B2B consignment partners.
    """
    deliveries = db.query(models.ConsignmentDelivery).options(
        joinedload(models.ConsignmentDelivery.items).joinedload(models.ConsignmentItem.product)
    ).filter(
        models.ConsignmentDelivery.is_paid == False
    ).order_by(models.ConsignmentDelivery.delivery_date.desc()).all()

    output = []
    for d in deliveries:
        items_out = [consignment_item_out(item, current_user.role == "owner") for item in d.items]

        output.append(schemas.ConsignmentDeliveryOut(
            id=d.id,
            partner_name=d.partner.name if d.partner else "Unknown",
            delivery_date=d.delivery_date,
            dr_number=d.dr_number,
            is_paid=False,
            payment_date=d.payment_date,
            items=items_out
        ))

    return output

@router.delete("/deliveries/{delivery_id}", dependencies=[Depends(auth.get_current_user)])
def delete_consignment_delivery(
    delivery_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user)
):
    """
    Deletes an unpaid consignment delivery.
    Restores only unsold, unpulled quantities back to warehouse stock.
    Logs movement transactions.
    """
    d = db.query(models.ConsignmentDelivery).filter(models.ConsignmentDelivery.id == delivery_id).first()
    if not d:
        raise HTTPException(status_code=404, detail="Delivery record not found")
    if d.is_paid:
        raise HTTPException(status_code=409, detail="Paid consignment deliveries cannot be deleted.")

    try:
        # Restore only unsold, unpulled stock for each item in the delivery
        skus_to_sync = []
        for item in d.items:
            restorable_qty = max(
                0,
                int(item.qty_delivered or 0) - int(item.units_sold or 0) - int(item.qty_pulled_out or 0),
            )
            if restorable_qty > 0:
                product = db.query(models.ProductSKU).filter(models.ProductSKU.sku == item.sku).first()
                if product:
                    product.warehouse_stock = (product.warehouse_stock or 0) + restorable_qty
                    skus_to_sync.append(item.sku)

                    db.add(models.InventoryTransaction(
                        sku=item.sku,
                        transaction_type="manual_adjustment",
                        qty=float(restorable_qty),
                        user_id=current_user.id,
                        notes=f"Restored stock from deleted consignment delivery #{d.id} for {d.partner.name}."
                    ))

        # Delete associated production batches using exact delivery/DR anchors
        dr_ref = d.dr_number or str(d.id)
        db.query(models.ProductionBatch).filter(
            or_(
                models.ProductionBatch.notes.like(f"Consignment delivery #{d.id} %"),
                models.ProductionBatch.notes.like(f"% - DR #{dr_ref}"),
            )
        ).delete(synchronize_session=False)

        # Keep warehouse stock sync
        from ..database import sync_warehouse_stock_for_main_facility

        db.delete(d)
        db.flush()

        for sku in sorted(set(skus_to_sync)):
            sync_warehouse_stock_for_main_facility(db, sku=sku)

        db.commit()
    except Exception as e:
        db.rollback()
        logger.error("Consignment delivery deletion failed (%s).", type(e).__name__)
        raise HTTPException(
            status_code=500,
            detail="Unable to delete the consignment delivery. Please try again later.",
        ) from e

    return {"detail": f"Successfully deleted consignment delivery #{delivery_id} and restored warehouse stock."}
