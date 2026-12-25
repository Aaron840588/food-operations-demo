"""API Router for Sales, Expenses & Books of Accounts Assistant.

Thin route handlers delegating to books_service and books_excel_import_service.
"""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
import io
from typing import List, Optional

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, Response
from fastapi.responses import StreamingResponse
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from .. import auth, models, schemas
from ..database import get_db
from ..services import books_service, books_excel_import_service
from ..time_utils import manila_today, utc_now_naive

router = APIRouter(prefix="/books", tags=["Books of Accounts"])


# ----------------------------------------------------
# DAILY TRANSACTIONS
# ----------------------------------------------------

@router.post("/transactions", response_model=schemas.BookTransactionOut)
def create_transaction(
    payload: schemas.BookTransactionCreate,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    """Create a new daily sale or expense transaction."""
    tx = books_service.create_transaction(db, payload, current_user)
    return tx


@router.get("/transactions", response_model=List[schemas.BookTransactionOut])
def list_transactions(
    transaction_type: Optional[str] = Query(None, description="Sale or Expense"),
    status: Optional[str] = Query(None, description="Filter by transaction status"),
    category: Optional[str] = Query(None),
    year_month: Optional[str] = Query(None, description="Format: YYYY-MM"),
    q: Optional[str] = Query(None, description="Search term for customer/payee/reference"),
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    """List transactions with optional status, category, date, and search filters."""
    query = db.query(models.BookTransaction)

    if transaction_type:
        query = query.filter(models.BookTransaction.transaction_type == transaction_type)
    if status:
        query = query.filter(models.BookTransaction.status == status)
    if category:
        query = query.filter(models.BookTransaction.category == category)
    if year_month:
        s_date, e_date = books_service.parse_year_month_bounds(year_month)
        query = query.filter(
            models.BookTransaction.transaction_date >= s_date,
            models.BookTransaction.transaction_date <= e_date,
        )
    if q:
        search_term = f"%{q.strip()}%"
        query = query.filter(
            or_(
                models.BookTransaction.customer_or_payee.ilike(search_term),
                models.BookTransaction.description.ilike(search_term),
                models.BookTransaction.reference_number.ilike(search_term),
            )
        )

    query = query.order_by(models.BookTransaction.transaction_date.desc(), models.BookTransaction.id.desc())
    return query.offset(offset).limit(limit).all()


@router.get("/transactions/{transaction_id}", response_model=schemas.BookTransactionOut)
def get_transaction_detail(
    transaction_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    """Get single transaction with full audit trail."""
    tx = db.query(models.BookTransaction).filter(models.BookTransaction.id == transaction_id).first()
    if not tx:
        raise HTTPException(status_code=404, detail="Transaction not found.")

    audits = db.query(models.BookTransactionAudit)\
        .filter(models.BookTransactionAudit.transaction_id == tx.id)\
        .order_by(models.BookTransactionAudit.performed_at.asc())\
        .all()

    out = schemas.BookTransactionOut.model_validate(tx)
    out.audits = [schemas.BookTransactionAuditOut.model_validate(a) for a in audits]
    return out


@router.put("/transactions/{transaction_id}", response_model=schemas.BookTransactionOut)
def update_transaction(
    transaction_id: int,
    payload: schemas.BookTransactionUpdate,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    """Update transaction fields with audit logging."""
    return books_service.update_transaction(db, transaction_id, payload, current_user)


@router.post("/transactions/{transaction_id}/review", response_model=schemas.BookTransactionOut)
def review_transaction(
    transaction_id: int,
    payload: schemas.BookReviewRequest,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.require_owner),
):
    """Owner review action (approve, needs_correction, correct, mark_ready)."""
    return books_service.review_transaction(db, transaction_id, payload, current_user)


@router.post("/transactions/{transaction_id}/mark-written", response_model=schemas.BookTransactionOut)
def mark_written(
    transaction_id: int,
    payload: schemas.BookMarkWrittenRequest,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.require_owner),
):
    """Record physical blue-book page & line number for an entry."""
    return books_service.mark_written_in_book(db, transaction_id, payload, current_user)


# ----------------------------------------------------
# READY TO WRITE HANDWRITING QUEUE
# ----------------------------------------------------

@router.get("/ready-to-write", response_model=List[schemas.BookTransactionOut])
def get_ready_to_write_queue(
    book_type: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    """Get distraction-free handwriting queue of approved entries."""
    query = db.query(models.BookTransaction).filter(
        models.BookTransaction.status.in_(["Approved", "Ready to Write"])
    )
    if book_type:
        query = query.filter(models.BookTransaction.written_book_type == book_type)
    return query.order_by(models.BookTransaction.transaction_date.asc(), models.BookTransaction.id.asc()).all()


# ----------------------------------------------------
# DASHBOARD STATS
# ----------------------------------------------------

@router.get("/dashboard", response_model=schemas.BookDashboardStatsOut)
def get_dashboard_stats(
    year_month: Optional[str] = Query(None, description="Format: YYYY-MM"),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    """Get dashboard summary metrics and monthly reconciliation stats."""
    return books_service.compute_dashboard_stats(db, year_month)


# ----------------------------------------------------
# MANUAL BOOK TEMPLATES
# ----------------------------------------------------

@router.get("/templates", response_model=List[schemas.ManualBookTemplateOut])
def list_book_templates(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    """List manual-book column templates."""
    return db.query(models.ManualBookTemplate).filter(models.ManualBookTemplate.is_active == True).all()


@router.post("/templates", response_model=schemas.ManualBookTemplateOut)
def create_book_template(
    payload: schemas.ManualBookTemplateCreate,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.require_owner),
):
    """Create a new manual-book column template (Owner only)."""
    tmpl = models.ManualBookTemplate(
        name=payload.name.strip(),
        book_type=payload.book_type,
        columns_json=payload.columns_json,
        is_active=payload.is_active,
        created_by_user_id=current_user.id,
    )
    db.add(tmpl)
    db.commit()
    db.refresh(tmpl)
    return tmpl


# ----------------------------------------------------
# MONTHLY CLOSING & LOCKING
# ----------------------------------------------------

@router.post("/monthly-closing/lock", response_model=schemas.MonthlyBookCloseOut)
def lock_month(
    payload: schemas.MonthlyBookCloseLockRequest,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.require_owner),
):
    """Lock a monthly period after validating reconciliation and unwritten entries."""
    ym = payload.year_month
    s_date, e_date = books_service.parse_year_month_bounds(ym)
    stats = books_service.compute_dashboard_stats(db, ym)

    # Check for unapproved entries in the month
    unapproved = db.query(models.BookTransaction).filter(
        models.BookTransaction.transaction_date >= s_date,
        models.BookTransaction.transaction_date <= e_date,
        models.BookTransaction.status.in_(["Draft", "For Review", "Needs Correction"])
    ).count()

    if unapproved > 0:
        raise HTTPException(
            status_code=400,
            detail=f"Cannot lock {ym}: {unapproved} entries are still pending review or correction.",
        )

    close = db.query(models.MonthlyBookClose).filter(models.MonthlyBookClose.year_month == ym).first()
    if not close:
        close = models.MonthlyBookClose(year_month=ym)
        db.add(close)

    close.status = "Locked"
    close.digital_sales_total = stats.monthly_digital_sales
    close.digital_expenses_total = stats.monthly_digital_expenses
    close.handwritten_sales_total = stats.monthly_handwritten_sales
    close.handwritten_expenses_total = stats.monthly_handwritten_expenses
    close.reconciliation_difference = stats.reconciliation_difference
    close.locked_by_user_id = current_user.id
    close.locked_at = utc_now_naive()

    # Mark all written transactions in this month as Locked
    db.query(models.BookTransaction).filter(
        models.BookTransaction.transaction_date >= s_date,
        models.BookTransaction.transaction_date <= e_date,
        models.BookTransaction.status == "Written in Book"
    ).update({"status": "Locked"}, synchronize_session=False)

    db.commit()
    db.refresh(close)
    return close


@router.post("/monthly-closing/reopen", response_model=schemas.MonthlyBookCloseOut)
def reopen_month(
    payload: schemas.MonthlyBookCloseReopenRequest,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.require_owner),
):
    """Reopen a locked monthly period (Owner only with mandatory reason & audit record)."""
    close = db.query(models.MonthlyBookClose).filter(models.MonthlyBookClose.year_month == payload.year_month).first()
    if not close or close.status != "Locked":
        raise HTTPException(status_code=400, detail=f"Period {payload.year_month} is not currently locked.")

    s_date, e_date = books_service.parse_year_month_bounds(payload.year_month)

    close.status = "Open"
    close.reopened_by_user_id = current_user.id
    close.reopened_at = utc_now_naive()
    close.reopen_reason = payload.reopen_reason.strip()

    # Restore locked transactions back to Written in Book
    db.query(models.BookTransaction).filter(
        models.BookTransaction.transaction_date >= s_date,
        models.BookTransaction.transaction_date <= e_date,
        models.BookTransaction.status == "Locked"
    ).update({"status": "Written in Book"}, synchronize_session=False)

    db.commit()
    db.refresh(close)
    return close


# ----------------------------------------------------
# SPREADSHEET IMPORT PIPELINE
# ----------------------------------------------------

MAX_EXCEL_UPLOAD_BYTES = 10 * 1024 * 1024  # 10 MB


def _read_bounded_excel_upload(file: UploadFile) -> tuple[bytes, str]:
    filename = (file.filename or "").strip()
    if not filename or not filename.lower().endswith((".xlsx", ".xls")):
        raise HTTPException(status_code=400, detail="Only .xlsx or .xls Excel files are supported.")
    contents = file.file.read(MAX_EXCEL_UPLOAD_BYTES + 1)
    if len(contents) > MAX_EXCEL_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Excel file exceeds the 10 MB upload limit.")
    if not contents:
        raise HTTPException(status_code=400, detail="Uploaded Excel file is empty.")
    return contents, filename


@router.post("/import/preview")
def preview_import(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.require_owner),
):
    """Preview and validate Excel spreadsheet rows before import."""
    contents, filename = _read_bounded_excel_upload(file)
    return books_excel_import_service.preview_spreadsheet_import(db, contents, filename)


@router.post("/import/commit")
def commit_import(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.require_owner),
):
    """Commit validated Excel spreadsheet rows into database."""
    contents, filename = _read_bounded_excel_upload(file)
    batch = books_excel_import_service.commit_spreadsheet_import(db, contents, filename, None, current_user)
    return {
        "status": "success",
        "batch_id": batch.id,
        "filename": batch.filename,
        "rows_imported": batch.successful_rows,
        "total_sales": str(batch.total_sales_amount),
        "total_expenses": str(batch.total_expenses_amount),
    }


@router.post("/import/{batch_id}/rollback")
def rollback_import(
    batch_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.require_owner),
):
    """Rollback an imported spreadsheet batch."""
    batch = books_excel_import_service.rollback_import_batch(db, batch_id, current_user)
    return {
        "status": "success",
        "batch_id": batch.id,
        "message": f"Import batch #{batch.id} ({batch.filename}) was successfully rolled back.",
    }


# ----------------------------------------------------
# REPORTS & EXPORTS
# ----------------------------------------------------

@router.get("/reports/register")
def get_transaction_register(
    year_month: Optional[str] = Query(None, description="Format: YYYY-MM"),
    format_type: str = Query("json", description="json or excel"),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.require_owner),
):
    """Generate Transaction Register report."""
    if not year_month:
        year_month = manila_today().strftime("%Y-%m")

    s_date, e_date = books_service.parse_year_month_bounds(year_month)
    transactions = db.query(models.BookTransaction).filter(
        models.BookTransaction.transaction_date >= s_date,
        models.BookTransaction.transaction_date <= e_date,
    ).order_by(models.BookTransaction.transaction_date.asc()).all()

    if format_type == "excel":
        import openpyxl
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = f"Register {year_month}"

        ws.append(["ID", "Date", "Type", "Status", "Particulars/Payee", "Category", "Classification", "Amount", "Payment Method", "Ref No", "Written Book", "Page", "Line"])

        for t in transactions:
            ws.append([
                t.id,
                str(t.transaction_date),
                t.transaction_type,
                t.status,
                t.customer_or_payee,
                t.category,
                t.classification,
                float(t.amount),
                t.payment_method,
                t.reference_number,
                t.written_book_type or "",
                t.written_page_number or "",
                t.written_line_number or "",
            ])

        stream = io.BytesIO()
        wb.save(stream)
        stream.seek(0)
        return StreamingResponse(
            stream,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f"attachment; filename=Transaction_Register_{year_month}.xlsx"},
        )

    return {
        "year_month": year_month,
        "total_count": len(transactions),
        "transactions": [schemas.BookTransactionOut.model_validate(t) for t in transactions],
    }
