"""Read-only audit of eye/physiotherapy order and session diagnosis text.

The audit deliberately does not write to orders or sessions. It lists each
non-empty source text, any explicit ICD-10 codes recognised in it, and whether
the row is coded, a candidate description, a placeholder, or needs review.
"""

from __future__ import annotations

import re
import unicodedata
from collections import Counter
from datetime import date
from typing import Any, Iterable

from consultation.models import ICD10Code
from eyecare.models import EyeOrder, EyeSession
from physiotherapy.models import PhysioOrder, PhysioSession

CODE_RE = re.compile(
    r"(?<![A-Za-z0-9])([A-Z][0-9]{2}(?:\.[A-Z0-9]{1,4})?)(?![A-Za-z0-9])",
    re.IGNORECASE,
)

PLACEHOLDER_TEXTS = frozenset(
    {
        "nursing pool check in physiotherapy",
        "nursing pool check in eye clinic",
        "multi clinic visit",
        "multi clinic visit physiotherapy",
        "multi clinic visit eye clinic",
        "awaiting physiotherapy assessment",
    }
)


def _normalise(value: str) -> str:
    text = unicodedata.normalize("NFKD", (value or "").lower())
    text = "".join(char for char in text if not unicodedata.combining(char))
    text = re.sub(r"\[[^\]]+\]", " ", text)
    return " ".join(re.sub(r"[^a-z0-9]+", " ", text).split())


def _catalogue() -> tuple[dict[str, str], dict[str, list[str]]]:
    active: dict[str, str] = {}
    by_description: dict[str, list[str]] = {}
    for code, description in ICD10Code.objects.filter(is_active=True).values_list(
        "code", "description"
    ):
        code = (code or "").strip().upper()
        if not code:
            continue
        active[code] = description or ""
        by_description.setdefault(_normalise(description or ""), []).append(code)
    return active, by_description


def _classify(
    text: str,
    *,
    active_codes: dict[str, str],
    by_description: dict[str, list[str]],
) -> dict[str, Any]:
    raw = (text or "").strip()
    normalised = _normalise(raw)
    if not raw:
        return {
            "codes": [],
            "candidate_codes": [],
            "status": "needs_review",
            "confidence": "low",
            "note": "No text",
        }
    if normalised in PLACEHOLDER_TEXTS:
        return {
            "codes": [],
            "candidate_codes": [],
            "status": "placeholder",
            "confidence": "none",
            "note": "Administrative placeholder, not a diagnosis",
        }

    codes: list[str] = []
    for match in CODE_RE.findall(raw):
        code = match.upper()
        if code in active_codes and code not in codes:
            codes.append(code)

    uncertain = "?" in raw
    if codes:
        if uncertain:
            return {
                "codes": codes,
                "candidate_codes": [],
                "status": "needs_review",
                "confidence": "low",
                "note": "Contains an explicit code but also a '?' uncertainty marker",
            }
        return {
            "codes": codes,
            "candidate_codes": [],
            "status": "coded",
            "confidence": "high",
            "note": "Explicit ICD-10 code in the text",
        }

    candidates = by_description.get(normalised, []) if normalised else []
    if candidates and not uncertain:
        if len(candidates) == 1:
            return {
                "codes": [],
                "candidate_codes": candidates,
                "status": "candidate",
                "confidence": "medium",
                "note": "Exact match to an active ICD-10 description; confirm the code",
            }
        return {
            "codes": [],
            "candidate_codes": candidates,
            "status": "needs_review",
            "confidence": "low",
            "note": "Matches more than one active ICD-10 description",
        }
    if uncertain:
        return {
            "codes": [],
            "candidate_codes": candidates,
            "status": "needs_review",
            "confidence": "low",
            "note": "Contains a '?' uncertainty marker",
        }
    return {
        "codes": [],
        "candidate_codes": candidates,
        "status": "needs_review",
        "confidence": "low",
        "note": "No explicit ICD-10 code in the text",
    }


def _row(
    *,
    service: str,
    source: str,
    record_type: str,
    record_id: int,
    order_id: int,
    session_id: int | None,
    when: Any,
    patient: Any,
    text: str,
    classification: dict[str, Any],
) -> dict[str, Any]:
    return {
        "id": f"{service}-{record_type}-{record_id}",
        "service": service,
        "source": source,
        "record_type": record_type,
        "record_id": record_id,
        "order_id": order_id,
        "session_id": session_id,
        "record_label": (
            f"Order #{order_id}"
            if record_type == "order"
            else f"Session #{record_id} · Order #{order_id}"
        ),
        "date": when.isoformat() if when else None,
        "patient_id": getattr(patient, "patient_id", "") or "",
        "patient_name": patient.get_full_name() if patient else "",
        "text": text,
        "codes": classification["codes"],
        "candidate_codes": classification["candidate_codes"],
        "status": classification["status"],
        "confidence": classification["confidence"],
        "note": classification["note"],
    }


def _eye_session_text(session: EyeSession) -> tuple[str, str]:
    soap = session.soap_note if isinstance(session.soap_note, dict) else {}
    assessment = soap.get("assessment")
    text = ""
    if isinstance(assessment, dict):
        text = str(assessment.get("diagnosis") or "")
    elif assessment:
        text = str(assessment)
    if text.strip():
        return text, "Eye SOAP assessment"
    if (session.findings or "").strip():
        return session.findings, "Eye session findings"
    return "", "Eye SOAP assessment"


def _physio_session_texts(session: PhysioSession) -> list[tuple[str, str]]:
    sources = (
        ("diagnosis_impression", "Physio diagnosis impression"),
        ("clinical_reasoning", "Physio clinical reasoning"),
        ("assessment_findings", "Physio assessment findings"),
    )
    return [
        (str(getattr(session, field) or ""), label)
        for field, label in sources
        if str(getattr(session, field) or "").strip()
    ]


def _summarise(
    *,
    service: str,
    rows: list[dict[str, Any]],
    total_orders: int,
    total_sessions: int,
    matched_rows: int,
) -> dict[str, Any]:
    status_counts = Counter(row["status"] for row in rows)
    codes = {code for row in rows for code in row["codes"]}
    order_rows = [row for row in rows if row["record_type"] == "order"]
    session_rows = [row for row in rows if row["record_type"] == "session"]
    orders_with_text = len({row["order_id"] for row in order_rows})
    sessions_with_text = len(
        {row["session_id"] for row in session_rows if row["session_id"] is not None}
    )
    return {
        "service": service,
        "total_rows": len(rows),
        "matched_rows": matched_rows,
        "coded_rows": status_counts.get("coded", 0),
        "candidate_rows": status_counts.get("candidate", 0),
        "needs_review_rows": status_counts.get("needs_review", 0),
        "placeholder_rows": status_counts.get("placeholder", 0),
        "distinct_codes": len(codes),
        "total_orders": total_orders,
        "orders_with_text": orders_with_text,
        "orders_without_text": max(total_orders - orders_with_text, 0),
        "total_sessions": total_sessions,
        "sessions_with_text": sessions_with_text,
        "sessions_without_text": max(total_sessions - sessions_with_text, 0),
    }


def _filter_rows(
    rows: Iterable[dict[str, Any]],
    *,
    source_filter: str | None,
    status_filter: str | None,
    search: str | None,
) -> list[dict[str, Any]]:
    filtered = list(rows)
    if source_filter in ("order", "session"):
        filtered = [row for row in filtered if row["record_type"] == source_filter]
    if status_filter:
        filtered = [row for row in filtered if row["status"] == status_filter]
    term = (search or "").strip().lower()
    if term:
        filtered = [
            row
            for row in filtered
            if term
            in " ".join(
                [
                    row["text"],
                    row["patient_name"],
                    row["patient_id"],
                    row["source"],
                    " ".join(row["codes"]),
                    " ".join(row["candidate_codes"]),
                ]
            ).lower()
        ]
    return filtered


def _paginate(
    rows: list[dict[str, Any]],
    *,
    page: int | None,
    page_size: int | None,
) -> list[dict[str, Any]]:
    if not page or not page_size:
        return rows
    start = max(page - 1, 0) * page_size
    return rows[start : start + page_size]


def build_eye_diagnosis_source_audit(
    period_start: date,
    period_end: date,
    *,
    org_facility_id: int | None = None,
    source_filter: str | None = None,
    status_filter: str | None = None,
    search: str | None = None,
    page: int | None = None,
    page_size: int | None = None,
) -> dict[str, Any]:
    from common.report_period import filter_inclusive_date_range

    active_codes, by_description = _catalogue()
    rows: list[dict[str, Any]] = []

    orders = filter_inclusive_date_range(
        EyeOrder.objects.select_related("patient"),
        "ordered_at",
        period_start,
        period_end,
    )
    if org_facility_id is not None:
        orders = orders.filter(location_clinic_id=org_facility_id)
    total_orders = orders.count()
    for order in orders:
        text = (order.diagnosis or "").strip()
        if not text:
            continue
        rows.append(
            _row(
                service="eye",
                source="Order diagnosis",
                record_type="order",
                record_id=order.id,
                order_id=order.id,
                session_id=None,
                when=order.ordered_at,
                patient=order.patient,
                text=text,
                classification=_classify(
                    text,
                    active_codes=active_codes,
                    by_description=by_description,
                ),
            )
        )

    sessions = filter_inclusive_date_range(
        EyeSession.objects.filter(status="completed").select_related(
            "order", "order__patient"
        ),
        "completed_at",
        period_start,
        period_end,
    )
    if org_facility_id is not None:
        sessions = sessions.filter(order__location_clinic_id=org_facility_id)
    total_sessions = sessions.count()
    for session in sessions:
        text, source = _eye_session_text(session)
        text = (text or "").strip()
        if not text:
            continue
        rows.append(
            _row(
                service="eye",
                source=source,
                record_type="session",
                record_id=session.id,
                order_id=session.order_id,
                session_id=session.id,
                when=session.completed_at,
                patient=session.order.patient,
                text=text,
                classification=_classify(
                    text,
                    active_codes=active_codes,
                    by_description=by_description,
                ),
            )
        )

    rows.sort(key=lambda row: (row["date"] or "", row["id"]), reverse=True)
    filtered = _filter_rows(
        rows,
        source_filter=source_filter,
        status_filter=status_filter,
        search=search,
    )
    summary = _summarise(
        service="eye",
        rows=rows,
        total_orders=total_orders,
        total_sessions=total_sessions,
        matched_rows=len(filtered),
    )
    return {
        "mode": "diagnosis_source_audit",
        "service": "eye",
        "period_start": period_start.isoformat(),
        "period_end": period_end.isoformat(),
        "summary": summary,
        "data": _paginate(filtered, page=page, page_size=page_size),
    }


def build_physio_diagnosis_source_audit(
    period_start: date,
    period_end: date,
    *,
    org_facility_id: int | None = None,
    source_filter: str | None = None,
    status_filter: str | None = None,
    search: str | None = None,
    page: int | None = None,
    page_size: int | None = None,
) -> dict[str, Any]:
    from common.report_period import filter_inclusive_date_range

    active_codes, by_description = _catalogue()
    rows: list[dict[str, Any]] = []

    orders = filter_inclusive_date_range(
        PhysioOrder.objects.select_related("patient"),
        "ordered_at",
        period_start,
        period_end,
    )
    if org_facility_id is not None:
        orders = orders.filter(location_clinic_id=org_facility_id)
    total_orders = orders.count()
    for order in orders:
        text = (order.diagnosis or "").strip()
        if not text:
            continue
        rows.append(
            _row(
                service="physio",
                source="Order diagnosis",
                record_type="order",
                record_id=order.id,
                order_id=order.id,
                session_id=None,
                when=order.ordered_at,
                patient=order.patient,
                text=text,
                classification=_classify(
                    text,
                    active_codes=active_codes,
                    by_description=by_description,
                ),
            )
        )

    sessions = filter_inclusive_date_range(
        PhysioSession.objects.filter(status="completed").select_related(
            "order", "order__patient"
        ),
        "completed_at",
        period_start,
        period_end,
    )
    if org_facility_id is not None:
        sessions = sessions.filter(order__location_clinic_id=org_facility_id)
    total_sessions = sessions.count()
    for session in sessions:
        for text, source in _physio_session_texts(session):
            text = (text or "").strip()
            if not text:
                continue
            rows.append(
                _row(
                    service="physio",
                    source=source,
                    record_type="session",
                    record_id=session.id,
                    order_id=session.order_id,
                    session_id=session.id,
                    when=session.completed_at,
                    patient=session.order.patient,
                    text=text,
                    classification=_classify(
                        text,
                        active_codes=active_codes,
                        by_description=by_description,
                    ),
                )
            )

    rows.sort(key=lambda row: (row["date"] or "", row["id"]), reverse=True)
    filtered = _filter_rows(
        rows,
        source_filter=source_filter,
        status_filter=status_filter,
        search=search,
    )
    summary = _summarise(
        service="physio",
        rows=rows,
        total_orders=total_orders,
        total_sessions=total_sessions,
        matched_rows=len(filtered),
    )
    return {
        "mode": "diagnosis_source_audit",
        "service": "physio",
        "period_start": period_start.isoformat(),
        "period_end": period_end.isoformat(),
        "summary": summary,
        "data": _paginate(filtered, page=page, page_size=page_size),
    }
