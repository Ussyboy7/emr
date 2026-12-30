"""
Backfill patient ``location`` (work location) and ``location_clinic`` so the two
fields are not mixed.

Legacy registration wrote a clinic name into ``Patient.location``. This command:
- If ``location`` matches a Clinic name: keep/set the clinic link when empty and
  clear ``location`` (the work location is unknown).
- If ``location`` matches a WorkLocation name: normalize it to the canonical name.
- Optional --map "Old Value=Target" resolves aliases to a clinic or work location.
- Anything unmatched or conflicting is left unchanged and reported.

Dry-run by default. Pass --apply to write changes.
"""
from __future__ import annotations

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from organization.models import Clinic, WorkLocation
from patients.models import Patient


def _norm(value: str | None) -> str:
    return " ".join((value or "").split()).casefold()


class Command(BaseCommand):
    help = "Separate legacy clinic text from Patient.location work location (dry-run unless --apply)."

    def add_arguments(self, parser):
        parser.add_argument(
            "--apply",
            action="store_true",
            help="Persist changes. Without this flag the command only reports.",
        )
        parser.add_argument(
            "--map",
            action="append",
            default=[],
            metavar="OLD=TARGET",
            help=(
                "Map a legacy location value to a clinic name or work location name. "
                "Repeatable. Example: --map \"Headquarters=Headquarters Marina\""
            ),
        )

    def handle(self, *args, **options):
        apply = options["apply"]

        clinics = {_norm(c.name): c for c in Clinic.objects.all()}
        work_locations = {_norm(w.name): w.name for w in WorkLocation.objects.all()}

        aliases: dict[str, str] = {}
        for raw_map in options["map"]:
            if "=" not in raw_map:
                raise CommandError(f"Invalid --map value (expected OLD=TARGET): {raw_map}")
            old, target = (part.strip() for part in raw_map.split("=", 1))
            if not old or not target:
                raise CommandError(f"Invalid --map value (expected OLD=TARGET): {raw_map}")
            target_key = _norm(target)
            if target_key not in clinics and target_key not in work_locations:
                raise CommandError(
                    f"Mapped target '{target}' is not a clinic or work location name."
                )
            aliases[_norm(old)] = target

        queryset = Patient.objects.exclude(location__isnull=True).exclude(location="")

        planned = []
        unmatched = []
        conflicts = []

        for patient in queryset.iterator(chunk_size=500):
            raw = patient.location or ""
            key = _norm(raw)
            if not key:
                planned.append((patient, {"location": ""}, "blank"))
                continue

            mapped = aliases.get(key, raw)
            mapped_key = _norm(mapped)

            if mapped_key in clinics:
                clinic = clinics[mapped_key]
                if patient.location_clinic_id and patient.location_clinic_id != clinic.id:
                    conflicts.append((patient, raw, clinic.name))
                    continue
                updates = {"location": ""}
                if patient.location_clinic_id is None:
                    updates["location_clinic"] = clinic
                planned.append((patient, updates, "clinic"))
            elif mapped_key in work_locations:
                canonical = work_locations[mapped_key]
                if patient.location == canonical:
                    continue
                planned.append((patient, {"location": canonical}, "work_location"))
            else:
                unmatched.append((patient, raw))

        clinic_count = sum(1 for _, _, kind in planned if kind == "clinic")
        work_location_count = sum(1 for _, _, kind in planned if kind == "work_location")
        blank_count = sum(1 for _, _, kind in planned if kind == "blank")

        if apply and planned:
            with transaction.atomic():
                for patient, updates, _ in planned:
                    Patient.objects.filter(pk=patient.pk).update(**updates)

        verb = "Applied" if apply else "Would apply"
        self.stdout.write(
            f"{verb}: {len(planned)} patient(s) "
            f"(clinic text cleared: {clinic_count}, work location normalized: {work_location_count}, "
            f"blank: {blank_count})"
        )
        if conflicts:
            self.stdout.write(f"Conflicts skipped: {len(conflicts)}")
            for patient, raw, clinic_name in conflicts[:20]:
                self.stdout.write(
                    f"  CONFLICT {patient.patient_id}: location='{raw}' but linked clinic is '{clinic_name}'"
                )
        if unmatched:
            self.stdout.write(f"Unmatched skipped: {len(unmatched)}")
            for patient, raw in unmatched[:50]:
                self.stdout.write(f"  UNMATCHED {patient.patient_id}: location='{raw}'")
            if len(unmatched) > 50:
                self.stdout.write(f"  ... {len(unmatched) - 50} more")
