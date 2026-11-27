"""Attendance summary by patient category with optional period comparison."""
from __future__ import annotations

from datetime import date

from django.db.models import Count, Q, QuerySet

from patients.models import Visit
from reports.period_compare import pct_change, previous_period_bounds

# (key, row filter) pairs mirroring the original per-category querysets.
_CATEGORY_FILTERS = (
    (
        "officers",
        Q(patient__category="employee") & Q(patient__employee_type__icontains="officer"),
    ),
    (
        "staff",
        Q(patient__category="employee") & ~Q(patient__employee_type__icontains="officer"),
    ),
    (
        "emp_dep",
        Q(patient__category="dependent") & Q(patient__dependent_type__icontains="employee"),
    ),
    (
        "ret_dep",
        Q(patient__category="dependent") & Q(patient__dependent_type__icontains="retiree"),
    ),
    ("nonnpa", Q(patient__category="nonnpa")),
    ("retiree", Q(patient__category="retiree")),
)


def _distinct_counts_by_category(visits_queryset: QuerySet) -> dict[str, tuple[int, int, int]]:
    """Distinct patient counts per category and gender in one query.

    This used to run three COUNT queries per category (18 per period, twice
    for the current/previous comparison), which made attendance the heaviest
    section of the comprehensive report.
    """
    aggregates = {}
    for key, row_filter in _CATEGORY_FILTERS:
        aggregates[f"{key}_male"] = Count(
            "patient", filter=row_filter & Q(patient__gender="male"), distinct=True
        )
        aggregates[f"{key}_female"] = Count(
            "patient", filter=row_filter & Q(patient__gender="female"), distinct=True
        )
        aggregates[f"{key}_total"] = Count("patient", filter=row_filter, distinct=True)

    counted = visits_queryset.aggregate(**aggregates)
    return {
        key: (counted[f"{key}_male"], counted[f"{key}_female"], counted[f"{key}_total"])
        for key, _ in _CATEGORY_FILTERS
    }


def build_attendance_summary_for_visits(visits_queryset: QuerySet) -> dict:
    counts = _distinct_counts_by_category(visits_queryset)
    officers_male, officers_female, officers_count = counts["officers"]
    staff_male, staff_female, staff_count = counts["staff"]
    emp_dep_male, emp_dep_female, emp_dep_count = counts["emp_dep"]
    ret_dep_male, ret_dep_female, ret_dep_count = counts["ret_dep"]
    nonnpa_male, nonnpa_female, nonnpa_count = counts["nonnpa"]
    retiree_male, retiree_female, retiree_count = counts["retiree"]

    total_employee = officers_count + staff_count
    total_non_employee = emp_dep_count + ret_dep_count + nonnpa_count + retiree_count
    grand_total = total_employee + total_non_employee
    total_male = officers_male + staff_male + emp_dep_male + ret_dep_male + nonnpa_male + retiree_male
    total_female = (
        officers_female + staff_female + emp_dep_female + ret_dep_female + nonnpa_female + retiree_female
    )

    categories = [
        {
            "key": "officers",
            "sn": 1,
            "category": "Officers",
            "employee": officers_count,
            "non_employee": 0,
            "male": officers_male,
            "female": officers_female,
            "total": officers_count,
            "percentage": round((officers_count / grand_total * 100) if grand_total > 0 else 0, 1),
        },
        {
            "key": "staff",
            "sn": 2,
            "category": "Staff",
            "employee": staff_count,
            "non_employee": 0,
            "male": staff_male,
            "female": staff_female,
            "total": staff_count,
            "percentage": round((staff_count / grand_total * 100) if grand_total > 0 else 0, 1),
        },
        {
            "key": "employee_dependants",
            "sn": 3,
            "category": "Employee Dependants",
            "employee": 0,
            "non_employee": emp_dep_count,
            "male": emp_dep_male,
            "female": emp_dep_female,
            "total": emp_dep_count,
            "percentage": round((emp_dep_count / grand_total * 100) if grand_total > 0 else 0, 1),
        },
        {
            "key": "retirees",
            "sn": 4,
            "category": "Retirees",
            "employee": 0,
            "non_employee": retiree_count,
            "male": retiree_male,
            "female": retiree_female,
            "total": retiree_count,
            "percentage": round((retiree_count / grand_total * 100) if grand_total > 0 else 0, 1),
        },
        {
            "key": "retiree_dependents",
            "sn": 5,
            "category": "Retiree Dependents",
            "employee": 0,
            "non_employee": ret_dep_count,
            "male": ret_dep_male,
            "female": ret_dep_female,
            "total": ret_dep_count,
            "percentage": round((ret_dep_count / grand_total * 100) if grand_total > 0 else 0, 1),
        },
        {
            "key": "non_npa",
            "sn": 6,
            "category": "Non NPA",
            "employee": 0,
            "non_employee": nonnpa_count,
            "male": nonnpa_male,
            "female": nonnpa_female,
            "total": nonnpa_count,
            "percentage": round((nonnpa_count / grand_total * 100) if grand_total > 0 else 0, 1),
        },
    ]

    return {
        "data": categories,
        "summary": {
            "total_employee": total_employee,
            "total_non_employee": total_non_employee,
            "total_male": total_male,
            "total_female": total_female,
            "grand_total": grand_total,
        },
    }


def build_attendance_summary_report(
    period_start: date,
    period_end: date,
    *,
    history_queryset: QuerySet | None = None,
    lifecycle_summary: dict | None = None,
    include_compare: bool = True,
) -> dict:
    if history_queryset is None:
        history_queryset = Visit.objects.filter(status__in=["completed", "in_progress"]).select_related(
            "patient"
        )

    current_visits = history_queryset.filter(date__gte=period_start, date__lte=period_end)
    current = build_attendance_summary_for_visits(current_visits)

    report = {
        "period_start": period_start.isoformat(),
        "period_end": period_end.isoformat(),
        "data": current["data"],
        "summary": {**(lifecycle_summary or {}), **current["summary"]},
    }

    if not include_compare:
        return report

    prev_start, prev_end = previous_period_bounds(period_start, period_end)
    previous_visits = history_queryset.filter(date__gte=prev_start, date__lte=prev_end)
    previous = build_attendance_summary_for_visits(previous_visits)

    prev_by_key = {row["key"]: row for row in previous["data"]}
    compare_rows = []
    for row in current["data"]:
        prev_total = prev_by_key.get(row["key"], {}).get("total", 0)
        change = pct_change(row["total"], prev_total)
        compare_rows.append(
            {
                **row,
                "previous_total": prev_total,
                "change_percent": change,
            }
        )

    report["previous_period"] = {
        "period_start": prev_start.isoformat(),
        "period_end": prev_end.isoformat(),
        "grand_total": previous["summary"]["grand_total"],
    }
    report["data"] = compare_rows
    report["summary"]["previous_grand_total"] = previous["summary"]["grand_total"]
    report["summary"]["grand_total_change_percent"] = pct_change(
        current["summary"]["grand_total"],
        previous["summary"]["grand_total"],
    )
    return report
