"""Focused tests for the Ward Stock summary endpoints."""
from datetime import date, timedelta
from decimal import Decimal

from rest_framework.test import APITestCase

from common.tests.support import create_test_user
from pharmacy.models import GenericMedication, Medication, MedicationInventory

LIST_URL = "/api/v1/pharmacy/inventory/ward-stock/"
STATS_URL = "/api/v1/pharmacy/inventory/ward-stock-stats/"


class WardStockEndpointTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.user = create_test_user("ward_stock_user", superuser=True)
        generic = GenericMedication.objects.create(
            name="Paracetamol",
            strength="500mg",
            dosage_form="Tablet",
            unit="tablet",
            category="Analgesics",
            is_active=True,
        )
        cls.med_a = Medication.objects.create(
            name="Ward Para A 500mg",
            generic=generic,
            generic_name="Paracetamol",
            code="WARD-PARA-A",
            unit="tablet",
            strength="500mg",
            form="Tablet",
            category="Analgesics",
            pack_size=10,
            min_stock_level=Decimal("0"),
            is_active=True,
        )
        cls.med_b = Medication.objects.create(
            name="Ward Amox B 250mg",
            generic=GenericMedication.objects.create(
                name="Amoxicillin",
                strength="250mg",
                dosage_form="Capsule",
                unit="capsule",
                category="Antibiotics",
                is_active=True,
            ),
            generic_name="Amoxicillin",
            code="WARD-AMOX-B",
            unit="capsule",
            strength="250mg",
            form="Capsule",
            category="Antibiotics",
            pack_size=10,
            min_stock_level=Decimal("0"),
            is_active=True,
        )
        expiry = date.today() + timedelta(days=365)
        # Two batches of the same drug must show as one Ward Stock row.
        MedicationInventory.objects.create(
            medication=cls.med_a,
            batch_number="WARD-B1",
            expiry_date=expiry,
            quantity=Decimal("15"),
            unit="tablet",
            min_stock_level=Decimal("10"),
            location="Ward Care",
        )
        MedicationInventory.objects.create(
            medication=cls.med_a,
            batch_number="WARD-B2",
            expiry_date=expiry,
            quantity=Decimal("10"),
            unit="tablet",
            min_stock_level=Decimal("10"),
            location="Ward Care",
        )
        # One pack left at a one-pack minimum must count as low stock.
        MedicationInventory.objects.create(
            medication=cls.med_b,
            batch_number="WARD-B3",
            expiry_date=expiry,
            quantity=Decimal("10"),
            unit="capsule",
            min_stock_level=Decimal("10"),
            location="Ward Care",
        )
        # Central Store stock must not appear in the Ward Stock endpoints.
        MedicationInventory.objects.create(
            medication=cls.med_a,
            batch_number="STORE-B1",
            expiry_date=expiry,
            quantity=Decimal("500"),
            unit="tablet",
            location="Store",
        )

    def setUp(self):
        self.client.force_authenticate(user=self.user)

    def test_batches_are_grouped_by_medication(self):
        resp = self.client.get(
            LIST_URL, {"location": "Ward Care"}, HTTP_HOST="localhost"
        )
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertEqual(resp.data["count"], 2)
        rows = {row["id"]: row for row in resp.data["results"]}
        self.assertEqual(set(rows), {self.med_a.id, self.med_b.id})
        row_a = rows[self.med_a.id]
        self.assertEqual(Decimal(str(row_a["store_quantity"])), Decimal("25"))
        self.assertEqual(row_a["batch_count"], 2)
        self.assertEqual(Decimal(str(row_a["location_min_stock"])), Decimal("10"))

    def test_stats_group_by_medication_and_respect_filters(self):
        resp = self.client.get(
            STATS_URL, {"location": "Ward Care"}, HTTP_HOST="localhost"
        )
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertEqual(resp.data["total"], 2)
        self.assertEqual(resp.data["out_of_stock"], 0)
        self.assertEqual(resp.data["low_stock"], 1)
        self.assertEqual(Decimal(str(resp.data["total_units"])), Decimal("35"))

        low = self.client.get(
            LIST_URL,
            {"location": "Ward Care", "stock_status": "low"},
            HTTP_HOST="localhost",
        )
        self.assertEqual(low.data["count"], 1)
        self.assertEqual(low.data["results"][0]["id"], self.med_b.id)

        low_stats = self.client.get(
            STATS_URL,
            {"location": "Ward Care", "stock_status": "low"},
            HTTP_HOST="localhost",
        )
        self.assertEqual(low_stats.data["total"], 1)
        self.assertEqual(low_stats.data["low_stock"], 1)

    def test_search_and_category_filters(self):
        by_search = self.client.get(
            LIST_URL,
            {"location": "Ward Care", "search": "Paracetamol"},
            HTTP_HOST="localhost",
        )
        self.assertEqual(by_search.status_code, 200, by_search.data)
        self.assertEqual([r["id"] for r in by_search.data["results"]], [self.med_a.id])

        by_category = self.client.get(
            LIST_URL,
            {"location": "Ward Care", "medication__category": "Antibiotics"},
            HTTP_HOST="localhost",
        )
        self.assertEqual([r["id"] for r in by_category.data["results"]], [self.med_b.id])
