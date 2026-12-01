import json
import os
import tempfile
from datetime import date
from decimal import Decimal
from io import StringIO

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase
from django.utils import timezone

from audit.models import ActivityLog
from patients.models import Patient
from pharmacy.models import (
    DispensaryReceiptLine,
    Dispense,
    GenericMedication,
    Medication,
    Prescription,
    PrescriptionItem,
)

User = get_user_model()


class DedupeDispenseHistoryTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            username="dedupe_pharm",
            password="testpass123",
            system_role="Pharmacist",
        )
        self.patient = Patient.objects.create(
            patient_id="DEDUPE-PT-001",
            surname="Dedupe",
            first_name="Patient",
            gender="male",
            date_of_birth=date(1990, 1, 1),
        )
        self.generic = GenericMedication.objects.create(
            name="Paracetamol",
            strength="500mg",
            dosage_form="tablet",
            unit="tablet",
        )
        self.medication = Medication.objects.create(
            name="Panadol 500mg",
            generic=self.generic,
            code="DEDUPE-MED",
            unit="tablet",
            category="Analgesics",
        )
        self.prescription = Prescription.objects.create(
            prescription_id="RX-DEDUPE-001",
            patient=self.patient,
            doctor=self.user,
            created_by=self.user,
            status="dispensed",
        )
        self.item = PrescriptionItem.objects.create(
            prescription=self.prescription,
            generic=self.generic,
            medication=self.medication,
            quantity=Decimal("10"),
            unit="tablet",
            dispensed_quantity=Decimal("20"),
            is_dispensed=True,
        )
        self.receipt_line = DispensaryReceiptLine.objects.create(
            medication=self.medication,
            quantity=Decimal("100"),
            quantity_remaining=Decimal("80"),
            received_at=timezone.now(),
            batch_number="DEDUPE-BATCH",
        )
        self.first = self._dispense()
        self.second = self._dispense()

    def _dispense(self, quantity="10"):
        return Dispense.objects.create(
            prescription=self.prescription,
            prescription_item=self.item,
            medication=self.medication,
            dispensary_receipt_line=self.receipt_line,
            quantity=Decimal(quantity),
            unit="tablet",
            dispensed_by=self.user,
            batch_number="DEDUPE-BATCH",
            prescribed_medication_name_snapshot="Panadol 500mg",
            prescribed_unit_snapshot="tablet",
            dispense_context_snapshot="as_selected_brand",
        )

    def _record_coverage(self, dispense, quantity="10"):
        ActivityLog.objects.create(
            action="update",
            object_type="prescription",
            object_id=str(self.prescription.pk),
            module="pharmacy",
            metadata={
                "dispense_id": str(dispense.id),
                "coverage_quantity": float(quantity),
            },
        )

    def _run(self, *args):
        out = StringIO()
        call_command("dedupe_dispense_history", *args, stdout=out)
        return out.getvalue()

    def test_dry_run_reports_without_changing_records(self):
        self._record_coverage(self.first)
        self._record_coverage(self.second)

        output = self._run()

        self.assertIn("Dry run only", output)
        self.assertEqual(Dispense.objects.filter(prescription_item=self.item).count(), 2)
        self.item.refresh_from_db()
        self.receipt_line.refresh_from_db()
        self.assertEqual(self.item.dispensed_quantity, Decimal("20"))
        self.assertEqual(self.receipt_line.quantity_remaining, Decimal("80"))

    def test_apply_removes_duplicate_and_repairs_quantity_and_stock(self):
        self._record_coverage(self.first)
        self._record_coverage(self.second)
        backup = tempfile.NamedTemporaryFile(delete=False, suffix=".json")
        backup.close()
        self.addCleanup(os.unlink, backup.name)

        output = self._run("--apply", "--backup", backup.name)

        self.assertIn("Removed 1 duplicate row", output)
        self.assertEqual(Dispense.objects.filter(prescription_item=self.item).count(), 1)
        self.item.refresh_from_db()
        self.receipt_line.refresh_from_db()
        self.prescription.refresh_from_db()
        self.assertEqual(self.item.dispensed_quantity, Decimal("10"))
        self.assertTrue(self.item.is_dispensed)
        self.assertEqual(self.receipt_line.quantity_remaining, Decimal("90"))
        self.assertEqual(self.prescription.status, "dispensed")

        with open(backup.name, encoding="utf-8") as handle:
            payload = json.load(handle)
        self.assertEqual(len(payload[0]["deleted"]), 1)

    def test_apply_keeps_two_legitimate_pack_rows(self):
        self.item.quantity = Decimal("2")
        self.item.dispensed_quantity = Decimal("2")
        self.item.save(update_fields=["quantity", "dispensed_quantity"])
        self.receipt_line.quantity_remaining = Decimal("98")
        self.receipt_line.save(update_fields=["quantity_remaining"])
        self.first.quantity = Decimal("1")
        self.first.save(update_fields=["quantity"])
        self.second.quantity = Decimal("1")
        self.second.save(update_fields=["quantity"])
        self._record_coverage(self.first, "1")
        self._record_coverage(self.second, "1")

        output = self._run("--apply")

        self.assertIn("No removable duplicates", output)
        self.assertEqual(Dispense.objects.filter(prescription_item=self.item).count(), 2)
        self.receipt_line.refresh_from_db()
        self.assertEqual(self.receipt_line.quantity_remaining, Decimal("98"))

    def test_apply_removes_unrecorded_duplicate_but_keeps_prescribed_total(self):
        self.item.quantity = Decimal("1")
        self.item.dispensed_quantity = Decimal("1")
        self.item.save(update_fields=["quantity", "dispensed_quantity"])
        self.receipt_line.quantity_remaining = Decimal("98")
        self.receipt_line.save(update_fields=["quantity_remaining"])
        self.first.quantity = Decimal("1")
        self.first.save(update_fields=["quantity"])
        self.second.quantity = Decimal("1")
        self.second.save(update_fields=["quantity"])
        self._record_coverage(self.first, "1")
        self._record_coverage(self.second, "1")

        self._run("--apply")

        self.assertEqual(Dispense.objects.filter(prescription_item=self.item).count(), 1)
        self.item.refresh_from_db()
        self.receipt_line.refresh_from_db()
        self.assertEqual(self.item.dispensed_quantity, Decimal("1"))
        self.assertEqual(self.receipt_line.quantity_remaining, Decimal("99"))

    def test_rows_without_coverage_audit_are_skipped(self):
        output = self._run("--apply")

        self.assertIn("Skipped", output)
        self.assertEqual(Dispense.objects.filter(prescription_item=self.item).count(), 2)
        self.item.refresh_from_db()
        self.assertEqual(self.item.dispensed_quantity, Decimal("20"))
