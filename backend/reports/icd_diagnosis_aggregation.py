"""Shared ICD-10 code + description aggregation for MR diagnosis reports."""
from __future__ import annotations

from collections import defaultdict
from datetime import date
from typing import Iterable

from django.db.models import Count, F, Q, QuerySet

from common.diagnosis_resolution import ResolvedDiagnosis
from consultation.models import Diagnosis
from reports.icd10_families import resolve_family_range

EMPLOYEE_CATEGORY_Q = Q(patient__category="employee")
NON_EMPLOYEE_CATEGORY_Q = ~Q(patient__category="employee")
DEMOGRAPHIC_KEYS = ("employee", "non_employee", "male", "female")


def _normalize_icd_row(code: str, description: str) -> tuple[str, str]:
    code = (code or "").strip().upper()
    description = (description or "").strip()
    return code, description


def increment_icd_counts(
    counts: dict[tuple[str, str], int],
    rows: Iterable[ResolvedDiagnosis],
) -> None:
    """Multi-count every resolved ICD row; skip empty entries."""
    for row in rows:
        code, description = _normalize_icd_row(
            row.get("code") or "",
            row.get("name") or row.get("description") or "",
        )
        if not code and not description:
            continue
        counts[(code, description)] += 1


def filter_icd_counts(
    counts: dict[tuple[str, str], int],
    search: str | None,
) -> dict[tuple[str, str], int]:
    """Case-insensitive filter on code or description."""
    term = (search or "").strip().lower()
    if not term:
        return counts
    return {
        key: value
        for key, value in counts.items()
        if term in (key[0] or "").lower() or term in (key[1] or "").lower()
    }


def build_diagnosis_lines_queryset(
    period_start: date,
    period_end: date,
    *,
    org_facility_id: int | None = None,
    search: str | None = None,
) -> QuerySet:
    """Completed-consultation diagnosis lines with a structured ICD-10 code."""
    from common.report_period import filter_inclusive_date_range

    qs = filter_inclusive_date_range(
        Diagnosis.objects.filter(
            session__status="completed",
            icd10_code__isnull=False,
            patient__isnull=False,
        ),
        "session__started_at",
        period_start,
        period_end,
    )
    if org_facility_id is not None:
        qs = qs.filter(visit__location_clinic_id=org_facility_id)
    if search:
        qs = qs.filter(
            Q(icd10_code__code__icontains=search)
            | Q(icd10_code__description__icontains=search)
        )
    return qs


def aggregate_diagnosis_lines(qs: QuerySet) -> list[dict]:
    """One row per ICD-10 code + description, with category and gender splits."""
    rows = (
        qs.values(
            code=F("icd10_code__code"),
            description=F("icd10_code__description"),
        )
        .annotate(
            employee=Count("id", filter=EMPLOYEE_CATEGORY_Q),
            non_employee=Count("id", filter=NON_EMPLOYEE_CATEGORY_Q),
            male=Count("id", filter=Q(patient__gender="male")),
            female=Count("id", filter=Q(patient__gender="female")),
        )
        .annotate(total=F("employee") + F("non_employee"))
        .order_by("-total", "code")
    )

    aggregated: list[dict] = []
    for row in rows:
        code = (row.get("code") or "").strip()
        description = (row.get("description") or "").strip()
        aggregated.append(
            {
                "code": code or "—",
                "description": description or "—",
                "diagnosis": f"{code} — {description}" if code and description else code or description,
                "employee": row.get("employee", 0) or 0,
                "non_employee": row.get("non_employee", 0) or 0,
                "male": row.get("male", 0) or 0,
                "female": row.get("female", 0) or 0,
                "total": row.get("total", 0) or 0,
            }
        )

    grand_total = sum(item["total"] for item in aggregated)
    for item in aggregated:
        item["percentage"] = round((item["total"] / grand_total * 100) if grand_total > 0 else 0, 1)
    return aggregated


def build_icd_frequency_rows(
    counts: dict[tuple[str, str], int],
    *,
    include_percentage: bool = True,
    grand_total: int | None = None,
) -> list[dict]:
    total = grand_total if grand_total is not None else sum(counts.values())
    sorted_items = sorted(counts.items(), key=lambda item: (-item[1], item[0][0], item[0][1]))
    result = []
    for sn, ((code, description), count) in enumerate(sorted_items, start=1):
        row = {
            "sn": sn,
            "code": code or "—",
            "description": description or "—",
            "diagnosis": f"{code} — {description}" if code and description else code or description,
            "count": count,
            "total": count,
        }
        if include_percentage:
            row["percentage"] = round((count / total * 100) if total > 0 else 0, 1)
        result.append(row)
    return result


def group_icd_frequency_rows_by_family(
    rows: list[dict],
    *,
    grand_total: int,
) -> list[dict]:
    """Collapse code-level frequency rows into ICD-10 family ranges."""
    families: dict[str, dict] = defaultdict(
        lambda: {
            "label": "",
            "range_start": "",
            "range_end": "",
            "count": 0,
            "codes": set(),
        }
    )
    for item in rows:
        code = item.get("code") or "—"
        label, range_start, range_end = resolve_family_range(code)
        entry = families[label]
        entry["label"] = label
        entry["range_start"] = range_start
        entry["range_end"] = range_end
        entry["count"] += int(item.get("count", item.get("total")) or 0)
        for key in DEMOGRAPHIC_KEYS:
            if key in item:
                entry[key] = entry.get(key, 0) + int(item.get(key) or 0)
        entry["codes"].add(code)

    family_rows: list[dict] = []
    for sn, entry in enumerate(
        sorted(families.values(), key=lambda e: (-e["count"], e["label"])),
        start=1,
    ):
        range_start, range_end = entry["range_start"], entry["range_end"]
        code = (
            f"{range_start}–{range_end}"
            if range_start and range_end and range_start != range_end
            else range_start or "—"
        )
        count = entry["count"]
        row = {
            "sn": sn,
            "code": code,
            "description": entry["label"],
            "diagnosis": entry["label"],
            "count": count,
            "total": count,
            "codes": sorted(entry["codes"]),
            "codes_count": len(entry["codes"]),
            "percentage": round((count / grand_total * 100) if grand_total > 0 else 0, 1),
        }
        for key in DEMOGRAPHIC_KEYS:
            if key in entry:
                row[key] = entry[key]
        family_rows.append(row)
    return family_rows


def finalize_icd_ranking_rows(
    rows: list[dict],
    *,
    limit: int | None = None,
    page: int | None = None,
    page_size: int | None = None,
    group_by: str | None = None,
    grand_total: int | None = None,
) -> tuple[list[dict], dict]:
    """
    Apply optional family grouping → Top N → pagination to code-level rows.

    This is the single ranking pipeline behind every ICD-10 report row set, so
    Disease Pattern and Top Diagnoses cannot drift apart on limits, family
    grouping, S/N numbering, or summary counts. Returns ``(data_rows, summary)``.
    """
    if limit is not None:
        limit = max(1, min(int(limit), 1000))
    if page is not None:
        page = max(1, int(page))
    if page_size is not None:
        page_size = max(1, min(int(page_size), 100))

    code_rows = list(rows)
    if grand_total is None:
        grand_total = sum(
            int(row.get("total", row.get("count", 0)) or 0) for row in code_rows
        )
    distinct_codes = len({row.get("code") for row in code_rows})

    if group_by == "family":
        ranked = group_icd_frequency_rows_by_family(code_rows, grand_total=grand_total)
    else:
        ranked = [dict(row) for row in code_rows]

    if limit is not None:
        ranked = ranked[:limit]

    # Re-number after Top N so S/N matches the visible ranking.
    for sn, row in enumerate(ranked, start=1):
        row["sn"] = sn

    ranking_count = len(ranked)
    if page is not None and page_size is not None:
        start = (page - 1) * page_size
        end = start + page_size
        data = ranked[start:end]
    else:
        data = ranked

    summary = {
        "total_diagnosis_lines": grand_total,
        "distinct_icd10_codes": distinct_codes,
        "ranking_count": ranking_count,
        "limit": limit,
        "page": page,
        "page_size": page_size,
        "group_by": "family" if group_by == "family" else "code",
        "grand_total": grand_total,
    }
    return data, summary


def finalize_icd_frequency_report(
    counts: dict[tuple[str, str], int],
    *,
    limit: int | None = None,
    page: int | None = None,
    page_size: int | None = None,
    search: str | None = None,
    group_by: str | None = None,
) -> tuple[list[dict], dict]:
    """
    Apply search → code rows → optional family grouping → Top N → pagination.

    Returns ``(data_rows, summary_fragment)``.
    """
    filtered = filter_icd_counts(counts, search)
    grand_total = sum(filtered.values())
    code_rows = build_icd_frequency_rows(filtered, grand_total=grand_total)
    return finalize_icd_ranking_rows(
        code_rows,
        limit=limit,
        page=page,
        page_size=page_size,
        group_by=group_by,
        grand_total=grand_total,
    )


def period_key(period_start, period_end) -> str:
    """Stable column key for one comparison period: its inclusive start and end."""
    return f"{period_start.isoformat()}..{period_end.isoformat()}"


def merge_icd_period_reports(
    period_slices: list[tuple],
    period_reports: list[dict],
) -> list[dict]:
    """
    Merge ICD disease-pattern reports across periods.

    Each period report must have ``data`` rows with ``code``, ``description``, and counts.
    Columns are keyed by the period's ``(start, end)`` — via ``period_key`` — not
    by its display label, so two periods can never overwrite each other even if a
    label repeats.
    """
    keys = [period_key(p_start, p_end) for p_start, p_end, _ in period_slices]
    merged: dict[str, dict] = {}

    for key, (_p_start, _p_end, _label), report in zip(keys, period_slices, period_reports):
        for row in report.get("data") or []:
            code = (row.get("code") or "").strip().upper() or "—"
            if code not in merged:
                merged[code] = {
                    "code": code,
                    "description": row.get("description") or "",
                    "periods": {},
                }
            merged[code]["periods"][key] = {
                "total": row.get("total", 0) or 0,
                "male": row.get("male", 0) or 0,
                "female": row.get("female", 0) or 0,
                "employee": row.get("employee", 0) or 0,
                "non_employee": row.get("non_employee", 0) or 0,
            }

    rows = []
    for sn, code in enumerate(
        sorted(
            merged.keys(),
            key=lambda c: (
                -max((merged[c]["periods"].get(k) or {}).get("total", 0) for k in keys),
                c,
            ),
        ),
        start=1,
    ):
        entry = merged[code]
        row = {
            "sn": sn,
            "code": entry["code"],
            "description": entry["description"],
            "diagnosis": f"{entry['code']} — {entry['description']}".strip(" —"),
            "periods": {},
        }
        for key in keys:
            row["periods"][key] = entry["periods"].get(
                key,
                {"total": 0, "male": 0, "female": 0, "employee": 0, "non_employee": 0},
            )
        rows.append(row)
    return rows
