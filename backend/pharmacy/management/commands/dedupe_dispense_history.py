"""Remove duplicate dispense rows created by repeated/retried requests.

Duplicates are only collapsed when all of these match:
- prescription item, brand, quantity, unit, batch/receipt, and dispense context
- dispensed within a short window (default 10 seconds)

The command keeps the oldest rows needed to cover the prescribed quantity and
restores stock for each deleted row. It is a dry run unless ``--apply`` is passed.
"""

import json
import os
import tempfile
from datetime import timedelta
from decimal import Decimal

from django.core.management.base import BaseCommand
from django.db import transaction
from django.utils import timezone

from audit.models import ActivityLog
from pharmacy.models import (
    DispensaryReceiptLine,
    Dispense,
    MedicationInventory,
)


class Command(BaseCommand):
    help = "Delete duplicate dispense rows and repair affected quantities/stock."

    def add_arguments(self, parser):
        parser.add_argument(
            "--apply",
            action="store_true",
            help="Apply the cleanup. Without this flag the command only reports.",
        )
        parser.add_argument(
            "--window-seconds",
            type=int,
            default=10,
            help="Maximum seconds between rows considered duplicates (default: 10).",
        )
        parser.add_argument(
            "--backup",
            default="",
            help="JSON backup path for deleted rows. Defaults to the system temp folder.",
        )

    def handle(self, *args, **options):
        window = timedelta(seconds=max(1, options["window_seconds"]))
        groups = self._find_duplicate_groups(window)
        coverage = self._coverage_for(
            [row.id for group in groups for row in group]
        )

        plans = []
        skipped = []
        for group in groups:
            plan = self._build_plan(group, coverage)
            if plan is None:
                skipped.append(group)
                continue
            if plan["deleted"]:
                plans.append(plan)

        group_rows = sum(len(group) for group in groups)
        delete_rows = sum(len(plan["deleted"]) for plan in plans)
        self.stdout.write(
            f"Found {len(groups)} duplicate group(s), {group_rows} rows; "
            f"{delete_rows} row(s) can be removed."
        )
        if skipped:
            self.stdout.write(
                self.style.WARNING(
                    f"Skipped {len(skipped)} group(s) with no coverage audit record."
                )
            )

        for plan in plans:
            item = plan["item"]
            self.stdout.write(
                f"  item {item.id} ({item.prescription.prescription_id}): keep "
                f"{len(plan['rows']) - len(plan['deleted'])}, delete "
                f"{len(plan['deleted'])}; dispensed "
                f"{item.dispensed_quantity} -> {plan['new_dispensed']}"
            )

        if not plans:
            if groups:
                self.stdout.write(
                    self.style.SUCCESS(
                        f"No removable duplicates; {len(groups)} group(s) left intact "
                        "because every row is needed for the prescribed quantity."
                    )
                )
            else:
                self.stdout.write(self.style.SUCCESS("No duplicate groups found."))
            return

        if not options["apply"]:
            self.stdout.write(
                self.style.WARNING("Dry run only. Re-run with --apply to delete.")
            )
            return

        backup_path = options["backup"] or os.path.join(
            tempfile.gettempdir(),
            f"dispense-dedupe-{timezone.now():%Y%m%d-%H%M%S}.json",
        )
        self._write_backup(backup_path, plans)
        self.stdout.write(f"Backup written to {backup_path}")

        with transaction.atomic():
            for plan in plans:
                self._apply_plan(plan)

        self.stdout.write(
            self.style.SUCCESS(
                f"Removed {delete_rows} duplicate row(s) across {len(plans)} item(s)."
            )
        )

    def _find_duplicate_groups(self, window):
        rows = (
            Dispense.objects.select_related(
                "prescription_item", "prescription_item__prescription"
            )
            .order_by("prescription_item_id", "dispensed_at", "id")
        )
        groups = []
        current = []
        previous = None
        for row in rows:
            key = (
                row.prescription_item_id,
                row.medication_id,
                row.quantity,
                row.unit,
                row.dispensary_receipt_line_id,
                row.inventory_item_id,
                row.batch_number,
                row.dispense_context_snapshot,
            )
            if (
                previous
                and key == previous[0]
                and row.dispensed_at - previous[1] <= window
            ):
                current.append(row)
            else:
                if len(current) > 1:
                    groups.append(current)
                current = [row]
            previous = (key, row.dispensed_at)
        if len(current) > 1:
            groups.append(current)
        return groups

    @staticmethod
    def _coverage_for(dispense_ids):
        """Latest recorded coverage quantity per dispense id."""
        ids = [str(dispense_id) for dispense_id in dispense_ids]
        if not ids:
            return {}
        coverage = {}
        logs = (
            ActivityLog.objects.filter(metadata__dispense_id__in=ids)
            .order_by("id")
            .values_list("metadata", flat=True)
        )
        for metadata in logs:
            metadata = metadata or {}
            dispense_id = metadata.get("dispense_id")
            raw = metadata.get("coverage_quantity")
            if dispense_id is None or raw is None:
                continue
            try:
                coverage[str(dispense_id)] = Decimal(str(raw))
            except Exception:
                continue
        return coverage

    def _build_plan(self, rows, coverage):
        item = rows[0].prescription_item
        coverages = [coverage.get(str(row.id)) for row in rows]
        if any(value is None for value in coverages):
            return None

        group_coverage = sum(coverages, Decimal("0"))
        # Quantity already recorded before this duplicate burst. Duplicate
        # rows inflated `dispensed_quantity`, so a negative remainder means
        # the stored total was already inconsistent.
        recorded_before = item.dispensed_quantity - group_coverage
        if recorded_before < 0:
            recorded_before = Decimal("0")
        target = item.quantity - recorded_before
        if target < 0:
            target = Decimal("0")

        keep = 0
        cumulative = Decimal("0")
        while keep < len(rows) and cumulative < target:
            cumulative += coverages[keep]
            keep += 1
        keep = max(1, keep)

        if keep >= len(rows):
            return {
                "item": item,
                "rows": rows,
                "deleted": [],
                "new_dispensed": item.dispensed_quantity,
            }

        return {
            "item": item,
            "rows": rows,
            "deleted": rows[keep:],
            "new_dispensed": self._recomputed_quantity(item, rows[keep:]),
        }

    @staticmethod
    def _recomputed_quantity(item, deleted_rows):
        deleted_ids = {row.id for row in deleted_rows}
        remaining = [
            row for row in Dispense.objects.filter(prescription_item=item)
            if row.id not in deleted_ids
        ]
        coverage = Command._coverage_for([row.id for row in remaining])
        values = [coverage.get(str(row.id)) for row in remaining]
        if all(value is not None for value in values):
            return sum(values, Decimal("0"))
        # Without coverage for every remaining row, never raise the stored
        # quantity; clamp an over-dispensed item to the prescribed amount.
        if item.dispensed_quantity > item.quantity:
            return item.quantity
        return item.dispensed_quantity

    def _apply_plan(self, plan):
        item = plan["item"]
        for row in plan["deleted"]:
            self._restore_stock(row)
            row.delete()

        item.dispensed_quantity = plan["new_dispensed"]
        item.is_dispensed = item.dispensed_quantity >= item.quantity
        item.save(update_fields=["dispensed_quantity", "is_dispensed"])
        item.prescription.recalculate_status()

    @staticmethod
    def _restore_stock(row):
        if row.dispensary_receipt_line_id:
            line = DispensaryReceiptLine.objects.select_for_update().get(
                pk=row.dispensary_receipt_line_id
            )
            line.quantity_remaining = min(
                line.quantity, line.quantity_remaining + row.quantity
            )
            line.save(update_fields=["quantity_remaining"])
        elif row.inventory_item_id:
            inventory = MedicationInventory.objects.select_for_update().get(
                pk=row.inventory_item_id
            )
            inventory.quantity += row.quantity
            inventory.save(update_fields=["quantity"])

    @staticmethod
    def _write_backup(path, plans):
        payload = []
        for plan in plans:
            payload.append(
                {
                    "prescription_item": plan["item"].id,
                    "prescription": plan["item"].prescription.prescription_id,
                    "dispensed_quantity_before": str(plan["item"].dispensed_quantity),
                    "dispensed_quantity_after": str(plan["new_dispensed"]),
                    "deleted": [
                        {
                            "id": row.id,
                            "dispense_id": row.dispense_id,
                            "prescription_item": row.prescription_item_id,
                            "medication": row.medication_id,
                            "quantity": str(row.quantity),
                            "unit": row.unit,
                            "batch_number": row.batch_number,
                            "dispense_context": row.dispense_context_snapshot,
                            "dispensed_at": row.dispensed_at.isoformat(),
                            "dispensed_by": row.dispensed_by_id,
                            "dispensary_receipt_line": row.dispensary_receipt_line_id,
                            "inventory_item": row.inventory_item_id,
                        }
                        for row in plan["deleted"]
                    ],
                }
            )
        with open(path, "w", encoding="utf-8") as handle:
            json.dump(payload, handle, indent=2)
