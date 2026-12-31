from decimal import Decimal

from django.db import migrations


def backfill_ward_inventory_min_stock(apps, schema_editor):
    """Give Ward Care rows a minimum stock so Low Stock can trigger.

    Use the medication minimum when set, then one pack, then 1 unit.
    Only rows with minimum 0 are changed.
    """
    MedicationInventory = apps.get_model("pharmacy", "MedicationInventory")
    rows = MedicationInventory.objects.filter(
        location__iexact="Ward Care", min_stock_level=0
    ).select_related("medication")
    for inv in rows.iterator():
        med = inv.medication
        med_min = getattr(med, "min_stock_level", 0) or 0
        if med_min:
            threshold = med_min
        else:
            threshold = Decimal(max(int(getattr(med, "pack_size", 0) or 0), 1))
        MedicationInventory.objects.filter(pk=inv.pk).update(
            min_stock_level=threshold
        )


class Migration(migrations.Migration):

    dependencies = [
        ("pharmacy", "0054_alter_medication_category_consumables"),
    ]

    operations = [
        migrations.RunPython(
            backfill_ward_inventory_min_stock,
            migrations.RunPython.noop,
        ),
    ]
