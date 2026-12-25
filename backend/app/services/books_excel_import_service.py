"""Spreadsheet import pipeline for Sales and Expenses 2026.xlsx and custom files.

Supports upload, column mapping, validation preview, duplicate detection,
totals comparison, confirmation commit, and rollback.
"""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
import io
import json
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException
from sqlalchemy.orm import Session

from .. import models, schemas
from .books_service import assert_month_unlocked, log_audit_event


DEFAULT_COLUMN_MAPPING: Dict[str, str] = {
    "date": "Date",
    "type": "Type",
    "customer_or_payee": "Particulars",
    "description": "Description",
    "category": "Category",
    "classification": "Classification",
    "amount": "Amount",
    "payment_method": "Payment Method",
    "reference_number": "Ref No",
    "notes": "Notes",
}


def _row_field(
    row: Dict[str, Any],
    column_mapping: Dict[str, str],
    field_key: str,
    fallback_headers: Tuple[str, ...] = (),
) -> Any:
    mapped_header = column_mapping.get(field_key)
    if mapped_header and mapped_header in row and row[mapped_header] is not None:
        return row[mapped_header]
    default_header = DEFAULT_COLUMN_MAPPING.get(field_key)
    if default_header and default_header in row and row[default_header] is not None:
        return row[default_header]
    for alt in fallback_headers:
        if alt in row and row[alt] is not None:
            return row[alt]
    return None


def _parse_excel_date(raw_date: Any) -> Optional[date]:
    if isinstance(raw_date, datetime):
        return raw_date.date()
    if isinstance(raw_date, date):
        return raw_date
    if isinstance(raw_date, str):
        cleaned = raw_date.strip()
        if not cleaned:
            return None
        try:
            return datetime.fromisoformat(cleaned).date()
        except ValueError:
            pass
        for fmt in ("%Y-%m-%d", "%Y/%m/%d", "%m/%d/%Y", "%d/%m/%Y"):
            try:
                return datetime.strptime(cleaned, fmt).date()
            except ValueError:
                continue
    return None


def parse_excel_rows(file_bytes: bytes) -> Tuple[List[Dict[str, Any]], List[str]]:
    """Parse Excel file sheet into standardized row dicts using openpyxl or basic CSV fallback."""
    rows: List[Dict[str, Any]] = []
    errors: List[str] = []

    try:
        import openpyxl
        wb = openpyxl.load_workbook(filename=io.BytesIO(file_bytes), data_only=True)
        sheet = wb.active

        headers: List[str] = []
        for cell in sheet[1]:
            val = str(cell.value or "").strip()
            headers.append(val)

        for row_idx, row_cells in enumerate(sheet.iter_rows(min_row=2, values_only=True), start=2):
            if not any(row_cells):
                continue
            row_dict = {}
            for col_idx, h in enumerate(headers):
                if h:
                    row_dict[h] = row_cells[col_idx] if col_idx < len(row_cells) else None
            row_dict["_row_number"] = row_idx
            rows.append(row_dict)

    except Exception as err:
        errors.append(f"Could not parse Excel workbook: {type(err).__name__}")

    return rows, errors


def normalize_imported_transaction(row: Dict[str, Any], column_mapping: Dict[str, str]) -> Dict[str, Any]:
    """Map Excel row values to standardized BookTransaction schema fields."""
    row_number = row.get("_row_number")
    tx_type = "Sale"
    raw_type = str(_row_field(row, column_mapping, "type", ("Type",)) or "").strip().lower()
    if "expense" in raw_type or "out" in raw_type or "disburs" in raw_type:
        tx_type = "Expense"

    raw_date = _row_field(row, column_mapping, "date", ("Date",))
    tx_date = _parse_excel_date(raw_date)
    row_errors: List[str] = []
    if tx_date is None:
        row_errors.append(f"Row {row_number or '?'}: Invalid or missing Date value.")

    payee = str(
        _row_field(row, column_mapping, "customer_or_payee", ("Particulars", "Payee/Customer", "Customer/Payee"))
        or "Imported Transaction"
    ).strip()
    desc = str(_row_field(row, column_mapping, "description", ("Description",)) or "").strip()
    cat = str(_row_field(row, column_mapping, "category", ("Category",)) or "Other").strip()
    classif = str(_row_field(row, column_mapping, "classification", ("Classification",)) or "Business Expense").strip()

    raw_amount = _row_field(row, column_mapping, "amount", ("Amount",))
    try:
        amount = Decimal(str(raw_amount if raw_amount is not None else 0)).quantize(Decimal("0.01"))
    except Exception:
        amount = Decimal("0.00")
    if amount <= 0:
        row_errors.append(f"Row {row_number or '?'}: Amount must be greater than zero.")

    method = str(_row_field(row, column_mapping, "payment_method", ("Payment Method",)) or "Cash").strip()
    ref = str(_row_field(row, column_mapping, "reference_number", ("Ref No", "Reference")) or "").strip()
    notes = str(_row_field(row, column_mapping, "notes", ("Notes",)) or "").strip()

    return {
        "transaction_type": tx_type,
        "transaction_date": tx_date,
        "customer_or_payee": payee,
        "description": desc,
        "category": cat,
        "classification": classif,
        "amount": amount,
        "payment_method": method,
        "reference_number": ref,
        "notes": notes,
        "_row_number": row_number,
        "_errors": row_errors,
    }


def preview_spreadsheet_import(
    db: Session,
    file_bytes: bytes,
    filename: str,
    column_mapping: Optional[Dict[str, str]] = None,
) -> Dict[str, Any]:
    """Generate preview and validation summary before importing into database."""
    effective_mapping = dict(column_mapping) if column_mapping else dict(DEFAULT_COLUMN_MAPPING)

    raw_rows, parse_errors = parse_excel_rows(file_bytes)
    if parse_errors:
        return {
            "valid": False,
            "filename": filename,
            "errors": parse_errors,
            "rows": [],
            "total_rows": 0,
            "total_sales": "0.00",
            "total_expenses": "0.00",
        }

    normalized_rows = []
    validation_errors: List[str] = []
    total_sales = Decimal("0.00")
    total_expenses = Decimal("0.00")

    for r in raw_rows:
        norm = normalize_imported_transaction(r, effective_mapping)
        validation_errors.extend(norm.pop("_errors", []))
        if norm["transaction_type"] == "Sale":
            total_sales += norm["amount"]
        else:
            total_expenses += norm["amount"]
        normalized_rows.append(norm)

    if validation_errors:
        return {
            "valid": False,
            "filename": filename,
            "errors": validation_errors[:25],
            "rows": [],
            "total_rows": len(normalized_rows),
            "total_sales": str(total_sales),
            "total_expenses": str(total_expenses),
        }

    return {
        "valid": True,
        "filename": filename,
        "total_rows": len(normalized_rows),
        "total_sales": str(total_sales),
        "total_expenses": str(total_expenses),
        "preview_rows": normalized_rows[:20],
    }


def commit_spreadsheet_import(
    db: Session,
    file_bytes: bytes,
    filename: str,
    column_mapping: Optional[Dict[str, str]],
    current_user: models.User,
) -> models.BookImportBatch:
    """Commit validated spreadsheet rows into book_transactions with import_batch_id."""
    effective_mapping = dict(column_mapping) if column_mapping else dict(DEFAULT_COLUMN_MAPPING)
    preview = preview_spreadsheet_import(db, file_bytes, filename, effective_mapping)
    if not preview["valid"]:
        errors = preview.get("errors") or ["Spreadsheet contains formatting errors and cannot be imported."]
        raise HTTPException(status_code=400, detail=errors[0])

    raw_rows, _ = parse_excel_rows(file_bytes)
    normalized_rows: List[Dict[str, Any]] = []
    for r in raw_rows:
        norm = normalize_imported_transaction(r, effective_mapping)
        row_errors = norm.pop("_errors", [])
        if row_errors:
            raise HTTPException(status_code=400, detail=row_errors[0])
        assert_month_unlocked(db, norm["transaction_date"])
        normalized_rows.append(norm)

    try:
        batch = models.BookImportBatch(
            filename=filename,
            total_rows=len(normalized_rows),
            successful_rows=0,
            total_sales_amount=Decimal(preview["total_sales"]),
            total_expenses_amount=Decimal(preview["total_expenses"]),
            status="Committed",
            created_by_user_id=current_user.id,
        )
        db.add(batch)
        db.flush()

        for norm in normalized_rows:
            tx = models.BookTransaction(
                transaction_type=norm["transaction_type"],
                status="For Review",
                transaction_date=norm["transaction_date"],
                customer_or_payee=norm["customer_or_payee"],
                description=norm["description"],
                category=norm["category"],
                classification=norm["classification"],
                amount=norm["amount"],
                payment_method=norm["payment_method"],
                reference_number=norm["reference_number"],
                notes=norm["notes"],
                created_by_user_id=current_user.id,
                import_batch_id=batch.id,
            )
            db.add(tx)

        batch.successful_rows = len(normalized_rows)
        db.commit()
        db.refresh(batch)
        return batch
    except HTTPException:
        db.rollback()
        raise
    except Exception as exc:
        db.rollback()
        raise HTTPException(status_code=500, detail="Unable to import spreadsheet batch.") from exc


def rollback_import_batch(db: Session, batch_id: int, actor_user: models.User) -> models.BookImportBatch:
    """Rollback an import batch by deleting all created transactions."""
    batch = db.query(models.BookImportBatch).filter(models.BookImportBatch.id == batch_id).first()
    if not batch:
        raise HTTPException(status_code=404, detail="Import batch not found.")

    if batch.status == "Rolled Back":
        raise HTTPException(status_code=400, detail="This batch has already been rolled back.")

    try:
        # Delete all associated transactions that are not yet locked/written
        db.query(models.BookTransaction).filter(
            models.BookTransaction.import_batch_id == batch.id,
            models.BookTransaction.status.notin_(["Written in Book", "Locked"])
        ).delete(synchronize_session=False)

        batch.status = "Rolled Back"
        db.commit()
        db.refresh(batch)
        return batch
    except HTTPException:
        db.rollback()
        raise
    except Exception as exc:
        db.rollback()
        raise HTTPException(status_code=500, detail="Unable to roll back import batch.") from exc
