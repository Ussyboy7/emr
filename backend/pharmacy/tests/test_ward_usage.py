"""Tests for ward stock usage deduction and records on procedures."""
from datetime import date, timedelta
from decimal import Decimal

from rest_framework.test import APITestCase

from common.tests.support import create_test_user, grant_pages
from nursing.models import NursingOrder, Procedure
from patients.models import Patient
from pharmacy.models import (
    GenericMedication,
    Medication,
    MedicationInventory,
    WardStockUsage,
)

PROCEDURES_URL = "/api/v1/nursing/procedures/"
USAGES_URL = "/api/v1/pharmacy/ward-stock-usages/"


class WardStockUsageTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.user = create_test_user("ward_usage_nurse", superuser=True)
        grant_pages(cls.user, ["/nursing", "/nursing/procedures", "/nursing/wards"])
        generic = GenericMedication.objects.create(
            name="Ceftriaxone",
            strength="1g",
            dosage_form="Injection",
            unit="vial",
            category="Antibiotics",
            is_active=True,
        )
        cls.med = Medication.objects.create(
            name="Ward Ceftriaxone 1g",
            generic=generic,
            generic_name="Ceftriaxone",
            code="WARD-CEF-1G",
            unit="vial",
            strength="1g",
            form="Injection",
            category="Antibiotics",
            min_stock_level=Decimal("2"),
            is_active=True,
        )
        expiry = date.today() + timedelta(days=200)
        cls.batch = MedicationInventory.objects.create(
            medication=cls.med,
            batch_number="WARD-CEF-B1",
            expiry_date=expiry,
            quantity=Decimal("10"),
            unit="vial",
            min_stock_level=Decimal("2"),
            location="Ward Care",
        )
        cls.store_batch = MedicationInventory.objects.create(
            medication=cls.med,
            batch_number="STORE-CEF-B1",
            expiry_date=expiry,
            quantity=Decimal("50"),
            unit="vial",
            location="Store",
        )
        cls.patient = Patient.objects.create(
            patient_id="WSU-PT-1",
            surname="Doe",
            first_name="Jane",
            gender="female",
            date_of_birth=date(1992, 7, 10),
        )

    def setUp(self):
        self.client.force_authenticate(user=self.user)

    def test_procedure_saves_usage_and_deducts_batch(self):
        order = NursingOrder.objects.create(
            patient=self.patient,
            order_type="Injection",
            description="IM Ceftriaxone 1g",
            ordered_by=self.user,
            created_by=self.user,
        )
        resp = self.client.post(
            PROCEDURES_URL,
            {
                "patient": self.patient.id,
                "nursing_order": order.id,
                "procedure_type": "injection",
                "description": "IM Ceftriaxone 1g",
                "medication_name": "Ceftriaxone",
                "dosage": "1g",
                "route": "IM",
                "stock_usages": [
                    {"inventory_item": self.batch.id, "quantity": "1"}
                ],
            },
            format="json",
        )
        self.assertEqual(resp.status_code, 201, resp.data)
        self.batch.refresh_from_db()
        self.assertEqual(self.batch.quantity, Decimal("9"))
        usage = WardStockUsage.objects.get(procedure_id=resp.data["id"])
        self.assertEqual(usage.patient_id, self.patient.id)
        self.assertEqual(usage.medication_id, self.med.id)
        self.assertEqual(usage.inventory_item_id, self.batch.id)
        self.assertEqual(usage.quantity, Decimal("1"))
        self.assertEqual(usage.batch_number, "WARD-CEF-B1")
        self.assertEqual(usage.administered_by_id, self.user.id)
        self.assertEqual(len(resp.data["stock_usages_used"]), 1)

        list_resp = self.client.get(
            USAGES_URL, {"procedure": resp.data["id"]}, HTTP_HOST="localhost"
        )
        self.assertEqual(list_resp.status_code, 200, list_resp.data)
        self.assertEqual(list_resp.data["count"], 1)

    def test_insufficient_stock_rolls_back_procedure(self):
        before = Procedure.objects.count()
        resp = self.client.post(
            PROCEDURES_URL,
            {
                "patient": self.patient.id,
                "procedure_type": "injection",
                "description": "IM Ceftriaxone 1g",
                "stock_usages": [
                    {"inventory_item": self.batch.id, "quantity": "99"}
                ],
            },
            format="json",
        )
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(Procedure.objects.count(), before)
        self.batch.refresh_from_db()
        self.assertEqual(self.batch.quantity, Decimal("10"))
        self.assertEqual(WardStockUsage.objects.count(), 0)

    def test_wastage_is_saved_and_deducted(self):
        resp = self.client.post(
            PROCEDURES_URL,
            {
                "patient": self.patient.id,
                "procedure_type": "injection",
                "description": "IM Ceftriaxone 1g",
                "stock_usages": [
                    {
                        "inventory_item": self.batch.id,
                        "quantity": "1",
                        "wasted_quantity": "0.5",
                    }
                ],
            },
            format="json",
        )
        self.assertEqual(resp.status_code, 201, resp.data)
        self.batch.refresh_from_db()
        self.assertEqual(self.batch.quantity, Decimal("8.5"))
        usage = WardStockUsage.objects.get(procedure_id=resp.data["id"])
        self.assertEqual(usage.quantity, Decimal("1"))
        self.assertEqual(usage.wasted_quantity, Decimal("0.5"))
        self.assertEqual(usage.quantity + usage.wasted_quantity, Decimal("1.5"))

    def test_used_plus_wastage_over_stock_is_rejected(self):
        resp = self.client.post(
            PROCEDURES_URL,
            {
                "patient": self.patient.id,
                "procedure_type": "injection",
                "description": "IM Ceftriaxone 1g",
                "stock_usages": [
                    {
                        "inventory_item": self.batch.id,
                        "quantity": "9",
                        "wasted_quantity": "2",
                    }
                ],
            },
            format="json",
        )
        self.assertEqual(resp.status_code, 400)
        self.batch.refresh_from_db()
        self.assertEqual(self.batch.quantity, Decimal("10"))
        self.assertEqual(WardStockUsage.objects.count(), 0)

    def test_usage_list_filters_by_patient_drug_and_date(self):
        WardStockUsage.objects.create(
            medication=self.med,
            inventory_item=self.batch,
            patient=self.patient,
            quantity=Decimal("1"),
            wasted_quantity=Decimal("0"),
            batch_number="WARD-CEF-B1",
            administered_by=self.user,
        )
        by_patient = self.client.get(
            USAGES_URL,
            {"patient_search": "WSU-PT-1"},
            HTTP_HOST="localhost",
        )
        self.assertEqual(by_patient.status_code, 200, by_patient.data)
        self.assertEqual(by_patient.data["count"], 1)
        self.assertEqual(
            float(by_patient.data["results"][0]["wasted_quantity"]), 0.0
        )

        by_drug = self.client.get(
            USAGES_URL, {"drug_search": "Ceftriaxone"}, HTTP_HOST="localhost"
        )
        self.assertEqual(by_drug.data["count"], 1)
        by_other_drug = self.client.get(
            USAGES_URL, {"drug_search": "Paracetamol"}, HTTP_HOST="localhost"
        )
        self.assertEqual(by_other_drug.data["count"], 0)

        today = date.today().isoformat()
        in_range = self.client.get(
            USAGES_URL,
            {"date_from": today, "date_to": today},
            HTTP_HOST="localhost",
        )
        self.assertEqual(in_range.data["count"], 1)
        old = self.client.get(
            USAGES_URL,
            {"date_to": (date.today() - timedelta(days=1)).isoformat()},
            HTTP_HOST="localhost",
        )
        self.assertEqual(old.data["count"], 0)

    def test_wastage_reason_is_saved(self):
        resp = self.client.post(
            PROCEDURES_URL,
            {
                "patient": self.patient.id,
                "procedure_type": "injection",
                "description": "IM Ceftriaxone 1g",
                "stock_usages": [
                    {
                        "inventory_item": self.batch.id,
                        "quantity": "1",
                        "wasted_quantity": "1",
                        "wastage_reason": "Broken vial",
                    }
                ],
            },
            format="json",
        )
        self.assertEqual(resp.status_code, 201, resp.data)
        usage = WardStockUsage.objects.get(procedure_id=resp.data["id"])
        self.assertEqual(usage.wastage_reason, "Broken vial")
        self.assertEqual(resp.data["stock_usages_used"][0]["wastage_reason"], "Broken vial")

    def test_edit_usage_adjusts_batch_stock(self):
        usage = WardStockUsage.objects.create(
            medication=self.med,
            inventory_item=self.batch,
            patient=self.patient,
            quantity=Decimal("1"),
            wasted_quantity=Decimal("0.5"),
            batch_number="WARD-CEF-B1",
            unit="vial",
            administered_by=self.user,
        )
        self.batch.quantity = Decimal("8.5")
        self.batch.save(update_fields=["quantity"])
        resp = self.client.patch(
            f"{USAGES_URL}{usage.id}/",
            {
                "quantity": "2",
                "wasted_quantity": "1",
                "wastage_reason": "Spilled",
                "notes": "Corrected",
            },
            format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.data)
        usage.refresh_from_db()
        self.batch.refresh_from_db()
        self.assertEqual(usage.quantity, Decimal("2"))
        self.assertEqual(usage.wasted_quantity, Decimal("1"))
        self.assertEqual(usage.wastage_reason, "Spilled")
        self.assertEqual(usage.notes, "Corrected")
        self.assertEqual(self.batch.quantity, Decimal("7"))

        too_much = self.client.patch(
            f"{USAGES_URL}{usage.id}/",
            {"quantity": "20"},
            format="json",
        )
        self.assertEqual(too_much.status_code, 400)
        self.batch.refresh_from_db()
        self.assertEqual(self.batch.quantity, Decimal("7"))

    def test_undo_usage_returns_stock_and_blocks_second_undo(self):
        usage = WardStockUsage.objects.create(
            medication=self.med,
            inventory_item=self.batch,
            patient=self.patient,
            quantity=Decimal("2"),
            wasted_quantity=Decimal("1"),
            batch_number="WARD-CEF-B1",
            unit="vial",
            administered_by=self.user,
        )
        self.batch.quantity = Decimal("7")
        self.batch.save(update_fields=["quantity"])
        resp = self.client.post(f"{USAGES_URL}{usage.id}/reverse/", {}, format="json")
        self.assertEqual(resp.status_code, 200, resp.data)
        self.batch.refresh_from_db()
        self.assertEqual(self.batch.quantity, Decimal("10"))
        usage.refresh_from_db()
        self.assertIsNotNone(usage.reversed_at)
        self.assertEqual(usage.reversed_by_id, self.user.id)
        self.assertTrue(resp.data["is_reversed"])

        again = self.client.post(f"{USAGES_URL}{usage.id}/reverse/", {}, format="json")
        self.assertEqual(again.status_code, 400)
        self.batch.refresh_from_db()
        self.assertEqual(self.batch.quantity, Decimal("10"))

        edit_after = self.client.patch(
            f"{USAGES_URL}{usage.id}/", {"quantity": "1"}, format="json"
        )
        self.assertEqual(edit_after.status_code, 400)

    def test_usage_stats_respect_filters_and_skip_undone(self):
        from django.utils import timezone

        other_patient = Patient.objects.create(
            patient_id="WSU-PT-2",
            surname="Roe",
            first_name="John",
            gender="male",
            date_of_birth=date(1985, 3, 4),
        )
        WardStockUsage.objects.create(
            medication=self.med,
            inventory_item=self.batch,
            patient=self.patient,
            quantity=Decimal("2"),
            wasted_quantity=Decimal("1"),
            batch_number="WARD-CEF-B1",
            unit="vial",
            administered_by=self.user,
        )
        WardStockUsage.objects.create(
            medication=self.med,
            inventory_item=self.batch,
            patient=other_patient,
            quantity=Decimal("3"),
            wasted_quantity=Decimal("0"),
            batch_number="WARD-CEF-B1",
            unit="vial",
            administered_by=self.user,
        )
        WardStockUsage.objects.create(
            medication=self.med,
            inventory_item=self.batch,
            patient=self.patient,
            quantity=Decimal("9"),
            wasted_quantity=Decimal("9"),
            batch_number="WARD-CEF-B1",
            unit="vial",
            administered_by=self.user,
            reversed_at=timezone.now(),
        )

        stats_url = f"{USAGES_URL}stats/"
        all_stats = self.client.get(stats_url, HTTP_HOST="localhost")
        self.assertEqual(all_stats.status_code, 200, all_stats.data)
        self.assertEqual(all_stats.data["total_records"], 2)
        self.assertEqual(float(all_stats.data["total_used"]), 5.0)
        self.assertEqual(float(all_stats.data["total_wasted"]), 1.0)
        self.assertEqual(all_stats.data["total_patients"], 2)

        by_patient = self.client.get(
            stats_url, {"patient_search": "Roe"}, HTTP_HOST="localhost"
        )
        self.assertEqual(by_patient.data["total_records"], 1)
        self.assertEqual(float(by_patient.data["total_used"]), 3.0)
        self.assertEqual(float(by_patient.data["total_wasted"]), 0.0)
        self.assertEqual(by_patient.data["total_patients"], 1)

        by_drug = self.client.get(
            stats_url, {"drug_search": "Paracetamol"}, HTTP_HOST="localhost"
        )
        self.assertEqual(by_drug.data["total_records"], 0)
        self.assertEqual(float(by_drug.data["total_used"]), 0.0)

        today = date.today().isoformat()
        by_date = self.client.get(
            stats_url, {"date_from": today, "date_to": today}, HTTP_HOST="localhost"
        )
        self.assertEqual(by_date.data["total_records"], 2)
        old = self.client.get(
            stats_url,
            {"date_to": (date.today() - timedelta(days=1)).isoformat()},
            HTTP_HOST="localhost",
        )
        self.assertEqual(old.data["total_records"], 0)

    def test_non_ward_batch_is_rejected(self):
        resp = self.client.post(
            PROCEDURES_URL,
            {
                "patient": self.patient.id,
                "procedure_type": "medication",
                "description": "Give Ceftriaxone",
                "stock_usages": [
                    {"inventory_item": self.store_batch.id, "quantity": "1"}
                ],
            },
            format="json",
        )
        self.assertEqual(resp.status_code, 400)
        self.store_batch.refresh_from_db()
        self.assertEqual(self.store_batch.quantity, Decimal("50"))
        self.assertEqual(WardStockUsage.objects.count(), 0)
