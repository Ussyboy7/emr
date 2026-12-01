"""Tests for the separate clinic-coded eye/physio diagnosis reports."""

from datetime import date, datetime, time

from django.utils import timezone
from rest_framework.test import APITestCase

from common.tests.support import create_test_patient_visit, create_test_user
from consultation.models import ICD10Code
from eyecare.models import EyeOrder, EyeSession
from physiotherapy.models import PhysioOrder, PhysioSession
from reports.clinic_coded_diagnosis import (
    build_eye_clinic_coded_diagnosis_report,
    build_physio_clinic_coded_diagnosis_report,
)

PERIOD_START = date(2026, 3, 1)
PERIOD_END = date(2026, 3, 31)


def _completed_at(day: int = 5) -> datetime:
    return timezone.make_aware(datetime.combine(date(2026, 3, day), time(10, 0)))


class ClinicCodedDiagnosisReportTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        ICD10Code.objects.create(code="H25", description="Senile cataract", category="Eye")
        ICD10Code.objects.create(code="M17", description="Osteoarthritis of knee", category="Musculoskeletal")
        ICD10Code.objects.create(
            code="I10",
            description="Essential (primary) hypertension",
            category="Circulatory",
        )

    def setUp(self):
        self.user = create_test_user("clinic_coded_report", superuser=True)
        self.patient, self.visit = create_test_patient_visit(patient_id="CLINIC-CODED-001")

    def test_eye_report_counts_only_clinic_picker_codes(self):
        order = EyeOrder.objects.create(
            patient=self.patient,
            visit=self.visit,
            ordered_by=self.user,
            diagnosis="[Primary] I10 - Essential (primary) hypertension",
            clinic_diagnoses=[
                {"code": "H25", "name": "Senile cataract", "type": "Primary"}
            ],
        )
        EyeSession.objects.create(
            order=order,
            session_number=1,
            status="completed",
            scheduled_at=_completed_at(),
            completed_at=_completed_at(),
        )

        report = build_eye_clinic_coded_diagnosis_report(PERIOD_START, PERIOD_END)

        self.assertEqual([row["code"] for row in report["data"]], ["H25"])
        self.assertEqual(report["summary"]["uncoded_sessions"], 0)

    def test_eye_report_counts_sessions_without_a_clinic_code(self):
        order = EyeOrder.objects.create(
            patient=self.patient,
            visit=self.visit,
            ordered_by=self.user,
            diagnosis="[Primary] I10 - Essential (primary) hypertension",
        )
        EyeSession.objects.create(
            order=order,
            session_number=1,
            status="completed",
            scheduled_at=_completed_at(),
            completed_at=_completed_at(),
        )

        report = build_eye_clinic_coded_diagnosis_report(PERIOD_START, PERIOD_END)

        self.assertEqual(report["data"], [])
        self.assertEqual(report["summary"]["total_sessions"], 1)
        self.assertEqual(report["summary"]["uncoded_sessions"], 1)

    def test_physio_report_counts_only_clinic_picker_codes(self):
        order = PhysioOrder.objects.create(
            patient=self.patient,
            visit=self.visit,
            ordered_by=self.user,
            diagnosis="[Primary] I10 - Essential (primary) hypertension",
            clinic_diagnoses=[
                {"code": "M17", "name": "Osteoarthritis of knee", "type": "Primary"}
            ],
        )
        PhysioSession.objects.create(
            order=order,
            physiotherapist=self.user,
            session_number=1,
            status="completed",
            scheduled_at=_completed_at(),
            completed_at=_completed_at(),
        )

        report = build_physio_clinic_coded_diagnosis_report(PERIOD_START, PERIOD_END)

        self.assertEqual([row["code"] for row in report["data"]], ["M17"])
        self.assertEqual(report["summary"]["uncoded_sessions"], 0)
