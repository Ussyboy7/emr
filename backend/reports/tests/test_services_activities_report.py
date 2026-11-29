"""Services & Activities — denominator basis and sick-leave facility scoping."""
from datetime import date

from rest_framework import status
from rest_framework.test import APITestCase

from common.tests.support import create_test_user
from nursing.models import Procedure
from organization.models import Clinic, SystemConfig
from patients.models import MedicalCertificate, Patient

URL = "/api/v1/reports/services-activities/"


def _patient(patient_id, gender, clinic=None):
    return Patient.objects.create(
        patient_id=patient_id,
        surname="Services",
        first_name=patient_id,
        gender=gender,
        date_of_birth=date(1990, 1, 1),
        location_clinic=clinic,
    )


class ServicesActivitiesDenominatorTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.admin = create_test_user("services_denominator_admin", superuser=True)
        cls.male = _patient("SERV-M", "male")
        cls.female = _patient("SERV-F", "female")

        # Three service events across two patients.
        for index in range(2):
            Procedure.objects.create(
                patient=cls.male,
                procedure_type="injection",
                description=f"Injection {index}",
            )
        Procedure.objects.create(
            patient=cls.female,
            procedure_type="injection",
            description="Injection",
        )

    def setUp(self):
        self.client.force_authenticate(user=self.admin)

    def test_event_totals_reconcile_and_patients_are_reported_separately(self):
        response = self.client.get(URL, {"period": "all"})
        self.assertEqual(response.status_code, status.HTTP_200_OK)

        summary = response.data["summary"]
        rows = response.data["data"]

        # Rows, percentages and headline gender numbers share the event basis.
        self.assertEqual(summary["total"], 3)
        self.assertEqual(summary["total_male"], 2)
        self.assertEqual(summary["total_female"], 1)
        self.assertEqual(summary["total_male"] + summary["total_female"], summary["total"])
        self.assertEqual(
            sum(row["male"] + row["female"] for row in rows), summary["total"]
        )
        self.assertAlmostEqual(
            sum(row["percentage"] for row in rows), 100.0, places=1
        )

        # Distinct patients are a different measure, not mixed into the above.
        self.assertEqual(summary["total_patients"], 2)
        self.assertEqual(summary["total_male_patients"], 1)
        self.assertEqual(summary["total_female_patients"], 1)
        self.assertEqual(
            summary["total_male_patients"] + summary["total_female_patients"],
            summary["total_patients"],
        )
        self.assertNotEqual(summary["total_patients"], summary["total"])


class ServicesActivitiesSickLeaveScopeTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        SystemConfig.objects.update_or_create(
            key="multi_clinic_enabled",
            defaults={"value": "true", "description": "Enable multi-clinic mode (test)"},
        )
        cls.alpha, _ = Clinic.objects.get_or_create(
            code="SERV-A", defaults={"name": "Services Alpha"}
        )
        cls.beta, _ = Clinic.objects.get_or_create(
            code="SERV-B", defaults={"name": "Services Beta"}
        )

        cls.alpha_user = create_test_user(
            "services_alpha", pages=["/medical-records/reports"]
        )
        cls.alpha_user.location_clinic = cls.alpha
        cls.alpha_user.active_clinic = cls.alpha
        cls.alpha_user.save()
        cls.alpha_user.location_clinics.add(cls.alpha)

        cls.alpha_patient = _patient("SERV-SCOPE-A", "male", clinic=cls.alpha)
        cls.beta_patient = _patient("SERV-SCOPE-B", "female", clinic=cls.beta)

        # Certificates are scoped by the patient's facility, so both are issued
        # by a Beta-based user: issuer-clinic scoping would hide Alpha's one.
        cls.beta_issuer = create_test_user("services_beta_issuer")
        cls.beta_issuer.location_clinic = cls.beta
        cls.beta_issuer.save()

        cls._certificate(cls.alpha_patient, "SERV-CERT-A")
        cls._certificate(cls.beta_patient, "SERV-CERT-B")

    @classmethod
    def _certificate(cls, patient, number):
        return MedicalCertificate.objects.create(
            patient=patient,
            purpose="illness",
            valid_from=date(2026, 1, 5),
            valid_to=date(2026, 1, 9),
            sick_leave_days=5,
            certificate_number=number,
            issued_by=cls.beta_issuer,
        )

    def _sick_leave_row(self):
        response = self.client.get(URL, {"period": "all"})
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        return next(
            row for row in response.data["data"] if row["category"] == "Sick Leave"
        )

    def test_sick_leave_scopes_by_patient_facility_not_issuer(self):
        self.client.force_authenticate(user=self.alpha_user)
        row = self._sick_leave_row()
        self.assertEqual(row["count"], 1)
        self.assertEqual(row["male"], 1)
        self.assertEqual(row["female"], 0)

    def test_unscoped_report_counts_both_certificates(self):
        admin = create_test_user("services_scope_admin", superuser=True)
        self.client.force_authenticate(user=admin)
        row = self._sick_leave_row()
        self.assertEqual(row["count"], 2)
