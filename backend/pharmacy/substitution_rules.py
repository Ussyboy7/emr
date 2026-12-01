"""Rules that keep a substitution from silently changing the dose form.

A prescription line carries a quantity and a unit (e.g. ``10 tablet``). The
substitute endpoint only rewrites the brand, so replacing a tablet with a syrup
would leave the line meaning "10 syrup". These helpers classify the dosage form
into a small family and report a conflict when the families differ.

Unknown forms return ``None`` and are never blocked: the catalogue has many
free-text forms, and refusing an unfamiliar label would be worse than allowing
a pharmacist to proceed.
"""

from __future__ import annotations

_FAMILY_KEYWORDS = (
    # Check injections before liquids: "injection solution" is an injection.
    ("injection", ("injection", "injectable", "vial", "ampoule", "ampule", "infusion", " iv")),
    ("inhalation", ("inhaler", "inhalation", "nebul", "aerosol")),
    ("ophthalmic", ("eye drop", "ophthalmic", "eye ointment")),
    ("otic", ("ear drop", "otic")),
    ("nasal", ("nasal spray", "nasal drop", "nasal")),
    ("rectal", ("suppositor", "enema")),
    ("topical", ("cream", "ointment", "gel", "lotion", "patch", "paste")),
    ("liquid_oral", ("syrup", "suspension", "solution", "elixir", "emulsion", "drops", "ml", "millilit")),
    ("powder_oral", ("sachet", "powder", "granule")),
    ("solid_oral", ("tablet", "capsule", "caplet", "lozenge", "pill")),
)


def dosage_family(*values: str | None) -> str | None:
    """Return the dosage family for the first recognisable value, else ``None``."""
    text = " ".join(v.strip().lower() for v in values if isinstance(v, str) and v.strip())
    if not text:
        return None
    text = f" {text} "
    for family, keywords in _FAMILY_KEYWORDS:
        if any(keyword in text for keyword in keywords):
            return family
    return None


def substitution_form_conflict(
    prescribed_unit: str | None,
    prescribed_form: str | None,
    replacement_unit: str | None,
    replacement_form: str | None,
) -> str | None:
    """Return a pharmacist-facing message when the dose form cannot carry over.

    ``None`` means the replacement is safe to record against the existing
    quantity/unit.
    """
    prescribed_family = dosage_family(prescribed_form, prescribed_unit)
    replacement_family = dosage_family(replacement_form, replacement_unit)
    if not prescribed_family or not replacement_family:
        return None
    if prescribed_family == replacement_family:
        return None
    prescribed_label = (prescribed_form or prescribed_unit or "current form").strip()
    replacement_label = (replacement_form or replacement_unit or "new form").strip()
    return (
        f"Form mismatch: a {prescribed_label} line cannot be substituted with "
        f"{replacement_label} without changing the dose instructions and quantity. "
        "Split the line or amend the prescription instead."
    )
