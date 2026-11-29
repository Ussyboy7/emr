"""Attendance Statistics — footer totals and clinic-scoped summary."""
from datetime import date, time

from rest_framework import status
from rest_framework.test import APITestCase

from common.tests.support import create_test_user
from organization.models import OutpatientClinicType
from patients.models import Patient, Visit

URL = "/api/v1/reports/attendance-statistics/"


class AttendanceStatisticsTotalsTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.admin = create_test_user("att_totals_admin", superuser=True)
        # GOPD is seeded by migration; only add the second clinic.
        OutpatientClinicType.objects.get_or_create(
            code="gopd", defaults={"name": "GOPD", "is_active": True}
        )
        OutpatientClinicType.objects.get_or_create(
            name="Eye Clinic", defaults={"code": "eye-clinic", "is_active": True}
        )

        cls.patients = []
        for index, clinic in enumerate(("GOPD", "GOPD", "Eye Clinic"), start=1):
            patient = Patient.objects.create(
                patient_id=f"ATT-TOT-{index}",
                surname="Totals",
                first_name=f"Patient {index}",
                gender="male",
                date_of_birth=date(1990, 1, 1),
                category="employee",
            )
            cls.patients.append(patient)

        # Mon 2 Nov (GOPD), Tue 3 Nov (Eye Clinic) and Sat 7 Nov (GOPD).
        for patient, clinic, when in (
            (cls.patients[0], "GOPD", date(2026, 11, 2)),
            (cls.patients[1], "GOPD", date(2026, 11, 7)),
            (cls.patients[2], "Eye Clinic", date(2026, 11, 3)),
        ):
            Visit.objects.create(
                patient=patient,
                date=when,
                time=time(10, 0),
                status="completed",
                visit_type="consultation",
                clinic=clinic,
            )

    def setUp(self):
        self.client.force_authenticate(user=self.admin)

    def _get(self, **params):
        query = {"start_date": "2026-11-01", "end_date": "2026-11-30", **params}
        response = self.client.get(URL, query)
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        return response.data

    def test_weekend_block_is_a_duplicate_slice_excluded_from_totals(self):
        report = self._get()

        # GOPD rows count both GOPD visits (one of them on a Saturday); the
        # weekend block repeats the Saturday visit but is not added again.
        self.assertEqual(report["grand_total_all"], 3)
        self.assertEqual(report["weekend_summary"]["total"], 1)
        self.assertTrue(report["weekend_summary"]["duplicate_slice"])

        weekend_block = next(
            block for block in report["clinics"] if block["key"] == "weekend_call"
        )
        self.assertTrue(weekend_block["duplicate_slice"])
        self.assertEqual(report["footer"]["grand_total"]["row_total"], 3)

        footer_categories = sum(
            report["footer_columns"][key]["total"]
            for key in ("officers", "staff", "employee_dependants", "retirees", "retiree_dependents", "non_npa")
        )
        self.assertEqual(footer_categories, 3)

    def test_summary_is_scoped_to_the_selected_clinic(self):
        unfiltered = self._get()
        self.assertEqual(unfiltered["summary"]["scope"], "all_clinics")
        self.assertEqual(unfiltered["summary"]["total_visits"], 3)
        self.assertEqual(unfiltered["summary"]["total_unique_patients_seen"], 3)

        gopd = self._get(clinic_type="GOPD")
        self.assertEqual(gopd["summary"]["scope"], "clinic")
        self.assertEqual(gopd["summary"]["clinic_type"], "GOPD")
        self.assertEqual(gopd["summary"]["total_visits"], 2)
        self.assertEqual(gopd["summary"]["total_unique_patients_seen"], 2)
        self.assertEqual(gopd["grand_total_all"], 2)
        self.assertFalse(any(block["key"] == "weekend_call" for block in gopd["clinics"]))
