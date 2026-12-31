from datetime import date, timedelta
from decimal import Decimal

from rest_framework import status
from rest_framework.test import APITestCase

from organization.models import Clinic
from pharmacy.models import (
    GenericMedication,
    Medication,
    MedicationInventory,
    StockRequest,
    StockRequestItem,
    StockIssueLine,
)
from common.tests.support import create_test_user


class WardGenericRequestTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.clinic = Clinic.objects.create(name="Ward Generic Clinic", code="WARD-GEN-1")
        cls.nurse = create_test_user(
            "ward_generic_nurse",
            pages=["/nursing/requests"],
            system_role="Nursing Officer",
        )
        cls.nurse.location_clinic = cls.clinic
        cls.nurse.active_clinic = cls.clinic
        cls.nurse.save()
        cls.pharmacist = create_test_user(
            "ward_generic_pharm",
            pages=["/pharmacy", "/pharmacy/stock-requests"],
            system_role="Pharmacist",
            superuser=True,
        )
        cls.generic = GenericMedication.objects.create(
            name="Paracetamol",
            strength="500mg",
            dosage_form="Tablet",
            unit="tablet",
            category="Analgesics",
            is_active=True,
        )
        cls.other_generic = GenericMedication.objects.create(
            name="Amoxicillin",
            strength="500mg",
            dosage_form="Capsule",
            unit="capsule",
            category="Antibiotics",
            is_active=True,
        )
        cls.brand_a = Medication.objects.create(
            name="Panadol 500mg",
            generic=cls.generic,
            generic_name="Paracetamol",
            code="TEST-GEN-PARA-A",
            unit="tablet",
            strength="500mg",
            form="Tablet",
            category="Analgesics",
            is_active=True,
        )
        cls.brand_b = Medication.objects.create(
            name="Emcap Paracetamol",
            generic=cls.generic,
            generic_name="Paracetamol",
            code="TEST-GEN-PARA-B",
            unit="tablet",
            strength="500mg",
            form="Tablet",
            category="Analgesics",
            is_active=True,
        )
        cls.other_brand = Medication.objects.create(
            name="Amoxil 500mg",
            generic=cls.other_generic,
            generic_name="Amoxicillin",
            code="TEST-GEN-AMOX-A",
            unit="capsule",
            strength="500mg",
            form="Capsule",
            category="Antibiotics",
            is_active=True,
        )
        expiry = date.today() + timedelta(days=365)
        cls.stock_a = MedicationInventory.objects.create(
            medication=cls.brand_a,
            batch_number="PARA-A-1",
            expiry_date=expiry,
            quantity=Decimal("50"),
            unit="tablet",
            location="Store",
        )
        cls.stock_b = MedicationInventory.objects.create(
            medication=cls.brand_b,
            batch_number="PARA-B-1",
            expiry_date=expiry,
            quantity=Decimal("50"),
            unit="tablet",
            location="Store",
        )
        cls.stock_other = MedicationInventory.objects.create(
            medication=cls.other_brand,
            batch_number="AMOX-1",
            expiry_date=expiry,
            quantity=Decimal("50"),
            unit="capsule",
            location="Store",
        )

    def setUp(self):
        self.client.force_authenticate(user=self.nurse)

    def _create_generic_request(self, quantity=10):
        return self.client.post(
            "/api/v1/pharmacy/stock-requests/",
            {
                "from_location": "Store",
                "to_location": "Ward Care",
                "notes": "Ward restock",
                "items": [{"generic": self.generic.id, "quantity": quantity}],
            },
            format="json",
        )

    def _approve(self, request_id):
        self.client.force_authenticate(user=self.pharmacist)
        resp = self.client.post(
            f"/api/v1/pharmacy/stock-requests/{request_id}/approve/"
        )
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.data)

    def test_nurse_request_stores_generic_and_shows_generic_name(self):
        resp = self._create_generic_request()
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.data)
        item = resp.data["items"][0]
        self.assertEqual(item["generic"], self.generic.id)
        self.assertEqual(item["generic_name"], "Paracetamol")
        self.assertIsNone(item["medication"])
        self.assertEqual(item["medication_name"], "")
        self.assertEqual(item["issued_lines"], [])

        req = StockRequest.objects.get(pk=resp.data["id"])
        item_row = req.items.get()
        self.assertIsNone(item_row.medication)
        self.assertEqual(item_row.generic_id, self.generic.id)

    def test_nursing_generics_endpoint_searches_generic_not_brand(self):
        self.client.force_authenticate(user=self.nurse)
        url = "/api/v1/pharmacy/medications/nursing-generics/"
        resp = self.client.get(url, {"search": "Paracetamol"})
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        rows = resp.data["results"] if isinstance(resp.data, dict) else resp.data
        self.assertEqual([row["id"] for row in rows], [self.generic.id])

        resp = self.client.get(url, {"search": "Panadol"})
        rows = resp.data["results"] if isinstance(resp.data, dict) else resp.data
        self.assertEqual(rows, [])

    def test_fulfill_generic_without_brand_selection_fails_cleanly(self):
        sr = self._create_generic_request().data
        self._approve(sr["id"])
        resp = self.client.post(
            f"/api/v1/pharmacy/stock-requests/{sr['id']}/fulfill/",
            {},
            format="json",
        )
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("Paracetamol", resp.data["error"])
        self.stock_a.refresh_from_db()
        self.stock_b.refresh_from_db()
        self.assertEqual(self.stock_a.quantity, Decimal("50"))
        self.assertEqual(self.stock_b.quantity, Decimal("50"))

    def test_fulfill_uses_selected_brand_and_batch(self):
        sr = self._create_generic_request(quantity=10).data
        self._approve(sr["id"])
        item_id = sr["items"][0]["id"]
        resp = self.client.post(
            f"/api/v1/pharmacy/stock-requests/{sr['id']}/fulfill/",
            {
                "issuances": [
                    {
                        "item": item_id,
                        "inventory_item": self.stock_b.id,
                        "quantity": 10,
                    }
                ]
            },
            format="json",
        )
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.data)
        self.assertEqual(resp.data["request"]["status"], "fulfilled")

        self.stock_a.refresh_from_db()
        self.stock_b.refresh_from_db()
        self.assertEqual(self.stock_a.quantity, Decimal("50"))
        self.assertEqual(self.stock_b.quantity, Decimal("40"))

        ward_stock = MedicationInventory.objects.get(
            medication=self.brand_b,
            batch_number="PARA-B-1",
            location="Ward Care",
        )
        self.assertEqual(ward_stock.quantity, Decimal("10"))
        self.assertEqual(ward_stock.location_clinic_id, self.clinic.id)

        issue_line = StockIssueLine.objects.get(request_item_id=item_id)
        self.assertEqual(issue_line.medication_id, self.brand_b.id)

        refreshed = self.client.get(f"/api/v1/pharmacy/stock-requests/{sr['id']}/")
        item = refreshed.data["items"][0]
        self.assertEqual(item["generic_name"], "Paracetamol")
        self.assertEqual(len(item["issued_lines"]), 1)
        self.assertEqual(item["issued_lines"][0]["medication_name"], "Emcap Paracetamol")
        self.assertEqual(item["issued_lines"][0]["batch_number"], "PARA-B-1")
        self.assertEqual(item["issued_lines"][0]["quantity"], 10)

    def test_fulfill_rejects_brand_from_other_generic(self):
        sr = self._create_generic_request(quantity=10).data
        self._approve(sr["id"])
        item_id = sr["items"][0]["id"]
        resp = self.client.post(
            f"/api/v1/pharmacy/stock-requests/{sr['id']}/fulfill/",
            {
                "issuances": [
                    {
                        "item": item_id,
                        "inventory_item": self.stock_other.id,
                        "quantity": 10,
                    }
                ]
            },
            format="json",
        )
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("not Paracetamol", resp.data["error"])
        self.stock_other.refresh_from_db()
        self.assertEqual(self.stock_other.quantity, Decimal("50"))
        self.assertFalse(MedicationInventory.objects.filter(location="Ward Care").exists())

    def test_deleting_referenced_medication_and_generic_keeps_item(self):
        generic = GenericMedication.objects.create(
            name="Delete Test Generic", unit="tablet", is_active=True
        )
        brand = Medication.objects.create(
            name="Delete Test Brand",
            generic=generic,
            code="TEST-DELETE-1",
            unit="tablet",
            is_active=True,
        )
        sr = StockRequest.objects.create(
            from_location="Store",
            to_location="Ward Care",
            requested_by=self.nurse,
            status="pending",
        )
        item = StockRequestItem.objects.create(
            request=sr, medication=brand, generic=generic, quantity=5
        )

        brand.delete()
        item.refresh_from_db()
        self.assertIsNone(item.medication_id)
        self.assertEqual(item.generic_id, generic.id)
        self.assertEqual(item.medication_name_snapshot, "Delete Test Brand")

        generic.delete()
        item.refresh_from_db()
        self.assertIsNone(item.generic_id)
        self.assertIsNone(item.medication_id)
        self.assertEqual(item.generic_name_snapshot, "Delete Test Generic")

        self.client.force_authenticate(user=self.pharmacist)
        resp = self.client.get(f"/api/v1/pharmacy/stock-requests/{sr.id}/")
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.data)
        row = resp.data["items"][0]
        self.assertEqual(row["generic_name"], "Delete Test Generic")
        self.assertEqual(row["medication_name"], "Delete Test Brand")

    def test_partial_issue_then_remaining(self):
        sr = self._create_generic_request(quantity=10).data
        self._approve(sr["id"])
        item_id = sr["items"][0]["id"]

        first = self.client.post(
            f"/api/v1/pharmacy/stock-requests/{sr['id']}/fulfill/",
            {
                "issuances": [
                    {"item": item_id, "inventory_item": self.stock_a.id, "quantity": 4}
                ]
            },
            format="json",
        )
        self.assertEqual(first.status_code, status.HTTP_200_OK, first.data)
        self.assertEqual(first.data["request"]["status"], "partially_fulfilled")
        item_row = StockRequestItem.objects.get(pk=item_id)
        self.assertEqual(item_row.fulfilled_quantity, Decimal("4"))

        second = self.client.post(
            f"/api/v1/pharmacy/stock-requests/{sr['id']}/fulfill/",
            {
                "issuances": [
                    {"item": item_id, "inventory_item": self.stock_b.id, "quantity": 6}
                ]
            },
            format="json",
        )
        self.assertEqual(second.status_code, status.HTTP_200_OK, second.data)
        self.assertEqual(second.data["request"]["status"], "fulfilled")
        item_row.refresh_from_db()
        self.assertEqual(item_row.fulfilled_quantity, Decimal("10"))
        self.assertEqual(item_row.issue_lines.count(), 2)
