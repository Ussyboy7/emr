"""Previous-period bounds for MR comparative reports."""
from __future__ import annotations

from datetime import date, timedelta

MONTH_LABEL_FORMAT = "%b %Y"


def previous_period_bounds(start: date, end: date) -> tuple[date, date]:
    """Return the immediately preceding period of the same inclusive length."""
    length_days = (end - start).days + 1
    prev_end = start - timedelta(days=1)
    prev_start = prev_end - timedelta(days=length_days - 1)
    return prev_start, prev_end


def pct_change(current: int, previous: int) -> float | None:
    if previous == 0:
        return None if current == 0 else 100.0
    return round((current - previous) / previous * 100, 1)


def _month_end(day: date) -> date:
    next_month = date(day.year + (day.month == 12), (day.month % 12) + 1, 1)
    return next_month - timedelta(days=1)


def _shift_months(day: date, months: int) -> date:
    """First day of the month ``months`` away from ``day``'s month."""
    index = day.year * 12 + (day.month - 1) + months
    return date(index // 12, index % 12 + 1, 1)


def is_whole_calendar_month(start: date, end: date) -> bool:
    """True when the inclusive range is exactly one calendar month."""
    return (
        start.day == 1
        and (start.year, start.month) == (end.year, end.month)
        and end.day == _month_end(end).day
    )


def comparison_period_slices(
    period_start: date,
    period_end: date,
    periods: int,
) -> list[tuple[date, date, str]]:
    """Return ``periods`` chronological slices ending at ``period_end``.

    A whole-calendar-month range steps back by calendar month, so November 2026
    with three periods yields September, October and November 2026. Any other
    range keeps equal-length day windows, labelled with their own start and end
    dates so two slices can never share a label (the comparison table indexes
    each period by label).
    """
    count = max(1, int(periods))
    slices: list[tuple[date, date, str]] = []

    if is_whole_calendar_month(period_start, period_end):
        for offset in range(count - 1, -1, -1):
            start = _shift_months(period_start, -offset)
            end = _month_end(start)
            slices.append((start, end, start.strftime(MONTH_LABEL_FORMAT).upper()))
        return slices

    length_days = (period_end - period_start).days + 1
    cursor_end = period_end
    for _ in range(count):
        start = cursor_end - timedelta(days=length_days - 1)
        label = f"{start:%d %b} – {cursor_end:%d %b %Y}".upper()
        slices.insert(0, (start, cursor_end, label))
        cursor_end = start - timedelta(days=1)
    return slices
