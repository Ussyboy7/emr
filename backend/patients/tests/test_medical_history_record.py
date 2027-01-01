"""Patient-level medical history record completion and skip tests."""
from datetime import date

from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from patients.models import MedicalHistory, Patient

User = get_user_model()


class MedicalHistoryRecordTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_user(
            username="history_doctor",
            password="testpass123",
            first_name="History",
            last_name="Doctor",
            is_staff=True,
            is_superuser=True,
        )
        cls.patient = Patient.objects.create(
            patient_id="E-HISTORY-1",
            category="employee",
            surname="History",
            first_name="Patient",
            gender="female",
            date_of_birth=date(1990, 1, 1),
            personal_number="HIST-1",
        )

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def test_skip_history_records_when_and_who(self):
        res = self.client.post(f"/api/v1/patients/{self.patient.pk}/skip-history/")

        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertIsNotNone(res.data["history_skipped_at"])
        self.assertEqual(res.data["history_skipped_by_name"], "Doctor History")
        history = MedicalHistory.objects.get(patient=self.patient)
        self.assertIsNotNone(history.history_skipped_at)
        self.assertEqual(history.history_skipped_by, self.user)

    def test_update_history_completes_and_clears_skip(self):
        self.client.post(f"/api/v1/patients/{self.patient.pk}/skip-history/")

        res = self.client.patch(
            f"/api/v1/patients/{self.patient.pk}/update_history/",
            {
                "allergies": ["Penicillin"],
                "diagnoses": [{"name": "Hypertension", "status": "Active"}],
                "surgical_history": [],
                "family_history": [],
                "social_history": {"smoking": "Never"},
            },
            format="json",
        )

        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertIsNotNone(res.data["history_completed_at"])
        self.assertIsNone(res.data["history_skipped_at"])
        self.assertEqual(res.data["updated_by_name"], "Doctor History")
        history = MedicalHistory.objects.get(patient=self.patient)
        self.assertEqual(history.allergies, ["Penicillin"])
        self.assertIsNotNone(history.history_completed_at)
        self.assertIsNone(history.history_skipped_at)
        self.patient.refresh_from_db()
        self.assertEqual(self.patient.allergies, "Penicillin")

    def test_clinical_overview_exposes_history_status(self):
        res = self.client.get(f"/api/v1/patients/{self.patient.pk}/clinical-overview/")

        self.assertEqual(res.status_code, status.HTTP_200_OK)
        history = res.data["medical_history"]
        self.assertIn("history_completed_at", history)
        self.assertIn("history_skipped_at", history)
        self.assertIn("updated_by_name", history)
