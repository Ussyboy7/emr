"""Referral retainership pivot — partner identity first, normalised text fallback."""
import json
from datetime import date

from django.test import TestCase

from consultation.models import Referral, ReferralFacility
from patients.models import Patient
from reports.referral_tracking_report import (
    build_retainership_pivot,
    normalize_facility_text,
)


class NormalizeFacilityTextTests(TestCase):
    def test_collapses_case_spacing_and_punctuation(self):
        self.assertEqual(
            normalize_facility_text("  Mari Gold  Hospital, "),
            normalize_facility_text("MARI GOLD HOSPITAL"),
        )
        self.assertNotEqual(
            normalize_facility_text("Mari Gold Hospital"),
            normalize_facility_text("MariGold Hospital"),
        )


class RetainershipPivotNormalisationTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.partner = ReferralFacility.objects.create(
            name="Lagos University Teaching Hospital", code="LUTH"
        )

    def _referral(self, patient_id, facility, partner=None, facility_type="external"):
        patient, _ = Patient.objects.get_or_create(
            patient_id=patient_id,
            defaults={
                "surname": "Ref",
                "first_name": patient_id,
                "gender": "male",
                "date_of_birth": date(1990, 1, 1),
            },
        )
        return Referral.objects.create(
            patient=patient,
            specialty="Cardiology",
            facility=facility,
            facility_partner=partner,
            facility_type=facility_type,
            reason="Test referral",
        )

    def test_text_variants_merge_and_fold_into_registered_partner(self):
        self._referral("REF-N-1", "Lagos University Teaching Hospital", partner=self.partner)
        self._referral("REF-N-2", "Lagos University Teaching Hospital", partner=self.partner)
        # Same hospital typed by hand, different case/punctuation.
        self._referral("REF-N-3", "LAGOS UNIVERSITY TEACHING HOSPITAL.")
        # Free-typed facility with no catalog entry: spacing variants merge.
        self._referral("REF-N-4", "Mari Gold Hospital")
        self._referral("REF-N-5", "mari  gold hospital,")

        rows = build_retainership_pivot(date(2020, 1, 1), date(2100, 1, 1))

        by_facility = {row["facility"]: row for row in rows}
        self.assertEqual(by_facility["Lagos University Teaching Hospital"]["total"], 3)
        self.assertEqual(by_facility["Lagos University Teaching Hospital"]["new"], 3)
        self.assertEqual(by_facility["Mari Gold Hospital"]["total"], 2)
        self.assertEqual(len(rows), 2, json.dumps(rows, default=str))
