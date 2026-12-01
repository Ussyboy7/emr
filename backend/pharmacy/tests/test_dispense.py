"""Pharmacy dispense API tests — stock decrement and validation."""
from datetime import date, time
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from common.tests.support import grant_pages
from patients.models import Patient
from pharmacy.models import (
    DispensaryReceiptLine,
    GenericMedication,
    Medication,
    Prescription,
    PrescriptionItem,
)

User = get_user_model()


class PharmacyDispenseApiTests(TestCase):
    def setUp(self):
        self.pharmacist = User.objects.create_user(
            username="pharm_dispense",
            password="testpass123",
            system_role="Pharmacist",
            first_name="Pharma",
            last_name="Cist",
        )
        grant_pages(self.pharmacist, ["/pharmacy", "/pharmacy/prescriptions"])

        self.client = APIClient()
        self.client.force_authenticate(user=self.pharmacist)

        self.patient = Patient.objects.create(
            patient_id="PH-PT-001",
            surname="Dispense",
            first_name="Patient",
            gender="male",
            date_of_birth=date(1990, 1, 1),
        )
        self.doctor = User.objects.create_user(
            username="pharm_dr",
            password="testpass123",
            system_role="Medical Doctor",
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
            code="PH-MED-001",
            unit="tablet",
            category="Analgesics",
        )
        self.prescription = Prescription.objects.create(
            prescription_id="RX-PH-TEST-001",
            patient=self.patient,
            doctor=self.doctor,
            created_by=self.doctor,
            status="pending",
        )
        self.item = PrescriptionItem.objects.create(
            prescription=self.prescription,
            generic=self.generic,
            medication=self.medication,
            quantity=Decimal("10"),
            unit="tablet",
        )
        self.receipt_line = DispensaryReceiptLine.objects.create(
            medication=self.medication,
            quantity=Decimal("100"),
            quantity_remaining=Decimal("100"),
            received_at=timezone.now(),
            batch_number="BATCH-001",
        )

    def _dispense_url(self):
        return f"/api/v1/pharmacy/prescriptions/{self.prescription.pk}/dispense/"

    def test_dispense_decrements_receipt_line_and_marks_item(self):
        res = self.client.post(
            self._dispense_url(),
            {
                "item_id": self.item.pk,
                "quantity": "2",
                "coverage_quantity": "2",
                "receipt_line_id": self.receipt_line.pk,
            },
            format="json",
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)

        self.receipt_line.refresh_from_db()
        self.item.refresh_from_db()
        self.prescription.refresh_from_db()

        self.assertEqual(self.receipt_line.quantity_remaining, Decimal("98"))
        self.assertEqual(self.item.dispensed_quantity, Decimal("2"))
        self.assertFalse(self.item.is_dispensed)

    def test_dispense_rejects_insufficient_stock(self):
        res = self.client.post(
            self._dispense_url(),
            {
                "item_id": self.item.pk,
                "quantity": "150",
                "coverage_quantity": "10",
                "receipt_line_id": self.receipt_line.pk,
            },
            format="json",
        )
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("Insufficient stock", res.data.get("error", ""))

        self.receipt_line.refresh_from_db()
        self.assertEqual(self.receipt_line.quantity_remaining, Decimal("100"))

    def test_retried_dispense_with_same_idempotency_key_creates_one_record(self):
        payload = {
            "item_id": self.item.pk,
            "quantity": "2",
            "coverage_quantity": "10",
            "receipt_line_id": self.receipt_line.pk,
        }
        first = self.client.post(
            self._dispense_url(), payload, format="json", HTTP_IDEMPOTENCY_KEY="dispense-retry-1"
        )
        second = self.client.post(
            self._dispense_url(), payload, format="json", HTTP_IDEMPOTENCY_KEY="dispense-retry-1"
        )

        self.assertEqual(first.status_code, status.HTTP_200_OK)
        self.assertEqual(second.status_code, status.HTTP_200_OK)
        self.assertEqual(second.data["id"], first.data["id"])
        self.assertEqual(self.prescription.dispenses.count(), 1)

        self.receipt_line.refresh_from_db()
        self.item.refresh_from_db()
        self.assertEqual(self.receipt_line.quantity_remaining, Decimal("98"))
        self.assertEqual(self.item.dispensed_quantity, Decimal("10"))

    def test_dispense_rejects_already_fully_dispensed_line(self):
        payload = {
            "item_id": self.item.pk,
            "quantity": "2",
            "coverage_quantity": "10",
            "receipt_line_id": self.receipt_line.pk,
        }
        first = self.client.post(self._dispense_url(), payload, format="json")
        second = self.client.post(self._dispense_url(), payload, format="json")

        self.assertEqual(first.status_code, status.HTTP_200_OK)
        self.assertEqual(second.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("already fully dispensed", second.data.get("error", ""))
        self.assertEqual(self.prescription.dispenses.count(), 1)

        self.receipt_line.refresh_from_db()
        self.item.refresh_from_db()
        self.assertEqual(self.receipt_line.quantity_remaining, Decimal("98"))
        self.assertEqual(self.item.dispensed_quantity, Decimal("10"))

    def test_dispense_rejects_more_than_the_remaining_quantity(self):
        first = self.client.post(
            self._dispense_url(),
            {
                "item_id": self.item.pk,
                "quantity": "2",
                "coverage_quantity": "6",
                "receipt_line_id": self.receipt_line.pk,
            },
            format="json",
        )
        second = self.client.post(
            self._dispense_url(),
            {
                "item_id": self.item.pk,
                "quantity": "2",
                "coverage_quantity": "5",
                "receipt_line_id": self.receipt_line.pk,
            },
            format="json",
        )

        self.assertEqual(first.status_code, status.HTTP_200_OK)
        self.assertEqual(second.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("remaining 4", second.data.get("error", ""))
        self.assertEqual(self.prescription.dispenses.count(), 1)

        self.receipt_line.refresh_from_db()
        self.item.refresh_from_db()
        self.assertEqual(self.receipt_line.quantity_remaining, Decimal("98"))
        self.assertEqual(self.item.dispensed_quantity, Decimal("6"))

    def test_dispense_rejects_zero_quantity(self):
        res = self.client.post(
            self._dispense_url(),
            {
                "item_id": self.item.pk,
                "quantity": "0",
                "coverage_quantity": "0",
                "receipt_line_id": self.receipt_line.pk,
            },
            format="json",
        )
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)

    def test_complete_dispensing_requires_dispense_capability(self):
        doctor = User.objects.create_user(
            username="pharm_consult_dr",
            password="testpass123",
            system_role="Medical Doctor",
        )
        grant_pages(doctor, ["/consultation"])
        self.client.force_authenticate(user=doctor)

        res = self.client.post(
            f"/api/v1/pharmacy/prescriptions/{self.prescription.pk}/complete_dispensing/",
            format="json",
        )

        self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)
        self.prescription.refresh_from_db()
        self.item.refresh_from_db()
        self.assertEqual(self.prescription.status, "pending")
        self.assertFalse(self.item.is_dispensed)

    def test_pharmacist_cannot_complete_with_unfilled_active_lines(self):
        res = self.client.post(
            f"/api/v1/pharmacy/prescriptions/{self.prescription.pk}/complete_dispensing/",
            format="json",
        )

        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("10", str(res.data))
        self.prescription.refresh_from_db()
        self.item.refresh_from_db()
        self.assertEqual(self.prescription.status, "pending")
        self.assertFalse(self.item.is_dispensed)
        self.assertEqual(self.item.dispensed_quantity, Decimal("0"))

    def test_pharmacist_can_complete_when_all_active_lines_are_fully_recorded(self):
        self.item.dispensed_quantity = Decimal("10")
        self.item.save(update_fields=["dispensed_quantity"])

        res = self.client.post(
            f"/api/v1/pharmacy/prescriptions/{self.prescription.pk}/complete_dispensing/",
            format="json",
        )

        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.prescription.refresh_from_db()
        self.item.refresh_from_db()
        self.assertEqual(self.prescription.status, "dispensed")
        self.assertTrue(self.item.is_dispensed)
        self.assertEqual(self.item.dispensed_quantity, Decimal("10"))
        # Completion without opening the dispense modal must not invent a start
        # timestamp; queue/dispensing KPIs should treat this as unmeasured.
        self.assertIsNone(self.prescription.dispensing_started_at)

    def test_full_dispense_marks_item_and_prescription_dispensed(self):
        res = self.client.post(
            self._dispense_url(),
            {
                "item_id": self.item.pk,
                "quantity": "2",
                "coverage_quantity": "10",
                "receipt_line_id": self.receipt_line.pk,
            },
            format="json",
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)

        self.item.refresh_from_db()
        self.receipt_line.refresh_from_db()
        self.prescription.refresh_from_db()
        self.assertEqual(self.item.dispensed_quantity, Decimal("10"))
        self.assertTrue(self.item.is_dispensed)
        self.assertEqual(self.receipt_line.quantity_remaining, Decimal("98"))
        self.assertEqual(self.prescription.status, "dispensed")
