from datetime import date, datetime, time, timedelta
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from common.tests.support import grant_pages
from organization.models import Clinic
from patients.models import Patient
from pharmacy.models import Dispense, GenericMedication, Medication, Prescription, PrescriptionItem

User = get_user_model()

HISTORY_URL = "/api/v1/pharmacy/history/"


class DispenseHistoryTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.clinic = Clinic.objects.create(name="Bode Thomas Clinic", code="BODE-HISTORY")
        cls.user = User.objects.create_user(
            username="pharm_history",
            password="testpass123",
            system_role="Pharmacist",
            location_clinic=cls.clinic,
        )
        grant_pages(cls.user, ["/pharmacy", "/pharmacy/history"])
        cls.patient = Patient.objects.create(
            patient_id="PH-HIST-001",
            surname="History",
            first_name="Patient",
            gender="female",
            date_of_birth=date(1990, 1, 1),
        )
        cls.generic = GenericMedication.objects.create(
            name="Paracetamol",
            strength="500mg",
            dosage_form="tablet",
            unit="tablet",
        )
        cls.medication = Medication.objects.create(
            name="Panadol 500mg",
            generic=cls.generic,
            code="PH-HIST-MED",
            unit="tablet",
            category="Analgesics",
        )
        cls.other_medication = Medication.objects.create(
            name="Amoxil 500mg",
            generic=cls.generic,
            code="PH-HIST-MED-2",
            unit="capsule",
            category="Antibiotics",
        )

        today = timezone.localdate()
        noon = timezone.make_aware(datetime.combine(today, time(12, 0)))

        cls.two_line_rx = Prescription.objects.create(
            prescription_id="RX-HIST-001",
            patient=cls.patient,
            doctor=cls.user,
            created_by=cls.user,
            status="dispensed",
            location_clinic=cls.clinic,
            dispensing_started_at=noon - timedelta(minutes=20),
        )
        cls.line_one = PrescriptionItem.objects.create(
            prescription=cls.two_line_rx,
            generic=cls.generic,
            medication=cls.medication,
            quantity=Decimal("10"),
            unit="tablet",
            is_dispensed=True,
            dispensed_quantity=Decimal("10"),
        )
        cls.line_two = PrescriptionItem.objects.create(
            prescription=cls.two_line_rx,
            generic=cls.generic,
            medication=cls.other_medication,
            quantity=Decimal("10"),
            unit="capsule",
            is_dispensed=True,
            dispensed_quantity=Decimal("10"),
        )
        cls.unfilled_line = PrescriptionItem.objects.create(
            prescription=cls.two_line_rx,
            generic=cls.generic,
            medication=cls.medication,
            quantity=Decimal("7"),
            unit="tablet",
            is_dispensed=False,
            dispensed_quantity=Decimal("0"),
        )
        cls.dispense_one = Dispense.objects.create(
            prescription=cls.two_line_rx,
            prescription_item=cls.line_one,
            medication=cls.medication,
            quantity=Decimal("10"),
            unit="tablet",
            dispensed_by=cls.user,
            prescribed_medication_name_snapshot="Panadol 500mg",
            prescribed_unit_snapshot="tablet",
            dispense_context_snapshot="as_selected_brand",
        )
        cls.dispense_two = Dispense.objects.create(
            prescription=cls.two_line_rx,
            prescription_item=cls.line_two,
            medication=cls.other_medication,
            quantity=Decimal("10"),
            unit="capsule",
            dispensed_by=cls.user,
            prescribed_medication_name_snapshot="Amoxil 500mg",
            prescribed_unit_snapshot="capsule",
            dispense_context_snapshot="substituted",
        )
        Dispense.objects.filter(pk=cls.dispense_one.pk).update(
            dispensed_at=noon - timedelta(minutes=10)
        )
        Dispense.objects.filter(pk=cls.dispense_two.pk).update(dispensed_at=noon)

        cls.single_line_rx = Prescription.objects.create(
            prescription_id="RX-HIST-002",
            patient=cls.patient,
            doctor=cls.user,
            created_by=cls.user,
            status="dispensed",
            location_clinic=cls.clinic,
            dispensing_started_at=noon - timedelta(minutes=10),
        )
        cls.line_three = PrescriptionItem.objects.create(
            prescription=cls.single_line_rx,
            generic=cls.generic,
            medication=cls.medication,
            quantity=Decimal("5"),
            unit="tablet",
            is_dispensed=True,
            dispensed_quantity=Decimal("5"),
        )
        cls.dispense_three = Dispense.objects.create(
            prescription=cls.single_line_rx,
            prescription_item=cls.line_three,
            medication=cls.medication,
            quantity=Decimal("5"),
            unit="tablet",
            dispensed_by=cls.user,
            prescribed_medication_name_snapshot="Panadol 500mg",
            prescribed_unit_snapshot="tablet",
            dispense_context_snapshot="as_selected_brand",
        )
        Dispense.objects.filter(pk=cls.dispense_three.pk).update(
            dispensed_at=noon + timedelta(minutes=30)
        )

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def test_grouped_history_returns_one_row_per_prescription(self):
        response = self.client.get(HISTORY_URL, {"group_by": "prescription"})

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["count"], 2)
        self.assertEqual(len(response.data["results"]), 2)
        self.assertEqual(
            [row["prescription_id"] for row in response.data["results"]],
            ["RX-HIST-002", "RX-HIST-001"],
        )

    def test_grouped_history_includes_medication_lines_and_human_prescription_id(self):
        response = self.client.get(HISTORY_URL, {"group_by": "prescription"})
        grouped = next(
            row for row in response.data["results"] if row["prescription_id"] == "RX-HIST-001"
        )

        self.assertEqual(grouped["prescription"], self.two_line_rx.pk)
        self.assertEqual(len(grouped["medications"]), 2)
        self.assertEqual(grouped["substitutions"], 1)
        self.assertEqual(grouped["patient_details"]["patient_id"], "PH-HIST-001")
        self.assertEqual(
            {line["medication_name"] for line in grouped["medications"]},
            {"Panadol 500mg", "Amoxil 500mg"},
        )

    def test_grouped_history_includes_dispensed_and_unfilled_prescription_lines(self):
        response = self.client.get(HISTORY_URL, {"group_by": "prescription"})
        grouped = next(
            row for row in response.data["results"] if row["prescription_id"] == "RX-HIST-001"
        )

        self.assertEqual(len(grouped["prescription_lines"]), 3)
        lines = {line["id"]: line for line in grouped["prescription_lines"]}
        self.assertEqual(lines[self.line_one.pk]["quantity"], "10.00")
        self.assertEqual(lines[self.line_one.pk]["dispensed_quantity"], "10.00")
        self.assertEqual(lines[self.line_one.pk]["status"], "Dispensed")
        self.assertEqual(len(lines[self.line_one.pk]["dispenses"]), 1)
        self.assertEqual(lines[self.unfilled_line.pk]["quantity"], "7.00")
        self.assertEqual(lines[self.unfilled_line.pk]["dispensed_quantity"], "0.00")
        self.assertEqual(lines[self.unfilled_line.pk]["status"], "Not dispensed")
        self.assertEqual(lines[self.unfilled_line.pk]["dispenses"], [])

    def test_grouped_history_can_be_searched_by_the_displayed_prescription_id(self):
        response = self.client.get(
            HISTORY_URL,
            {"group_by": "prescription", "search": "RX-HIST-001"},
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["count"], 1)
        self.assertEqual(response.data["results"][0]["prescription_id"], "RX-HIST-001")

    def test_default_history_still_returns_individual_dispense_lines(self):
        response = self.client.get(HISTORY_URL)

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["count"], 3)

    def test_summary_counts_prescriptions_and_averages_wait_per_prescription(self):
        response = self.client.get(f"{HISTORY_URL}summary-stats/")

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["total"], 2)
        self.assertEqual(response.data["today"], 2)
        self.assertEqual(response.data["substitutions"], 1)
        # RX-HIST-001 takes 20 minutes, RX-HIST-002 takes 40 minutes.
        self.assertEqual(response.data["avg_wait_minutes"], 30)
