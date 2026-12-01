"""Clinic-coded eye/physiotherapy diagnosis reports.

These reports count only the ICD-10 rows explicitly saved with the eye/physio
clinic picker. They are intentionally separate from the all-source clinical
diagnosis reports and from the read-only source audits.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import date

from common.clinic_diagnoses import clinic_diagnoses_rows
from eyecare.models import EyeSession
from physiotherapy.models import PhysioSession
from reports.icd_diagnosis_aggregation import finalize_icd_frequency_report, increment_icd_counts


def _build_report(
    sessions,
    *,
    period_start: date,
    period_end: date,
    limit: int | None,
    page: int | None,
    page_size: int | None,
    search: str | None,
) -> dict:
    counts: dict[tuple[str, str], int] = defaultdict(int)
    total_sessions = 0
    uncoded_sessions = 0
    for session in sessions:
        total_sessions += 1
        rows = clinic_diagnoses_rows(getattr(session.order, "clinic_diagnoses", None))
        if not rows:
            uncoded_sessions += 1
            continue
        increment_icd_counts(counts, rows)

    data, summary = finalize_icd_frequency_report(
        counts,
        limit=limit,
        page=page,
        page_size=page_size,
        search=search,
    )
    summary["total_sessions"] = total_sessions
    summary["uncoded_sessions"] = uncoded_sessions

    return {
        "mode": "clinic_icd10",
        "period_start": period_start.isoformat(),
        "period_end": period_end.isoformat(),
        "data": data,
        "summary": summary,
    }


def build_eye_clinic_coded_diagnosis_report(
    period_start: date,
    period_end: date,
    *,
    limit: int | None = None,
    page: int | None = None,
    page_size: int | None = None,
    org_facility_id: int | None = None,
    search: str | None = None,
) -> dict:
    from common.report_period import filter_inclusive_date_range

    sessions = filter_inclusive_date_range(
        EyeSession.objects.filter(
            status="completed",
            order__patient__isnull=False,
        ),
        "completed_at",
        period_start,
        period_end,
    ).select_related("order").order_by("completed_at")
    if org_facility_id is not None:
        sessions = sessions.filter(order__location_clinic_id=org_facility_id)

    return _build_report(
        sessions,
        period_start=period_start,
        period_end=period_end,
        limit=limit,
        page=page,
        page_size=page_size,
        search=search,
    )


def build_physio_clinic_coded_diagnosis_report(
    period_start: date,
    period_end: date,
    *,
    limit: int | None = None,
    page: int | None = None,
    page_size: int | None = None,
    org_facility_id: int | None = None,
    search: str | None = None,
) -> dict:
    from common.report_period import filter_inclusive_date_range

    sessions = filter_inclusive_date_range(
        PhysioSession.objects.filter(
            status="completed",
            order__patient__isnull=False,
        ),
        "completed_at",
        period_start,
        period_end,
    ).select_related("order").order_by("completed_at")
    if org_facility_id is not None:
        sessions = sessions.filter(order__location_clinic_id=org_facility_id)

    return _build_report(
        sessions,
        period_start=period_start,
        period_end=period_end,
        limit=limit,
        page=page,
        page_size=page_size,
        search=search,
    )
