from django.db import migrations


def backfill_ward_inventory_location_clinic(apps, schema_editor):
    """Assign the requesting facility to Ward Care inventory rows that lack one."""
    MedicationInventory = apps.get_model("pharmacy", "MedicationInventory")
    StockIssueLine = apps.get_model("pharmacy", "StockIssueLine")

    rows = MedicationInventory.objects.filter(
        location__iexact="Ward Care", location_clinic__isnull=True
    )
    for inv in rows.iterator():
        line = (
            StockIssueLine.objects.filter(destination_inventory_item_id=inv.id)
            .select_related("issue__request")
            .first()
        )
        if not line or not line.issue:
            continue
        req = line.issue.request
        clinic_id = getattr(req, "location_clinic_id", None) if req else None
        if clinic_id is None and req is not None and req.requested_by_id:
            user = req.requested_by
            clinic_id = user.active_clinic_id or user.location_clinic_id
        if clinic_id:
            MedicationInventory.objects.filter(pk=inv.pk).update(location_clinic_id=clinic_id)


class Migration(migrations.Migration):

    dependencies = [
        ("pharmacy", "0052_prescriptionitem_substituted_at_and_more"),
    ]

    operations = [
        migrations.RunPython(
            backfill_ward_inventory_location_clinic,
            migrations.RunPython.noop,
        ),
    ]
