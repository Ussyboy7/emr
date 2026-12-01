"""
Resolve ICD-10 diagnoses for order text and clinical reports.

Only the order's linked consultation or its own structured diagnosis text is
used. No patient-wide or visit-wide historical fallback is applied.
"""

from __future__ import annotations

import re
from typing import Any, TypedDict

TYPE_PREFIX_RE = re.compile(r"^\[(Primary|Secondary|Differential)\]\s*", re.I)

NURSING_POOL_PLACEHOLDERS = frozenset(
    {
        "nursing pool check-in — physiotherapy",
        "nursing pool check-in — eye clinic",
        "awaiting physiotherapy assessment",
        "multi-clinic visit — physiotherapy",
        "multi-clinic visit - physiotherapy",
        "multi-clinic visit",
    }
)


class ResolvedDiagnosis(TypedDict):
    code: str
    name: str
    type: str


def _is_placeholder_diagnosis(text: str) -> bool:
    return (text or "").strip().lower() in NURSING_POOL_PLACEHOLDERS


def parse_order_diagnosis_text(raw: str) -> list[ResolvedDiagnosis]:
    """Parse formatted order diagnosis text into ICD rows."""
    text = (raw or "").strip()
    if not text or _is_placeholder_diagnosis(text):
        return []

    if "\n" in text:
        chunks = [ln.strip() for ln in text.splitlines() if ln.strip()]
    elif re.search(r"\[(?:Primary|Secondary|Differential)\]", text, re.I):
        chunks = [
            part.strip()
            for part in re.split(r"(?=\[(?:Primary|Secondary|Differential)\]\s*)", text, flags=re.I)
            if part.strip()
        ]
    else:
        chunks = [text]

    out: list[ResolvedDiagnosis] = []
    for line in chunks:
        type_match = TYPE_PREFIX_RE.match(line)
        if type_match:
            dtype = type_match.group(1).title()
            rest = line[type_match.end() :].strip()
            dash = rest.find(" - ")
            if dash > 0:
                out.append(
                    {
                        "code": rest[:dash].strip(),
                        "name": rest[dash + 3 :].strip(),
                        "type": dtype,
                    }
                )
            else:
                out.append({"code": "", "name": rest, "type": dtype})
            continue

        dash = line.find(" - ")
        if dash > 0:
            out.append(
                {
                    "code": line[:dash].strip(),
                    "name": line[dash + 3 :].strip(),
                    "type": "Primary",
                }
            )
        elif line:
            out.append({"code": "", "name": line, "type": "Primary"})

    return [row for row in out if row["code"] or row["name"]]


def _diagnosis_model_rows(diagnoses: list) -> list[ResolvedDiagnosis]:
    out: list[ResolvedDiagnosis] = []
    for d in diagnoses:
        icd = getattr(d, "icd10_code", None)
        code = icd.code if icd else ""
        name = (icd.description if icd else "") or (getattr(d, "diagnosis_text", None) or "").strip()
        cert = (getattr(d, "certainty", None) or "").lower()
        if cert == "confirmed":
            dtype = "Primary"
        elif cert == "probable":
            dtype = "Secondary"
        else:
            dtype = "Differential"
        if code or name:
            out.append({"code": code, "name": name, "type": dtype})
    return out


def resolve_order_diagnoses(
    *,
    order: Any = None,
    consultation_session: Any = None,
    diagnosis_text: str | None = None,
) -> list[ResolvedDiagnosis]:
    """Resolve ICD-10 rows from the linked consultation or the order's own text.

    No patient-wide or visit-wide diagnosis fallback is used.
    """
    session = consultation_session
    if session is None and order is not None:
        session = getattr(order, "consultation_session", None)

    if session is not None and getattr(session, "id", None):
        try:
            rows = _diagnosis_model_rows(
                list(session.diagnoses.select_related("icd10_code").all())
            )
            if rows:
                return rows
        except Exception:
            pass

    text = diagnosis_text
    if text is None and order is not None:
        text = getattr(order, "diagnosis", None) or ""
    return parse_order_diagnosis_text(text or "")

