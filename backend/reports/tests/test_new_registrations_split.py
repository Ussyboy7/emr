"""New registrations — genuine first-time patients separated from backfill."""
from datetime import date

from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from common.tests.support import create_test_user
from patients.models import Patient

URL = "/api/v1/reports/new-registrations/"


class NewRegistrationsSplitTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.admin = create_test_user("newregs_admin", superuser=True)
        for index in range(2):
            Patient.objects.create(
                patient_id=f"NEWREG-FIRST-{index}",
                surname="New",
                first_name=f"First {index}",
                gender="male",
                date_of_birth=date(1990, 1, 1),
                is_first_time_patient=True,
            )
        for index in range(3):
            Patient.objects.create(
                patient_id=f"NEWREG-OLD-{index}",
                surname="Old",
                first_name=f"Backfill {index}",
                gender="female",
                date_of_birth=date(1990, 1, 1),
                is_first_time_patient=False,
            )

    def setUp(self):
        self.client.force_authenticate(user=self.admin)

    def test_backfilled_patients_are_not_counted_as_new(self):
        today = timezone.localdate()
        response = self.client.get(
            URL, {"start_date": today.isoformat(), "end_date": today.isoformat()}
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)

        data = response.data
        self.assertEqual(data["total"], 5)
        self.assertEqual(data["first_time_patients"], 2)
        self.assertEqual(data["backfilled_patients"], 3)
        self.assertEqual(data["paper_record_patients"], 3)
        self.assertEqual(data["summary"]["new_registrations"], 2)
        self.assertEqual(data["summary"]["backfilled_patients"], 3)

        first_time = sum(row["first_time"] for row in data["daily_data"])
        backfilled = sum(row["backfilled"] for row in data["daily_data"])
        self.assertEqual(first_time, 2)
        self.assertEqual(backfilled, 3)
        self.assertEqual(data["by_category_backfilled"]["employee"], 3)
        self.assertEqual(data["by_category_backfilled"]["dependent"], 0)
        self.assertEqual(data["by_category_first_time"]["employee"], 2)
