"""Pharmacy waiting-time metrics from recorded prescription timestamps.

The source of truth is the prescription lifecycle:

    prescribed_at -> dispensing_started_at -> dispensed_at

``prescribed_at`` is when the order reached the pharmacy queue,
``dispensing_started_at`` is when a pharmacist first opened it to dispense, and
``dispensed_at`` is when the order was completed.  No timestamps are estimated:
legacy orders without a dispensing start still count towards total turnaround,
but are excluded from queue and active-dispensing averages.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from math import ceil
from statistics import median
from typing import Iterable, Literal

from django.db.models import OuterRef, Q, Subquery
from django.utils import timezone

from accounts.models import User
from common.report_period import filter_inclusive_date_range
from pharmacy.models import Dispense, Prescription

GroupBy = Literal["day", "week", "month"]

GROUP_BY_LABELS: dict[str, str] = {
    "day": "Daily",
    "week": "Weekly",
    "month": "Monthly",
}

CURRENT_QUEUE_STATUSES = ("pending", "dispensing")
BACKLOG_STATUSES = ("pending", "dispensing", "partially_dispensed")
CURRENT_QUEUE_WINDOW_HOURS = 24
DEFAULT_TARGET_MINUTES = 30


def _minutes_between(start: datetime | None, end: datetime | None) -> float | None:
    if start is None or end is None:
        return None
    return (end - start).total_seconds() / 60


def _round(value: float | None) -> float | None:
    return round(value, 1) if value is not None else None


def _percentile(sorted_values: list[float], percentile: int) -> float | None:
    """Nearest-rank percentile for a small analytics payload."""
    if not sorted_values:
        return None
    index = max(0, ceil(len(sorted_values) * percentile / 100) - 1)
    return sorted_values[index]


def _duration_stats(values: Iterable[float]) -> dict[str, float | int | None]:
    clean = sorted(value for value in values if value is not None and value >= 0)
    if not clean:
        return {
            "average": None,
            "median": None,
            "p90": None,
            "longest": None,
        }
    return {
        "average": _round(sum(clean) / len(clean)),
        "median": _round(median(clean)),
        "p90": _round(_percentile(clean, 90)),
        "longest": _round(clean[-1]),
    }


def _metrics(
    total_waits: Iterable[float],
    queue_waits: Iterable[float],
    dispensing_waits: Iterable[float],
    *,
    target_minutes: int,
) -> dict:
    total_waits = list(total_waits)
    queue_waits = list(queue_waits)
    dispensing_waits = list(dispensing_waits)
    total = _duration_stats(total_waits)
    queue = _duration_stats(queue_waits)
    dispensing = _duration_stats(dispensing_waits)

    measured_total = sum(1 for value in total_waits if value is not None and value >= 0)
    within_target = sum(
        1 for value in total_waits if value is not None and 0 <= value <= target_minutes
    )
    measured_queue = sum(1 for value in queue_waits if value is not None and value >= 0)
    measured_dispensing = sum(
        1 for value in dispensing_waits if value is not None and value >= 0
    )

    return {
        "measured_total": measured_total,
        "average_total_minutes": total["average"],
        "median_total_minutes": total["median"],
        "p90_total_minutes": total["p90"],
        "longest_total_minutes": total["longest"],
        "measured_queue": measured_queue,
        "average_queue_minutes": queue["average"],
        "median_queue_minutes": queue["median"],
        "p90_queue_minutes": queue["p90"],
        "measured_dispensing": measured_dispensing,
        "average_dispensing_minutes": dispensing["average"],
        "median_dispensing_minutes": dispensing["median"],
        "p90_dispensing_minutes": dispensing["p90"],
        "within_target": within_target,
        "within_target_percentage": (
            _round(within_target / measured_total * 100) if measured_total else None
        ),
    }


def _bucket_start(dt: datetime, group_by: GroupBy) -> date:
    local_date = timezone.localtime(dt).date()
    if group_by == "week":
        return local_date - timedelta(days=local_date.weekday())
    if group_by == "month":
        return local_date.replace(day=1)
    return local_date


def _period_label(day: date, group_by: GroupBy) -> str:
    if group_by == "day":
        return day.strftime("%d %b %Y")
    if group_by == "week":
        end = day + timedelta(days=6)
        return f"{day.strftime('%d %b')} – {end.strftime('%d %b %Y')}"
    return day.strftime("%B %Y")


def _apply_facility_scope(qs, *, org_facility_id=None, facility_scope=None):
    """Apply the report's facility id or the request's resolved scope sentinel."""
    if org_facility_id is not None:
        return qs.filter(location_clinic_id=org_facility_id)
    if facility_scope is not None:
        from common.mixins import SCOPE_ALL, SCOPE_UNASSIGNED

        if facility_scope == SCOPE_ALL:
            return qs
        if facility_scope == SCOPE_UNASSIGNED:
            return qs.filter(location_clinic__isnull=True)
        return qs.filter(location_clinic=facility_scope)
    return qs


def _wait_stats(rows, *, as_of: datetime, min_age_minutes: float = 0) -> dict:
    """Age summary and status counts for a live prescription cohort."""
    ages: list[float] = []
    by_status = {status: 0 for status in BACKLOG_STATUSES}
    for status, prescribed_at in rows:
        if prescribed_at is None:
            continue
        age = _minutes_between(prescribed_at, as_of)
        if age is None or age < min_age_minutes:
            continue
        ages.append(age)
        by_status[status] = by_status.get(status, 0) + 1
    return {
        "active_prescriptions": len(ages),
        "average_wait_minutes": (
            _round(sum(ages) / len(ages)) if ages else None
        ),
        "longest_wait_minutes": _round(max(ages)) if ages else None,
        "over_30_days": sum(1 for age in ages if age >= 30 * 24 * 60),
        "by_status": {status: count for status, count in by_status.items() if count},
    }


def _pharmacist_for_row(row, users_by_id: dict[int, User]) -> tuple[int | None, str]:
    """Attribute a completed order to the pharmacist who recorded its last line.

    The lock owner is the fallback for orders completed without a dispense row
    (for example, a manual completion).
    """
    last_user_id = getattr(row, "last_dispensed_by_id", None)
    if last_user_id:
        user = users_by_id.get(last_user_id)
        if user is not None:
            return user.pk, user.get_full_name() or user.username
        return last_user_id, f"Pharmacist #{last_user_id}"

    owner = getattr(row, "dispensing_by", None)
    if owner is not None:
        return owner.pk, owner.get_full_name() or owner.username

    return None, "Unassigned / legacy"


def build_pharmacy_waiting_time_report(
    *,
    start_date: date,
    end_date: date,
    org_facility_id: int | None = None,
    facility_scope=None,
    group_by: str = "month",
    target_minutes: int = DEFAULT_TARGET_MINUTES,
    now: datetime | None = None,
    current_queue_hours: int = CURRENT_QUEUE_WINDOW_HOURS,
) -> dict:
    """Build waiting-time KPIs for prescriptions completed in the period.

    Completion is attributed by ``dispensed_at``. Total wait is measured from
    the original prescription time, so an order written before the report
    period but completed inside it is included.
    """
    if group_by not in ("day", "week", "month"):
        group_by = "month"
    if target_minutes <= 0:
        target_minutes = DEFAULT_TARGET_MINUTES

    latest_dispense = (
        Dispense.objects.filter(prescription_id=OuterRef("pk"))
        .order_by("-dispensed_at", "-id")
    )
    completed = Prescription.objects.filter(
        status="dispensed",
        prescribed_at__isnull=False,
        dispensed_at__isnull=False,
    )
    completed = filter_inclusive_date_range(
        completed, "dispensed_at", start_date, end_date
    )
    completed = _apply_facility_scope(
        completed,
        org_facility_id=org_facility_id,
        facility_scope=facility_scope,
    )
    completed = completed.select_related("dispensing_by").annotate(
        last_dispensed_by_id=Subquery(
            latest_dispense.values("dispensed_by_id")[:1]
        )
    )

    rows = list(completed)
    users_by_id = User.objects.in_bulk(
        {
            row.last_dispensed_by_id
            for row in rows
            if getattr(row, "last_dispensed_by_id", None)
        }
    )

    total_waits: list[float] = []
    queue_waits: list[float] = []
    dispensing_waits: list[float] = []
    buckets: dict[date, dict] = {}
    pharmacists: dict[tuple[int | None, str], dict] = {}

    for row in rows:
        total_wait = _minutes_between(row.prescribed_at, row.dispensed_at)
        queue_wait = _minutes_between(row.prescribed_at, row.dispensing_started_at)
        dispensing_wait = _minutes_between(
            row.dispensing_started_at, row.dispensed_at
        )

        # Negative durations indicate bad legacy data; the commission record is
        # still counted in the completed total but not in time averages.
        if total_wait is not None and total_wait >= 0:
            total_waits.append(total_wait)
        if queue_wait is not None and queue_wait >= 0:
            queue_waits.append(queue_wait)
        if dispensing_wait is not None and dispensing_wait >= 0:
            dispensing_waits.append(dispensing_wait)

        bucket_day = _bucket_start(row.dispensed_at, group_by)
        bucket = buckets.setdefault(
            bucket_day,
            {
                "completed": 0,
                "total": [],
                "queue": [],
                "dispensing": [],
            },
        )
        bucket["completed"] += 1
        if total_wait is not None and total_wait >= 0:
            bucket["total"].append(total_wait)
        if queue_wait is not None and queue_wait >= 0:
            bucket["queue"].append(queue_wait)
        if dispensing_wait is not None and dispensing_wait >= 0:
            bucket["dispensing"].append(dispensing_wait)

        pharmacist_id, pharmacist_name = _pharmacist_for_row(row, users_by_id)
        pharmacist = pharmacists.setdefault(
            (pharmacist_id, pharmacist_name),
            {
                "pharmacist_id": pharmacist_id,
                "pharmacist": pharmacist_name,
                "completed": 0,
                "total": [],
                "queue": [],
                "dispensing": [],
            },
        )
        pharmacist["completed"] += 1
        if total_wait is not None and total_wait >= 0:
            pharmacist["total"].append(total_wait)
        if queue_wait is not None and queue_wait >= 0:
            pharmacist["queue"].append(queue_wait)
        if dispensing_wait is not None and dispensing_wait >= 0:
            pharmacist["dispensing"].append(dispensing_wait)

    period_data = []
    for index, (bucket_day, bucket) in enumerate(sorted(buckets.items()), start=1):
        period_data.append(
            {
                "sn": index,
                "period_label": _period_label(bucket_day, group_by),
                "completed": bucket["completed"],
                **_metrics(
                    bucket["total"],
                    bucket["queue"],
                    bucket["dispensing"],
                    target_minutes=target_minutes,
                ),
            }
        )

    by_pharmacist = []
    for pharmacist in sorted(
        pharmacists.values(),
        key=lambda item: (-item["completed"], item["pharmacist"].lower()),
    ):
        by_pharmacist.append(
            {
                "pharmacist_id": pharmacist["pharmacist_id"],
                "pharmacist": pharmacist["pharmacist"],
                "completed": pharmacist["completed"],
                **_metrics(
                    pharmacist["total"],
                    pharmacist["queue"],
                    pharmacist["dispensing"],
                    target_minutes=target_minutes,
                ),
            }
        )

    # Queues are live operational snapshots, deliberately not filtered by the
    # report period: they answer "who is waiting now?" and "what is stuck?".
    as_of = now or timezone.now()
    queue_window_hours = max(1, int(current_queue_hours))
    queue_cutoff = as_of - timedelta(hours=queue_window_hours)

    recent = Prescription.objects.filter(
        status__in=CURRENT_QUEUE_STATUSES,
        prescribed_at__gte=queue_cutoff,
        prescribed_at__lte=as_of,
    )
    recent = _apply_facility_scope(
        recent,
        org_facility_id=org_facility_id,
        facility_scope=facility_scope,
    )
    current_queue = {
        "as_of": as_of.isoformat(),
        "window_hours": queue_window_hours,
        **_wait_stats(
            recent.values_list("status", "prescribed_at"),
            as_of=as_of,
        ),
    }

    # Backlog is everything still open outside the current queue: every
    # partially dispensed order, plus pending/dispensing orders older than the
    # current-queue window.
    backlog = Prescription.objects.filter(
        Q(status="partially_dispensed")
        | Q(
            status__in=CURRENT_QUEUE_STATUSES,
            prescribed_at__lt=queue_cutoff,
        ),
        prescribed_at__isnull=False,
    )
    backlog = _apply_facility_scope(
        backlog,
        org_facility_id=org_facility_id,
        facility_scope=facility_scope,
    )
    backlog_stats = {
        "as_of": as_of.isoformat(),
        "window_hours": queue_window_hours,
        **_wait_stats(
            backlog.values_list("status", "prescribed_at"),
            as_of=as_of,
        ),
    }

    return {
        "period_start": start_date.isoformat(),
        "period_end": end_date.isoformat(),
        "group_by": group_by,
        "group_by_label": GROUP_BY_LABELS[group_by],
        "target_minutes": target_minutes,
        "summary": {
            "completed_prescriptions": len(rows),
            **_metrics(
                total_waits,
                queue_waits,
                dispensing_waits,
                target_minutes=target_minutes,
            ),
        },
        "data": period_data,
        "by_pharmacist": by_pharmacist,
        "current_queue": current_queue,
        "backlog": backlog_stats,
        "methodology": {
            "total_wait": "prescribed_at → dispensed_at (order received to fully dispensed)",
            "queue_wait": "prescribed_at → dispensing_started_at (wait before a pharmacist starts)",
            "dispensing_time": "dispensing_started_at → dispensed_at (active dispensing)",
            "target": f"Completed orders with total wait at or under {target_minutes} minutes.",
            "legacy_note": (
                "Orders without dispensing_started_at still count towards total wait, "
                "but are excluded from queue-wait and dispensing-time averages."
            ),
            "current_queue_note": (
                f"Current queue covers pending or dispensing orders prescribed in the "
                f"last {queue_window_hours} hours. It is a live snapshot, not limited by "
                f"the report period."
            ),
            "backlog_note": (
                "Backlog covers every partially dispensed order, plus pending or "
                "dispensing orders older than the current-queue window. It is a live "
                "snapshot, not limited by the report period."
            ),
            "dispensing_start_note": (
                "dispensing_started_at is recorded when the pharmacist claims the "
                "dispense lock and opens the dispense modal."
            ),
            "attribution": (
                "A completed order is attributed to the pharmacist who recorded its "
                "last dispense line, falling back to the dispense lock owner."
            ),
        },
    }
