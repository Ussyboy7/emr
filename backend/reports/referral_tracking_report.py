"""Referral volume and retainership hospital pivot for MR reports."""
from __future__ import annotations

import re
from collections import defaultdict
from datetime import date

from consultation.models import Referral

STATUS_LABELS = {
    "draft": "Draft",
    "submitted_to_records": "Submitted to Records",
    "records_review": "Records Review",
    "returned_for_correction": "Returned for Correction",
    "approved_for_forms": "Records acknowledged",
    "closed": "Closed",
    "cancelled": "Cancelled",
}

FACILITY_TYPE_LABELS = {
    "internal": "Internal",
    "external": "External",
    "specialist": "Specialist",
}

LEGACY_STATUS_MAP = {
    "sent": "submitted_to_records",
    "accepted": "records_review",
    "scheduled": "approved_for_forms",
    "completed": "closed",
}

CANCELLED_STATUSES = ("cancelled",)


def _pct(count: int, total: int) -> float:
    return round((count / total * 100) if total > 0 else 0, 1)


def _canonical_status(status: str) -> str:
    return LEGACY_STATUS_MAP.get(status, status)


def _status_filter_keys(canonical: str) -> tuple[str, ...]:
    keys = [canonical]
    for legacy, mapped in LEGACY_STATUS_MAP.items():
        if mapped == canonical:
            keys.append(legacy)
    return tuple(keys)


def normalize_facility_text(name: str | None) -> str:
    """Canonical key for free-typed facility names.

    Merges case, spacing and punctuation variants ("Mari Gold hosspital" and
    "MARI GOLD HOSPITAL" collapse) but never merges genuinely different names.
    Registered partners are matched by id, not by this key.
    """
    cleaned = re.sub(r"[^a-z0-9 ]+", " ", (name or "").lower())
    return " ".join(cleaned.split())


def _facility_display_name(referral: Referral) -> str:
    if referral.facility_partner_id and referral.facility_partner:
        return referral.facility_partner.name
    return (referral.facility or "").strip() or "Unregistered facility"


def _facility_key(referral: Referral) -> tuple[str, str]:
    """Grouping key: registered partner id first, normalised text otherwise."""
    if referral.facility_partner_id:
        return ("partner", str(referral.facility_partner_id))
    text = normalize_facility_text(referral.facility)
    return ("text", text) if text else ("none", "")


class _ReferralNewness:
    """Classify referrals as new vs follow-up from a single history query.

    ``_is_new_referral`` answered the same question with one query per row,
    which dominated the report (~56 queries for a single month). This index
    loads every non-cancelled earlier referral for the patients involved once
    and then answers each row in memory.
    """

    def __init__(self, referrals, org_facility_id: int | None = None):
        self._partner_times: dict[tuple[int, int], list] = defaultdict(list)
        self._name_times: dict[tuple[str, ...], list] = defaultdict(list)

        patient_ids = {r.patient_id for r in referrals if r.patient_id is not None}
        if not patient_ids:
            return

        history = Referral.objects.filter(patient_id__in=patient_ids)
        if org_facility_id is not None:
            history = history.filter(visit__location_clinic_id=org_facility_id)
        rows = history.exclude(status__in=CANCELLED_STATUSES).values(
            "patient_id",
            "facility_partner_id",
            "facility",
            "facility_partner__name",
            "referred_at",
        )
        for row in rows:
            referred_at = row["referred_at"]
            if referred_at is None:
                continue
            patient_id = row["patient_id"]
            if row["facility_partner_id"]:
                self._partner_times[(patient_id, row["facility_partner_id"])].append(referred_at)
            for raw_name in (row["facility"], row["facility_partner__name"]):
                key = normalize_facility_text(raw_name)
                if key:
                    self._name_times[(patient_id, key)].append(referred_at)

        # Only the earliest earlier referral matters; keep the lists sorted so
        # each classification is a single comparison.
        for times in self._partner_times.values():
            times.sort()
        for times in self._name_times.values():
            times.sort()

    def is_new(self, referral: Referral) -> bool:
        """True when no non-cancelled earlier referral matches patient + facility.

        A registered partner matches by id and by normalised name, so a
text-only history entry still suppresses a later "new" referral.
        """
        if referral.patient_id is None:
            return True
        candidates: list[tuple] = []
        if referral.facility_partner_id:
            candidates.append((referral.patient_id, referral.facility_partner_id))
        name_keys = {
            normalize_facility_text(referral.facility),
            normalize_facility_text(
                referral.facility_partner.name if referral.facility_partner_id else None
            ),
        }
        for key in name_keys:
            if key:
                candidates.append((referral.patient_id, key))
        if not candidates:
            return True
        for candidate in candidates:
            times = self._partner_times.get(candidate) or self._name_times.get(candidate)
            if times and times[0] < referral.referred_at:
                return False
        return True


def _is_new_referral(referral: Referral, org_facility_id: int | None = None) -> bool:
    """First referral for patient + registered facility before this row's date."""
    return _ReferralNewness([referral], org_facility_id=org_facility_id).is_new(referral)


def build_retainership_pivot(
    period_start: date, period_end: date, org_facility_id: int | None = None
) -> list[dict]:
    from common.report_period import filter_inclusive_date_range

    referrals = (
        filter_inclusive_date_range(
            Referral.objects.filter(patient__isnull=False),
            "referred_at",
            period_start,
            period_end,
        )
        .exclude(status__in=CANCELLED_STATUSES)
        .select_related("patient", "facility_partner")
        .order_by("referred_at")
    )
    if org_facility_id is not None:
        referrals = referrals.filter(visit__location_clinic_id=org_facility_id)

    referral_list = list(referrals)
    newness = _ReferralNewness(referral_list, org_facility_id=org_facility_id)

    # Fold free-text referrals into a catalog partner when the text matches a
    # partner's name; registered partners stay keyed by id.
    partner_keys_by_name: dict[str, tuple[str, str]] = {}
    for referral in referral_list:
        if referral.facility_partner_id:
            name_key = normalize_facility_text(referral.facility_partner.name)
            if name_key:
                partner_keys_by_name[name_key] = ("partner", str(referral.facility_partner_id))

    def key_for(referral: Referral) -> tuple[str, str]:
        key = _facility_key(referral)
        if key[0] == "text":
            return partner_keys_by_name.get(key[1], key)
        return key

    pivot: dict[tuple[str, str], dict] = {}
    for referral in referral_list:
        key = key_for(referral)
        if key not in pivot:
            pivot[key] = {
                "facility": _facility_display_name(referral),
                "new": 0,
                "follow_up": 0,
                "total": 0,
            }
        if newness.is_new(referral):
            pivot[key]["new"] += 1
        else:
            pivot[key]["follow_up"] += 1
        pivot[key]["total"] += 1

    rows = []
    for sn, counts in enumerate(
        sorted(pivot.values(), key=lambda x: (-x["total"], x["facility"])), start=1
    ):
        rows.append(
            {
                "sn": sn,
                "facility": counts["facility"],
                "new": counts["new"],
                "follow_up": counts["follow_up"],
                "total": counts["total"],
            }
        )
    return rows


def build_referral_tracking_report(
    period_start: date, period_end: date, org_facility_id: int | None = None
) -> dict:
    from common.report_period import filter_inclusive_date_range

    referrals = (
        filter_inclusive_date_range(
            Referral.objects.filter(patient__isnull=False),
            "referred_at",
            period_start,
            period_end,
        )
        .select_related("patient", "facility_partner")
        .order_by("-referred_at")
    )
    if org_facility_id is not None:
        referrals = referrals.filter(visit__location_clinic_id=org_facility_id)

    total = referrals.count()
    distinct_patients = referrals.values("patient").distinct().count()
    active = referrals.exclude(status__in=CANCELLED_STATUSES)

    referral_list = list(referrals)
    newness = _ReferralNewness(referral_list, org_facility_id=org_facility_id)

    new_count = 0
    follow_up_count = 0
    for referral in referral_list:
        if referral.status in CANCELLED_STATUSES:
            continue
        if newness.is_new(referral):
            new_count += 1
        else:
            follow_up_count += 1

    completed = active.filter(status__in=("closed", "completed")).count()
    cancelled = referrals.filter(status__in=CANCELLED_STATUSES).count()

    internal = referrals.filter(facility_type="internal").count()
    external = referrals.filter(facility_type="external").count()
    specialist = referrals.filter(facility_type="specialist").count()

    status_breakdown = []
    for status_key, label in STATUS_LABELS.items():
        count = referrals.filter(status__in=_status_filter_keys(status_key)).count()
        if count > 0:
            status_breakdown.append(
                {
                    "key": status_key,
                    "label": label,
                    "count": count,
                    "percentage": _pct(count, total),
                }
            )

    facility_breakdown = []
    for facility_key, label in FACILITY_TYPE_LABELS.items():
        count = referrals.filter(facility_type=facility_key).count()
        if count > 0:
            facility_breakdown.append(
                {
                    "key": facility_key,
                    "label": label,
                    "count": count,
                    "percentage": _pct(count, total),
                }
            )

    retainership = build_retainership_pivot(period_start, period_end, org_facility_id=org_facility_id)

    rows = []
    for referral in referral_list[:500]:
        patient = referral.patient
        rows.append(
            {
                "referral_id": referral.referral_id,
                "patient__patient_id": patient.patient_id if patient else "",
                "patient__first_name": patient.first_name if patient else "",
                "patient__surname": patient.surname if patient else "",
                "patient_name": patient.get_full_name() if patient else "",
                "status": referral.status,
                "status_label": STATUS_LABELS.get(
                    _canonical_status(referral.status),
                    referral.status.replace("_", " ").title(),
                ),
                "facility_type": referral.facility_type,
                "facility_type_label": FACILITY_TYPE_LABELS.get(
                    referral.facility_type, referral.facility_type
                ),
                "specialty": referral.specialty,
                "facility": _facility_display_name(referral),
                "is_new": newness.is_new(referral),
                "referred_at": referral.referred_at.isoformat() if referral.referred_at else None,
            }
        )

    return {
        "period_start": period_start.isoformat(),
        "period_end": period_end.isoformat(),
        "retainership": retainership,
        "summary": {
            "total_referrals": total,
            "distinct_patients": distinct_patients,
            "new_referrals": new_count,
            "follow_ups": follow_up_count,
            "completed": completed,
            "cancelled": cancelled,
            "internal": internal,
            "external": external,
            "specialist": specialist,
            "total": total,
        },
        "status_breakdown": status_breakdown,
        "facility_breakdown": facility_breakdown,
        "data": rows,
    }
