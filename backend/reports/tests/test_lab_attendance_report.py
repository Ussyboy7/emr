"""Lab attendance report tests."""
from datetime import date, datetime, time

from django.test import TestCase
from django.utils import timezone

from laboratory.models import LabOrder
from patients.models import Patient, Visit
from reports.lab_attendance_report import build_lab_attendance_report, medical_exam_lab_orders_filter


class LabAttendanceReportTest(TestCase):
    def test_medical_exam_filter_includes_annual_checkup_visit_type(self):
        filt = medical_exam_lab_orders_filter(date(2026, 1, 1), date(2026, 1, 31))
        self.assertIn("annual_checkup", str(filt))

    def test_build_report_includes_medical_exam_row(self):
        report = build_lab_attendance_report(date(2026, 1, 1), date(2026, 1, 31))
        rows = report.get("data") or []
        med = next((r for r in rows if r.get("overlapping_slice")), None)
        self.assertIsNotNone(med)
        self.assertIn("Medical Exam", med["category"])
        self.assertIn("source", med)


class LabAttendanceOverlapTest(TestCase):
    """The Medical Exam row repeats patients already counted by category."""

    @classmethod
    def setUpTestData(cls):
        cls.officer = cls._patient("LAB-OV-1", "male", category="employee", employee_type="officer")
        cls.staff = cls._patient("LAB-OV-2", "female", category="employee", employee_type="staff")
        cls.retiree = cls._patient("LAB-OV-3", "male", category="retiree")

        # The officer's order comes from an annual check-up, so the same patient
        # is counted in both Officers and Medical Exam.
        annual_visit = Visit.objects.create(
            patient=cls.officer,
            date=date(2026, 1, 5),
            time=time(9, 0),
            status="completed",
            visit_type="annual_checkup",
            clinic="GOPD",
        )
        cls._lab_order(cls.officer, date(2026, 1, 5), visit=annual_visit)
        cls._lab_order(cls.staff, date(2026, 1, 6))
        cls._lab_order(cls.retiree, date(2026, 1, 7))

    @classmethod
    def _patient(cls, patient_id, gender, **fields):
        return Patient.objects.create(
            patient_id=patient_id,
            surname="Overlap",
            first_name=patient_id,
            gender=gender,
            date_of_birth=date(1990, 1, 1),
            **fields,
        )

    @classmethod
    def _lab_order(cls, patient, ordered_on, visit=None):
        order = LabOrder.objects.create(patient=patient, visit=visit)
        # ordered_at is auto_now_add, so pin it to the report period afterwards.
        LabOrder.objects.filter(pk=order.pk).update(
            ordered_at=timezone.make_aware(datetime.combine(ordered_on, time(10, 0)))
        )
        return order

    def test_medical_exam_row_is_flagged_and_excluded_from_totals(self):
        report = build_lab_attendance_report(date(2026, 1, 1), date(2026, 1, 31))
        rows = report["data"]
        summary = report["summary"]

        self.assertEqual(summary["grand_total"], 3)
        self.assertEqual(summary["total_male"], 2)
        self.assertEqual(summary["total_female"], 1)
        self.assertEqual(summary["medical_exam_total"], 1)

        med = next(row for row in rows if row.get("overlapping_slice"))
        self.assertIn("overlapping", med["category"])
        self.assertEqual(med["total"], 1)
        self.assertIsNone(med["percentage"])

        exclusive_rows = [row for row in rows if not row.get("overlapping_slice")]
        # Category rows partition the patient population exactly.
        self.assertEqual(sum(row["total"] for row in exclusive_rows), summary["grand_total"])
        self.assertEqual(
            sum(row["male"] + row["female"] for row in exclusive_rows),
            summary["grand_total"],
        )
        self.assertEqual(
            sum(row["male"] for row in exclusive_rows), summary["total_male"]
        )
        self.assertEqual(
            sum(row["female"] for row in exclusive_rows), summary["total_female"]
        )
        # Only the exclusive rows share the 100% breakdown.
        self.assertLessEqual(round(sum(row["percentage"] or 0 for row in rows), 1), 100.0)
