import os
import sys

# Ensure backend directory and app parent directory are in sys.path on Vercel
_current_dir = os.path.dirname(os.path.abspath(__file__))
_parent_dir = os.path.dirname(_current_dir)
if _parent_dir not in sys.path:
    sys.path.insert(0, _parent_dir)
if _current_dir not in sys.path:
    sys.path.insert(0, _current_dir)

from contextlib import asynccontextmanager
from fastapi import Body, FastAPI, Depends, HTTPException, Request, Response, Query
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import func, or_, text
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session, joinedload
import math
import secrets
from datetime import datetime, timedelta, timezone
from typing import List, Dict, Optional
from .database import (
    engine,
    get_db,
    Base,
    SessionLocal,
    sync_warehouse_stock_for_main_facility,
    PUBLIC_DEMO_MODE,
)
from . import models, schemas, auth
from .routers import costing, production, consignment, reseller, tasks, gift_sets, market_events, timesheets, sheet_sync, preorders, books
from .routers.costing import clear_costing_cache
from .services.costing_service import CostingService
from .services.master_data_service import MasterDataValidationError, apply_product_updates
from .services.login_rate_limiter import client_limiter, username_limiter
from .services.database_login_rate_limiter import db_client_limiter, db_username_limiter
from .time_utils import (
    manila_date_range_to_utc_naive,
    manila_now as get_manila_now,
    utc_now_naive,
)
import logging

# Configure structured logging
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    handlers=[
        logging.StreamHandler()
    ]
)
logger = logging.getLogger("hh_backend")

import re

def sanitize_html(text_val: str) -> str:
    if not text_val or not isinstance(text_val, str):
        return text_val
    clean = re.compile('<.*?>')
    return re.sub(clean, '', text_val)

_migrations_executed = False

def run_startup_migrations():
    if PUBLIC_DEMO_MODE:
        return
    global _migrations_executed
    configured_app = globals().get("app")
    if configured_app is not None and get_db in configured_app.dependency_overrides:
        return
    if _migrations_executed:
        return
    _migrations_executed = True

    if engine.dialect.name == "postgresql":
        logger.info(
            "Skipping legacy startup schema/data bootstrap; PostgreSQL is "
            "managed exclusively by reviewed Supabase migrations."
        )
        return

    # --- Legacy SQLite development/test repairs ---
    from sqlalchemy import text as _text
    try:
        with engine.connect() as _conn:
            # 0. Ensure recently added model columns exist on PostgreSQL & SQLite
            for _col_sql in [
                "ALTER TABLE users ADD COLUMN display_name VARCHAR(100)",
                "ALTER TABLE preorders ADD COLUMN is_archived BOOLEAN DEFAULT 0",
                "ALTER TABLE preorders ADD COLUMN archived_by_user_id INTEGER",
                "ALTER TABLE preorders ADD COLUMN archived_at TIMESTAMP",
                "ALTER TABLE preorders ADD COLUMN archive_reason TEXT",
            ]:
                try:
                    _conn.execute(_text(_col_sql))
                    _conn.commit()
                except Exception:
                    pass
    except Exception as _repair_err:
        logger.warning(
            "Startup column check failed (%s).",
            type(_repair_err).__name__,
        )
    # --- End legacy SQLite development/test repairs ---
    try:
        from sqlalchemy import text
        Base.metadata.create_all(bind=engine)
        with engine.connect() as conn:
            startup_statements = [
                "ALTER TABLE product_skus ADD COLUMN is_active BOOLEAN DEFAULT TRUE",
                "UPDATE product_skus SET is_active = TRUE WHERE is_active IS NULL",
                "ALTER TABLE market_events ADD COLUMN initial_cash_balance FLOAT DEFAULT 0.0",
                "ALTER TABLE market_events ADD COLUMN actual_closing_cash FLOAT",
                "ALTER TABLE market_events ADD COLUMN cash_adjustments FLOAT DEFAULT 0.0",
                "ALTER TABLE market_events ADD COLUMN cash_adjustments_notes TEXT DEFAULT ''",
                "ALTER TABLE market_event_sales ADD COLUMN is_preorder BOOLEAN DEFAULT FALSE",
                "ALTER TABLE market_event_sales ADD COLUMN preorder_customer_name VARCHAR(255)",
                "ALTER TABLE market_event_sales ADD COLUMN preorder_payment_status VARCHAR(50)",
                "ALTER TABLE market_event_sales ADD COLUMN preorder_fulfillment_status VARCHAR(50)",
                "ALTER TABLE market_event_sales ADD COLUMN client_reference VARCHAR(64)",
                "ALTER TABLE market_event_sales ADD COLUMN cash_received NUMERIC(12, 2)",
                "ALTER TABLE market_event_sales ADD COLUMN change_given NUMERIC(12, 2) DEFAULT 0.00",
                "ALTER TABLE market_event_sales ADD COLUMN tip_amount NUMERIC(12, 2) DEFAULT 0.00",
                "ALTER TABLE market_event_sales ADD COLUMN payment_reference VARCHAR(100)",
                "ALTER TABLE market_event_sales ADD COLUMN subtotal_amount NUMERIC(12, 2) NOT NULL DEFAULT 0.00",
                "ALTER TABLE market_event_sales ADD COLUMN discount_type VARCHAR(20)",
                "ALTER TABLE market_event_sales ADD COLUMN discount_value NUMERIC(12, 2)",
                "ALTER TABLE market_event_sales ADD COLUMN manual_discount_amount NUMERIC(12, 2) NOT NULL DEFAULT 0.00",
                "ALTER TABLE market_event_sales ADD COLUMN promotion_code VARCHAR(50)",
                "ALTER TABLE market_event_sales ADD COLUMN promotion_discount_amount NUMERIC(12, 2) NOT NULL DEFAULT 0.00",
                "ALTER TABLE market_event_sales ADD COLUMN promotion_snapshot TEXT",
                "ALTER TABLE market_event_sales ADD COLUMN discount_amount NUMERIC(12, 2) NOT NULL DEFAULT 0.00",
                "ALTER TABLE market_event_sales ADD COLUMN customer_name VARCHAR(255)",
                (
                    "UPDATE market_event_sales SET subtotal_amount = COALESCE("
                    "(SELECT SUM(item.quantity * item.price_snapshot) "
                    "FROM market_event_sale_items AS item "
                    "WHERE item.sale_id = market_event_sales.id), "
                    "total_amount, 0.00) "
                    "WHERE COALESCE(subtotal_amount, 0.00) = 0.00"
                ),
                (
                    "UPDATE market_event_sales SET discount_amount = CASE "
                    "WHEN subtotal_amount > total_amount "
                    "THEN subtotal_amount - total_amount ELSE 0.00 END, "
                    "manual_discount_amount = COALESCE(manual_discount_amount, 0.00), "
                    "promotion_discount_amount = COALESCE(promotion_discount_amount, 0.00), "
                    "promotion_snapshot = COALESCE("
                    "promotion_snapshot, "
                    "'{\"code\":\"LEGACY\",\"rule\":\"historical_total_only\"}'"
                    ")"
                ),
                (
                    "INSERT INTO market_event_allocations "
                    "(event_id, sku, quantity, wasted_quantity, waste_reason) "
                    "SELECT DISTINCT sale.event_id, item.sku, 0, 0, NULL "
                    "FROM market_event_sales AS sale "
                    "JOIN market_event_sale_items AS item ON item.sale_id = sale.id "
                    "WHERE NOT EXISTS ("
                    "SELECT 1 FROM market_event_allocations AS allocation "
                    "WHERE allocation.event_id = sale.event_id "
                    "AND allocation.sku = item.sku)"
                ),
                "ALTER TABLE market_events ADD COLUMN total_expenses FLOAT DEFAULT 0.0",
                "ALTER TABLE market_events ADD COLUMN expense_notes TEXT DEFAULT ''",
                "ALTER TABLE market_event_allocations ADD COLUMN wasted_quantity INTEGER DEFAULT 0",
                "ALTER TABLE market_event_allocations ADD COLUMN waste_reason VARCHAR(255)",
                "ALTER TABLE market_events ADD COLUMN cash_expenses NUMERIC(12, 2) DEFAULT 0.00",
                "ALTER TABLE market_events ADD COLUMN cash_refunds NUMERIC(12, 2) DEFAULT 0.00",
                "ALTER TABLE market_events ADD COLUMN gcash_sales NUMERIC(12, 2)",
                "ALTER TABLE market_events ADD COLUMN bpi_sales NUMERIC(12, 2)",
                "UPDATE market_events SET cash_expenses = total_expenses WHERE COALESCE(cash_expenses, 0) = 0 AND COALESCE(total_expenses, 0) > 0",
                "ALTER TABLE consignment_partners ADD COLUMN is_active BOOLEAN DEFAULT TRUE",
                "ALTER TABLE consignment_items ADD COLUMN food_cost_snapshot FLOAT",
                "ALTER TABLE consignment_items ADD COLUMN labor_cost_snapshot FLOAT",
                "ALTER TABLE consignment_items ADD COLUMN utility_cost_snapshot FLOAT",
                "ALTER TABLE consignment_items ADD COLUMN total_cost_snapshot FLOAT",
                "ALTER TABLE consignment_items ADD COLUMN cost_status_snapshot VARCHAR(30)",
                "ALTER TABLE consignment_items ADD COLUMN cost_snapshot_recorded_at DATETIME",
                "ALTER TABLE users ADD COLUMN hourly_rate FLOAT NOT NULL DEFAULT 0.0",
                "ALTER TABLE timesheet_entries ADD COLUMN production_plan_id INTEGER REFERENCES production_plans(id) ON DELETE SET NULL",
                "ALTER TABLE timesheet_entries ADD COLUMN approved_hourly_rate FLOAT",
                "CREATE INDEX IF NOT EXISTS ix_timesheet_entries_production_plan_id ON timesheet_entries(production_plan_id)",
                "CREATE INDEX IF NOT EXISTS ix_timesheet_entries_labor_summary ON timesheet_entries(review_status, work_date) WHERE review_status = 'Approved'",
                "CREATE UNIQUE INDEX IF NOT EXISTS ix_timesheet_entries_client_reference ON timesheet_entries(client_reference) WHERE client_reference IS NOT NULL",
                "CREATE UNIQUE INDEX IF NOT EXISTS ix_timesheet_entries_machine_identity ON timesheet_entries(machine_employee_id, work_date) WHERE source = 'machine' AND machine_employee_id IS NOT NULL",
            ]
            for stmt in startup_statements:
                try:
                    conn.execute(text(stmt))
                    conn.commit()
                except Exception:
                    conn.rollback()

            # Ensure preorder_forms columns have server-level defaults
            for alter_stmt in (
                "ALTER TABLE preorder_forms ALTER COLUMN created_at SET DEFAULT NOW()",
                "ALTER TABLE preorder_forms ALTER COLUMN updated_at SET DEFAULT NOW()",
                "ALTER TABLE preorder_forms ALTER COLUMN is_enabled SET DEFAULT FALSE",
                "ALTER TABLE preorder_forms ALTER COLUMN fulfillment_methods_json SET DEFAULT '[]'",
                "ALTER TABLE preorder_forms ALTER COLUMN payment_preferences_json SET DEFAULT '[]'",
                "ALTER TABLE preorder_forms ALTER COLUMN extension_json SET DEFAULT '{}'",
            ):
                try:
                    conn.execute(text(alter_stmt))
                    conn.commit()
                except Exception:
                    conn.rollback()

            # Seed default preorder form if the table is empty
            try:
                existing = conn.execute(text(
                    "SELECT id FROM preorder_forms WHERE token_hash = '37a8eec1ce19687d132fe29051dca629d164e2c4958ba141d5f4133a33f0688f'"
                )).first()
                if not existing:
                    conn.execute(text(
                        "INSERT INTO preorder_forms "
                        "(name, token_hash, token_hint, is_enabled, "
                        " fulfillment_methods_json, payment_preferences_json, extension_json, "
                        " created_at, updated_at) "
                        "VALUES ("
                        "'Default Customer Pre-Order Form', "
                        "'37a8eec1ce19687d132fe29051dca629d164e2c4958ba141d5f4133a33f0688f', "
                        "'default', TRUE, "
                        "'[\"Pickup\",\"Delivery\"]', "
                        "'[\"Cash\",\"GCash\",\"BPI / Bank Transfer\"]', "
                        "'{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                    ))
                    conn.commit()
                    logger.info("Startup migration: Seeded default preorder form.")
            except Exception as pf_err:
                conn.rollback()
                logger.warning(
                    "Startup migration could not seed the default preorder form (%s).",
                    type(pf_err).__name__,
                )
    except Exception as e:
        logger.warning("Startup migration warning (%s).", type(e).__name__)

APP_VERSION = "2.9.2"

@asynccontextmanager
async def lifespan(_app: FastAPI):
    seed_default_users()
    sync_warehouse_stocks_on_startup()
    yield


app = FastAPI(
    title="Food Operations API",
    version=APP_VERSION,
    description="Food manufacturing operations and inventory API",
    lifespan=lifespan,
)

# Preserve useful client errors, but never disclose SQL, connection strings or
# internal exception messages in public server-error responses.
from starlette.exceptions import HTTPException as StarletteHTTPException
from fastapi.exception_handlers import http_exception_handler
from fastapi.responses import JSONResponse

@app.exception_handler(StarletteHTTPException)
async def public_http_error(request: Request, exc: StarletteHTTPException):
    if exc.status_code >= 500:
        logger.error("Request failed with server status %s at %s", exc.status_code, request.url.path)
        return JSONResponse(
            status_code=exc.status_code,
            content={"detail": "Service temporarily unavailable. Please try again later."},
            headers=exc.headers,
        )
    return await http_exception_handler(request, exc)

SYSTEM_UPDATE_TIMESTAMP = "release-2.9.2-2026-12-25"

# Keep refresh cookies HTTPS-only by default. Local development can opt out
# explicitly without weakening the production configuration.
COOKIE_SECURE = os.getenv("COOKIE_SECURE", "true").lower() != "false"


def seed_default_users():
    if PUBLIC_DEMO_MODE:
        return
    # Test clients override the request database before entering the app
    # lifespan. Startup writes must respect that isolation boundary instead of
    # mutating the developer's ignored SQLite database behind the test suite.
    if get_db in app.dependency_overrides:
        logger.info("Skipping live startup migrations for an overridden test database.")
        return

    run_startup_migrations()
    if engine.dialect.name == "postgresql":
        logger.info(
            "Skipping legacy PostgreSQL startup seeding; production data and "
            "schema changes are migration-managed."
        )
        return
    db = SessionLocal()
    try:
        # Run live database migrations on FastAPI startup
        try:
            db.execute(text("ALTER TABLE consignment_partners ADD COLUMN is_active BOOLEAN DEFAULT TRUE"))
            db.commit()
            logger.info("FastAPI startup migration: Added 'is_active' column to 'consignment_partners' table.")
        except Exception:
            db.rollback()

        # Run live database migrations for market events on FastAPI startup
        try:
            db.execute(text("ALTER TABLE market_events ADD COLUMN total_expenses FLOAT DEFAULT 0.0"))
            db.commit()
        except Exception:
            db.rollback()
        try:
            db.execute(text("ALTER TABLE market_events ADD COLUMN expense_notes TEXT DEFAULT ''"))
            db.commit()
        except Exception:
            db.rollback()
        try:
            db.execute(text("ALTER TABLE market_event_allocations ADD COLUMN wasted_quantity INTEGER DEFAULT 0"))
            db.commit()
        except Exception:
            db.rollback()
        try:
            db.execute(text("ALTER TABLE market_event_allocations ADD COLUMN waste_reason VARCHAR(255)"))
            db.commit()
        except Exception:
            db.rollback()
        for statement in (
            "ALTER TABLE market_events ADD COLUMN cash_expenses NUMERIC(12, 2) DEFAULT 0.00",
            "ALTER TABLE market_events ADD COLUMN cash_refunds NUMERIC(12, 2) DEFAULT 0.00",
            "ALTER TABLE market_events ADD COLUMN gcash_sales NUMERIC(12, 2)",
            "ALTER TABLE market_events ADD COLUMN bpi_sales NUMERIC(12, 2)",
        ):
            try:
                db.execute(text(statement))
                db.commit()
            except Exception:
                db.rollback()
        try:
            db.execute(text(
                "UPDATE market_events SET cash_expenses = total_expenses "
                "WHERE COALESCE(cash_expenses, 0) = 0 AND COALESCE(total_expenses, 0) > 0"
            ))
            db.commit()
        except Exception:
            db.rollback()

        # Run live database migrations for market event cash tracking on FastAPI startup
        try:
            db.execute(text("ALTER TABLE market_events ADD COLUMN initial_cash_balance FLOAT DEFAULT 0.0"))
            db.commit()
        except Exception:
            db.rollback()
        try:
            db.execute(text("ALTER TABLE market_events ADD COLUMN actual_closing_cash FLOAT"))
            db.commit()
        except Exception:
            db.rollback()
        try:
            db.execute(text("ALTER TABLE market_events ADD COLUMN cash_adjustments FLOAT DEFAULT 0.0"))
            db.commit()
        except Exception:
            db.rollback()
        try:
            db.execute(text("ALTER TABLE market_events ADD COLUMN cash_adjustments_notes TEXT DEFAULT ''"))
            db.commit()
        except Exception:
            db.rollback()

        # Run live database migrations for market event sales preorder columns on FastAPI startup
        try:
            db.execute(text("ALTER TABLE market_event_sales ADD COLUMN is_preorder BOOLEAN DEFAULT FALSE"))
            db.commit()
        except Exception:
            db.rollback()
        try:
            db.execute(text("ALTER TABLE market_event_sales ADD COLUMN preorder_customer_name VARCHAR(255)"))
            db.commit()
        except Exception:
            db.rollback()
        try:
            db.execute(text("ALTER TABLE market_event_sales ADD COLUMN preorder_payment_status VARCHAR(100)"))
            db.commit()
        except Exception:
            db.rollback()
        try:
            db.execute(text("ALTER TABLE market_event_sales ADD COLUMN preorder_fulfillment_status VARCHAR(100)"))
            db.commit()
        except Exception:
            db.rollback()
        for statement in (
            "ALTER TABLE market_event_sales ADD COLUMN client_reference VARCHAR(64)",
            "ALTER TABLE market_event_sales ADD COLUMN cash_received NUMERIC(12, 2)",
            "ALTER TABLE market_event_sales ADD COLUMN change_given NUMERIC(12, 2) DEFAULT 0.00",
            "ALTER TABLE market_event_sales ADD COLUMN tip_amount NUMERIC(12, 2) DEFAULT 0.00",
            "ALTER TABLE market_event_sales ADD COLUMN payment_reference VARCHAR(100)",
        ):
            try:
                db.execute(text(statement))
                db.commit()
            except Exception:
                db.rollback()

        if db.query(models.User).count() == 0:
            if "INITIAL_OWNER_PASSCODE" not in os.environ:
                logger.error("CRITICAL CONFIGURATION ERROR: The 'INITIAL_OWNER_PASSCODE' environment variable is missing. Seeding administrative credentials skipped.")
            else:
                owner_pass = os.environ["INITIAL_OWNER_PASSCODE"]
                hashed = auth.get_password_hash(owner_pass)
                # Create default owner
                owner = models.User(username="owner", hashed_password=hashed, role="owner", is_active=True)
                # Create default staff
                staff = models.User(username="staff", hashed_password=hashed, role="staff", is_active=True)
                db.add(owner)
                db.add(staff)
                db.commit()
                logger.info("Successfully seeded default owner and staff user accounts.")

        if db.query(models.DiscountTier).count() == 0:
            tiers = [
                models.DiscountTier(min_subtotal=0.0, discount_percentage=10.0),
                models.DiscountTier(min_subtotal=1300.0, discount_percentage=12.0),
                models.DiscountTier(min_subtotal=2000.0, discount_percentage=15.0),
                models.DiscountTier(min_subtotal=3500.0, discount_percentage=18.0),
                models.DiscountTier(min_subtotal=7000.0, discount_percentage=22.0),
            ]
            db.add_all(tiers)
            db.commit()
            logger.info("Successfully seeded default reseller discount tiers.")

    except Exception as e:
        logger.error("Error seeding startup data (%s).", type(e).__name__)
    finally:
        db.close()


def sync_warehouse_stocks_on_startup():
    """
    Ensures the warehouse_stocks table is fully in sync with product_skus and
    raw_ingredients on every cold start. This handles migrations where records
    were inserted directly without going through the sync function.
    """
    if PUBLIC_DEMO_MODE:
        return
    if get_db in app.dependency_overrides or engine.dialect.name == "postgresql":
        logger.info("Skipping warehouse stock sync on startup for overridden/PostgreSQL database.")
        return
    db = SessionLocal()
    try:
        from .database import sync_warehouse_stock_for_main_facility
        sync_warehouse_stock_for_main_facility(db)
        db.commit()
        logger.info("Warehouse stock sync: Main Facility mirror reconciled.")
    except Exception as e:
        db.rollback()
        logger.error(
            "Error during warehouse stock sync on startup (%s).",
            type(e).__name__,
        )
    finally:
        db.close()

_DEFAULT_CORS_ORIGIN_REGEX = r"^https://food-operations-erp-demo(?:-[a-z0-9-]+)?\.vercel\.app$"


def _resolve_cors_settings(env_mode: str) -> tuple[list[str], str]:
    raw_origins = (os.getenv("ALLOWED_ORIGINS") or "").strip()
    if raw_origins:
        origins = [
            origin.strip().rstrip("/")
            for origin in raw_origins.split(",")
            if origin.strip() and origin.strip() != "*"
        ]
    elif env_mode == "production":
        origins = ["https://food-operations-erp-demo.vercel.app"]
    else:
        origins = [
            "http://localhost:3000",
            "http://127.0.0.1:3000",
        ]

    origin_regex = (os.getenv("ALLOWED_ORIGIN_REGEX") or "").strip() or _DEFAULT_CORS_ORIGIN_REGEX
    return origins, origin_regex


# CORS middleware to allow Next.js frontend and Vercel Preview calls
env_mode = os.getenv("ENVIRONMENT", os.getenv("VERCEL_ENV", os.getenv("ENV", "development")))
origins, origin_regex = _resolve_cors_settings(env_mode)

app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_origin_regex=origin_regex,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

from fastapi import Request

@app.middleware("http")
async def remove_api_prefix(request: Request, call_next):
    # Ensure tables exist on the very first request (Vercel serverless may skip
    # ASGI startup events). The _migrations_executed flag keeps this O(1) no-op
    # after the first invocation.
    run_startup_migrations()
    path = request.scope.get("path", "")
    if path.startswith("/api"):
        request.scope["path"] = path[4:]
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    return response

# Register routers (protected by authentication)
app.include_router(costing.router, dependencies=[Depends(auth.require_owner)])
app.include_router(production.router, dependencies=[Depends(auth.get_current_user)])
app.include_router(consignment.router, dependencies=[Depends(auth.get_current_user)])
app.include_router(reseller.router, dependencies=[Depends(auth.get_current_user)])
app.include_router(tasks.router, dependencies=[Depends(auth.get_current_user)])
app.include_router(timesheets.router, dependencies=[Depends(auth.get_current_user)])
app.include_router(gift_sets.router, dependencies=[Depends(auth.require_owner)])
app.include_router(market_events.router, dependencies=[Depends(auth.get_current_user)])
app.include_router(sheet_sync.router)
app.include_router(preorders.router)
app.include_router(books.router, dependencies=[Depends(auth.get_current_user)])

@app.post("/login", response_model=schemas.LoginResponse)
def login(payload: schemas.LoginRequest, request: Request, response: Response, db: Session = Depends(get_db)):
    username_key = payload.username.strip().casefold()
    forwarded_for = request.headers.get("x-forwarded-for", "").split(",", 1)[0].strip()
    client_key = forwarded_for or (request.client.host if request.client else "unknown")
    retry_after = max(username_limiter.retry_after(username_key), client_limiter.retry_after(client_key))
    try:
        retry_after = max(
            retry_after,
            db_username_limiter.retry_after(db, username_key),
            db_client_limiter.retry_after(db, client_key),
        )
    except SQLAlchemyError:
        db.rollback()
        logger.warning("Shared login limiter unavailable; retaining the process-local safety limit.")
    if retry_after:
        raise HTTPException(
            status_code=429,
            detail="Too many login attempts. Please try again later.",
            headers={"Retry-After": str(retry_after)},
        )
    user = db.query(models.User).filter(models.User.username == payload.username).first()
    if not user or not auth.verify_password(payload.password, user.hashed_password):
        username_limiter.record_failure(username_key)
        client_limiter.record_failure(client_key)
        try:
            db_username_limiter.record_failure(db, username_key)
            db_client_limiter.record_failure(db, client_key)
        except SQLAlchemyError:
            db.rollback()
            logger.warning("Could not persist a failed login attempt; process-local limit remains active.")
        import time
        time.sleep(1.5) # Timing attack mitigation & brute-force delay throttling
        raise HTTPException(status_code=401, detail="Incorrect username or passcode")
    if not user.is_active:
        raise HTTPException(status_code=401, detail="User account is inactive")

    username_limiter.clear(username_key)
    try:
        db_username_limiter.clear(db, username_key)
    except SQLAlchemyError:
        db.rollback()
        logger.warning("Could not clear the shared username login limit after successful authentication.")
    token = auth.create_access_token(data={"sub": user.username, "id": user.id, "role": user.role})

    # Create refresh token
    ref_token_val = secrets.token_hex(32)
    expires_at = utc_now_naive() + timedelta(days=14)

    db_ref_token = models.RefreshToken(
        token=ref_token_val,
        username=user.username,
        expires_at=expires_at,
        is_revoked=False
    )
    db.add(db_ref_token)
    try:
        db.commit()
    except Exception as e:
        db.rollback()
        logger.error("Login refresh token persistence failed (%s).", type(e).__name__)
        raise HTTPException(status_code=500, detail="Unable to complete login. Please try again.") from e

    # Set HttpOnly, SameSite=Lax cookie so mobile shortcut/external links preserve session
    response.set_cookie(
        key="hh_refresh_token",
        value=ref_token_val,
        httponly=True,
        secure=COOKIE_SECURE,
        samesite="lax",
        max_age=14 * 24 * 60 * 60,
        path="/"
    )

    return {
        "token": token,
        "username": user.username,
        "role": user.role
    }

@app.post("/auth/refresh", response_model=schemas.LoginResponse)
def refresh_session(request: Request, response: Response, db: Session = Depends(get_db)):
    ref_token_val = request.cookies.get("hh_refresh_token")
    if not ref_token_val:
        raise HTTPException(status_code=401, detail="Refresh token missing from cookies")

    db_token = db.query(models.RefreshToken).filter(
        models.RefreshToken.token == ref_token_val,
        models.RefreshToken.is_revoked == False
    ).first()

    # Parse now timezone-aware
    now = datetime.now(timezone.utc)
    expires_at = db_token.expires_at if db_token else None
    if expires_at and expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)

    if not db_token or expires_at < now:
        raise HTTPException(status_code=401, detail="Session expired or invalid refresh token")

    user = db.query(models.User).filter(models.User.username == db_token.username).first()
    if not user or not user.is_active:
        raise HTTPException(status_code=401, detail="User account is inactive or not found")

    # Slide the 14-day refresh window forward for active mobile users
    db_token.expires_at = utc_now_naive() + timedelta(days=14)
    try:
        db.commit()
    except Exception as e:
        db.rollback()
        logger.error("Refresh session update failed (%s).", type(e).__name__)
        raise HTTPException(status_code=500, detail="Unable to refresh session. Please try again.") from e

    response.set_cookie(
        key="hh_refresh_token",
        value=ref_token_val,
        httponly=True,
        secure=COOKIE_SECURE,
        samesite="lax",
        max_age=14 * 24 * 60 * 60,
        path="/"
    )

    # Generate new access token
    new_token = auth.create_access_token(data={"sub": user.username, "id": user.id, "role": user.role})

    return {
        "token": new_token,
        "username": user.username,
        "role": user.role
    }

@app.post("/auth/logout")
def logout_session(request: Request, response: Response, db: Session = Depends(get_db)):
    ref_token_val = request.cookies.get("hh_refresh_token")
    if ref_token_val:
        try:
            db_token = db.query(models.RefreshToken).filter(models.RefreshToken.token == ref_token_val).first()
            if db_token:
                db_token.is_revoked = True
                db.commit()
        except Exception as e:
            db.rollback()
            logger.warning("Logout token revocation failed (%s).", type(e).__name__)

    # Clear the cookie
    response.delete_cookie(
        key="hh_refresh_token",
        path="/",
        samesite="lax",
        httponly=True,
        secure=COOKIE_SECURE
    )
    return {"message": "Logged out successfully"}

@app.get("/auth/me")
def get_authenticated_user(
    current_user: models.User = Depends(auth.get_current_user),
):
    """Returns the user info from the authenticated server session."""
    return {
        "id": current_user.id,
        "username": current_user.username,
        "display_name": current_user.display_name or current_user.username.capitalize(),
        "role": current_user.role,
    }

@app.put("/users/me", response_model=schemas.UserOut)
def update_current_user_profile(
    payload: schemas.UserProfileUpdate,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    """Allow logged in user to update their display name (cannot change role or permissions)."""
    if payload.display_name is not None:
        current_user.display_name = payload.display_name.strip()
    try:
        db.commit()
        db.refresh(current_user)
    except Exception as e:
        db.rollback()
        logger.error("User profile update failed (%s).", type(e).__name__)
        raise HTTPException(status_code=500, detail="Unable to update profile.") from e
    return current_user

@app.post("/users", response_model=schemas.UserOut, dependencies=[Depends(auth.require_owner)])
def create_user(payload: schemas.UserCreate, db: Session = Depends(get_db)):
    existing = db.query(models.User).filter(models.User.username == payload.username).first()
    if existing:
        raise HTTPException(status_code=400, detail="Username already exists")

    hashed = auth.get_password_hash(payload.password)
    user = models.User(
        username=payload.username,
        hashed_password=hashed,
        role=payload.role,
        is_active=True,
        hourly_rate=payload.hourly_rate,
    )
    db.add(user)
    try:
        db.commit()
        db.refresh(user)
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=400, detail="Username already exists")
    except Exception as e:
        db.rollback()
        logger.error("User creation failed (%s).", type(e).__name__)
        raise HTTPException(status_code=500, detail="Unable to create user account.") from e
    return user


@app.get("/users", response_model=List[schemas.UserOut], dependencies=[Depends(auth.require_owner)])
def list_users(db: Session = Depends(get_db)):
    return db.query(models.User).order_by(models.User.username.asc()).all()


@app.patch("/users/{user_id}", response_model=schemas.UserOut, dependencies=[Depends(auth.require_owner)])
def update_user(user_id: int, payload: schemas.UserUpdate, db: Session = Depends(get_db)):
    user = db.query(models.User).filter(models.User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User account not found")
    user.hourly_rate = payload.hourly_rate
    try:
        if payload.hourly_rate > 0:
            db.query(models.TimesheetEntry).filter(
                models.TimesheetEntry.employee_user_id == user.id,
                models.TimesheetEntry.review_status == "Approved",
                or_(
                    models.TimesheetEntry.approved_hourly_rate.is_(None),
                    models.TimesheetEntry.approved_hourly_rate <= 0,
                ),
            ).update({models.TimesheetEntry.approved_hourly_rate: payload.hourly_rate}, synchronize_session=False)
        db.commit()
        db.refresh(user)
    except Exception as e:
        db.rollback()
        logger.error("User update failed (%s).", type(e).__name__)
        raise HTTPException(status_code=500, detail="Unable to update user account.") from e
    return user

RESET_TEST_DATA_CONFIRMATION_PHRASE = "RESET ALL TEST DATA"
_RESET_ALLOWED_ENVIRONMENTS = frozenset({"development", "test"})


def _is_reset_test_data_allowed() -> bool:
    """Allow destructive test-data reset only in explicit development or test environments."""
    vercel_env = (os.getenv("VERCEL_ENV") or "").strip().lower()
    if vercel_env and vercel_env not in _RESET_ALLOWED_ENVIRONMENTS:
        return False
    if os.getenv("VERCEL") and vercel_env not in _RESET_ALLOWED_ENVIRONMENTS:
        return False
    raw_env = (
        os.getenv("ENVIRONMENT")
        or vercel_env
        or os.getenv("ENV")
        or ""
    ).strip().lower()
    return raw_env in _RESET_ALLOWED_ENVIRONMENTS


@app.post("/admin/reset-test-data", dependencies=[Depends(auth.require_owner)])
def reset_test_data(
    payload: Optional[schemas.ResetTestDataRequest] = Body(default=None),
    db: Session = Depends(get_db),
):
    """
    Clears all dynamic testing records and transaction logs (orders, deliveries, market sales, audit ledger, FIFO batches)
    while keeping the master catalog (products, raw ingredients, recipes, suppliers, discount tiers, users) intact.
    Accessible to OWNER role only in development/test environments with an explicit confirmation phrase.
    """
    if not _is_reset_test_data_allowed():
        raise HTTPException(
            status_code=403,
            detail="Resetting test data is disabled outside development and test environments.",
        )

    provided_phrase = (payload.confirmation_phrase if payload else "").strip()
    if provided_phrase != RESET_TEST_DATA_CONFIRMATION_PHRASE:
        raise HTTPException(
            status_code=400,
            detail=(
                "Typed confirmation phrase is required to reset test data. "
                f"Provide confirmation_phrase='{RESET_TEST_DATA_CONFIRMATION_PHRASE}'."
            ),
        )

    try:
        # 1. Clear reseller orders
        db.query(models.ResellerOrderItem).delete()
        db.query(models.ResellerOrder).delete()

        # 2. Clear consignment dispatches
        db.query(models.ConsignmentItem).delete()
        db.query(models.ConsignmentDelivery).delete()

        # 3. Clear market events sales & allocations
        db.query(models.MarketEventSaleItem).delete()
        db.query(models.MarketEventSale).delete()
        db.query(models.MarketEventAllocation).delete()
        db.query(models.MarketEvent).delete()

        # 4. Clear inventory transaction logs and batches
        db.query(models.InventoryTransaction).delete()
        db.query(models.IngredientBatch).delete()
        db.query(models.IngredientPriceHistory).delete()

        # 5. Clear production batches & plans
        db.query(models.ProductionBatch).delete()
        db.query(models.ProductionTarget).delete()
        db.query(models.ProductionPlan).delete()

        # 5b. Clear dynamic attendance records and attached manual proof images.
        db.query(models.TimesheetEntry).delete()

        # 6. Reset stocks to 0 (or original catalog defaults)
        for prod in db.query(models.ProductSKU).all():
            prod.warehouse_stock = 0
        for ing in db.query(models.RawIngredient).all():
            ing.available_stock = 0.0

        # 7. Reset warehousestocks junction mapping
        db.query(models.WarehouseStock).delete()

        # 8. Reset checklist tasks
        for task in db.query(models.CleaningTask).all():
            task.last_done_date = None
            task.remarks = ""
        for asset in db.query(models.MaintenanceAsset).all():
            asset.condition = "OK"
            asset.remarks = ""
            asset.replacement_date = None

        db.commit()
        clear_costing_cache()
        return {"detail": "System transactions and test logs cleared successfully. Master catalog kept."}
    except Exception as e:
        db.rollback()
        logger.error("Clearing test data failed (%s).", type(e).__name__)
        raise HTTPException(
            status_code=500,
            detail="Unable to clear system data. Please try again later.",
        ) from e

@app.get("/")
def read_root():
    return {"message": "Welcome to the Food Operations API. View docs at /docs"}


# ----------------------------------------------------
# PRODUCT SKUs CRUD
# ----------------------------------------------------
def serialize_product_sku(product: models.ProductSKU, include_finance: bool, reserved_stock: int = 0) -> dict:
    data = schemas.ProductSKUOut.model_validate(product).model_dump()
    if not include_finance:
        for field in ("cost_override", "cost_per_unit", "labor_cost", "utility_cost"):
            data.pop(field, None)

    from sqlalchemy.orm import object_session
    db = object_session(product)
    stock_qty = product.warehouse_stock or 0
    if db:
        stock_record = db.query(models.WarehouseStock).filter(
            models.WarehouseStock.warehouse_id == 1,
            models.WarehouseStock.sku == product.sku
        ).first()
        if stock_record:
            stock_qty = int(stock_record.quantity)

    data["warehouse_stock"] = stock_qty
    data["reserved_stock"] = reserved_stock
    data["available_stock"] = max(0, stock_qty - reserved_stock)
    return data


@app.get("/products")
def get_all_product_skus(
    category: str = None,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    from .routers.market_events import get_reserved_quantities
    query = db.query(models.ProductSKU).filter(
        models.ProductSKU.sku != "SKU",
        models.ProductSKU.product_name != "Product Name",
        models.ProductSKU.retail_price > 0.0,
        models.ProductSKU.retail_price != None
    )
    if category:
        query = query.filter(models.ProductSKU.category == category)
    products = query.order_by(models.ProductSKU.product_name.asc()).all()
    reserved_map = get_reserved_quantities(db)
    return [
        serialize_product_sku(product, include_finance=current_user.role == "owner", reserved_stock=reserved_map.get(product.sku, 0))
        for product in products
    ]

@app.put("/products/{sku}")
def update_product_sku(sku: str, payload: schemas.ProductSKUUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    product = (
        db.query(models.ProductSKU)
        .filter(models.ProductSKU.sku == sku)
        .with_for_update()
        .first()
    )
    if not product:
        raise HTTPException(status_code=404, detail="Product SKU not found")

    changes = payload.model_dump(exclude_unset=True)
    expected_stock = changes.pop("expected_stock", None)
    if current_user.role != "owner":
        forbidden_fields = set(changes) - {"warehouse_stock"}
        if forbidden_fields:
            raise HTTPException(
                status_code=403,
                detail="Staff may only update finished-goods warehouse stock.",
            )

    if expected_stock is not None:
        stock_record = db.query(models.WarehouseStock).filter(
            models.WarehouseStock.warehouse_id == 1,
            models.WarehouseStock.sku == product.sku,
        ).first()
        current_stock = int(stock_record.quantity) if stock_record else int(product.warehouse_stock or 0)
        if not math.isclose(float(expected_stock), float(current_stock), abs_tol=1e-6):
            return JSONResponse(
                status_code=409,
                content={
                    "detail": "Stock changed since you loaded this page. Refresh and try again.",
                    "current_stock": current_stock,
                },
            )

    old_stock = float(product.warehouse_stock or 0)

    try:
        changes = apply_product_updates(product, changes)
    except MasterDataValidationError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error

    new_stock = float(product.warehouse_stock or 0)
    stock_supplied = "warehouse_stock" in changes
    stock_changed = stock_supplied and new_stock != old_stock

    try:
        if stock_changed:
            db.add(models.InventoryTransaction(
                sku=product.sku,
                transaction_type="manual_adjustment",
                qty=new_stock - old_stock,
                user_id=current_user.id,
                notes="Manual finished goods stock adjustment from web inventory screen.",
            ))
        if stock_supplied:
            sync_warehouse_stock_for_main_facility(db, sku=product.sku)
        db.commit()
    except Exception as e:
        db.rollback()
        logger.error(
            "Product update rolled back because stock synchronization failed (%s).",
            type(e).__name__,
        )
        raise HTTPException(
            status_code=500,
            detail="Product update failed; no inventory changes were saved.",
        ) from e

    clear_costing_cache()
    db.refresh(product)
    from .routers.market_events import get_reserved_quantities
    reserved_map = get_reserved_quantities(db)
    return serialize_product_sku(product, include_finance=current_user.role == "owner", reserved_stock=reserved_map.get(product.sku, 0))


# ----------------------------------------------------
# RAW INGREDIENTS CRUD
# ----------------------------------------------------
def serialize_raw_ingredient(ingredient: models.RawIngredient, include_finance: bool) -> dict:
    data = schemas.RawIngredientOut.model_validate(ingredient).model_dump()
    if not include_finance:
        data.pop("price", None)
        data.pop("cost_per_gram_unit", None)

    from sqlalchemy.orm import object_session
    db = object_session(ingredient)
    stock_qty = ingredient.available_stock or 0.0
    if db:
        stock_record = db.query(models.WarehouseStock).filter(
            models.WarehouseStock.warehouse_id == 1,
            models.WarehouseStock.raw_ingredient_id == ingredient.id
        ).first()
        if stock_record:
            stock_qty = stock_record.quantity

    data["available_stock"] = stock_qty
    return data


@app.get("/raw-ingredients")
def get_all_raw_ingredients(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    # 1. Fetch raw ingredients
    ingredients = db.query(models.RawIngredient).order_by(models.RawIngredient.name.asc()).all()

    # 2. Pre-fetch all recipes and product names to map where-used relationships
    recipes = db.query(models.Recipe).options(joinedload(models.Recipe.ingredients)).all()
    products = db.query(models.ProductSKU).all()
    products_map = {p.sku: p.product_name for p in products}

    # Group products by raw_ingredient_id
    where_used = {}
    for r in recipes:
        prod_name = products_map.get(r.sku, r.sku)
        for item in r.ingredients:
            if item.ingredient_type == "raw" and item.raw_ingredient_id:
                if item.raw_ingredient_id not in where_used:
                    where_used[item.raw_ingredient_id] = set()
                where_used[item.raw_ingredient_id].add(prod_name)

    # 3. Inject where-used product list into each ingredient object
    for ing in ingredients:
        ing.used_in_products = list(where_used.get(ing.id, []))

    return [
        serialize_raw_ingredient(ingredient, include_finance=current_user.role == "owner")
        for ingredient in ingredients
    ]

@app.get("/raw-ingredients/batches", response_model=List[schemas.IngredientBatchOut], dependencies=[Depends(auth.get_current_user)])
def get_all_ingredient_batches(db: Session = Depends(get_db)):
    batches = db.query(models.IngredientBatch).all()
    null_batches = [b for b in batches if not b.expiry_date]
    valued_batches = [b for b in batches if b.expiry_date]
    sorted_batches = sorted(valued_batches, key=lambda x: x.expiry_date) + null_batches

    output = []
    for b in sorted_batches:
        out = schemas.IngredientBatchOut.model_validate(b)
        out.ingredient_name = b.raw_ingredient.name if b.raw_ingredient else None
        output.append(out)
    return output

@app.post("/raw-ingredients/batches/intake", response_model=schemas.IngredientBatchOut)
def intake_ingredient_batch(payload: schemas.IngredientBatchCreate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    ing = db.query(models.RawIngredient).filter(models.RawIngredient.id == payload.raw_ingredient_id).first()
    if not ing:
        raise HTTPException(status_code=404, detail="Raw ingredient not found")

    if payload.quantity <= 0:
        raise HTTPException(status_code=422, detail="Batch intake quantity must be greater than zero.")

    try:
        old_stock = float(ing.available_stock or 0.0)
        ing.available_stock = old_stock + float(payload.quantity)

        new_batch = models.IngredientBatch(
            raw_ingredient_id=payload.raw_ingredient_id,
            batch_code=payload.batch_code,
            quantity=payload.quantity,
            expiry_date=payload.expiry_date,
        )
        db.add(new_batch)

        db.add(models.InventoryTransaction(
            raw_ingredient_id=payload.raw_ingredient_id,
            transaction_type="receive",
            qty=float(payload.quantity),
            user_id=current_user.id,
            batch_reference=payload.batch_code,
            notes=f"Received intake batch {payload.batch_code} (Expiry: {payload.expiry_date or 'None'}) added to warehouse stock.",
        ))

        sync_warehouse_stock_for_main_facility(
            db,
            raw_ingredient_id=payload.raw_ingredient_id,
        )
        db.commit()
    except Exception as e:
        db.rollback()
        logger.error(
            "Raw-material intake rolled back because stock synchronization failed (%s).",
            type(e).__name__,
        )
        raise HTTPException(
            status_code=500,
            detail="Batch intake failed; no inventory changes were saved.",
        ) from e

    db.refresh(new_batch)

    out = schemas.IngredientBatchOut.model_validate(new_batch)
    out.ingredient_name = ing.name
    return out

@app.put("/raw-ingredients/{ingredient_id}")
def update_raw_ingredient(ingredient_id: int, payload: schemas.RawIngredientUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    ing = (
        db.query(models.RawIngredient)
        .filter(models.RawIngredient.id == ingredient_id)
        .with_for_update()
        .first()
    )
    if not ing:
        raise HTTPException(status_code=404, detail="Raw ingredient not found")

    changes = payload.model_dump(exclude_unset=True)
    expected_stock = changes.pop("expected_stock", None)
    if current_user.role != "owner":
        forbidden_fields = set(changes) - {"available_stock"}
        if forbidden_fields:
            raise HTTPException(
                status_code=403,
                detail="Staff may only update raw-material available stock.",
            )

    if expected_stock is not None:
        stock_record = db.query(models.WarehouseStock).filter(
            models.WarehouseStock.warehouse_id == 1,
            models.WarehouseStock.raw_ingredient_id == ing.id,
        ).first()
        current_stock = float(stock_record.quantity) if stock_record else float(ing.available_stock or 0.0)
        if not math.isclose(float(expected_stock), float(current_stock), abs_tol=1e-6):
            return JSONResponse(
                status_code=409,
                content={
                    "detail": "Stock changed since you loaded this page. Refresh and try again.",
                    "current_stock": current_stock,
                },
            )

    old_stock = float(ing.available_stock or 0.0)
    old_price = float(ing.price or 0.0)
    old_net_weight = float(ing.net_weight or 0.0)

    for k, v in changes.items():
        if isinstance(v, str):
            v = sanitize_html(v)
        setattr(ing, k, v)

    # SQLite has no matching database trigger and older PostgreSQL rows can
    # retain the previous value until an update is flushed.  Keep the stored
    # compatibility field synchronized whenever pack price/content changes;
    # the costing engine performs any required kg/g conversion at use time.
    if "price" in changes or "net_weight" in changes:
        ing.cost_per_gram_unit = (
            (ing.price or 0.0) / ing.net_weight
            if ing.net_weight and ing.net_weight > 0.0
            else 0.0
        )

    new_stock = float(ing.available_stock or 0.0)
    stock_supplied = "available_stock" in changes
    stock_changed = stock_supplied and new_stock != old_stock
    costing_inputs_changed = bool({"price", "net_weight", "unit"}.intersection(changes))
    price_basis_changed = bool({"price", "net_weight"}.intersection(changes)) and (
        float(ing.price or 0.0) != old_price
        or float(ing.net_weight or 0.0) != old_net_weight
    )

    try:
        if stock_changed:
            db.add(models.InventoryTransaction(
                raw_ingredient_id=ing.id,
                transaction_type="manual_adjustment",
                qty=new_stock - old_stock,
                user_id=current_user.id,
                notes="Manual raw material stock adjustment from web inventory screen.",
            ))

            from .services.fifo_service import FifoService
            FifoService.adjust_ingredient_batches_on_manual(
                ing.id,
                old_stock,
                new_stock,
                current_user.id,
                db,
            )
        if stock_supplied:
            sync_warehouse_stock_for_main_facility(
                db,
                raw_ingredient_id=ing.id,
            )

        if price_basis_changed:
            new_price = float(ing.price or 0.0)
            new_net_weight = float(ing.net_weight or 0.0)
            db.add(models.IngredientPriceHistory(
                raw_ingredient_id=ing.id,
                previous_price=old_price,
                new_price=new_price,
                previous_net_weight=old_net_weight,
                new_net_weight=new_net_weight,
                previous_unit_cost=(
                    old_price / old_net_weight if old_net_weight > 0.0 else 0.0
                ),
                new_unit_cost=(
                    new_price / new_net_weight if new_net_weight > 0.0 else 0.0
                ),
                changed_by_user_id=current_user.id,
                source="inventory_edit",
            ))

        # Downstream COGS readers use ProductSKU.cost_per_unit.  Stage those
        # snapshots without invoking the costing service's commit path so raw
        # edits and inventory synchronization remain one atomic transaction.
        if costing_inputs_changed:
            clear_costing_cache()
            computed_costs = CostingService.compute_all_sku_costs_in_memory(
                db,
                persist=False,
            )
            products = db.query(models.ProductSKU).filter(
                models.ProductSKU.sku.in_(computed_costs)
            ).all()
            for product in products:
                product.cost_per_unit = computed_costs[product.sku]

        db.commit()
    except Exception as e:
        db.rollback()
        logger.error(
            "Raw-material update rolled back because stock synchronization failed (%s).",
            type(e).__name__,
        )
        raise HTTPException(
            status_code=500,
            detail="Raw-material update failed; no inventory changes were saved.",
        ) from e

    clear_costing_cache()
    try:
        from .notifications import check_and_trigger_low_stock_alerts
        check_and_trigger_low_stock_alerts([ingredient_id], db)
    except Exception as e:
        logger.error("Failed to trigger low stock push alert (%s).", type(e).__name__)
    db.refresh(ing)
    ing.used_in_products = []
    return serialize_raw_ingredient(ing, include_finance=current_user.role == "owner")


# ----------------------------------------------------
# DASHBOARD ANALYTICS ENDPOINT
# ----------------------------------------------------
@app.get("/dashboard/analytics")
def get_dashboard_analytics(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    """
    Compiles consolidated KPI metrics and sales trends for the home dashboard.
    Optimized to run SQL aggregates directly in the database instead of loading full tables.
    """
    from sqlalchemy import func

    raw_items_count = db.query(models.RawIngredient).count()

    partners_count = db.query(models.ConsignmentPartner).count()

    # Staff receive operational performance only. Monetary dashboard analytics
    # are assembled exclusively for authenticated owner sessions.
    if current_user.role != "owner":
        operational_totals = db.query(
            func.sum(models.ConsignmentItem.qty_delivered),
            func.sum(models.ConsignmentItem.units_sold),
            func.sum(models.ConsignmentItem.qty_pulled_out),
        ).first()
        total_delivered = operational_totals[0] or 0
        total_sold = operational_totals[1] or 0
        total_wasted = operational_totals[2] or 0
        return {
            "raw_items_count": raw_items_count,
            "consignment_partners_count": partners_count,
            "consignment_efficiency_rate": round(
                total_sold / total_delivered * 100.0 if total_delivered > 0 else 0.0,
                2,
            ),
            "consignment_waste_percentage": round(
                total_wasted / total_delivered * 100.0 if total_delivered > 0 else 0.0,
                2,
            ),
        }

    # 1. Total Raw Inventory Value (calculated in DB)
    inventory_valuation = float(db.query(
        func.sum(models.RawIngredient.available_stock * models.RawIngredient.cost_per_gram_unit)
    ).scalar() or 0.0)

    # 2. Overall Sales Volume & Profit (Consignment) (calculated in DB in a single query)
    res = db.query(
        func.sum(models.ConsignmentItem.qty_delivered),
        func.sum(models.ConsignmentItem.units_sold),
        func.sum(models.ConsignmentItem.qty_pulled_out),
        func.sum(models.ConsignmentItem.units_sold * models.ConsignmentItem.reseller_price_snapshot),
        func.sum(models.ConsignmentItem.qty_delivered * models.ConsignmentItem.cost_per_unit_snapshot)
    ).first()

    total_delivered = res[0] or 0
    total_sold = res[1] or 0
    total_wasted = res[2] or 0
    total_sales_revenue = float(res[3] or 0.0)
    total_payout_cost = float(res[4] or 0.0)

    overall_efficiency = (total_sold / total_delivered * 100.0) if total_delivered > 0 else 0.0
    overall_waste_pct = (total_wasted / total_delivered * 100.0) if total_delivered > 0 else 0.0

    # 4. Reseller Sales revenue (calculated in DB)
    total_reseller_revenue = float(
        db.query(func.sum(models.ResellerOrder.grand_total)).scalar() or 0.0
    )

    # 4b. Market Events Sales revenue (calculated in DB, filtering out soft-deleted events)
    total_market_revenue = float(db.query(
        func.sum(models.MarketEventSale.total_amount)
    ).join(
        models.MarketEvent, models.MarketEventSale.event_id == models.MarketEvent.id
    ).filter(
        models.MarketEvent.is_deleted == False
    ).scalar() or 0.0)

    # 5. Combined sales summary
    total_revenue = total_sales_revenue + total_reseller_revenue + total_market_revenue
    net_consignment_profit = total_sales_revenue - total_payout_cost

    return {
        "raw_inventory_value": round(inventory_valuation, 2),
        "raw_items_count": raw_items_count,
        "consignment_partners_count": partners_count,
        "consignment_sales": round(total_sales_revenue, 2),
        "reseller_sales": round(total_reseller_revenue, 2),
        "market_sales": round(total_market_revenue, 2),
        "combined_sales": round(total_revenue, 2),
        "consignment_net_profit": round(net_consignment_profit, 2),
        "consignment_efficiency_rate": round(overall_efficiency, 2),
        "consignment_waste_percentage": round(overall_waste_pct, 2)
    }


# ----------------------------------------------------
# CONSOLIDATED DASHBOARD SUMMARY ENDPOINT (SUPER FAST)
# ----------------------------------------------------
@app.get("/dashboard/summary")
def get_dashboard_summary(
    period: str = Query(default="all", pattern=r"^(all|7d|30d|custom|week)$"),
    date_from: str | None = Query(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$"),
    date_to: str | None = Query(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$"),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    """
    Consolidates dashboard KPIs, stock alerts, ex-date alerts, low margin warnings,
    unpaid partner collections, today's schedule, and sanitation counts in 1 request.
    Reduces cold-starts and connection pool explosion in serverless environments.
    """
    from datetime import date, timedelta, datetime
    from sqlalchemy import func
    from .routers.costing import get_profit_margin_analysis

    manila_now = get_manila_now()
    today_date = manila_now.date()
    today_str = today_date.isoformat()
    warning_date = today_date + timedelta(days=15)

    period_start = None
    period_end = today_date
    if period == "week":
        period_start = today_date - timedelta(days=today_date.weekday())
        period_end = period_start + timedelta(days=6)
    elif period == "7d":
        period_start = today_date - timedelta(days=6)
    elif period == "30d":
        period_start = today_date - timedelta(days=29)
    elif period == "custom":
        if not date_from or not date_to:
            raise HTTPException(status_code=400, detail="Custom dashboard periods require both start and end dates.")
        try:
            period_start = datetime.strptime(date_from, "%Y-%m-%d").date()
            period_end = datetime.strptime(date_to, "%Y-%m-%d").date()
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="Dashboard dates must use YYYY-MM-DD.") from exc
        if period_end < period_start:
            raise HTTPException(status_code=400, detail="Dashboard end date cannot be before start date.")
        if (period_end - period_start).days > 366:
            raise HTTPException(status_code=400, detail="Dashboard custom periods are limited to 366 days.")

    period_start_str = period_start.isoformat() if period_start else None
    period_end_str = period_end.isoformat()
    if period_start:
        market_period_start, market_period_end = manila_date_range_to_utc_naive(
            period_start, period_end
        )
    else:
        market_period_start, market_period_end = None, None

    # 1. KPIs (identical to get_dashboard_analytics but in same session)
    inventory_valuation = float(db.query(
        func.sum(models.RawIngredient.available_stock * models.RawIngredient.cost_per_gram_unit)
    ).scalar() or 0.0)
    raw_items_count = db.query(models.RawIngredient).count()
    partners_count = db.query(models.ConsignmentPartner).count()

    consignment_totals_query = db.query(
        func.sum(models.ConsignmentItem.qty_delivered),
        func.sum(models.ConsignmentItem.units_sold),
        func.sum(models.ConsignmentItem.qty_pulled_out),
        func.sum(models.ConsignmentItem.units_sold * models.ConsignmentItem.reseller_price_snapshot),
        func.sum(models.ConsignmentItem.qty_delivered * models.ConsignmentItem.cost_per_unit_snapshot)
    ).join(models.ConsignmentDelivery, models.ConsignmentItem.delivery_id == models.ConsignmentDelivery.id)
    if period_start_str:
        consignment_totals_query = consignment_totals_query.filter(
            models.ConsignmentDelivery.delivery_date >= period_start_str,
            models.ConsignmentDelivery.delivery_date <= period_end_str,
        )
    res = consignment_totals_query.first()

    total_delivered = res[0] or 0
    total_sold = res[1] or 0
    total_wasted = res[2] or 0
    total_sales_revenue = float(res[3] or 0.0)
    total_payout_cost = float(res[4] or 0.0)

    overall_efficiency = (total_sold / total_delivered * 100.0) if total_delivered > 0 else 0.0
    overall_waste_pct = (total_wasted / total_delivered * 100.0) if total_delivered > 0 else 0.0

    reseller_revenue_query = db.query(func.sum(models.ResellerOrder.grand_total))
    if period_start_str:
        reseller_revenue_query = reseller_revenue_query.filter(
            models.ResellerOrder.order_date >= period_start_str,
            models.ResellerOrder.order_date <= period_end_str,
        )
    total_reseller_revenue = float(reseller_revenue_query.scalar() or 0.0)

    market_revenue_query = db.query(
        func.sum(models.MarketEventSale.total_amount)
    ).join(
        models.MarketEvent, models.MarketEventSale.event_id == models.MarketEvent.id
    ).filter(
        models.MarketEvent.is_deleted == False
    )
    if market_period_start:
        market_revenue_query = market_revenue_query.filter(
            models.MarketEventSale.timestamp >= market_period_start,
            models.MarketEventSale.timestamp < market_period_end,
        )
    # PostgreSQL returns ``Decimal`` for the NUMERIC market-sale total while
    # the consignment and reseller aggregates are floats. Normalize at the DB
    # boundary so a live market sale cannot crash the dashboard with a
    # float-plus-Decimal TypeError.
    total_market_revenue = float(market_revenue_query.scalar() or 0.0)
    total_revenue = total_sales_revenue + total_reseller_revenue + total_market_revenue
    net_consignment_profit = total_sales_revenue - total_payout_cost

    # Unified COGS & Profit calculations
    consignment_cogs_query = db.query(
        func.sum(models.ConsignmentItem.units_sold * models.ConsignmentItem.cost_per_unit_snapshot)
    ).join(models.ConsignmentDelivery, models.ConsignmentItem.delivery_id == models.ConsignmentDelivery.id)
    if period_start_str:
        consignment_cogs_query = consignment_cogs_query.filter(
            models.ConsignmentDelivery.delivery_date >= period_start_str,
            models.ConsignmentDelivery.delivery_date <= period_end_str,
        )
    consignment_cogs = float(consignment_cogs_query.scalar() or 0.0)

    reseller_effective_cost = func.coalesce(
        models.ResellerOrderItem.total_cost_snapshot,
        models.ResellerOrderItem.food_cost_snapshot,
        models.ProductSKU.cost_per_unit,
        0.0,
    )
    reseller_cogs_query = db.query(
        func.sum(models.ResellerOrderItem.quantity * reseller_effective_cost)
    ).outerjoin(
        models.ProductSKU, models.ResellerOrderItem.sku == models.ProductSKU.sku
    ).join(models.ResellerOrder, models.ResellerOrderItem.order_id == models.ResellerOrder.id)
    if period_start_str:
        reseller_cogs_query = reseller_cogs_query.filter(
            models.ResellerOrder.order_date >= period_start_str,
            models.ResellerOrder.order_date <= period_end_str,
        )
    reseller_cogs = float(reseller_cogs_query.scalar() or 0.0)

    market_effective_cost = func.coalesce(
        models.MarketEventSaleItem.total_cost_snapshot,
        models.MarketEventSaleItem.food_cost_snapshot,
        models.ProductSKU.cost_per_unit,
        0.0,
    )
    market_cogs_query = db.query(
        func.sum(models.MarketEventSaleItem.quantity * market_effective_cost)
    ).outerjoin(
        models.ProductSKU, models.MarketEventSaleItem.sku == models.ProductSKU.sku
    ).join(
        models.MarketEventSale, models.MarketEventSaleItem.sale_id == models.MarketEventSale.id
    ).join(
        models.MarketEvent, models.MarketEventSale.event_id == models.MarketEvent.id
    ).filter(
        models.MarketEvent.is_deleted == False
    )
    if market_period_start:
        market_cogs_query = market_cogs_query.filter(
            models.MarketEventSale.timestamp >= market_period_start,
            models.MarketEventSale.timestamp < market_period_end,
        )
    market_cogs = float(market_cogs_query.scalar() or 0.0)

    combined_cogs = consignment_cogs + reseller_cogs + market_cogs
    combined_net_profit = total_revenue - combined_cogs
    missing_reseller_costs = db.query(models.ResellerOrderItem.id).outerjoin(
        models.ProductSKU, models.ResellerOrderItem.sku == models.ProductSKU.sku
    ).filter(
        models.ResellerOrderItem.quantity > 0,
        (
            (reseller_effective_cost <= 0.0)
            | (reseller_effective_cost >= models.ResellerOrderItem.price_snapshot)
        ),
    ).first() is not None
    missing_market_costs = db.query(models.MarketEventSaleItem.id).outerjoin(
        models.ProductSKU, models.MarketEventSaleItem.sku == models.ProductSKU.sku
    ).join(
        models.MarketEventSale, models.MarketEventSaleItem.sale_id == models.MarketEventSale.id
    ).join(
        models.MarketEvent, models.MarketEventSale.event_id == models.MarketEvent.id
    ).filter(
        models.MarketEvent.is_deleted == False,
        models.MarketEventSaleItem.quantity > 0,
        (
            (market_effective_cost <= 0.0)
            | (market_effective_cost >= models.MarketEventSaleItem.price_snapshot)
        ),
    ).first() is not None
    missing_consignment_costs = db.query(models.ConsignmentItem.id).filter(
        models.ConsignmentItem.units_sold > 0,
        (
            (func.coalesce(models.ConsignmentItem.cost_per_unit_snapshot, 0.0) <= 0.0)
            | (
                models.ConsignmentItem.cost_per_unit_snapshot
                >= models.ConsignmentItem.reseller_price_snapshot
            )
        ),
    ).first() is not None
    combined_costing_complete = not (
        missing_reseller_costs or missing_market_costs or missing_consignment_costs
    )

    analytics = {
        "raw_inventory_value": round(inventory_valuation, 2),
        "raw_items_count": raw_items_count,
        "consignment_partners_count": partners_count,
        "consignment_sales": round(total_sales_revenue, 2),
        "reseller_sales": round(total_reseller_revenue, 2),
        "market_sales": round(total_market_revenue, 2),
        "combined_sales": round(total_revenue, 2),
        "consignment_net_profit": round(net_consignment_profit, 2),
        "consignment_efficiency_rate": round(overall_efficiency, 2),
        "consignment_waste_percentage": round(overall_waste_pct, 2),
        "combined_cogs": round(combined_cogs, 2),
        "combined_net_profit": round(combined_net_profit, 2),
        "combined_costing_complete": combined_costing_complete,
        "period": period,
        "period_start": period_start_str,
        "period_end": period_end_str if period_start_str else None,
    }

    # 2. Urgent Low Stock (available_stock <= reorder_level)
    low_stock_ings = db.query(models.RawIngredient).filter(
        models.RawIngredient.reorder_level > 0,
        models.RawIngredient.available_stock <= models.RawIngredient.reorder_level
    ).all()
    low_stock = [
        {
            "id": ing.id,
            "name": ing.name,
            "available_stock": ing.available_stock,
            "reorder_level": ing.reorder_level,
            "unit": ing.unit,
            "supplier_id": ing.supplier_id,
            "item_type": "raw_ingredient",
        } for ing in low_stock_ings
    ]
    low_stock_products = db.query(models.ProductSKU).filter(
        models.ProductSKU.sku != "SKU",
        models.ProductSKU.retail_price > 0,
        func.coalesce(models.ProductSKU.warehouse_stock, 0) < 15,
    ).all()
    low_stock.extend([
        {
            "id": product.sku,
            "sku": product.sku,
            "name": product.product_name,
            "available_stock": product.warehouse_stock or 0,
            "reorder_level": 15,
            "unit": "jars",
            "supplier_id": None,
            "item_type": "finished_good",
        }
        for product in low_stock_products
    ])

    today_str = today_date.isoformat()
    warning_str = (today_date + timedelta(days=15)).isoformat()

    # 3. Expiring Batches (within next 15 days)
    batches_query = db.query(models.IngredientBatch).filter(
        models.IngredientBatch.expiry_date != None,
        models.IngredientBatch.expiry_date != "",
        models.IngredientBatch.expiry_date >= today_str,
        models.IngredientBatch.expiry_date <= warning_str
    ).options(joinedload(models.IngredientBatch.raw_ingredient)).all()
    expiring_batches = [
        {
            "id": b.id,
            "raw_ingredient_id": b.raw_ingredient_id,
            "ingredient_name": b.raw_ingredient.name if b.raw_ingredient else "Unknown",
            "expiry_date": b.expiry_date.isoformat() if isinstance(b.expiry_date, (date, datetime)) else str(b.expiry_date),
            "qty": b.quantity
        } for b in batches_query
    ]

    # 4. Low Margin Products (gross margin < 55%) using cached profit margins
    cost_analysis = get_profit_margin_analysis(db)
    valid_cost_analysis = [
        item for item in cost_analysis if item.get("cost_status", "ok") == "ok"
    ]
    low_margin_products = [
        item for item in valid_cost_analysis if item.get("gross_margin_pct", 0.0) < 55.0
    ]

    # 5. Unpaid deliveries & total AR
    deliveries = db.query(models.ConsignmentDelivery).options(
        joinedload(models.ConsignmentDelivery.items).joinedload(models.ConsignmentItem.product),
        joinedload(models.ConsignmentDelivery.partner)
    ).filter(
        models.ConsignmentDelivery.is_paid == False
    ).order_by(models.ConsignmentDelivery.delivery_date.desc()).all()

    unpaid_deliveries_list = []
    total_unpaid_ar = 0.0
    for d in deliveries:
        items_out = []
        delivery_total = 0.0
        for item in d.items:
            qty = item.qty_delivered
            sold = item.units_sold or 0
            pulled = item.qty_pulled_out or 0
            reseller_price = item.reseller_price_snapshot
            cost = item.cost_per_unit_snapshot
            store_price = item.store_price_snapshot

            eff_rate = (sold / qty * 100) if qty > 0 else 0.0
            waste = (pulled / qty * 100) if qty > 0 else 0.0
            rev = sold * reseller_price
            net_prof = rev - (qty * cost)

            delivery_total += rev

            prod_name = item.product.product_name if item.product else item.sku
            size = item.product.size if item.product else ''

            items_out.append({
                "id": item.id,
                "sku": item.sku,
                "product_name": prod_name,
                "size": size,
                "qty_delivered": qty,
                "units_sold": sold,
                "qty_pulled_out": pulled,
                "reseller_price_snapshot": reseller_price,
                "cost_per_unit_snapshot": cost,
                "store_price_snapshot": store_price,
                "efficiency_rate": round(eff_rate, 2),
                "food_waste_percentage": round(waste, 2),
                "sales_revenue": round(rev, 2),
                "net_profit": round(net_prof, 2),
                "notes": item.notes
            })

        total_unpaid_ar += delivery_total
        unpaid_deliveries_list.append({
            "id": d.id,
            "partner_name": d.partner.name if d.partner else "Unknown",
            "delivery_date": d.delivery_date,
            "dr_number": d.dr_number,
            "is_paid": False,
            "payment_date": d.payment_date,
            "items": items_out
        })

    # 6. Today's production plan or fallback to the most recent one
    plan = db.query(models.ProductionPlan).filter(
        models.ProductionPlan.plan_date == today_str
    ).first()
    if not plan:
        plan = db.query(models.ProductionPlan).order_by(
            models.ProductionPlan.plan_date.desc()
        ).first()

    today_plan_data = None
    if plan:
        # Pre-fetch products to avoid N+1 queries in targets
        targets_out = []
        for t in plan.targets:
            p = db.query(models.ProductSKU).filter(models.ProductSKU.sku == t.sku).first()
            targets_out.append({
                "id": t.id,
                "sku": t.sku,
                "outlet": t.outlet,
                "target_qty": t.target_qty,
                "product_name": p.product_name if p else t.sku,
                "size": p.size if p else ''
            })
        today_plan_data = {
            "id": plan.id,
            "plan_date": plan.plan_date,
            "status": plan.status,
            "targets": targets_out,
            "created_at": plan.created_at.isoformat() if isinstance(plan.created_at, (date, datetime)) else str(plan.created_at)
        }

    # 7. Cleaning checklist counts
    total_cleaning_tasks = db.query(models.CleaningTask).count()
    completed_cleaning_tasks_today = db.query(models.CleaningTask).filter(
        models.CleaningTask.last_done_date == today_str
    ).count()

    # 8. Waste Rate Trend line chart data (last 10 deliveries)
    recent_deliveries = db.query(models.ConsignmentDelivery).options(
        joinedload(models.ConsignmentDelivery.items),
        joinedload(models.ConsignmentDelivery.partner)
    ).order_by(models.ConsignmentDelivery.delivery_date.desc()).limit(10).all()

    waste_trend = []
    for d in reversed(recent_deliveries):
        total_del = sum(item.qty_delivered for item in d.items)
        total_pull = sum(item.qty_pulled_out or 0 for item in d.items)
        waste_pct = (total_pull / total_del * 100.0) if total_del > 0 else 0.0
        waste_trend.append({
            "date": d.delivery_date.isoformat() if isinstance(d.delivery_date, (date, datetime)) else str(d.delivery_date),
            "waste_pct": round(waste_pct, 1),
            "partner": d.partner.name if d.partner else "Unknown"
        })

    # 9. Top vs Low Margin products
    sorted_by_margin = sorted(valid_cost_analysis, key=lambda x: x.get("net_margin_pct", 0.0), reverse=True)
    top_margins = [
        {
            "product_name": item["product_name"],
            "sku": item["sku"],
            "net_margin_pct": item["net_margin_pct"],
            "gross_margin_pct": item["gross_margin_pct"]
        } for item in sorted_by_margin[:5]
    ]
    valid_low_margins = [item for item in sorted_by_margin if item.get("selling_price", 0.0) > 0.0]
    low_margins = [
        {
            "product_name": item["product_name"],
            "sku": item["sku"],
            "net_margin_pct": item["net_margin_pct"],
            "gross_margin_pct": item["gross_margin_pct"]
        } for item in (valid_low_margins[-5:] if len(valid_low_margins) >= 5 else valid_low_margins)
    ]

    # 10. Per Category Averages (Summary) for Dashboard
    category_groups = {}
    for item in valid_cost_analysis:
        cat = item.get("category", "General")
        if not cat:
            cat = "General"
        cat_lower = cat.lower().strip()

        # Map raw DB categories to exact clean business category display names
        if "sweet" in cat_lower or "savory" in cat_lower or "spread" in cat_lower or "sauce" in cat_lower or "oil" in cat_lower:
            cat_display = "Spreads & Sauces"
        elif "sandwich" in cat_lower or "salad" in cat_lower:
            cat_display = "Sandwiches & Salads"
        elif "pasta" in cat_lower:
            cat_display = "Pasta"
        else:
            continue # skip deleted/inactive categories

        if cat_display not in category_groups:
            category_groups[cat_display] = {
                "selling_price": [],
                "food_cost": [],
                "labor_cost": [],
                "utility_cost": [],
                "net_profit": [],
                "gross_margin_pct": [],
                "net_margin_pct": []
            }
        category_groups[cat_display]["selling_price"].append(item.get("selling_price", 0.0))
        category_groups[cat_display]["food_cost"].append(item.get("food_cost", 0.0))
        category_groups[cat_display]["labor_cost"].append(item.get("labor_cost", 0.0))
        category_groups[cat_display]["utility_cost"].append(item.get("utility_cost", 0.0))
        category_groups[cat_display]["net_profit"].append(item.get("net_profit", 0.0))
        category_groups[cat_display]["gross_margin_pct"].append(item.get("gross_margin_pct", 0.0))
        category_groups[cat_display]["net_margin_pct"].append(item.get("net_margin_pct", 0.0))

    category_averages = []
    for cat, vals in category_groups.items():
        n = len(vals["selling_price"])
        if n > 0:
            category_averages.append({
                "category": cat,
                "count": n,
                "avg_price": round(sum(vals["selling_price"]) / n, 2),
                "avg_food_cost": round(sum(vals["food_cost"]) / n, 2),
                "avg_labor_cost": round(sum(vals["labor_cost"]) / n, 2),
                "avg_utility_cost": round(sum(vals["utility_cost"]) / n, 2),
                "avg_net_profit": round(sum(vals["net_profit"]) / n, 2),
                "avg_gross_margin_pct": round(sum(vals["gross_margin_pct"]) / n, 2),
                "avg_net_margin_pct": round(sum(vals["net_margin_pct"]) / n, 2)
            })

    operational_analytics = {
        "raw_items_count": raw_items_count,
        "consignment_partners_count": partners_count,
        "consignment_efficiency_rate": round(overall_efficiency, 2),
        "consignment_waste_percentage": round(overall_waste_pct, 2),
    }
    response = {
        "viewer_role": "owner" if current_user.role == "owner" else "staff",
        "analytics": analytics if current_user.role == "owner" else operational_analytics,
        "low_stock": low_stock,
        "expiring_batches": expiring_batches,
        "today_plan": today_plan_data,
        "cleaning_summary": {
            "total_tasks": total_cleaning_tasks,
            "completed_tasks": completed_cleaning_tasks_today
        },
        "waste_trend": waste_trend,
        "pending_timesheets_count": db.query(models.TimesheetEntry).filter(
            models.TimesheetEntry.review_status == "Pending",
            *([] if current_user.role == "owner" else [models.TimesheetEntry.employee_user_id == current_user.id]),
        ).count(),
    }
    if current_user.role == "owner":
        from .services.owner_dashboard_service import build_owner_weekly_dashboard

        owner_period_start = period_start
        owner_period_end = period_end
        if owner_period_start is None:
            owner_period_start = today_date - timedelta(days=today_date.weekday())
            owner_period_end = owner_period_start + timedelta(days=6)
        response.update({
            "low_margin_products": low_margin_products,
            "unpaid_deliveries": unpaid_deliveries_list,
            "total_unpaid_ar": round(total_unpaid_ar, 2),
            "top_margins": top_margins,
            "low_margins": low_margins,
            "category_averages": category_averages,
            "missing_cost_warnings_count": len([
                item for item in cost_analysis if item.get("cost_status", "ok") != "ok"
            ]),
            "owner_weekly": build_owner_weekly_dashboard(
                db,
                owner_period_start,
                owner_period_end,
                now=manila_now,
            ),
        })
    return response

# ----------------------------------------------------
# SUPPLIER ROUTES
# ----------------------------------------------------
@app.get("/suppliers", response_model=List[schemas.SupplierOut], dependencies=[Depends(auth.get_current_user)])
def get_all_suppliers(db: Session = Depends(get_db)):
    return db.query(models.Supplier).all()

@app.post("/suppliers", response_model=schemas.SupplierOut)
def create_supplier(payload: schemas.SupplierCreate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.require_owner)):
    contact_val = payload.contact_person if payload.contact_person is not None else payload.contact_name
    supplier = models.Supplier(
        name=sanitize_html(payload.name),
        contact_person=sanitize_html(contact_val),
        email=sanitize_html(payload.email),
        phone=sanitize_html(payload.phone),
        address=sanitize_html(payload.address)
    )
    db.add(supplier)
    try:
        db.commit()
        db.refresh(supplier)
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=400, detail="Supplier name already exists.")
    except Exception as e:
        db.rollback()
        logger.error("Supplier creation failed (%s).", type(e).__name__)
        raise HTTPException(status_code=500, detail="Unable to create supplier. Please try again later.") from e
    return supplier

@app.put("/suppliers/{supplier_id}", response_model=schemas.SupplierOut)
def update_supplier(supplier_id: int, payload: schemas.SupplierUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.require_owner)):
    supplier = db.query(models.Supplier).filter(models.Supplier.id == supplier_id).first()
    if not supplier:
        raise HTTPException(status_code=404, detail="Supplier not found")

    changes = payload.model_dump(exclude_unset=True)
    if "contact_name" in changes:
        alias_val = changes.pop("contact_name")
        if "contact_person" not in changes:
            changes["contact_person"] = alias_val

    for k, v in changes.items():
        if isinstance(v, str):
            v = sanitize_html(v)
        setattr(supplier, k, v)

    try:
        db.commit()
        db.refresh(supplier)
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=400, detail="Supplier name already exists.")
    except Exception as e:
        db.rollback()
        logger.error("Supplier update failed (%s).", type(e).__name__)
        raise HTTPException(status_code=500, detail="Unable to update supplier. Please try again later.") from e
    return supplier

@app.delete("/suppliers/{supplier_id}")
def delete_supplier(supplier_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.require_owner)):
    supplier = db.query(models.Supplier).filter(models.Supplier.id == supplier_id).first()
    if not supplier:
        raise HTTPException(status_code=404, detail="Supplier not found")

    try:
        db.delete(supplier)
        db.commit()
    except Exception as e:
        db.rollback()
        logger.error("Supplier deletion failed (%s).", type(e).__name__)
        raise HTTPException(status_code=500, detail="Unable to delete supplier. Please try again later.") from e
    return {"detail": "Supplier deleted successfully"}

# ----------------------------------------------------
# INVENTORY TRANSACTION ROUTES
# ----------------------------------------------------
@app.get("/inventory-transactions", response_model=List[schemas.InventoryTransactionOut], dependencies=[Depends(auth.get_current_user)])
def get_inventory_transactions(limit: int = 100, skip: int = 0, db: Session = Depends(get_db)):
    txs = db.query(models.InventoryTransaction)\
            .filter(
                models.InventoryTransaction.transaction_type
                != models.MARKET_SALE_IDEMPOTENCY_TRANSACTION_TYPE
            )\
            .options(
                joinedload(models.InventoryTransaction.user),
                joinedload(models.InventoryTransaction.product),
                joinedload(models.InventoryTransaction.raw_ingredient),
                joinedload(models.InventoryTransaction.warehouse)
            )\
            .order_by(
                models.InventoryTransaction.created_at.desc().nullslast(),
                models.InventoryTransaction.id.desc(),
            )\
            .offset(skip)\
            .limit(limit)\
            .all()

    result = []
    for tx in txs:
        username = tx.user.username if tx.user else "System"
        wh_name = tx.warehouse.name if tx.warehouse else "Main Facility"

        item_name = "Unknown Item"
        if tx.sku and tx.product:
            item_name = f"[SKU] {tx.product.product_name}"
        elif tx.raw_ingredient_id and tx.raw_ingredient:
            item_name = f"[Raw] {tx.raw_ingredient.name}"

        result.append(schemas.InventoryTransactionOut(
            id=tx.id,
            user_id=tx.user_id,
            sku=tx.sku,
            raw_ingredient_id=tx.raw_ingredient_id,
            transaction_type=tx.transaction_type,
            qty=tx.qty,
            batch_reference=tx.batch_reference,
            notes=tx.notes,
            created_at=tx.created_at,
            user_username=username,
            item_name=item_name,
            warehouse_id=tx.warehouse_id,
            warehouse_name=wh_name
        ))
    return result


# ----------------------------------------------------
# WAREHOUSE ENDPOINTS
# ----------------------------------------------------
@app.get("/warehouses", response_model=List[schemas.WarehouseOut], dependencies=[Depends(auth.get_current_user)])
def get_warehouses(db: Session = Depends(get_db)):
    return db.query(models.Warehouse).all()

@app.post("/warehouses", response_model=schemas.WarehouseOut, dependencies=[Depends(auth.require_owner)])
def create_warehouse(payload: schemas.WarehouseCreate, db: Session = Depends(get_db)):
    wh = models.Warehouse(name=payload.name, location=payload.location, is_active=payload.is_active)
    db.add(wh)
    try:
        db.commit()
        db.refresh(wh)
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=400, detail="Warehouse name already exists or invalid parameters")
    return wh

@app.put("/warehouses/{warehouse_id}", response_model=schemas.WarehouseOut, dependencies=[Depends(auth.require_owner)])
def update_warehouse(warehouse_id: int, payload: schemas.WarehouseCreate, db: Session = Depends(get_db)):
    wh = db.query(models.Warehouse).filter(models.Warehouse.id == warehouse_id).first()
    if not wh:
        raise HTTPException(status_code=404, detail="Warehouse not found")
    wh.name = payload.name
    wh.location = payload.location
    wh.is_active = payload.is_active
    try:
        db.commit()
        db.refresh(wh)
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=400, detail="Warehouse name conflicts with an existing location")
    return wh

@app.delete("/warehouses/{warehouse_id}", dependencies=[Depends(auth.require_owner)])
def delete_warehouse(warehouse_id: int, db: Session = Depends(get_db)):
    if warehouse_id == 1:
        raise HTTPException(status_code=400, detail="Cannot delete default Main Facility warehouse")
    wh = db.query(models.Warehouse).filter(models.Warehouse.id == warehouse_id).first()
    if not wh:
        raise HTTPException(status_code=404, detail="Warehouse not found")
    db.delete(wh)
    db.commit()
    return {"detail": "Warehouse deleted successfully"}

@app.get("/warehouses/stocks", response_model=List[schemas.WarehouseStockOut], dependencies=[Depends(auth.get_current_user)])
def get_warehouse_stocks(db: Session = Depends(get_db)):
    stocks = db.query(models.WarehouseStock)\
               .options(
                   joinedload(models.WarehouseStock.warehouse),
                   joinedload(models.WarehouseStock.raw_ingredient),
                   joinedload(models.WarehouseStock.product)
               )\
               .all()
    result = []
    for s in stocks:
        wh_name = s.warehouse.name if s.warehouse else "Unknown"
        ing_name = s.raw_ingredient.name if s.raw_ingredient else None
        prod_name = s.product.product_name if s.product else None
        result.append(schemas.WarehouseStockOut(
            warehouse_id=s.warehouse_id,
            warehouse_name=wh_name,
            raw_ingredient_id=s.raw_ingredient_id,
            ingredient_name=ing_name,
            sku=s.sku,
            product_name=prod_name,
            quantity=s.quantity
        ))
    return result

@app.post("/warehouses/transfer", dependencies=[Depends(auth.get_current_user)])
def transfer_warehouse_inventory(payload: schemas.WarehouseTransferRequest, current_user: models.User = Depends(auth.get_current_user), db: Session = Depends(get_db)):
    user_id = current_user.id

    # Validate warehouses
    src_wh = db.query(models.Warehouse).filter(models.Warehouse.id == payload.source_warehouse_id).first()
    dest_wh = db.query(models.Warehouse).filter(models.Warehouse.id == payload.destination_warehouse_id).first()
    if not src_wh or not dest_wh:
        raise HTTPException(status_code=404, detail="Source or destination warehouse not found")
    if payload.source_warehouse_id == payload.destination_warehouse_id:
        raise HTTPException(status_code=400, detail="Source and destination warehouses must be different")
    if payload.quantity <= 0:
        raise HTTPException(status_code=400, detail="Transfer quantity must be greater than zero")

    # Get source and destination stocks
    if payload.raw_ingredient_id:
        item_id = payload.raw_ingredient_id
        item_type = "raw"
        item = db.query(models.RawIngredient).filter(models.RawIngredient.id == item_id).first()
        if not item:
            raise HTTPException(status_code=404, detail="Raw ingredient not found")
        item_name = item.name

        src_stock = db.query(models.WarehouseStock).filter(
            models.WarehouseStock.warehouse_id == payload.source_warehouse_id,
            models.WarehouseStock.raw_ingredient_id == item_id
        ).first()

        dest_stock = db.query(models.WarehouseStock).filter(
            models.WarehouseStock.warehouse_id == payload.destination_warehouse_id,
            models.WarehouseStock.raw_ingredient_id == item_id
        ).first()
    elif payload.sku:
        sku = payload.sku
        item_type = "sku"
        item = db.query(models.ProductSKU).filter(models.ProductSKU.sku == sku).first()
        if not item:
            raise HTTPException(status_code=404, detail="Product SKU not found")
        item_name = item.product_name

        src_stock = db.query(models.WarehouseStock).filter(
            models.WarehouseStock.warehouse_id == payload.source_warehouse_id,
            models.WarehouseStock.sku == sku
        ).first()

        dest_stock = db.query(models.WarehouseStock).filter(
            models.WarehouseStock.warehouse_id == payload.destination_warehouse_id,
            models.WarehouseStock.sku == sku
        ).first()
    else:
        raise HTTPException(status_code=400, detail="Must specify either raw_ingredient_id or sku")

    # Check available quantity
    available = src_stock.quantity if src_stock else 0.0
    if available < payload.quantity:
        raise HTTPException(status_code=400, detail=f"Insufficient stock in source warehouse: {src_wh.name}. Available: {available}, Requested: {payload.quantity}")

    # Deduct from source
    src_stock.quantity -= payload.quantity

    # Add to destination
    if not dest_stock:
        if item_type == "raw":
            dest_stock = models.WarehouseStock(warehouse_id=payload.destination_warehouse_id, raw_ingredient_id=item_id, quantity=payload.quantity)
        else:
            dest_stock = models.WarehouseStock(warehouse_id=payload.destination_warehouse_id, sku=sku, quantity=payload.quantity)
        db.add(dest_stock)
    else:
        dest_stock.quantity += payload.quantity

    # Synchronize primary stock fields if default Main Facility (ID: 1) is involved
    if payload.source_warehouse_id == 1:
        if item_type == "raw":
            item.available_stock -= payload.quantity
        else:
            item.warehouse_stock -= payload.quantity
    if payload.destination_warehouse_id == 1:
        if item_type == "raw":
            item.available_stock += payload.quantity
        else:
            item.warehouse_stock += payload.quantity

    # Create InventoryTransaction logs
    notes_deduct = f"Transfer from {src_wh.name} to {dest_wh.name} ({payload.quantity} units)"
    notes_add = f"Transfer from {src_wh.name} to {dest_wh.name} ({payload.quantity} units)"

    if item_type == "raw":
        tx_deduct = models.InventoryTransaction(
            user_id=user_id,
            raw_ingredient_id=item_id,
            transaction_type="manual_adjustment",
            qty=-payload.quantity,
            notes=notes_deduct,
            warehouse_id=payload.source_warehouse_id
        )
        tx_add = models.InventoryTransaction(
            user_id=user_id,
            raw_ingredient_id=item_id,
            transaction_type="manual_adjustment",
            qty=payload.quantity,
            notes=notes_add,
            warehouse_id=payload.destination_warehouse_id
        )
    else:
        tx_deduct = models.InventoryTransaction(
            user_id=user_id,
            sku=sku,
            transaction_type="manual_adjustment",
            qty=-payload.quantity,
            notes=notes_deduct,
            warehouse_id=payload.source_warehouse_id
        )
        tx_add = models.InventoryTransaction(
            user_id=user_id,
            sku=sku,
            transaction_type="manual_adjustment",
            qty=payload.quantity,
            notes=notes_add,
            warehouse_id=payload.destination_warehouse_id
        )
    try:
        db.add_all([tx_deduct, tx_add])

        if payload.source_warehouse_id == 1 or payload.destination_warehouse_id == 1:
            from .database import sync_warehouse_stock_for_main_facility
            if item_type == "raw":
                sync_warehouse_stock_for_main_facility(db, raw_ingredient_id=item_id)
            else:
                sync_warehouse_stock_for_main_facility(db, sku=sku)

        db.commit()
    except HTTPException:
        db.rollback()
        raise
    except Exception as e:
        db.rollback()
        logger.error("Warehouse inventory transfer failed (%s).", type(e).__name__)
        raise HTTPException(status_code=500, detail="Warehouse transfer failed; no inventory changes were saved.") from e

    return {"detail": f"Successfully transferred {payload.quantity} units of {item_name} from {src_wh.name} to {dest_wh.name}"}


# ----------------------------------------------------
# DATABASE BACKUP ENDPOINT
# ----------------------------------------------------
@app.get("/backup", dependencies=[Depends(auth.require_owner)])
def export_database_backup(db: Session = Depends(get_db)):
    """Download a current business-data snapshot, restricted to the owner."""
    from .services.backup_service import export_business_data

    data = export_business_data(db)
    return JSONResponse(
        content=data,
        headers={"Content-Disposition": "attachment; filename=hh-hub-backup.json"},
    )


# ----------------------------------------------------
# PUSH NOTIFICATION ENDPOINTS
# ----------------------------------------------------
from .notifications import trigger_push_notifications

@app.post("/push/subscribe")
def subscribe_push(payload: schemas.PushSubscriptionIn, current_user: models.User = Depends(auth.get_current_user), db: Session = Depends(get_db)):
    user_id = current_user.id
    existing = db.query(models.PushSubscription).filter(models.PushSubscription.endpoint == payload.endpoint).first()
    if existing:
        existing.p256dh = payload.keys.p256dh
        existing.auth = payload.keys.auth
        existing.user_id = user_id
    else:
        new_sub = models.PushSubscription(
            user_id=user_id,
            endpoint=payload.endpoint,
            p256dh=payload.keys.p256dh,
            auth=payload.keys.auth
        )
        db.add(new_sub)
    try:
        db.commit()
    except Exception as e:
        db.rollback()
        logger.error("Push subscription save failed (%s).", type(e).__name__)
        raise HTTPException(status_code=500, detail="Unable to register push subscription.") from e
    return {"detail": "Push subscription successfully registered."}

@app.post("/push/test", dependencies=[Depends(auth.require_owner)])
def test_push_notifications(db: Session = Depends(get_db)):
    trigger_push_notifications(
        title="Food Operations Status Check",
        body="Verification message: Push notification server channel is active and online.",
        db=db
    )
    return {"detail": "Test push dispatch triggered."}


# ----------------------------------------------------
# MATERIAL REQUIREMENTS PLANNING (MRP) ENDPOINTS
# ----------------------------------------------------
@app.get("/mrp/projections")
def get_mrp_projections(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    from datetime import datetime, timedelta

    # 1. Fetch consumption transactions in the last 30 days (stored as UTC-naive)
    cutoff_date = utc_now_naive() - timedelta(days=30)
    txs = db.query(models.InventoryTransaction)\
        .filter(models.InventoryTransaction.transaction_type == "consume",
                models.InventoryTransaction.created_at >= cutoff_date)\
        .all()

    # Group consumption by raw_ingredient_id
    consumption_totals = {}
    for tx in txs:
        if tx.raw_ingredient_id:
            qty_abs = abs(tx.qty)
            consumption_totals[tx.raw_ingredient_id] = consumption_totals.get(tx.raw_ingredient_id, 0.0) + qty_abs

    # 2. Fetch all raw ingredients and map their projections
    ingredients = db.query(models.RawIngredient).all()
    projections = []

    for ing in ingredients:
        total_consumed = consumption_totals.get(ing.id, 0.0)
        daily_burn = round(total_consumed / 30.0, 2)

        stock = ing.available_stock or 0.0
        days_left = float("inf")
        if daily_burn > 0:
            days_left = round(stock / daily_burn, 1)

        # Determine safety status: danger (<3 days), warning (<14 days), ok
        status = "ok"
        if days_left < 3.0:
            status = "danger"
        elif days_left < 14.0:
            status = "warning"
        elif stock <= (ing.reorder_level or 0.0):
            status = "warning" # also warn if below static reorder level

        # Suggested replenishment to restore stock to 30 days of safety supply
        safety_qty = daily_burn * 30.0
        suggested_buy = 0.0
        if stock < safety_qty:
            suggested_buy = round(safety_qty - stock, 2)
        elif stock <= (ing.reorder_level or 0.0):
            # If below static reorder level, suggest buying at least net_weight or a default reorder amount
            suggested_buy = round(max(ing.net_weight or 1000.0, (ing.reorder_level or 0.0) * 2), 2)

        supplier_name = ing.supplier.name if ing.supplier else "Unassigned Vendor"
        supplier_id = ing.supplier.id if ing.supplier else None

        projection = {
            "ingredient_id": ing.id,
            "ingredient_name": ing.name,
            "unit": ing.unit,
            "available_stock": stock,
            "daily_burn_rate": daily_burn,
            "days_to_depletion": days_left if days_left != float("inf") else "Infinite",
            "status": status,
            "suggested_replenishment": suggested_buy,
            "supplier_id": supplier_id,
            "supplier_name": supplier_name,
        }
        if current_user.role == "owner":
            projection["cost_per_unit"] = ing.price
        projections.append(projection)

    return projections

@app.post("/mrp/draft-po", dependencies=[Depends(auth.require_owner)])
def generate_draft_po(payload: schemas.DraftPurchaseOrderCreate, db: Session = Depends(get_db)):
    from decimal import Decimal, InvalidOperation, ROUND_CEILING, ROUND_HALF_UP

    supplier = db.get(models.Supplier, payload.supplier_id)
    if supplier is None:
        raise HTTPException(status_code=404, detail="Supplier not found.")

    ingredient_ids = [item.ingredient_id for item in payload.items]
    if len(ingredient_ids) != len(set(ingredient_ids)):
        raise HTTPException(
            status_code=400,
            detail="Each ingredient may appear only once in a draft purchase order.",
        )
    ingredients = {
        ingredient.id: ingredient
        for ingredient in db.query(models.RawIngredient)
        .filter(models.RawIngredient.id.in_(ingredient_ids))
        .all()
    }

    current_manila = get_manila_now()
    po_number = f"DRAFT-PO-{current_manila.strftime('%Y%m%d-%H%M%S')}"
    po_items = []
    grand_total = Decimal("0.00")

    for item in payload.items:
        ing = ingredients.get(item.ingredient_id)
        if ing is None:
            raise HTTPException(status_code=404, detail=f"Ingredient {item.ingredient_id} not found.")
        if ing.supplier_id != supplier.id:
            raise HTTPException(
                status_code=400,
                detail=f"{ing.name} is not assigned to the selected supplier.",
            )

        price = Decimal(str(ing.price or 0))
        pack_size = Decimal(str(ing.net_weight or 0))
        if not price.is_finite() or not pack_size.is_finite() or price <= 0 or pack_size <= 0:
            raise HTTPException(
                status_code=400,
                detail=(
                    f"Configure a positive package price and net quantity for {ing.name} "
                    "before drafting a purchase order."
                ),
            )
        # Suppliers sell whole packs: `price` buys `net_weight` units, not one unit.
        try:
            packs_to_buy = (item.quantity / pack_size).to_integral_value(rounding=ROUND_CEILING)
            subtotal = (packs_to_buy * price).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        except InvalidOperation:
            raise HTTPException(
                status_code=400,
                detail=f"Review the package cost and quantity for {ing.name}.",
            ) from None
        grand_total += subtotal
        po_items.append({
            "ingredient_id": ing.id,
            "ingredient_name": ing.name,
            "unit": ing.unit,
            "quantity": float(item.quantity),
            "amount_per_pack": float(pack_size),
            "packs_to_buy": int(packs_to_buy),
            "pack_price": float(price),
            "subtotal": float(subtotal),
        })
    return {
        "po_number": po_number,
        "date": current_manila.strftime("%Y-%m-%d"),
        "supplier_name": supplier.name,
        "supplier_contact": supplier.phone or supplier.email or supplier.contact_person or "N/A",
        "items": po_items,
        "grand_total": float(grand_total),
    }


@app.get("/health")
def health_check(db: Session = Depends(get_db)):
    try:
        # Run a simple SELECT 1 query to verify database ping
        db.execute(text("SELECT 1"))
        return {
            "status": "healthy",
            "database": "online",
            "environment": os.getenv("ENVIRONMENT", os.getenv("VERCEL_ENV", "development"))
        }
    except Exception as exc:
        # Database driver errors can include hostnames or connection details.
        # Keep those out of Vercel's application logs as well as the response.
        logger.error("Database health check failed (%s).", type(exc).__name__)
        raise HTTPException(
            status_code=503,
            detail="Database unavailable. Please try again shortly."
        )


def _current_update_timestamp() -> str:
    # Vercel's deployment ID is stable across every serverless instance in the
    # same deployment and changes on every deployment, unlike a source release
    # timestamp that can be forgotten during a later deployment.
    deployment_id = (
        os.getenv("VERCEL_DEPLOYMENT_ID")
        or os.getenv("VERCEL_GIT_COMMIT_SHA")
        or ""
    ).strip()
    if deployment_id:
        return f"deployment-{APP_VERSION}-{deployment_id}"

    return SYSTEM_UPDATE_TIMESTAMP


@app.get("/version")
def get_version():
    return {
        "version": app.version,
        "update_timestamp": _current_update_timestamp(),
    }

# Public simulation uses a separate database and dependency provider per request.
from .demo_sandbox import install_demo_sandbox
install_demo_sandbox(app)
