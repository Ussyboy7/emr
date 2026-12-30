"""Tests for the clinic/work-location backfill command."""
from datetime import date
from io import StringIO

from django.core.management import call_command
from django.test import TestCase

from organization.models import Clinic, WorkLocation
from patients.models import Patient


class BackfillPatientWorkLocationsTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.bode = Clinic.objects.create(name="Bode Thomas Clinic", code="BODE")
        cls.hq_clinic = Clinic.objects.create(name="Headquarters Clinic", code="HQ")
        cls.marina = WorkLocation.objects.create(name="Headquarters Marina")
        cls.lagos = WorkLocation.objects.create(name="Lagos Port Complex")

        cls.clinic_text = Patient.objects.create(
            patient_id="TEST-LOC-1",
            category="employee",
            surname="ClinicText",
            first_name="NoLink",
            gender="male",
            date_of_birth=date(1990, 1, 1),
            location="bode thomas clinic",
        )
        cls.clinic_text_linked = Patient.objects.create(
            patient_id="TEST-LOC-2",
            category="employee",
            surname="ClinicText",
            first_name="Linked",
            gender="male",
            date_of_birth=date(1990, 1, 1),
            location="Bode Thomas Clinic",
            location_clinic=cls.bode,
        )
        cls.alias_patient = Patient.objects.create(
            patient_id="TEST-LOC-3",
            category="employee",
            surname="Alias",
            first_name="Headquarters",
            gender="female",
            date_of_birth=date(1990, 1, 1),
            location="Headquarters",
        )
        cls.work_normalize = Patient.objects.create(
            patient_id="TEST-LOC-4",
            category="employee",
            surname="Work",
            first_name="Normalize",
            gender="female",
            date_of_birth=date(1990, 1, 1),
            location="lagos port complex",
        )
        cls.unmatched = Patient.objects.create(
            patient_id="TEST-LOC-5",
            category="employee",
            surname="Unknown",
            first_name="Place",
            gender="male",
            date_of_birth=date(1990, 1, 1),
            location="Some Old Place",
        )
        cls.conflict = Patient.objects.create(
            patient_id="TEST-LOC-6",
            category="employee",
            surname="Conflict",
            first_name="Clinic",
            gender="male",
            date_of_birth=date(1990, 1, 1),
            location="Headquarters Clinic",
            location_clinic=cls.bode,
        )

    def _run(self, *args):
        out = StringIO()
        call_command("backfill_patient_work_locations", *args, stdout=out)
        return out.getvalue()

    def test_dry_run_changes_nothing(self):
        output = self._run()
        self.assertIn("Would apply", output)
        self.clinic_text.refresh_from_db()
        self.assertEqual(self.clinic_text.location, "bode thomas clinic")
        self.assertIsNone(self.clinic_text.location_clinic_id)

    def test_apply_separates_clinic_and_work_location(self):
        output = self._run("--apply", "--map", "Headquarters=Headquarters Marina")
        self.assertIn("Applied", output)

        self.clinic_text.refresh_from_db()
        self.assertEqual(self.clinic_text.location, "")
        self.assertEqual(self.clinic_text.location_clinic_id, self.bode.id)

        self.clinic_text_linked.refresh_from_db()
        self.assertEqual(self.clinic_text_linked.location, "")
        self.assertEqual(self.clinic_text_linked.location_clinic_id, self.bode.id)

        self.alias_patient.refresh_from_db()
        self.assertEqual(self.alias_patient.location, "Headquarters Marina")
        self.assertIsNone(self.alias_patient.location_clinic_id)

        self.work_normalize.refresh_from_db()
        self.assertEqual(self.work_normalize.location, "Lagos Port Complex")

        # Unmatched and conflicting rows stay unchanged.
        self.unmatched.refresh_from_db()
        self.assertEqual(self.unmatched.location, "Some Old Place")
        self.assertIsNone(self.unmatched.location_clinic_id)

        self.conflict.refresh_from_db()
        self.assertEqual(self.conflict.location, "Headquarters Clinic")
        self.assertEqual(self.conflict.location_clinic_id, self.bode.id)

    def test_apply_is_idempotent(self):
        self._run("--apply", "--map", "Headquarters=Headquarters Marina")
        output = self._run("--apply", "--map", "Headquarters=Headquarters Marina")
        self.assertIn("Applied: 0 patient(s)", output)
