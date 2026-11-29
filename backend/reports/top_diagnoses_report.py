"""Top ICD-10 diagnoses ranking from completed consultations.

A thin adapter over the shared ICD-10 ranking pipeline used by the Disease
Pattern report, so the two endpoints cannot drift apart on aggregation,
family grouping, limits, pagination, or summary counts.
"""
from __future__ import annotations

from datetime import date

from reports.icd_diagnosis_aggregation import (
    aggregate_diagnosis_lines,
    build_diagnosis_lines_queryset,
    finalize_icd_ranking_rows,
)

TOP_DIAGNOSES_SUMMARY_KEYS = (
    "total_diagnosis_lines",
    "distinct_icd10_codes",
    "ranking_count",
    "limit",
    "page",
    "page_size",
    "group_by",
    "grand_total",
)


def _to_top_diagnosis_row(row: dict) -> dict:
    """Map a shared ranking row to the Top Diagnoses row shape."""
    mapped = {
        "diagnosis": row["diagnosis"],
        "code": row["code"],
        "description": row["description"],
        "count": row["total"],
        "percentage": row["percentage"],
    }
    if "codes" in row:
        mapped["codes"] = row["codes"]
        mapped["codes_count"] = row["codes_count"]
    return mapped


def build_top_diagnoses_report(
    period_start: date,
    period_end: date,
    *,
    limit: int | None = 20,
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
        "data": [_to_top_diagnosis_row(row) for row in data],
        "summary": {key: summary[key] for key in TOP_DIAGNOSES_SUMMARY_KEYS},
    }
