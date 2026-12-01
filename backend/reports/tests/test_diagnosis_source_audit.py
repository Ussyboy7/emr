"""Tests for the read-only eye/physio diagnosis source audits."""

from datetime import date, datetime, time

from django.utils import timezone
from rest_framework.test import APITestCase

from common.tests.support import create_test_patient_visit, create_test_user
from consultation.models import ICD10Code
from eyecare.models import EyeOrder, EyeSession
from physiotherapy.models import PhysioOrder, PhysioSession
from reports.diagnosis_source_audit import (
    build_eye_diagnosis_source_audit,
    build_physio_diagnosis_source_audit,
)

PERIOD_START = date(2026, 3, 1)
PERIOD_END = date(2026, 3, 31)


def _when(day: int = 5) -> datetime:
    return timezone.make_aware(datetime.combine(date(2026, 3, day), time(10, 0)))


class DiagnosisSourceAuditTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        ICD10Code.objects.create(code="H25", description="Senile cataract", category="Eye")
        ICD10Code.objects.create(code="H40", description="Glaucoma", category="Eye")
        ICD10Code.objects.create(
            code="I10",
            description="Essential (primary) hypertension",
            category="Circulatory",
        )

    def setUp(self):
        self.user = create_test_user("source_audit", superuser=True)
        self.patient, self.visit = create_test_patient_visit(patient_id="AUDIT-001")

    def test_eye_audit_separates_coded_session_and_review_rows(self):
        order = EyeOrder.objects.create(
            patient=self.patient,
            visit=self.visit,
            ordered_by=self.user,
            diagnosis="[Primary] H25 - Senile cataract",
        )
        EyeOrder.objects.filter(pk=order.pk).update(ordered_at=_when(1))
        EyeSession.objects.create(
            order=order,
            session_number=1,
            status="completed",
            scheduled_at=_when(1),
            completed_at=_when(5),
            soap_note={"assessment": {"diagnosis": "GLAUCOMA"}},
        )

        report = build_eye_diagnosis_source_audit(PERIOD_START, PERIOD_END)

        by_source = {row["source"]: row for row in report["data"]}
        self.assertEqual(by_source["Order diagnosis"]["status"], "coded")
        self.assertEqual(by_source["Order diagnosis"]["codes"], ["H25"])
        self.assertEqual(by_source["Eye SOAP assessment"]["status"], "candidate")
        self.assertEqual(by_source["Eye SOAP assessment"]["candidate_codes"], ["H40"])
        self.assertEqual(report["summary"]["coded_rows"], 1)
        self.assertEqual(report["summary"]["candidate_rows"], 1)
        # The audit is read-only.
        order.refresh_from_db()
        self.assertEqual(order.diagnosis, "[Primary] H25 - Senile cataract")

    def test_eye_audit_marks_placeholders_and_uncertain_text(self):
        order = EyeOrder.objects.create(
            patient=self.patient,
            visit=self.visit,
            ordered_by=self.user,
            diagnosis="Nursing pool check-in — Eye Clinic",
        )
        EyeOrder.objects.filter(pk=order.pk).update(ordered_at=_when(2))
        EyeSession.objects.create(
            order=order,
            session_number=1,
            status="completed",
            scheduled_at=_when(2),
            completed_at=_when(6),
            soap_note={"assessment": {"diagnosis": "?GLAUCOMA"}},
        )

        report = build_eye_diagnosis_source_audit(PERIOD_START, PERIOD_END)

        by_source = {row["source"]: row for row in report["data"]}
        self.assertEqual(by_source["Order diagnosis"]["status"], "placeholder")
        self.assertEqual(by_source["Eye SOAP assessment"]["status"], "needs_review")
        self.assertEqual(report["summary"]["placeholder_rows"], 1)
        self.assertEqual(report["summary"]["needs_review_rows"], 1)

    def test_physio_audit_marks_awaiting_assessment_as_placeholder(self):
        order = PhysioOrder.objects.create(
            patient=self.patient,
            visit=self.visit,
            ordered_by=self.user,
            diagnosis="Awaiting physiotherapy assessment",
        )
        PhysioOrder.objects.filter(pk=order.pk).update(ordered_at=_when(4))

        report = build_physio_diagnosis_source_audit(PERIOD_START, PERIOD_END)

        self.assertEqual(report["data"][0]["status"], "placeholder")
        self.assertEqual(report["summary"]["placeholder_rows"], 1)

    def test_physio_audit_audits_order_and_clinical_reasoning(self):
        order = PhysioOrder.objects.create(
            patient=self.patient,
            visit=self.visit,
            ordered_by=self.user,
            diagnosis="[Primary] I10 - Essential (primary) hypertension",
        )
        PhysioOrder.objects.filter(pk=order.pk).update(ordered_at=_when(3))
        PhysioSession.objects.create(
            order=order,
            physiotherapist=self.user,
            session_number=1,
            status="completed",
            scheduled_at=_when(3),
            completed_at=_when(7),
            clinical_reasoning="Bilateral knee OA",
        )

        report = build_physio_diagnosis_source_audit(PERIOD_START, PERIOD_END)

        by_source = {row["source"]: row for row in report["data"]}
        self.assertEqual(by_source["Order diagnosis"]["codes"], ["I10"])
        self.assertEqual(by_source["Physio clinical reasoning"]["status"], "needs_review")
        self.assertEqual(report["summary"]["coded_rows"], 1)
        self.assertEqual(report["summary"]["needs_review_rows"], 1)
