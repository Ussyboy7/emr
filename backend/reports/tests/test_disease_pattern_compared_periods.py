"""Disease Pattern Compared — period alignment and unique column labels."""
from datetime import date, datetime, time

from django.contrib.auth import get_user_model
from django.utils import timezone
from rest_framework.test import APITestCase

from consultation.models import ConsultationRoom, ConsultationSession, Diagnosis, ICD10Code
from patients.models import Patient, Visit
from reports.disease_pattern_report import build_disease_pattern_compared_report

User = get_user_model()


def _add_diagnosis(patient, doctor, room, code, description, when: date) -> None:
    """One completed consultation with a single coded diagnosis on ``when``."""
    visit = Visit.objects.create(
        patient=patient,
        date=when,
        time=time(9, 0),
        status="completed",
        visit_type="consultation",
        clinic="GOPD",
    )
    session = ConsultationSession.objects.create(
        room=room,
        patient=patient,
        doctor=doctor,
        visit=visit,
        status="completed",
    )
    # started_at is auto_now_add; the report filters on it.
    ConsultationSession.objects.filter(pk=session.pk).update(
        started_at=timezone.make_aware(datetime.combine(when, time(10, 0)))
    )
    icd, _ = ICD10Code.objects.get_or_create(
        code=code,
        defaults={"description": description, "category": "Test", "is_active": True},
    )
    Diagnosis.objects.create(
        patient=patient,
        visit=visit,
        session=session,
        icd10_code=icd,
        status="confirmed",
        certainty="confirmed",
        diagnosed_by=doctor,
    )


class DiseasePatternComparedPeriodTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.doctor = User.objects.create_superuser(
            username="compared_dr", password="testpass123", email="compared@test.local"
        )
        cls.patient = Patient.objects.create(
            patient_id="CMP-PT-001",
            surname="Doe",
            first_name="Jane",
            gender="female",
            date_of_birth=date(1990, 3, 15),
        )
        cls.room = ConsultationRoom.objects.create(name="Compared Room", room_number="CMP-R1")

    def _totals(self, report, code):
        row = next(item for item in report["data"] if item["code"] == code)
        return {
            period["label"]: row["periods"][period["key"]]["total"]
            for period in report["summary"]["periods"]
        }

    def test_whole_month_range_steps_back_by_calendar_month(self):
        _add_diagnosis(self.patient, self.doctor, self.room, "B54", "Malaria", date(2026, 9, 10))
        _add_diagnosis(self.patient, self.doctor, self.room, "I10", "Hypertension", date(2026, 10, 12))
        _add_diagnosis(self.patient, self.doctor, self.room, "E11", "Diabetes", date(2026, 11, 15))

        report = build_disease_pattern_compared_report(
            date(2026, 11, 1), date(2026, 11, 30), periods=3
        )

        self.assertEqual(report["period_labels"], ["SEP 2026", "OCT 2026", "NOV 2026"])
        self.assertEqual(len(set(report["period_labels"])), 3)

        periods = report["summary"]["periods"]
        self.assertEqual([p["period_start"] for p in periods], ["2026-09-01", "2026-10-01", "2026-11-01"])
        self.assertEqual([p["period_end"] for p in periods], ["2026-09-30", "2026-10-31", "2026-11-30"])

        self.assertEqual(
            self._totals(report, "B54"), {"SEP 2026": 1, "OCT 2026": 0, "NOV 2026": 0}
        )
        self.assertEqual(
            self._totals(report, "I10"), {"SEP 2026": 0, "OCT 2026": 1, "NOV 2026": 0}
        )
        self.assertEqual(
            self._totals(report, "E11"), {"SEP 2026": 0, "OCT 2026": 0, "NOV 2026": 1}
        )

    def test_custom_range_labels_are_unique_and_ordered(self):
        _add_diagnosis(self.patient, self.doctor, self.room, "B54", "Malaria", date(2026, 11, 7))

        report = build_disease_pattern_compared_report(
            date(2026, 11, 1), date(2026, 11, 15), periods=3
        )

        labels = report["period_labels"]
        self.assertEqual(len(labels), 3)
        self.assertEqual(len(set(labels)), 3, f"duplicate column labels: {labels}")

        periods = report["summary"]["periods"]
        ends = [p["period_end"] for p in periods]
        self.assertEqual(ends, sorted(ends), "periods must be chronological")
        self.assertEqual(periods[-1]["period_end"], "2026-11-15")

        # Each row exposes a count keyed by period start, and no key collides.
        row = report["data"][0]
        keys = [period["key"] for period in periods]
        self.assertEqual(sorted(row["periods"].keys()), sorted(keys))
        self.assertEqual(len(set(keys)), 3)
        self.assertEqual(
            keys,
            [f"{period['period_start']}..{period['period_end']}" for period in periods],
        )

    def test_limit_does_not_truncate_period_counts(self):
        # A is the top code in September, C only third there but first overall.
        for _ in range(3):
            _add_diagnosis(self.patient, self.doctor, self.room, "A01", "Alpha", date(2026, 9, 10))
        for _ in range(2):
            _add_diagnosis(self.patient, self.doctor, self.room, "A02", "Beta", date(2026, 9, 11))
        _add_diagnosis(self.patient, self.doctor, self.room, "A03", "Gamma", date(2026, 9, 12))
        for _ in range(5):
            _add_diagnosis(self.patient, self.doctor, self.room, "A03", "Gamma", date(2026, 10, 12))

        report = build_disease_pattern_compared_report(
            date(2026, 11, 1), date(2026, 11, 30), periods=3, limit=2
        )

        self.assertEqual(len(report["data"]), 2)
        self.assertEqual(report["data"][0]["code"], "A03")
        self.assertEqual(
            self._totals(report, "A03"), {"SEP 2026": 1, "OCT 2026": 5, "NOV 2026": 0}
        )
