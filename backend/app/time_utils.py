"""Shared Asia/Manila (UTC+8) and UTC-naive timestamp helpers.

Database DateTime columns store UTC-naive timestamps (via PostgreSQL ``func.now()``
or explicit UTC normalization), while business days, cutoffs, and date strings
operate in Asia/Manila (UTC+8).
"""

from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone

MANILA_TZ = timezone(timedelta(hours=8), name="Asia/Manila")


def manila_now(now: datetime | None = None) -> datetime:
    """Return a timezone-aware datetime in Asia/Manila (UTC+8)."""
    if now is None:
        return datetime.now(MANILA_TZ)
    if now.tzinfo is None:
        return now.replace(tzinfo=MANILA_TZ)
    return now.astimezone(MANILA_TZ)


def manila_today(now: datetime | None = None) -> date:
    """Return the current calendar date in Asia/Manila (UTC+8)."""
    return manila_now(now).date()


def utc_now_naive(now: datetime | None = None) -> datetime:
    """Return a timezone-naive UTC datetime matching database TIMESTAMP columns."""
    if now is None:
        return datetime.now(timezone.utc).replace(tzinfo=None)
    if now.tzinfo is None:
        return now
    return now.astimezone(timezone.utc).replace(tzinfo=None)


def manila_date_range_to_utc_naive(
    start_date: date,
    end_date: date,
) -> tuple[datetime, datetime]:
    """Convert an inclusive Manila calendar range [start_date, end_date]
    into a half-open [start_utc, end_utc_exclusive) range of UTC-naive datetimes.
    """
    start_utc = (
        datetime.combine(start_date, time.min, tzinfo=MANILA_TZ)
        .astimezone(timezone.utc)
        .replace(tzinfo=None)
    )
    end_utc_exclusive = (
        datetime.combine(end_date + timedelta(days=1), time.min, tzinfo=MANILA_TZ)
        .astimezone(timezone.utc)
        .replace(tzinfo=None)
    )
    return start_utc, end_utc_exclusive


def utc_naive_to_manila(dt: datetime | None) -> datetime | None:
    """Interpret a naive DB timestamp as UTC and convert it to Asia/Manila."""
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(MANILA_TZ)
