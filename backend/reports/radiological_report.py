"""Radiology study volumes by modality and location for MR radiological services report."""
from __future__ import annotations

from collections import defaultdict
from datetime import date

from django.db.models import DateField, OuterRef, Subquery

from common.order_location import location_clinic_name
from patients.models import Patient
from radiology.constants import LEGACY_OTHER_MODALITY_LABEL, OTHER_MODALITY_LABEL
from radiology.models import RadiologyStudy


def _study_location_from_values(
    *,
    order_location: str | None,
    session_location: str | None,
    visit_location: str | None,
    processing_clinic: str | None,
    legacy_clinic: str | None,
) -> str:
    """Resolve the clinic/location label from primitive order fields."""
    name = order_location or session_location or visit_location
    if name and name.strip():
        return name.strip()
    if (processing_clinic or "").strip():
        return processing_clinic.strip()
    legacy = (legacy_clinic or "").strip()
    if legacy:
        return legacy
    return "Unspecified"


def _study_location(study: RadiologyStudy) -> str:
    """Resolve clinic/location label — matches radiology order display where possible."""
    order = study.order
    if order is None:
        return "Unspecified"
    session = getattr(order, "consultation_session", None)
    processing = getattr(order, "processing_clinic", None)
    return _study_location_from_values(
        order_location=location_clinic_name(order),
        session_location=location_clinic_name(session),
        visit_location=location_clinic_name(getattr(order, "visit", None)),
        processing_clinic=processing.name if processing is not None else None,
        legacy_clinic=getattr(order, "clinic", None),
    )


def _modality_from_values(modality: str | None, procedure: str | None) -> str:
    """Report modality bucket — one row per modality + location, not per procedure."""
    modality = (modality or "").strip()
    if modality.lower() == LEGACY_OTHER_MODALITY_LABEL.lower():
        return OTHER_MODALITY_LABEL
    if modality.lower() == OTHER_MODALITY_LABEL.lower():
        return OTHER_MODALITY_LABEL
    if modality:
        return modality
    procedure = (procedure or "").strip()
    if procedure.lower() == LEGACY_OTHER_MODALITY_LABEL.lower():
        return OTHER_MODALITY_LABEL
    return procedure or "Unspecified"


def _study_modality(study: RadiologyStudy) -> str:
    return _modality_from_values(study.modality, study.procedure)


def build_radiological_report(period_start: date, period_end: date, org_facility_id: int | None = None) -> dict:
    history_studies = RadiologyStudy.objects.filter(order__patient__isnull=False)
    if org_facility_id is not None:
        history_studies = history_studies.filter(order__location_clinic_id=org_facility_id)
    history_studies = history_studies.select_related(
        "order__patient",
        "order__location_clinic",
        "order__processing_clinic",
        "order__consultation_session__location_clinic",
        "order__visit__location_clinic",
    )
    from common.report_period import filter_inclusive_date_range

    studies = filter_inclusive_date_range(
        history_studies, "created_at", period_start, period_end
    )
    total = studies.count()

    # Read only the columns the buckets need; loading full studies plus their
    # order/patient/clinic graph dominated this report's run time.
    study_rows = studies.values(
        "modality",
        "procedure",
        "order__location_clinic__name",
        "order__consultation_session__location_clinic__name",
        "order__visit__location_clinic__name",
        "order__processing_clinic__name",
        "order__clinic",
        "order__patient__gender",
    )

    buckets: dict[tuple[str, str], dict[str, int]] = defaultdict(
        lambda: {"count": 0, "male": 0, "female": 0}
    )
    for study in study_rows.iterator():
        modality = _modality_from_values(study["modality"], study["procedure"])
        location = _study_location_from_values(
            order_location=study["order__location_clinic__name"],
            session_location=study["order__consultation_session__location_clinic__name"],
            visit_location=study["order__visit__location_clinic__name"],
            processing_clinic=study["order__processing_clinic__name"],
            legacy_clinic=study["order__clinic"],
        )
        key = (modality, location)
        buckets[key]["count"] += 1
        gender = study["order__patient__gender"]
        if gender == "male":
            buckets[key]["male"] += 1
        elif gender == "female":
            buckets[key]["female"] += 1

    categories = []
    total_male = total_female = 0
    for (modality, location), counts in sorted(
        buckets.items(),
        key=lambda item: (-item[1]["count"], item[0][1], item[0][0]),
    ):
        count = counts["count"]
        male = counts["male"]
        female = counts["female"]
        total_male += male
        total_female += female
        categories.append(
            {
                "modality": modality,
                "location": location,
                "category": f"{modality} — {location}",
                "count": count,
                "male": male,
                "female": female,
                "percentage": round((count / total * 100) if total > 0 else 0, 1),
            }
        )

    for sn, row in enumerate(categories, start=1):
        row["sn"] = sn

    patient_ids = set(studies.values_list("order__patient_id", flat=True).distinct())
    patient_ids.discard(None)
    total_seen = len(patient_ids)

    first_time_patients = 0
    returning_patients = 0
    if period_start and period_end and patient_ids:
        first_study_date_subquery = history_studies.filter(
            order__patient=OuterRef("pk")
        ).order_by("created_at", "id").values("created_at__date")[:1]
        patients_qs = Patient.objects.filter(id__in=patient_ids).annotate(
            first_study_date=Subquery(first_study_date_subquery, output_field=DateField())
        )
        first_time_patients = patients_qs.filter(
            first_study_date__gte=period_start,
            first_study_date__lte=period_end,
        ).count()
        returning_patients = max(patients_qs.count() - first_time_patients, 0)

    return {
        "data": categories,
        "summary": {
            "grand_total": total,
            "total_male": total_male,
            "total_female": total_female,
            "first_time_patients": first_time_patients,
            "returning_patients": returning_patients,
            "total_unique_patients_seen": total_seen,
            "total_studies": total,
        },
    }
