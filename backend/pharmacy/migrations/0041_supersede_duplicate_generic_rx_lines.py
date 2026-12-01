"""Supersede duplicate active generic lines that already have a dispensed sibling.

This migration must not import the live model: every field added to
``PrescriptionItem`` later would otherwise be selected against the older schema
during a fresh migrate (which is exactly how it broke when substitution
provenance was added). Use the historical model supplied by the migration
state instead.
"""

from django.db import migrations
from django.db.models import F
from django.utils import timezone


def repair_duplicate_generic_lines(apps, schema_editor):
    PrescriptionItem = apps.get_model("pharmacy", "PrescriptionItem")
    Prescription = apps.get_model("pharmacy", "Prescription")

    now = timezone.now()
    repaired_prescription_ids: set[int] = set()

    dispensed_items = PrescriptionItem.objects.filter(
        superseded_at__isnull=True,
        dispensed_quantity__gte=F("quantity"),
    ).iterator(chunk_size=500)

    for item in dispensed_items:
        updated = (
            PrescriptionItem.objects.filter(
                prescription_id=item.prescription_id,
                generic_id=item.generic_id,
                superseded_at__isnull=True,
                dispensed_quantity=0,
            )
            .exclude(pk=item.pk)
            .update(superseded_at=now)
        )
        if updated:
            repaired_prescription_ids.add(item.prescription_id)

    for prescription_id in repaired_prescription_ids:
        prescription = Prescription.objects.filter(pk=prescription_id).first()
        if prescription is None:
            continue
        active_items = list(
            PrescriptionItem.objects.filter(
                prescription_id=prescription_id, superseded_at__isnull=True
            )
        )
        if not active_items:
            if prescription.status != "cancelled":
                prescription.status = "pending"
                prescription.save(update_fields=["status"])
            continue

        all_dispensed = True
        any_dispensed = False
        for item in active_items:
            if item.dispensed_quantity >= item.quantity:
                if not item.is_dispensed:
                    item.is_dispensed = True
                    item.save(update_fields=["is_dispensed"])
            else:
                all_dispensed = False
                if item.is_dispensed:
                    item.is_dispensed = False
                    item.save(update_fields=["is_dispensed"])
            if item.dispensed_quantity > 0:
                any_dispensed = True

        if all_dispensed:
            prescription.status = "dispensed"
            if not prescription.dispensed_at:
                prescription.dispensed_at = timezone.now()
        elif any_dispensed:
            prescription.status = "partially_dispensed"
        elif prescription.status == "dispensed":
            prescription.status = "partially_dispensed"
        elif prescription.status not in ("dispensing", "cancelled"):
            prescription.status = "pending"
        prescription.save(update_fields=["status", "dispensed_at"])


class Migration(migrations.Migration):

    dependencies = [
        ("pharmacy", "0040_backfill_dispensary_receipt_location_clinic"),
    ]

    operations = [
        migrations.RunPython(repair_duplicate_generic_lines, migrations.RunPython.noop),
    ]
