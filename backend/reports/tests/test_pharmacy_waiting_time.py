"""Pharmacy waiting-time KPIs from prescription lifecycle timestamps."""
from datetime import date, datetime, timedelta

from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from common.tests.support import create_test_user
from organization.models import Clinic, SystemConfig
from patients.models import Patient
from pharmacy.models import Prescription
from pharmacy.waiting_time import build_pharmacy_waiting_time_report

URL = "/api/v1/reports/pharmacy-waiting-time/"


def _at(day: int, hour: int, minute: int = 0) -> datetime:
    return timezone.make_aware(datetime(2026, 11, day, hour, minute))


class PharmacyWaitingTimeTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.admin = create_test_user("waiting_admin", superuser=True)
        cls.pharmacist_one = create_test_user("waiting_pharmacist_one")
        cls.pharmacist_two = create_test_user("waiting_pharmacist_two")
        cls.patient = Patient.objects.create(
            patient_id="WAIT-001",
            surname="Waiting",
            first_name="Patient",
            gender="female",
            date_of_birth=date(1990, 1, 1),
            category="employee",
        )

        # 40-minute total: 10-minute queue + 30-minute dispensing.
        cls._prescription(
            "WAIT-RX-1",
            prescribed=_at(1, 9, 0),
            started=_at(1, 9, 10),
            dispensed=_at(1, 9, 40),
            pharmacist=cls.pharmacist_one,
        )
        # 60-minute total: 25-minute queue + 35-minute dispensing.
        cls._prescription(
            "WAIT-RX-2",
            prescribed=_at(1, 9, 0),
            started=_at(1, 9, 25),
            dispensed=_at(1, 10, 0),
            pharmacist=cls.pharmacist_two,
        )
        # Legacy order with no start: contributes only to total wait.
        cls._prescription(
            "WAIT-RX-3",
            prescribed=_at(1, 9, 0),
            started=None,
            dispensed=_at(1, 9, 20),
            pharmacist=cls.pharmacist_one,
        )
        # Total wait is valid even though the recorded start predates the order.
        cls._prescription(
            "WAIT-RX-4",
            prescribed=_at(1, 10, 0),
            started=_at(1, 9, 0),
            dispensed=_at(1, 10, 30),
            pharmacist=cls.pharmacist_two,
        )
        # Non-completed orders are excluded from completed waiting metrics.
        cancelled = cls._prescription(
            "WAIT-RX-5",
            prescribed=_at(1, 9, 0),
            started=_at(1, 9, 5),
            dispensed=_at(1, 9, 15),
            pharmacist=cls.pharmacist_one,
            status="cancelled",
        )
        cls.cancelled = cancelled

        cls.pending = Prescription.objects.create(
            prescription_id="WAIT-RX-PENDING",
            patient=cls.patient,
            status="pending",
        )
        Prescription.objects.filter(pk=cls.pending.pk).update(
            prescribed_at=_at(15, 11, 15)
        )

        cls.partial = Prescription.objects.create(
            prescription_id="WAIT-RX-PARTIAL",
            patient=cls.patient,
            status="partially_dispensed",
        )
        Prescription.objects.filter(pk=cls.partial.pk).update(
            prescribed_at=_at(15, 12, 0) - timedelta(days=40)
        )

    @classmethod
    def _prescription(
        cls,
        prescription_id: str,
        *,
        prescribed: datetime,
        started: datetime | None,
        dispensed: datetime,
        pharmacist,
        status: str = "dispensed",
    ):
        prescription = Prescription.objects.create(
            prescription_id=prescription_id,
            patient=cls.patient,
            created_by=cls.admin,
            status=status,
            dispensing_by=pharmacist,
            dispensing_started_at=started,
            dispensed_at=dispensed,
        )
        # ``prescribed_at`` is auto_now_add, so set the fixture timestamp after
        # creation without changing the model's normal write path.
        Prescription.objects.filter(pk=prescription.pk).update(
            prescribed_at=prescribed
        )
        return prescription

    def setUp(self):
        self.client.force_authenticate(user=self.admin)

    def _report(self):
        return build_pharmacy_waiting_time_report(
            start_date=date(2026, 11, 1),
            end_date=date(2026, 11, 30),
            group_by="month",
            now=_at(15, 12, 0),
        )

    def test_completed_orders_and_lifecycle_durations(self):
        report = self._report()
        summary = report["summary"]

        self.assertEqual(summary["completed_prescriptions"], 4)
        self.assertEqual(summary["measured_total"], 4)
        self.assertEqual(summary["average_total_minutes"], 37.5)
        self.assertEqual(summary["median_total_minutes"], 35.0)
        self.assertEqual(summary["p90_total_minutes"], 60.0)
        self.assertEqual(summary["within_target"], 2)
        self.assertEqual(summary["within_target_percentage"], 50.0)

        # The legacy order has no dispensing start, so it is excluded here.
        self.assertEqual(summary["measured_queue"], 2)
        self.assertEqual(summary["average_queue_minutes"], 17.5)
        self.assertEqual(summary["measured_dispensing"], 3)
        self.assertEqual(summary["average_dispensing_minutes"], 51.7)

    def test_current_queue_and_backlog_are_separate_snapshots(self):
        report = self._report()
        queue = report["current_queue"]
        backlog = report["backlog"]

        self.assertEqual(queue["active_prescriptions"], 1)
        self.assertEqual(queue["average_wait_minutes"], 45.0)
        self.assertEqual(queue["longest_wait_minutes"], 45.0)
        self.assertEqual(queue["by_status"], {"pending": 1})

        self.assertEqual(backlog["active_prescriptions"], 1)
        self.assertEqual(backlog["by_status"], {"partially_dispensed": 1})
        self.assertEqual(backlog["over_30_days"], 1)
        self.assertGreater(backlog["longest_wait_minutes"], 30 * 24 * 60)

    def test_pharmacist_breakdown_groups_completed_orders(self):
        rows = {
            row["pharmacist_id"]: row
            for row in self._report()["by_pharmacist"]
        }

        self.assertEqual(rows[self.pharmacist_one.pk]["completed"], 2)
        self.assertEqual(rows[self.pharmacist_one.pk]["average_total_minutes"], 30.0)
        self.assertEqual(rows[self.pharmacist_two.pk]["completed"], 2)
        self.assertEqual(rows[self.pharmacist_two.pk]["average_total_minutes"], 45.0)
        self.assertEqual(rows[self.pharmacist_two.pk]["within_target"], 1)

    def test_endpoint_returns_report_and_csv_export(self):
        response = self.client.get(
            URL,
            {"start_date": "2026-11-01", "end_date": "2026-11-30"},
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["summary"]["completed_prescriptions"], 4)
        self.assertEqual(response.data["target_minutes"], 30)
        self.assertTrue(response.data["by_pharmacist"])

        csv_response = self.client.get(
            URL,
            {
                "start_date": "2026-11-01",
                "end_date": "2026-11-30",
                "export": "csv",
            },
        )
        self.assertEqual(csv_response.status_code, status.HTTP_200_OK)
        self.assertIn("text/csv", csv_response["Content-Type"])
        self.assertIn(b"By Pharmacist", csv_response.content)

        pdf_response = self.client.get(
            URL,
            {
                "start_date": "2026-11-01",
                "end_date": "2026-11-30",
                "export": "pdf",
            },
        )
        self.assertEqual(pdf_response.status_code, status.HTTP_200_OK)
        self.assertIn("application/pdf", pdf_response["Content-Type"])
        self.assertGreater(len(pdf_response.content), 1000)

    def test_pharmacy_analytics_summary_embeds_waiting_time(self):
        response = self.client.get(
            "/api/v1/pharmacy/analytics/summary/",
            {"start": "2026-11-01", "end": "2026-11-30"},
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        waiting = response.data["waiting_time"]
        self.assertEqual(waiting["summary"]["completed_prescriptions"], 4)
        self.assertEqual(waiting["summary"]["average_total_minutes"], 37.5)
        self.assertTrue(waiting["by_pharmacist"])

        pdf_response = self.client.get(
            "/api/v1/pharmacy/analytics/summary/",
            {
                "start": "2026-11-01",
                "end": "2026-11-30",
                "export": "pdf",
            },
        )
        self.assertEqual(pdf_response.status_code, status.HTTP_200_OK)
        self.assertIn("application/pdf", pdf_response["Content-Type"])
        self.assertGreater(len(pdf_response.content), 1000)


class PharmacyAnalyticsFacilityScopeTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        SystemConfig.objects.update_or_create(
            key="multi_clinic_enabled",
            defaults={"value": "true", "description": "Enable multi-clinic mode (test)"},
        )
        cls.alpha, _ = Clinic.objects.get_or_create(
            code="WAIT-SCOPE-A", defaults={"name": "Waiting Alpha"}
        )
        cls.beta, _ = Clinic.objects.get_or_create(
            code="WAIT-SCOPE-B", defaults={"name": "Waiting Beta"}
        )

        cls.user = create_test_user(
            "waiting_scope_pharmacist", pages=["/pharmacy/analytics"]
        )
        cls.user.active_clinic = cls.alpha
        cls.user.location_clinic = cls.alpha
        cls.user.save(update_fields=["active_clinic", "location_clinic"])
        cls.user.location_clinics.add(cls.alpha)

        cls.patient = Patient.objects.create(
            patient_id="WAIT-SCOPE-PT",
            surname="Scope",
            first_name="Patient",
            gender="female",
            date_of_birth=date(1990, 1, 1),
            category="employee",
        )
        for clinic, prescription_id in (
            (cls.alpha, "WAIT-SCOPE-RX-A"),
            (cls.beta, "WAIT-SCOPE-RX-B"),
        ):
            prescription = Prescription.objects.create(
                prescription_id=prescription_id,
                patient=cls.patient,
                created_by=cls.user,
                status="dispensed",
                location_clinic=clinic,
                dispensed_at=_at(10, 10),
            )
            Prescription.objects.filter(pk=prescription.pk).update(
                prescribed_at=_at(10, 9)
            )

    def setUp(self):
        self.client.force_authenticate(user=self.user)

    def test_analytics_scopes_to_active_facility(self):
        response = self.client.get(
            "/api/v1/pharmacy/analytics/summary/",
            {"start": "2026-11-01", "end": "2026-11-30"},
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["scope"]["kind"], "facility")
        self.assertEqual(response.data["scope"]["label"], "Waiting Alpha")
        self.assertEqual(
            response.data["waiting_time"]["summary"]["completed_prescriptions"], 1
        )
