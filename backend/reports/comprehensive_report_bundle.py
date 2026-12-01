"""Bundled comprehensive MR report — all section reports in one payload."""
from __future__ import annotations

from datetime import date
from typing import Any, Callable

from django.db.models import QuerySet

from patients.models import Visit
from reports.attendance_statistics import build_attendance_statistics_report
from reports.attendance_summary_report import build_attendance_summary_report
from reports.disease_pattern_report import (
    build_disease_pattern_compared_report,
    build_disease_pattern_report,
)
from reports.eye_clinical_diagnosis import build_eye_clinical_diagnosis_report
from reports.lab_attendance_report import build_lab_attendance_report
from reports.observation_admissions import build_observation_admissions_report
from reports.physio_clinical_diagnosis import build_physio_clinical_diagnosis_report
from reports.radiological_report import build_radiological_report
from reports.referral_tracking_report import build_referral_tracking_report


def _attendance_history(org_facility_id: int | None = None) -> QuerySet:
    """Attendable visit history, scoped to one facility when given."""
    history = Visit.objects.filter(status__in=["completed", "in_progress"]).select_related("patient")
    if org_facility_id is not None:
        history = history.filter(location_clinic_id=org_facility_id)
    return history


def _lifecycle_summary(period_start: date, period_end: date, history: QuerySet) -> dict:
    period_visits = history.filter(date__gte=period_start, date__lte=period_end)
    total_seen = period_visits.values_list("patient_id", flat=True).distinct().count()
    return {
        "total_unique_patients_seen": total_seen,
        "total_visits": period_visits.count(),
    }


def _attendance_summary_section(period_start: date, period_end: date, org_facility_id: int | None) -> dict:
    history = _attendance_history(org_facility_id)
    return build_attendance_summary_report(
        period_start,
        period_end,
        history_queryset=history,
        lifecycle_summary=_lifecycle_summary(period_start, period_end, history),
    )


SectionBuilder = Callable[[date, date, "int | None"], dict[str, Any]]

# Every section is facility-scoped through the caller's org scope. Builders that
# take ``org_facility_id`` as their third positional argument are called by
# keyword so keyword-only builders behave identically.
SECTION_BUILDERS: list[tuple[str, str, SectionBuilder]] = [
    (
        "attendance_statistics",
        "BTMC Attendance Statistics",
        lambda s, e, org: build_attendance_statistics_report(
            start_date=s, end_date=e, org_facility_id=org
        ),
    ),
    ("attendance_summary", "Attendance Summary (Current vs Previous)", _attendance_summary_section),
    (
        "laboratory_attendance",
        "Laboratory Attendance",
        lambda s, e, org: build_lab_attendance_report(s, e, org_facility_id=org),
    ),
    (
        "radiological_services",
        "Radiological Services",
        lambda s, e, org: build_radiological_report(s, e, org_facility_id=org),
    ),
    (
        "observation_admissions",
        "Patients Placed on Observation",
        lambda s, e, org: build_observation_admissions_report(s, e, org_facility_id=org),
    ),
    (
        "referral_tracking",
        "Referrals to Retainership Hospitals",
        lambda s, e, org: build_referral_tracking_report(s, e, org_facility_id=org),
    ),
    (
        "physio_clinical_diagnosis",
        "Physiotherapy Clinical Diagnosis (Legacy)",
        lambda s, e, org: build_physio_clinical_diagnosis_report(s, e, org_facility_id=org),
    ),
    (
        "eye_clinical_diagnosis",
        "Ophthalmology Clinical Diagnosis (Legacy)",
        lambda s, e, org: build_eye_clinical_diagnosis_report(s, e, org_facility_id=org),
    ),
    (
        "disease_pattern",
        "Disease Pattern (ICD-10)",
        lambda s, e, org: build_disease_pattern_report(s, e, org_facility_id=org),
    ),
    (
        "disease_pattern_compared",
        "Disease Pattern Compared",
        lambda s, e, org: build_disease_pattern_compared_report(
            s, e, periods=3, org_facility_id=org
        ),
    ),
]


def build_comprehensive_report_bundle(
    period_start: date,
    period_end: date,
    org_facility_id: int | None = None,
) -> dict:
    sections: list[dict[str, Any]] = []
    for key, title, builder in SECTION_BUILDERS:
        try:
            payload = builder(period_start, period_end, org_facility_id)
        except Exception as exc:
            payload = {"error": str(exc)}
        sections.append({"key": key, "title": title, "report": payload})

    return {
        "period_start": period_start.isoformat(),
        "period_end": period_end.isoformat(),
        "title": "Comprehensive Report",
        "sections": sections,
        "section_count": len(sections),
    }
