"""Escort log export — CSV must include every row, not the table's first page."""
import csv
from datetime import timedelta
from io import StringIO
from unittest.mock import patch

from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from common.tests.support import create_test_patient_visit, create_test_user
from wards.models import AdmissionEscort, PatientAdmission, Ward

URL = "/api/v1/reports/escort-log/"


class EscortLogCsvCompletenessTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.admin = create_test_user("escort_csv_admin", superuser=True)
        cls.ward = Ward.objects.create(
            name="Escort Ward",
            ward_code="EW1",
            ward_type="general",
            total_beds=5,
        )
        for index in range(3):
            patient, visit = create_test_patient_visit(patient_id=f"ESC-PT-{index}")
            admission = PatientAdmission.objects.create(
                patient=patient,
                visit=visit,
                ward=cls.ward,
                admission_diagnosis="Observation",
                created_by=cls.admin,
            )
            AdmissionEscort.objects.create(
                admission=admission,
                facility_name_snapshot=f"Facility {index}",
                departure_at=timezone.now() - timedelta(hours=index + 1),
                created_by=cls.admin,
            )

    def setUp(self):
        self.client.force_authenticate(user=self.admin)

    def test_csv_exports_rows_beyond_the_json_cap(self):
        with patch("reports.escort_log_report.ESCORT_LOG_ROW_LIMIT", 2):
            json_response = self.client.get(URL, {"period": "all"})
            csv_response = self.client.get(URL, {"period": "all", "export": "csv"})

        self.assertEqual(json_response.status_code, status.HTTP_200_OK)
        self.assertEqual(len(json_response.data["data"]), 2)
        self.assertEqual(json_response.data["summary"]["rows_returned"], 2)
        self.assertTrue(json_response.data["summary"]["rows_truncated"])

        self.assertEqual(csv_response.status_code, status.HTTP_200_OK)
        self.assertIn("text/csv", csv_response["Content-Type"])

        parsed = list(csv.reader(StringIO(csv_response.content.decode("utf-8-sig"))))
        header_index = next(
            index for index, row in enumerate(parsed) if row and row[0] == "sn"
        )
        facility_index = parsed[header_index].index("facility")
        data_rows = []
        for row in parsed[header_index + 1 :]:
            if not row:
                break  # the next table starts after a blank line
            data_rows.append(row)
        self.assertEqual(len(data_rows), 3)
        self.assertEqual(
            {row[facility_index] for row in data_rows},
            {"Facility 0", "Facility 1", "Facility 2"},
        )

    def test_summary_reports_no_truncation_when_cap_not_reached(self):
        response = self.client.get(URL, {"period": "all"})
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["summary"]["rows_returned"], 3)
        self.assertFalse(response.data["summary"]["rows_truncated"])
