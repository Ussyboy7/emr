"""Comprehensive report — every section honours the facility scope."""
from datetime import date, datetime, time

from django.contrib.auth import get_user_model
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from common.tests.support import create_test_user
from consultation.models import ConsultationRoom, ConsultationSession, Diagnosis, ICD10Code
from organization.models import Clinic, OutpatientClinicType, SystemConfig
from patients.models import Patient, Visit
from reports.comprehensive_report_bundle import build_comprehensive_report_bundle

User = get_user_model()

COMPREHENSIVE_URL = "/api/v1/reports/comprehensive/"
PERIOD = {"start_date": "2026-11-01", "end_date": "2026-11-30"}


class ComprehensiveFixturesMixin:
    """Two facilities, one completed consultation and diagnosis in each."""

    @classmethod
    def build_fixtures(cls):
        cls.alpha, _ = Clinic.objects.get_or_create(code="CMP-A", defaults={"name": "Alpha"})
        cls.beta, _ = Clinic.objects.get_or_create(code="CMP-B", defaults={"name": "Beta"})
        OutpatientClinicType.objects.get_or_create(
            code="gopd", defaults={"name": "GOPD", "is_active": True}
        )

        cls.doctor = User.objects.create_superuser(
            username=f"cmp_dr_{cls.__name__.lower()}",
            password="testpass123",
            email="cmp_dr@test.local",
        )
        cls.room = ConsultationRoom.objects.create(
            name=f"Bundle Room {cls.__name__}", room_number=f"CMP-BR-{cls.__name__[:10]}"
        )

        cls.pat_a = Patient.objects.create(
            patient_id=f"CMP-A-1-{cls.__name__[:12]}",
            surname="Alpha",
            first_name="One",
            gender="male",
            date_of_birth=date(1985, 1, 1),
            category="employee",
            location_clinic=cls.alpha,
        )
        cls.pat_b = Patient.objects.create(
            patient_id=f"CMP-B-1-{cls.__name__[:12]}",
            surname="Beta",
            first_name="Two",
            gender="female",
            date_of_birth=date(1985, 1, 1),
            category="employee",
            location_clinic=cls.beta,
        )

        cls.visit_a = Visit.objects.create(
            patient=cls.pat_a,
            date=date(2026, 11, 5),
            time=time(9, 0),
            status="completed",
            visit_type="consultation",
            clinic="GOPD",
            location_clinic=cls.alpha,
        )
        cls.visit_b = Visit.objects.create(
            patient=cls.pat_b,
            date=date(2026, 11, 6),
            time=time(10, 0),
            status="completed",
            visit_type="consultation",
            clinic="GOPD",
            location_clinic=cls.beta,
        )

        cls.malaria = ICD10Code.objects.create(
            code="B54", description="Malaria", category="Infectious", is_active=True
        )
        cls.htn = ICD10Code.objects.create(
            code="I10", description="Hypertension", category="Circulatory", is_active=True
        )
        for patient, visit, icd in (
            (cls.pat_a, cls.visit_a, cls.malaria),
            (cls.pat_b, cls.visit_b, cls.htn),
        ):
            session = ConsultationSession.objects.create(
                room=cls.room, patient=patient, doctor=cls.doctor, visit=visit, status="completed"
            )
            ConsultationSession.objects.filter(pk=session.pk).update(
                started_at=timezone.make_aware(datetime(2026, 11, 5, 11, 0))
            )
            Diagnosis.objects.create(
                patient=patient,
                visit=visit,
                session=session,
                icd10_code=icd,
                status="confirmed",
                certainty="confirmed",
                diagnosed_by=cls.doctor,
            )


class ComprehensiveBundleScopeTests(ComprehensiveFixturesMixin, APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.build_fixtures()

    def _section(self, bundle, key):
        return next(section for section in bundle["sections"] if section["key"] == key)

    def test_every_section_is_scoped_to_the_requested_facility(self):
        bundle = build_comprehensive_report_bundle(
            date(2026, 11, 1), date(2026, 11, 30), org_facility_id=self.alpha.id
        )

        for section in bundle["sections"]:
            self.assertNotIn(
                "error", section["report"], f"{section['key']} failed: {section['report']}"
            )

        attendance = self._section(bundle, "attendance_statistics")["report"]
        self.assertEqual(attendance["grand_total_all"], 1)

        summary = self._section(bundle, "attendance_summary")["report"]["summary"]
        self.assertEqual(summary["grand_total"], 1)
        self.assertEqual(summary["total_visits"], 1)

        disease = self._section(bundle, "disease_pattern")["report"]["summary"]
        self.assertEqual(disease["grand_total"], 1)

    def test_attendance_statistics_section_exposes_a_headline_total(self):
        """The hub card reads grand_total_all; it must exist (it used to read 0)."""
        bundle = build_comprehensive_report_bundle(
            date(2026, 11, 1), date(2026, 11, 30), org_facility_id=self.alpha.id
        )
        attendance = self._section(bundle, "attendance_statistics")["report"]
        self.assertIn("grand_total_all", attendance)
        self.assertGreater(attendance["grand_total_all"], 0)


class ComprehensiveEndpointScopeTests(ComprehensiveFixturesMixin, APITestCase):
    """A facility user's /reports/comprehensive/ must not include other facilities."""

    @classmethod
    def setUpTestData(cls):
        cls.build_fixtures()
        SystemConfig.objects.update_or_create(
            key="multi_clinic_enabled",
            defaults={"value": "true", "description": "Enable multi-clinic mode (test)"},
        )
        cls.alpha_user = create_test_user("cmp_scope_alpha", pages=["/medical-records/reports"])
        cls.alpha_user.location_clinic = cls.alpha
        cls.alpha_user.active_clinic = cls.alpha
        cls.alpha_user.save()
        cls.alpha_user.location_clinics.add(cls.alpha)

    def setUp(self):
        self.client.force_authenticate(user=self.alpha_user)

    def test_endpoint_hides_other_facility_data_in_every_section(self):
        resp = self.client.get(COMPREHENSIVE_URL, PERIOD)
        self.assertEqual(resp.status_code, status.HTTP_200_OK)

        sections = {section["key"]: section["report"] for section in resp.data["sections"]}
        self.assertEqual(sections["attendance_statistics"]["grand_total_all"], 1)
        self.assertEqual(sections["attendance_summary"]["summary"]["grand_total"], 1)
        self.assertEqual(sections["disease_pattern"]["summary"]["grand_total"], 1)
