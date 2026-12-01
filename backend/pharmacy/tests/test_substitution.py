"""Substitution workflow tests: provenance, form safety, relatedness, stock."""

from datetime import date
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from common.tests.support import grant_pages
from patients.models import Patient
from pharmacy.models import (
    DispensaryReceiptLine,
    GenericMedication,
    Medication,
    Prescription,
    PrescriptionItem,
)
from pharmacy.substitution_rules import substitution_form_conflict

User = get_user_model()


class SubstitutionRulesTests(TestCase):
    def test_same_family_is_allowed(self):
        self.assertIsNone(
            substitution_form_conflict("tablet", "Tablet", "capsule", "Capsule")
        )

    def test_tablet_to_syrup_is_blocked(self):
        message = substitution_form_conflict("tablet", "Tablet", "ml", "Syrup")
        self.assertIn("Form mismatch", message)

    def test_injection_solution_is_not_a_liquid_oral(self):
        message = substitution_form_conflict("tablet", "Tablet", "ml", "Injection solution")
        self.assertIn("Form mismatch", message)

    def test_unknown_form_is_not_blocked(self):
        self.assertIsNone(substitution_form_conflict("tablet", "Tablet", "", ""))


class SubstitutionApiTests(TestCase):
    def setUp(self):
        self.pharmacist = User.objects.create_user(
            username="pharm_substitute",
            password="testpass123",
            system_role="Pharmacist",
            first_name="Pharma",
            last_name="Cist",
        )
        grant_pages(self.pharmacist, ["/pharmacy", "/pharmacy/prescriptions"])
        self.client = APIClient()
        self.client.force_authenticate(user=self.pharmacist)

        self.patient = Patient.objects.create(
            patient_id="PH-SUB-001",
            surname="Substitute",
            first_name="Patient",
            gender="male",
            date_of_birth=date(1990, 1, 1),
        )
        self.doctor = User.objects.create_user(
            username="pharm_sub_dr",
            password="testpass123",
            system_role="Medical Doctor",
        )

        self.combo_generic = GenericMedication.objects.create(
            name="Diclofenac/Misoprostol",
            active_ingredient="Diclofenac + Misoprostol",
            category="NSAID with GI Protection",
            strength="75mg",
            dosage_form="Tablet",
            unit="tablet",
        )
        self.diclofenac_generic = GenericMedication.objects.create(
            name="Diclofenac",
            active_ingredient="Diclofenac",
            category="NSAID/Analgesic",
            strength="50mg",
            dosage_form="Tablet",
            unit="tablet",
        )
        self.misoprostol_generic = GenericMedication.objects.create(
            name="Misoprostol",
            active_ingredient="Misoprostol",
            category="Unmapped",
            strength="200mcg",
            dosage_form="Tablet",
            unit="tablet",
        )
        self.anthelmintic_generic = GenericMedication.objects.create(
            name="Albendazole",
            active_ingredient="Albendazole",
            category="Anthelmintics",
            strength="400mg",
            dosage_form="Tablet",
            unit="tablet",
        )

        self.old_brand = Medication.objects.create(
            name="Arthrotec 75mg",
            generic=self.combo_generic,
            code="SUB-OLD-001",
            unit="tablet",
            form="Tablet",
            strength="75mg",
        )
        self.new_brand = Medication.objects.create(
            name="Cataflam 50mg",
            generic=self.diclofenac_generic,
            code="SUB-NEW-001",
            unit="tablet",
            form="Tablet",
            strength="50mg",
        )
        self.syrup_brand = Medication.objects.create(
            name="Diclofenac Syrup",
            generic=self.diclofenac_generic,
            code="SUB-SYRUP-001",
            unit="ml",
            form="Syrup",
            strength="50mg/5ml",
        )

        self.prescription = Prescription.objects.create(
            prescription_id="RX-PH-SUB-001",
            patient=self.patient,
            doctor=self.doctor,
            created_by=self.doctor,
            status="pending",
        )
        self.item = PrescriptionItem.objects.create(
            prescription=self.prescription,
            generic=self.combo_generic,
            medication=self.old_brand,
            quantity=Decimal("10"),
            unit="tablet",
            dosage_form="Tablet",
        )

        self.receipt = DispensaryReceiptLine.objects.create(
            medication=self.new_brand,
            quantity=Decimal("100"),
            quantity_remaining=Decimal("100"),
            received_at=timezone.now(),
            batch_number="SUB-BATCH-001",
        )

    def _substitute(self, medication, item=None, **extra):
        payload = {
            "item_id": (item or self.item).pk,
            "new_medication_id": medication.pk,
            "reason": "Out of Stock",
            "notes": "Arthrotec unavailable",
        }
        payload.update(extra)
        return self.client.post(
            f"/api/v1/pharmacy/prescriptions/{self.prescription.pk}/substitute-item/",
            payload,
            format="json",
        )

    def test_substitution_persists_provenance(self):
        res = self._substitute(self.new_brand)
        self.assertEqual(res.status_code, status.HTTP_200_OK)

        self.item.refresh_from_db()
        self.assertEqual(self.item.medication, self.new_brand)
        self.assertEqual(self.item.substituted_from_name, "Arthrotec 75mg")
        self.assertEqual(self.item.substituted_from_generic, "Diclofenac/Misoprostol")
        self.assertEqual(self.item.substitution_reason, "Out of Stock")
        self.assertEqual(self.item.substitution_notes, "Arthrotec unavailable")
        self.assertEqual(self.item.substituted_by, self.pharmacist)
        self.assertIsNotNone(self.item.substituted_at)

        serialized = res.data["medications"][0]
        self.assertEqual(serialized["substituted_from_name"], "Arthrotec 75mg")
        self.assertEqual(serialized["substitution_reason"], "Out of Stock")
        self.assertEqual(
            serialized["substituted_by_name"], self.pharmacist.get_full_name()
        )
        # The line is no longer the combination, so split must not be offered.
        self.assertFalse(serialized["can_split_combo"])

    def test_form_mismatch_is_rejected(self):
        res = self._substitute(self.syrup_brand)
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("Form mismatch", res.data["error"])

        self.item.refresh_from_db()
        self.assertEqual(self.item.medication, self.old_brand)
        self.assertEqual(self.item.substituted_from_name, "")

    def test_superseded_line_cannot_be_substituted(self):
        self.item.superseded_at = timezone.now()
        self.item.save(update_fields=["superseded_at"])

        res = self._substitute(self.new_brand)
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)

    def test_related_generics_are_ingredient_or_category_matched(self):
        res = self.client.get(
            "/api/v1/pharmacy/generics/",
            {"related_to_generic": self.combo_generic.pk, "page_size": 50},
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        names = {row["name"] for row in res.data["results"]}
        self.assertIn("Diclofenac", names)
        self.assertIn("Misoprostol", names)
        self.assertNotIn("Albendazole", names)
        self.assertNotIn("Diclofenac/Misoprostol", names)

    def test_search_can_reach_unrelated_generics(self):
        res = self.client.get(
            "/api/v1/pharmacy/generics/",
            {
                "related_to_generic": self.combo_generic.pk,
                "search": "Albendazole",
                "page_size": 50,
            },
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        names = {row["name"] for row in res.data["results"]}
        self.assertIn("Albendazole", names)

    def test_list_exposes_dispensable_stock(self):
        res = self.client.get(
            "/api/v1/pharmacy/generics/",
            {"related_to_generic": self.combo_generic.pk, "page_size": 50},
        )
        rows = {row["id"]: row for row in res.data["results"]}
        diclofenac = rows[self.diclofenac_generic.pk]
        self.assertEqual(diclofenac["available_stock"], 100.0)
        self.assertEqual(diclofenac["brand_count"], 2)

        misoprostol = rows[self.misoprostol_generic.pk]
        self.assertEqual(misoprostol["available_stock"], 0.0)
        self.assertEqual(misoprostol["brand_count"], 0)

    def test_available_brands_returns_only_stocked_brands(self):
        res = self.client.get(
            f"/api/v1/pharmacy/generics/{self.diclofenac_generic.pk}/available-brands/"
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        rows = {row["id"]: row for row in res.data}
        self.assertEqual(list(rows), [self.new_brand.pk])
        self.assertEqual(rows[self.new_brand.pk]["available_stock"], 100.0)
        self.assertNotIn(self.syrup_brand.pk, rows)
