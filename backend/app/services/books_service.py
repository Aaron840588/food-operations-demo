"""Business logic for Sales, Expenses & Books of Accounts Assistant.

Handles transaction status transitions, audit logging, template column mapping,
monthly closing validation gates, and reconciliation difference calculations.
"""

from __future__ import annotations

from datetime import date, datetime, timedelta
from decimal import Decimal
import json
import logging
from typing import Dict, List, Optional, Tuple

from fastapi import HTTPException
from sqlalchemy import func, or_, and_
from sqlalchemy.orm import Session

from .. import models, schemas
from ..time_utils import manila_today, utc_now_naive

logger = logging.getLogger("hh_backend.books")


EXPENSE_CATEGORIES = [
    "Raw Materials & Ingredients",
    "Packaging & Labels",
    "Kitchen Utilities (Power/Water)",
    "Transportation & Delivery",
    "Staff Labor & Wages",
    "Kitchen Equipment & Repairs",
    "Marketing & Events",
    "Office & Cleaning Supplies",
    "Rent & Facility",
    "Other Expense",
]

SALES_SOURCES = [
    "Direct Retail Customer",
    "Pre-Orders",
    "Wholesale Reseller",
    "Consignment Partner",
    "Market Event POS",
    "Catering / Special Order",
    "Other Sales Source",
]

CLASSIFICATIONS = [
    "Business Expense",
    "Potentially Deductible",
    "Non-Deductible",
    "Owner Contribution",
    "Owner Withdrawal",
    "Refund",
    "Voided Sale",
    "Personal Transaction",
    "Loan",
    "Needs Bookkeeper Review",
]

ALLOWED_STATUS_TRANSITIONS = {
    "Draft": {"For Review", "Needs Correction"},
    "For Review": {"Approved", "Needs Correction"},
    "Needs Correction": {"For Review", "Draft"},
    "Approved": {"Ready to Write", "Needs Correction"},
    "Ready to Write": {"Written in Book", "Approved"},
    "Written in Book": {"Locked"},
    "Locked": set(),
}


def log_audit_event(
    db: Session,
    transaction_id: int,
    action: str,
    actor_user_id: Optional[int],
    old_values: dict,
    new_values: dict,
    change_reason: str = "",
) -> models.BookTransactionAudit:
    """Record an audit trail entry for any transaction mutation or status change."""
    audit = models.BookTransactionAudit(
        transaction_id=transaction_id,
        action=action,
        old_values_json=json.dumps(old_values, default=str),
        new_values_json=json.dumps(new_values, default=str),
        change_reason=change_reason,
        performed_by_user_id=actor_user_id,
        performed_at=utc_now_naive(),
    )
    db.add(audit)
    return audit


def is_month_locked(db: Session, transaction_date: date) -> bool:
    """Check if the transaction's month is locked for editing."""
    ym = transaction_date.strftime("%Y-%m")
    close = db.query(models.MonthlyBookClose).filter(
        models.MonthlyBookClose.year_month == ym
    ).first()
    return bool(close and close.status == "Locked")


def assert_month_unlocked(db: Session, transaction_date: date):
    """Raise HTTP 400 if trying to modify a transaction in a locked month."""
    if is_month_locked(db, transaction_date):
        raise HTTPException(
            status_code=400,
            detail=f"The period {transaction_date.strftime('%Y-%m')} is locked. Contact the owner to reopen if changes are needed.",
        )


def create_transaction(
    db: Session,
    payload: schemas.BookTransactionCreate,
    creator_user: models.User,
) -> models.BookTransaction:
    """Create a new daily sale or expense transaction."""
    assert_month_unlocked(db, payload.transaction_date)

    initial_status = "For Review" if payload.submit_for_review else "Draft"

    tx = models.BookTransaction(
        transaction_type=payload.transaction_type,
        status=initial_status,
        transaction_date=payload.transaction_date,
        customer_or_payee=payload.customer_or_payee.strip(),
        description=payload.description.strip(),
        category=payload.category,
        classification=payload.classification,
        amount=payload.amount,
        payment_method=payload.payment_method,
        reference_number=payload.reference_number.strip(),
        receipt_photo_url=payload.receipt_photo_url,
        notes=payload.notes.strip(),
        created_by_user_id=creator_user.id,
    )
    try:
        db.add(tx)
        db.flush()

        log_audit_event(
            db,
            transaction_id=tx.id,
            action="create",
            actor_user_id=creator_user.id,
            old_values={},
            new_values=payload.model_dump(mode="json"),
            change_reason="Transaction created",
        )
        db.commit()
        db.refresh(tx)
        return tx
    except HTTPException:
        db.rollback()
        raise
    except Exception as exc:
        db.rollback()
        logger.error("Failed to create book transaction (%s).", type(exc).__name__)
        raise HTTPException(status_code=500, detail="Unable to create transaction.") from exc


def update_transaction(
    db: Session,
    tx_id: int,
    payload: schemas.BookTransactionUpdate,
    actor_user: models.User,
) -> models.BookTransaction:
    """Update an existing transaction with permission and locked-month checks."""
    tx = db.query(models.BookTransaction).filter(models.BookTransaction.id == tx_id).first()
    if not tx:
        raise HTTPException(status_code=404, detail="Transaction not found.")

    assert_month_unlocked(db, tx.transaction_date)
    if payload.transaction_date:
        assert_month_unlocked(db, payload.transaction_date)

    # Permission check: Staff can only update their own unapproved entries
    if actor_user.role != "owner" and tx.created_by_user_id != actor_user.id:
        raise HTTPException(status_code=403, detail="You can only edit your own transactions.")

    if actor_user.role != "owner" and tx.status not in ("Draft", "Needs Correction", "For Review"):
        raise HTTPException(status_code=403, detail="Approved or written transactions can only be edited by authorized reviewers.")

    old_values = {
        "transaction_date": str(tx.transaction_date),
        "customer_or_payee": tx.customer_or_payee,
        "description": tx.description,
        "category": tx.category,
        "classification": tx.classification,
        "amount": float(tx.amount),
        "payment_method": tx.payment_method,
        "reference_number": tx.reference_number,
        "receipt_photo_url": tx.receipt_photo_url,
        "notes": tx.notes,
        "status": tx.status,
    }

    update_data = payload.model_dump(exclude_unset=True)
    change_reason = update_data.pop("change_reason", None) or "Transaction updated"

    for field, value in update_data.items():
        if value is not None:
            if isinstance(value, str):
                setattr(tx, field, value.strip())
            else:
                setattr(tx, field, value)

    # Reset status to For Review if it was Needs Correction
    if tx.status == "Needs Correction":
        tx.status = "For Review"

    tx.updated_at = utc_now_naive()

    new_values = {
        "transaction_date": str(tx.transaction_date),
        "customer_or_payee": tx.customer_or_payee,
        "description": tx.description,
        "category": tx.category,
        "classification": tx.classification,
        "amount": float(tx.amount),
        "payment_method": tx.payment_method,
        "reference_number": tx.reference_number,
        "receipt_photo_url": tx.receipt_photo_url,
        "notes": tx.notes,
        "status": tx.status,
    }

    try:
        log_audit_event(
            db,
            transaction_id=tx.id,
            action="update",
            actor_user_id=actor_user.id,
            old_values=old_values,
            new_values=new_values,
            change_reason=change_reason,
        )

        db.commit()
        db.refresh(tx)
        return tx
    except HTTPException:
        db.rollback()
        raise
    except Exception as exc:
        db.rollback()
        logger.error("Failed to update book transaction %s (%s).", tx_id, type(exc).__name__)
        raise HTTPException(status_code=500, detail="Unable to update transaction.") from exc


def review_transaction(
    db: Session,
    tx_id: int,
    payload: schemas.BookReviewRequest,
    reviewer_user: models.User,
) -> models.BookTransaction:
    if reviewer_user.role != "owner":
        raise HTTPException(status_code=403, detail="Only owners can review or approve book transactions.")
    tx = db.query(models.BookTransaction).filter(models.BookTransaction.id == tx_id).first()
    if not tx:
        raise HTTPException(status_code=404, detail="Transaction not found.")

    assert_month_unlocked(db, tx.transaction_date)

    old_status = tx.status
    old_values = {
        "status": tx.status,
        "classification": tx.classification,
        "category": tx.category,
        "notes": tx.notes,
    }

    if payload.action == "approve":
        tx.status = "Approved"
        tx.reviewed_by_user_id = reviewer_user.id
    elif payload.action == "needs_correction":
        tx.status = "Needs Correction"
        if payload.correction_message:
            tx.notes = f"{tx.notes}\n[Needs Correction]: {payload.correction_message}".strip()
    elif payload.action == "correct":
        tx.status = "Approved"
        tx.reviewed_by_user_id = reviewer_user.id
    elif payload.action == "mark_ready":
        tx.status = "Ready to Write"

    if payload.classification:
        tx.classification = payload.classification
    if payload.category:
        tx.category = payload.category
    if payload.notes and payload.action != "needs_correction":
        tx.notes = payload.notes

    tx.updated_at = utc_now_naive()

    new_values = {
        "status": tx.status,
        "classification": tx.classification,
        "category": tx.category,
        "notes": tx.notes,
    }

    try:
        log_audit_event(
            db,
            transaction_id=tx.id,
            action=f"review_{payload.action}",
            actor_user_id=reviewer_user.id,
            old_values=old_values,
            new_values=new_values,
            change_reason=payload.correction_message or f"Reviewed as {payload.action}",
        )

        db.commit()
        db.refresh(tx)
        return tx
    except HTTPException:
        db.rollback()
        raise
    except Exception as exc:
        db.rollback()
        logger.error("Failed to review book transaction %s (%s).", tx_id, type(exc).__name__)
        raise HTTPException(status_code=500, detail="Unable to save transaction review.") from exc


def mark_written_in_book(
    db: Session,
    tx_id: int,
    payload: schemas.BookMarkWrittenRequest,
    writer_user: models.User,
) -> models.BookTransaction:
    """Record physical handwritten book page & line number for an entry."""
    if writer_user.role != "owner":
        raise HTTPException(status_code=403, detail="Only owners can mark book transactions as written.")
    tx = db.query(models.BookTransaction).filter(models.BookTransaction.id == tx_id).first()
    if not tx:
        raise HTTPException(status_code=404, detail="Transaction not found.")

    assert_month_unlocked(db, tx.transaction_date)

    old_values = {
        "status": tx.status,
        "written_book_type": tx.written_book_type,
        "written_page_number": tx.written_page_number,
        "written_line_number": tx.written_line_number,
        "date_written": str(tx.date_written) if tx.date_written else None,
    }

    tx.status = "Written in Book"
    tx.written_book_type = payload.written_book_type.strip()
    tx.written_page_number = payload.written_page_number
    tx.written_line_number = payload.written_line_number
    tx.date_written = payload.date_written
    tx.written_by_user_id = writer_user.id
    tx.updated_at = utc_now_naive()

    new_values = {
        "status": tx.status,
        "written_book_type": tx.written_book_type,
        "written_page_number": tx.written_page_number,
        "written_line_number": tx.written_line_number,
        "date_written": str(tx.date_written),
    }

    try:
        log_audit_event(
            db,
            transaction_id=tx.id,
            action="mark_written",
            actor_user_id=writer_user.id,
            old_values=old_values,
            new_values=new_values,
            change_reason=f"Handwritten in {payload.written_book_type} Page {payload.written_page_number}",
        )

        db.commit()
        db.refresh(tx)
        return tx
    except HTTPException:
        db.rollback()
        raise
    except Exception as exc:
        db.rollback()
        logger.error("Failed to mark book transaction %s written (%s).", tx_id, type(exc).__name__)
        raise HTTPException(status_code=500, detail="Unable to mark transaction as written.") from exc


def parse_year_month_bounds(year_month: str) -> Tuple[date, date]:
    """Return start and end dates for a YYYY-MM string compatible with PostgreSQL and SQLite."""
    try:
        parts = year_month.split("-")
        yr, mo = int(parts[0]), int(parts[1])
        start_date = date(yr, mo, 1)
        if mo == 12:
            end_date = date(yr + 1, 1, 1) - timedelta(days=1)
        else:
            end_date = date(yr, mo + 1, 1) - timedelta(days=1)
        return start_date, end_date
    except Exception:
        today = manila_today()
        start_date = date(today.year, today.month, 1)
        if today.month == 12:
            end_date = date(today.year + 1, 1, 1) - timedelta(days=1)
        else:
            end_date = date(today.year, today.month + 1, 1) - timedelta(days=1)
        return start_date, end_date


def compute_dashboard_stats(db: Session, year_month: Optional[str] = None) -> schemas.BookDashboardStatsOut:
    """Compute summary dashboard metrics for owner review and reconciliation."""
    if not year_month:
        year_month = manila_today().strftime("%Y-%m")

    start_date, end_date = parse_year_month_bounds(year_month)

    for_review_count = db.query(models.BookTransaction).filter(
        models.BookTransaction.status == "For Review"
    ).count()

    needs_correction_count = db.query(models.BookTransaction).filter(
        models.BookTransaction.status == "Needs Correction"
    ).count()

    missing_receipts_count = db.query(models.BookTransaction).filter(
        models.BookTransaction.transaction_type == "Expense",
        or_(models.BookTransaction.receipt_photo_url == None, models.BookTransaction.receipt_photo_url == ""),
    ).count()

    uncategorized_count = db.query(models.BookTransaction).filter(
        or_(models.BookTransaction.category == "Other", models.BookTransaction.category == "")
    ).count()

    # Find possible duplicates (same date, amount, customer/payee)
    possible_duplicates_count = db.query(models.BookTransaction.transaction_date, models.BookTransaction.amount, models.BookTransaction.customer_or_payee)\
        .group_by(models.BookTransaction.transaction_date, models.BookTransaction.amount, models.BookTransaction.customer_or_payee)\
        .having(func.count(models.BookTransaction.id) > 1)\
        .count()

    ready_to_write_count = db.query(models.BookTransaction).filter(
        models.BookTransaction.status == "Ready to Write"
    ).count()

    written_count = db.query(models.BookTransaction).filter(
        models.BookTransaction.status.in_(["Written in Book", "Locked"])
    ).count()

    # Monthly Digital Sales & Expenses
    monthly_sales_query = db.query(func.coalesce(func.sum(models.BookTransaction.amount), 0)).filter(
        models.BookTransaction.transaction_type == "Sale",
        models.BookTransaction.transaction_date >= start_date,
        models.BookTransaction.transaction_date <= end_date,
    ).scalar()
    monthly_digital_sales = Decimal(str(monthly_sales_query or 0))

    monthly_expenses_query = db.query(func.coalesce(func.sum(models.BookTransaction.amount), 0)).filter(
        models.BookTransaction.transaction_type == "Expense",
        models.BookTransaction.transaction_date >= start_date,
        models.BookTransaction.transaction_date <= end_date,
    ).scalar()
    monthly_digital_expenses = Decimal(str(monthly_expenses_query or 0))

    # Handwritten totals
    hw_sales_query = db.query(func.coalesce(func.sum(models.BookTransaction.amount), 0)).filter(
        models.BookTransaction.transaction_type == "Sale",
        models.BookTransaction.status.in_(["Written in Book", "Locked"]),
        models.BookTransaction.transaction_date >= start_date,
        models.BookTransaction.transaction_date <= end_date,
    ).scalar()
    monthly_handwritten_sales = Decimal(str(hw_sales_query or 0))

    hw_expenses_query = db.query(func.coalesce(func.sum(models.BookTransaction.amount), 0)).filter(
        models.BookTransaction.transaction_type == "Expense",
        models.BookTransaction.status.in_(["Written in Book", "Locked"]),
        models.BookTransaction.transaction_date >= start_date,
        models.BookTransaction.transaction_date <= end_date,
    ).scalar()
    monthly_handwritten_expenses = Decimal(str(hw_expenses_query or 0))

    diff = (monthly_digital_sales - monthly_handwritten_sales) + (monthly_digital_expenses - monthly_handwritten_expenses)

    return schemas.BookDashboardStatsOut(
        for_review_count=for_review_count,
        needs_correction_count=needs_correction_count,
        missing_receipts_count=missing_receipts_count,
        uncategorized_count=uncategorized_count,
        possible_duplicates_count=possible_duplicates_count,
        ready_to_write_count=ready_to_write_count,
        written_count=written_count,
        monthly_digital_sales=monthly_digital_sales,
        monthly_digital_expenses=monthly_digital_expenses,
        monthly_handwritten_sales=monthly_handwritten_sales,
        monthly_handwritten_expenses=monthly_handwritten_expenses,
        reconciliation_difference=diff,
    )
