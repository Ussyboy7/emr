"""Patient register demographics — full active register or registrations in period."""
from __future__ import annotations

from datetime import date

from django.db.models import Count, Q, Value
from django.db.models.functions import ExtractYear
from django.utils import timezone

from patients.models import Patient
from reports.patient_buckets import CATEGORY_KEYS, category_filter

# Display labels per bucket, matching the MR category wording on this page.
_BUCKET_LABELS = {
    "officers": "Officers",
    "staff": "Staff",
    "employee_dependants": "Employee Dependents",
    "retirees": "Retirees",
    "retiree_dependents": "Retiree Dependents",
    "non_npa": "Non-NPA",
}

GENDER_ROWS = [
    ("male", "Male"),
    ("female", "Female"),
    ("other", "Other"),
]

AGE_ROWS = [
    ("0-18", Q(age__gte=0, age__lte=18)),
    ("19-35", Q(age__gte=19, age__lte=35)),
    ("36-50", Q(age__gte=36, age__lte=50)),
    ("51-65", Q(age__gte=51, age__lte=65)),
    ("65+", Q(age__gt=65)),
]


def _pct(count: int, total: int) -> float:
    return round((count / total * 100) if total > 0 else 0, 1)


def _patient_cohort(*, all_time: bool, period_start: date, period_end: date):
    from common.report_period import filter_inclusive_date_range

    base = Patient.objects.filter(is_active=True)
    if all_time:
        return base, "active_register"
    return filter_inclusive_date_range(
        base, "created_at", period_start, period_end
    ), "registered_in_period"


def build_patient_demographics_report(
    period_start: date,
    period_end: date,
    *,
    all_time: bool,
) -> dict:
    today = timezone.localdate()
    cohort, cohort_mode = _patient_cohort(
        all_time=all_time,
        period_start=period_start,
        period_end=period_end,
    )
    aged = cohort.annotate(age=ExtractYear(Value(today)) - ExtractYear("date_of_birth"))

    # One conditional aggregate answers every category / gender / age bucket.
    aggregates: dict[str, Count] = {"total": Count("id")}
    for key in CATEGORY_KEYS:
        aggregates[f"cat_{key}"] = Count("id", filter=category_filter(key))
    for key, _ in GENDER_ROWS:
        aggregates[f"gender_{key}"] = Count("id", filter=Q(gender=key))
    for key, filt in AGE_ROWS:
        aggregates[f"age_{key}"] = Count("id", filter=filt)
    for choice, _ in Patient.CATEGORY_CHOICES:
        aggregates[f"raw_{choice}"] = Count("id", filter=Q(category=choice))
    counts = aged.aggregate(**aggregates)

    total = counts["total"]
    male = counts["gender_male"]
    female = counts["gender_female"]
    other = counts["gender_other"]

    category_breakdown = []
    categorized = 0
    for sn, key in enumerate(CATEGORY_KEYS, start=1):
        count = counts[f"cat_{key}"]
        categorized += count
        category_breakdown.append(
            {
                "sn": sn,
                "category": _BUCKET_LABELS[key],
                "count": count,
                "percentage": _pct(count, total),
            }
        )
    other_count = total - categorized
    if other_count > 0:
        category_breakdown.append(
            {
                "sn": len(category_breakdown) + 1,
                "category": "Other",
                "count": other_count,
                "percentage": _pct(other_count, total),
            }
        )

    employees = counts["cat_officers"] + counts["cat_staff"]

    gender_breakdown = []
    for key, label in GENDER_ROWS:
        count = counts[f"gender_{key}"]
        if count > 0:
            gender_breakdown.append(
                {"key": key, "label": label, "count": count, "percentage": _pct(count, total)}
            )
    gender_unknown = total - male - female - other
    if gender_unknown > 0:
        gender_breakdown.append(
            {
                "key": "unknown",
                "label": "Not recorded",
                "count": gender_unknown,
                "percentage": _pct(gender_unknown, total),
            }
        )

    age_breakdown = []
    age_assigned = 0
    for key, _ in AGE_ROWS:
        count = counts[f"age_{key}"]
        age_assigned += count
        age_breakdown.append(
            {"key": key, "label": key.replace("-", "–"), "count": count, "percentage": _pct(count, total)}
        )
    age_unknown = total - age_assigned
    if age_unknown > 0:
        age_breakdown.append(
            {
                "key": "unknown",
                "label": "Unknown",
                "count": age_unknown,
                "percentage": _pct(age_unknown, total),
            }
        )

    blood_counts = {
        row["blood_group"]: row["count"]
        for row in cohort.values("blood_group").annotate(count=Count("id"))
        if row["blood_group"]
    }
    blood_breakdown = []
    recorded_blood = 0
    for bg, _ in Patient.BLOOD_GROUP_CHOICES:
        count = blood_counts.get(bg, 0)
        if count > 0:
            recorded_blood += count
            blood_breakdown.append({"label": bg, "count": count, "percentage": _pct(count, total)})
    not_recorded_blood = total - recorded_blood
    if not_recorded_blood > 0:
        blood_breakdown.append(
            {
                "label": "Not recorded",
                "count": not_recorded_blood,
                "percentage": _pct(not_recorded_blood, total),
            }
        )

    return {
        "cohort_mode": cohort_mode,
        "period_start": period_start.isoformat(),
        "period_end": period_end.isoformat(),
        "summary": {
            "total_patients": total,
            "total_employees": employees,
            "total_non_employees": total - employees,
            "total_male": male,
            "total_female": female,
            "blood_group_recorded": recorded_blood,
        },
        "category_breakdown": category_breakdown,
        "gender_breakdown": gender_breakdown,
        "age_breakdown": age_breakdown,
        "blood_group_breakdown": blood_breakdown,
        "by_category": {choice: counts[f"raw_{choice}"] for choice, _ in Patient.CATEGORY_CHOICES},
        "by_gender": {key: counts[f"gender_{key}"] for key, _ in GENDER_ROWS},
        "by_age_group": {key: counts[f"age_{key}"] for key, _ in AGE_ROWS},
        "by_blood_group": {
            bg: blood_counts.get(bg, 0) for bg, _ in Patient.BLOOD_GROUP_CHOICES
        },
        "total_patients": total,
    }
