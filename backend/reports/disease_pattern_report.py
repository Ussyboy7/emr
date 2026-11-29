"""ICD-10 disease pattern — one row per code + description from completed consultations."""
from __future__ import annotations

from datetime import date

from reports.icd_diagnosis_aggregation import (
    aggregate_diagnosis_lines,
    build_diagnosis_lines_queryset,
    finalize_icd_ranking_rows,
    merge_icd_period_reports,
    period_key,
)
from reports.period_compare import comparison_period_slices


def build_disease_pattern_report(
    period_start: date,
    period_end: date,
    *,
    limit: int | None = None,
    page: int | None = None,
    page_size: int | None = None,
    org_facility_id: int | None = None,
    search: str | None = None,
    group_by: str | None = None,
) -> dict:
    diagnosis_qs = build_diagnosis_lines_queryset(
        period_start,
        period_end,
        org_facility_id=org_facility_id,
        search=search,
    )
    all_rows = aggregate_diagnosis_lines(diagnosis_qs)
    data, summary = finalize_icd_ranking_rows(
        all_rows,
        limit=limit,
        page=page,
        page_size=page_size,
        group_by=group_by,
    )

    return {
        "mode": "icd10",
        "period_start": period_start.isoformat(),
        "period_end": period_end.isoformat(),
        "data": data,
        "summary": {
            **summary,
            "total_employee": sum(item["employee"] for item in all_rows),
            "total_non_employee": sum(item["non_employee"] for item in all_rows),
            "total_male": sum(item["male"] for item in all_rows),
            "total_female": sum(item["female"] for item in all_rows),
        },
    }


def build_disease_pattern_compared_report(
    period_start: date,
    period_end: date,
    *,
    periods: int = 3,
    limit: int | None = None,
    page: int | None = None,
    page_size: int | None = None,
    org_facility_id: int | None = None,
    search: str | None = None,
) -> dict:
    """ICD-10 codes compared across N consecutive periods ending at period_end."""
    if limit is not None:
        limit = max(1, min(int(limit), 1000))
    if page is not None:
        page = max(1, int(page))
    if page_size is not None:
        page_size = max(1, min(int(page_size), 100))
    period_slices = comparison_period_slices(period_start, period_end, periods)

    # No per-period limit: a code that falls outside the Top N of one month must
    # still carry its count for that month in the merged table. The limit is
    # applied to the merged ranking below.
    period_reports = [
        build_disease_pattern_report(
            p_start, p_end, org_facility_id=org_facility_id, search=search
        )
        for p_start, p_end, _ in period_slices
    ]
    period_labels = [label for _, _, label in period_slices]
    rows = merge_icd_period_reports(period_slices, period_reports)
    if limit is not None:
        rows = rows[:limit]
    total_count = len(rows)
    if page is not None and page_size is not None:
        start = (page - 1) * page_size
        end = start + page_size
        paginated = rows[start:end]
    else:
        paginated = rows

    return {
        "mode": "icd10_compared",
        "period_labels": period_labels,
        "data": paginated,
        "summary": {
            "distinct_icd10_codes": total_count,
            "ranking_count": total_count,
            "page": page,
            "page_size": page_size,
            "periods": [
                {
                    "key": period_key(p_start, p_end),
                    "label": label,
                    "period_start": p_start.isoformat(),
                    "period_end": p_end.isoformat(),
                    "grand_total": report["summary"]["grand_total"],
                }
                for (p_start, p_end, label), report in zip(period_slices, period_reports)
            ],
        },
    }
