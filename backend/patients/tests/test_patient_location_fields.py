"""Patient clinic/facility and work-location are separate fields."""
from datetime import date

from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIClient

from organization.models import Clinic
from patients.models import Patient
from patients.serializers import PatientSerializer

User = get_user_model()


def _base_patient_data(**overrides):
    data = {
        "category": "employee",
        "surname": "Location",
        "first_name": "Test",
        "gender": "male",
        "date_of_birth": date(1990, 1, 1),
    }
    data.update(overrides)
    return data


class PatientLocationFieldTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.clinic = Clinic.objects.create(name="Bode Thomas Clinic", code="BODE-THOMAS")
        cls.other_clinic = Clinic.objects.create(name="Headquarters Clinic", code="HQ")
        cls.admin = User.objects.create_user(
            username="location_admin", password="x", is_superuser=True
        )
        cls.existing = Patient.objects.create(
            patient_id="E-LOC-001",
            category="employee",
            employee_type="Officer",
            surname="Existing",
            first_name="Worker",
            gender="female",
            date_of_birth=date(1985, 5, 5),
            personal_number="LOC-001",
            location_clinic=cls.clinic,
            location="",
        )

    def setUp(self):
        self.client = APIClient()

    def test_work_location_does_not_set_clinic_on_create(self):
        serializer = PatientSerializer(
            data=_base_patient_data(
                personal_number="LOC-002",
                location="Lagos Port Complex",
            )
        )
        self.assertTrue(serializer.is_valid(), serializer.errors)
        patient = serializer.save()
        self.assertEqual(patient.location, "Lagos Port Complex")
        self.assertIsNone(patient.location_clinic)

    def test_clinic_is_set_explicitly_on_create(self):
        serializer = PatientSerializer(
            data=_base_patient_data(
                personal_number="LOC-003",
                location="Headquarters Marina",
                location_clinic=self.clinic.id,
            )
        )
        self.assertTrue(serializer.is_valid(), serializer.errors)
        patient = serializer.save()
        self.assertEqual(patient.location, "Headquarters Marina")
        self.assertEqual(patient.location_clinic_id, self.clinic.id)
        self.assertEqual(serializer.data["location_clinic_name"], "Bode Thomas Clinic")

    def test_updating_work_location_does_not_change_clinic(self):
        serializer = PatientSerializer(
            self.existing, data={"location": "Onne Port Complex"}, partial=True
        )
        self.assertTrue(serializer.is_valid(), serializer.errors)
        patient = serializer.save()
        self.assertEqual(patient.location, "Onne Port Complex")
        self.assertEqual(patient.location_clinic_id, self.clinic.id)

    def test_updating_clinic_only_keeps_existing_empty_work_location(self):
        serializer = PatientSerializer(
            self.existing, data={"location_clinic": self.other_clinic.id}, partial=True
        )
        self.assertTrue(serializer.is_valid(), serializer.errors)
        patient = serializer.save()
        self.assertEqual(patient.location, "")
        self.assertEqual(patient.location_clinic_id, self.other_clinic.id)

    def test_list_and_detail_return_clinic_link_and_name(self):
        self.client.force_authenticate(user=self.admin)
        detail = self.client.get(f"/api/v1/patients/{self.existing.pk}/")
        self.assertEqual(detail.status_code, 200)
        self.assertEqual(detail.data["location_clinic"], self.clinic.id)
        self.assertEqual(detail.data["location_clinic_name"], "Bode Thomas Clinic")

        listing = self.client.get(
            f"/api/v1/patients/?search={self.existing.patient_id}"
        )
        self.assertEqual(listing.status_code, 200)
        rows = listing.data.get("results", listing.data)
        row = next(r for r in rows if r["id"] == self.existing.pk)
        self.assertEqual(row["location_clinic"], self.clinic.id)
        self.assertEqual(row["location_clinic_name"], "Bode Thomas Clinic")
        self.assertEqual(row["location"], "")
