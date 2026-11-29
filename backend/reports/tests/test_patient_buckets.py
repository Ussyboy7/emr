"""Shared patient bucketing and the single-query demographics report."""
from datetime import date

from django.test import TestCase

from patients.models import Patient
from reports.patient_buckets import category_bucket
from reports.patient_demographics_report import build_patient_demographics_report


class PatientBucketRuleTests(TestCase):
    def test_dependent_without_type_is_an_employee_dependant(self):
        self.assertEqual(category_bucket("dependent", None, None), "employee_dependants")
        self.assertEqual(category_bucket("dependent", None, ""), "employee_dependants")

    def test_retiree_dependent_wins_over_employee_dependant(self):
        self.assertEqual(
            category_bucket("dependent", None, "Retiree Dependent"), "retiree_dependents"
        )

    def test_employee_splits_on_the_officer_flag(self):
        self.assertEqual(category_bucket("employee", "NPA Officer", None), "officers")
        self.assertEqual(category_bucket("employee", "Staff", None), "staff")
        self.assertEqual(category_bucket("employee", None, None), "staff")

    def test_known_categories_and_unknown_values(self):
        self.assertEqual(category_bucket("retiree"), "retirees")
        self.assertEqual(category_bucket("nonnpa"), "non_npa")
        self.assertIsNone(category_bucket("visitor"))


class PatientDemographicsQueryTests(TestCase):
    def test_report_runs_two_queries(self):
        for index in range(5):
            Patient.objects.create(
                patient_id=f"DEM-Q-{index}",
                surname="Query",
                first_name=f"Patient {index}",
                gender="male" if index % 2 else "female",
                date_of_birth=date(1990, 1, 1),
                category="dependent" if index % 2 else "employee",
                dependent_type=None,
            )

        with self.assertNumQueries(2):
            report = build_patient_demographics_report(
                date(2026, 1, 1), date(2026, 1, 31), all_time=True
            )

        self.assertEqual(report["summary"]["total_patients"], 5)
        categories = {row["category"]: row["count"] for row in report["category_breakdown"]}
        # Dependents with no dependent_type are counted, not dropped.
        self.assertEqual(categories["Employee Dependents"], 2)
        self.assertEqual(categories["Staff"], 3)
        self.assertNotIn("Other", categories)
