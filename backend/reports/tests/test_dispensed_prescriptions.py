"""Prescriptions report — order totals and the medication-table cap."""
import csv
from datetime import date, datetime
from io import StringIO
from unittest.mock import patch

from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from common.tests.support import create_test_user
from patients.models import Patient
from pharmacy.models import (
    Dispense,
    GenericMedication,
    Medication,
    Prescription,
    PrescriptionItem,
)

URL = "/api/v1/reports/dispensed-prescriptions/"


def _at(day: int, year: int = 2026) -> datetime:
    return timezone.make_aware(datetime(year, 11, day, 10, 0))


class DispensedPrescriptionsTotalsTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.admin = create_test_user("presc_totals_admin", superuser=True)

        cls.male_patient = Patient.objects.create(
            patient_id="PRESC-TOT-1",
            surname="Totals",
            first_name="Male",
            gender="male",
            date_of_birth=date(1990, 1, 1),
            category="employee",
        )
        cls.female_patient = Patient.objects.create(
            patient_id="PRESC-TOT-2",
            surname="Totals",
            first_name="Female",
            gender="female",
            date_of_birth=date(1992, 1, 1),
            category="employee",
        )

        paracetamol = GenericMedication.objects.create(
            name="Paracetamol", strength="500mg", dosage_form="tablet", route="oral"
        )
        amoxicillin = GenericMedication.objects.create(
            name="Amoxicillin", strength="250mg", dosage_form="capsule", route="oral"
        )
        cls.panadol = Medication.objects.create(
            name="Panadol", generic=paracetamol, code="PRESC-PAN-500", unit="tablet"
        )
        cls.amoxil = Medication.objects.create(
            name="Amoxil", generic=amoxicillin, code="PRESC-AMX-250", unit="capsule"
        )

        # Three dispensed orders for two patients; Panadol is dispensed twice.
        cls._order(cls.male_patient, 5, [(cls.panadol, "10"), (cls.amoxil, "4")])
        cls._order(cls.male_patient, 12, [(cls.panadol, "5")])
        cls._order(cls.female_patient, 20, [(cls.amoxil, "2")])

    @classmethod
    def _order(cls, patient, day, lines, *, year: int = 2026):
        when = _at(day, year)
        prescription = Prescription.objects.create(
            patient=patient,
            status="dispensed",
            dispensed_at=when,
        )
        for medication, quantity in lines:
            item = PrescriptionItem.objects.create(
                prescription=prescription,
                generic=medication.generic,
                medication=medication,
                quantity=quantity,
                unit=medication.unit,
                dispensed_quantity=quantity,
            )
            dispense = Dispense.objects.create(
                prescription=prescription,
                prescription_item=item,
                medication=medication,
                quantity=quantity,
                unit=medication.unit,
            )
            Dispense.objects.filter(pk=dispense.pk).update(dispensed_at=when)
        return prescription

    def setUp(self):
        self.client.force_authenticate(user=self.admin)

    def _get(self, **params):
        query = {"start_date": "2026-11-01", "end_date": "2026-11-30", **params}
        response = self.client.get(URL, query)
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        return response.data

    def test_year_only_filter_uses_that_calendar_year(self):
        # A 2025 order must not leak into a year=2026 request, and a year-only
        # request must not 500 while parsing the absent start/end dates.
        self._order(self.female_patient, 15, [(self.panadol, "1")], year=2025)

        response = self.client.get(URL, {"year": "2026"})
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["summary"]["total"], 3)
        self.assertEqual(response.data["summary"]["total_patients"], 2)
        self.assertEqual(sum(row["total"] for row in response.data["data"]), 3)

    def test_summary_counts_orders_not_patients(self):
        report = self._get()
        summary = report["summary"]

        # Three dispensed orders across two patients. ``total`` is the order
        # count and the patient count is reported separately; no grand_total
        # alias may reappear to be mistaken for a patient count.
        self.assertEqual(summary["total"], 3)
        self.assertEqual(summary["total_patients"], 2)
        self.assertEqual(summary["total_male"], 1)
        self.assertEqual(summary["total_female"], 1)
        self.assertNotIn("grand_total", summary)
        self.assertEqual(sum(row["total"] for row in report["data"]), summary["total"])

        # Two medication groups, both shown, so nothing is truncated.
        self.assertEqual(report["dispensed_items_total"], 2)
        self.assertEqual(report["dispensed_items_limit"], 200)
        self.assertFalse(report["dispensed_items_truncated"])
        self.assertEqual(
            [row["quantity_dispensed"] for row in report["dispensed_items"]], [15.0, 6.0]
        )

    def test_csv_export_omits_grand_total(self):
        response = self.client.get(
            URL,
            {
                "start_date": "2026-11-01",
                "end_date": "2026-11-30",
                "export": "csv",
            },
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIn("text/csv", response["Content-Type"])

        parsed = list(csv.reader(StringIO(response.content.decode("utf-8-sig"))))
        summary_rows = {row[0]: row[1] for row in parsed if len(row) == 2}
        self.assertEqual(summary_rows["total"], "3")
        self.assertEqual(summary_rows["total_patients"], "2")
        self.assertNotIn("grand_total", summary_rows)

    def test_medication_cap_is_reported_not_silent(self):
        # A third medication group, dispensed once.
        codeine_generic = GenericMedication.objects.create(
            name="Codeine", strength="15mg", dosage_form="tablet", route="oral"
        )
        codeine = Medication.objects.create(
            name="Codeine Phosphate",
            generic=codeine_generic,
            code="PRESC-COD-15",
            unit="tablet",
        )
        self._order(self.female_patient, 22, [(codeine, "1")])

        with patch("reports.dispensed_prescriptions.DISPENSED_ITEMS_LIMIT", 2):
            report = self._get()

        self.assertEqual(report["dispensed_items_total"], 3)
        self.assertEqual(report["dispensed_items_limit"], 2)
        self.assertTrue(report["dispensed_items_truncated"])
        # The cap keeps the highest-quantity groups and says how many exist.
        self.assertEqual(len(report["dispensed_items"]), 2)
        self.assertEqual(
            [row["medication"] for row in report["dispensed_items"]],
            ["Panadol", "Amoxil"],
        )
