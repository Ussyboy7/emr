"""Single source of truth for MR patient categories.

Every MR report buckets a patient the same way:

- employees split into Officers (``employee_type`` mentions officer) and Staff;
- dependents default to Employee Dependants unless ``dependent_type`` mentions
  retiree, so a dependent with no ``dependent_type`` is never dropped;
- retirees and non-NPA patients keep their own bucket.

Reports differ only in labels, so they share the filters here and render their
own wording.
"""
from __future__ import annotations

from django.db.models import Q

# (bucket key, default label) in canonical report order.
CATEGORY_BUCKETS: tuple[tuple[str, str], ...] = (
    ("officers", "Officers"),
    ("staff", "Staff"),
    ("employee_dependants", "Employee Dependants"),
    ("retirees", "Retirees"),
    ("retiree_dependents", "Retiree Dependents"),
    ("non_npa", "Non NPA"),
)

CATEGORY_KEYS: tuple[str, ...] = tuple(key for key, _ in CATEGORY_BUCKETS)

CATEGORY_LABELS: dict[str, str] = dict(CATEGORY_BUCKETS)


def _does_not_contain(field: str, value: str) -> Q:
    """``field`` lacks ``value`` — including when the field is NULL.

    A bare ``~Q(field__icontains=...)`` drops NULL rows under SQL three-valued
    logic, which is how dependents with no ``dependent_type`` used to vanish.
    """
    return Q(**{f"{field}__isnull": True}) | ~Q(**{f"{field}__icontains": value})


def category_filter(bucket: str, prefix: str = "") -> Q:
    """Row filter for one bucket; ``prefix`` is the Patient relation path."""
    category = f"{prefix}category"
    employee_type = f"{prefix}employee_type"
    dependent_type = f"{prefix}dependent_type"
    if bucket == "officers":
        return Q(**{category: "employee", f"{employee_type}__icontains": "officer"})
    if bucket == "staff":
        return Q(**{category: "employee"}) & _does_not_contain(employee_type, "officer")
    if bucket == "employee_dependants":
        return Q(**{category: "dependent"}) & _does_not_contain(dependent_type, "retiree")
    if bucket == "retirees":
        return Q(**{category: "retiree"})
    if bucket == "retiree_dependents":
        return Q(**{category: "dependent", f"{dependent_type}__icontains": "retiree"})
    if bucket == "non_npa":
        return Q(**{category: "nonnpa"})
    raise ValueError(f"Unknown patient category bucket: {bucket}")


def category_filters(prefix: str = "") -> tuple[tuple[str, Q], ...]:
    """``(bucket, filter)`` pairs in canonical order."""
    return tuple((key, category_filter(key, prefix)) for key in CATEGORY_KEYS)


def category_bucket(
    category: str | None,
    employee_type: str | None = None,
    dependent_type: str | None = None,
) -> str | None:
    """Bucket one patient row; ``None`` when the category is unrecognised."""
    if category == "employee":
        return "officers" if "officer" in (employee_type or "").lower() else "staff"
    if category == "dependent":
        return (
            "retiree_dependents"
            if "retiree" in (dependent_type or "").lower()
            else "employee_dependants"
        )
    if category == "retiree":
        return "retirees"
    if category == "nonnpa":
        return "non_npa"
    return None
