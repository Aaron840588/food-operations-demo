"""Owner business-data exports without credentials or local filesystem writes."""

from datetime import datetime, timezone
from decimal import Decimal

from fastapi.encoders import jsonable_encoder
from sqlalchemy import select
from sqlalchemy.engine import Connection
from sqlalchemy.orm import Session

from ..database import Base


EXCLUDED_TABLES = {"refresh_tokens", "login_rate_limits", "push_subscriptions"}
REDACTED_COLUMNS = {"users": {"hashed_password"}}


def _read_business_data(reader: Session | Connection) -> dict:
    data = {}
    for table in Base.metadata.sorted_tables:
        if table.name in EXCLUDED_TABLES:
            continue
        columns = [column for column in table.columns if column.name not in REDACTED_COLUMNS.get(table.name, set())]
        data[table.name] = [dict(row) for row in reader.execute(select(*columns)).mappings()]

    # Preserve the nested collections in previous exports while also providing
    # every business table, foreign key, and immutable financial snapshot.
    for parent, child, foreign_key, field in (
        ("recipes", "recipe_items", "recipe_id", "ingredients"),
        ("reseller_orders", "reseller_order_items", "order_id", "items"),
        ("consignment_deliveries", "consignment_items", "delivery_id", "items"),
    ):
        grouped = {}
        for row in data[child]:
            grouped.setdefault(row[foreign_key], []).append(row)
        for row in data[parent]:
            row[field] = grouped.get(row["id"], [])

    data["_backup_metadata"] = {
        "format_version": 2,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "excluded_tables": sorted(EXCLUDED_TABLES),
        "redacted_columns": {table: sorted(columns) for table, columns in REDACTED_COLUMNS.items()},
    }
    return jsonable_encoder(data, custom_encoder={Decimal: str})


def export_business_data(db: Session) -> dict:
    bind = db.get_bind()
    if bind.dialect.name == "postgresql":
        # Authentication already used the request's session. Read all tables in
        # a separate, consistent snapshot without changing that transaction.
        with bind.connect().execution_options(isolation_level="REPEATABLE READ") as connection:
            with connection.begin():
                connection.exec_driver_sql("SET TRANSACTION READ ONLY")
                return _read_business_data(connection)
    return _read_business_data(db)
