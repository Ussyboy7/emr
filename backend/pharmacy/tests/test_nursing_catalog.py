"""Focused tests for the nursing requisition catalog endpoint."""
from datetime import date, timedelta
from decimal import Decimal

from rest_framework.test import APITestCase

from common.tests.support import create_test_user
from organization.models import Clinic, SystemConfig
from pharmacy.central_store import CENTRAL_STORE_CLINIC_CODE
from django.db import connection
from django.test.utils import CaptureQueriesContext

from pharmacy.models import (
    GenericMedication,
    Medication,
    MedicationInventory,
    StockRequest,
    StockRequestItem,
)

CATALOG_URL = "/api/v1/pharmacy/medications/nursing-catalog/"


class NursingCatalogEndpointTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        SystemConfig.objects.update_or_create(
            key="multi_clinic_enabled",
            defaults={"value": "true", "description": "test"},
        )
        cls.central, _ = Clinic.objects.get_or_create(
            code=CENTRAL_STORE_CLINIC_CODE,
            defaults={"name": "Bode Thomas Clinic"},
        )
        cls.ward_clinic, _ = Clinic.objects.get_or_create(
            code="TEST-NURSING-WARD",
            defaults={"name": "Test Ward Clinic"},
        )
        cls.nurse = create_test_user(
            "nursing_catalog_nurse",
            pages=["/nursing/requests"],
            system_role="Nursing Officer",
        )
        cls.nurse.location_clinic = cls.ward_clinic
        cls.nurse.location_clinics.add(cls.ward_clinic)
        cls.nurse.active_clinic = cls.ward_clinic
        cls.nurse.save()

        cls.consumable_generic = GenericMedication.objects.create(
            name="Disposable Syringe",
            strength="5ml",
            dosage_form="Other",
            unit="piece",
            category="Consumables",
            is_active=True,
        )
        cls.consumable = Medication.objects.create(
            name="SafeSure Syringe 5ml",
            generic=cls.consumable_generic,
            generic_name="Disposable Syringe",
            code="TEST-SUP-SYR-5",
            unit="piece",
            strength="5ml",
            form="Other",
            category="Consumables",
            pack_size=50,
            is_active=True,
        )

        cls.drug_generic = GenericMedication.objects.create(
            name="Paracetamol",
            strength="500mg",
            dosage_form="Tablet",
            unit="tablet",
            category="Analgesics",
            is_active=True,
        )
        cls.drug = Medication.objects.create(
            name="Panadol 500mg",
            generic=cls.drug_generic,
            generic_name="Paracetamol",
            code="TEST-PARA-500",
            unit="tablet",
            strength="500mg",
            form="Tablet",
            category="Analgesics",
            pack_size=10,
            is_active=True,
        )

        expiry = date.today() + timedelta(days=365)
        MedicationInventory.objects.create(
            medication=cls.consumable,
            batch_number="CENTRAL-1",
            expiry_date=expiry,
            quantity=Decimal("200"),
            unit="piece",
            location="Store",
            location_clinic=cls.central,
        )
        MedicationInventory.objects.create(
            medication=cls.consumable,
            batch_number="WARD-1",
            expiry_date=expiry,
            quantity=Decimal("999"),
            unit="piece",
            location="Store",
            location_clinic=cls.ward_clinic,
        )

    def setUp(self):
        self.client.force_authenticate(user=self.nurse)

    def _get(self, **params):
        return self.client.get(CATALOG_URL, params, HTTP_HOST="localhost")

    def _rows(self, response):
        self.assertEqual(response.status_code, 200, response.data)
        if isinstance(response.data, dict):
            return response.data.get("results") or []
        return response.data

    def test_consumable_category_is_in_consumables_tab_and_generic_search(self):
        rows = self._rows(self._get(catalog="consumables", search="Syringe"))
        self.assertEqual([row["id"] for row in rows], [self.consumable.id])
        row = rows[0]
        self.assertEqual(row["pack_size"], 50)
        self.assertEqual(row["generic"]["name"], "Disposable Syringe")

    def test_consumables_tab_excludes_non_consumable_generic_match(self):
        rows = self._rows(self._get(catalog="consumables", search="Paracetamol"))
        self.assertEqual(rows, [])

    def test_search_uses_generic_name_not_brand_name(self):
        by_generic = self._rows(self._get(catalog="all", search="Paracetamol"))
        self.assertEqual([row["id"] for row in by_generic], [self.drug.id])
        by_brand = self._rows(self._get(catalog="all", search="Panadol"))
        self.assertEqual(by_brand, [])

    def test_catalog_response_does_not_include_store_stock(self):
        rows = self._rows(self._get(catalog="all", search="Disposable Syringe"))
        self.assertEqual(len(rows), 1)
        self.assertNotIn("store_quantity", rows[0])

    def test_consumable_added_through_drug_api_keeps_supply_unit_and_appears_in_tab(self):
        admin = create_test_user("nursing_catalog_admin", superuser=True)
        self.client.force_authenticate(user=admin)
        generic = GenericMedication.objects.create(
            name="Urinary Catheter",
            dosage_form="Other",
            unit="piece",
            category="Consumables",
            is_active=True,
        )
        response = self.client.post(
            "/api/v1/pharmacy/medications/",
            {
                "name": "Catheter Blue 16Fr",
                "generic_id": generic.id,
                "code": "TEST-SUP-CATH-16",
                "unit": "piece",
                "form": "Other",
                "category": "Consumables",
                "pack_size": 10,
                "is_active": True,
            },
            format="json",
            HTTP_HOST="localhost",
        )
        self.assertIn(response.status_code, (200, 201), response.data)
        self.assertEqual(response.data["unit"], "piece")
        self.assertEqual(response.data["category"], "Consumables")

        self.client.force_authenticate(user=self.nurse)
        rows = self._rows(self._get(catalog="consumables", search="Urinary Catheter"))
        self.assertEqual([row["id"] for row in rows], [response.data["id"]])
        self.assertEqual(rows[0]["pack_size"], 10)


class StockRequestListTests(APITestCase):
    """Regression tests for stock request list query count and list-stats counts."""

    LIST_URL = "/api/v1/pharmacy/stock-requests/"
    STATS_URL = "/api/v1/pharmacy/stock-requests/list-stats/"

    @classmethod
    def setUpTestData(cls):
        cls.admin = create_test_user("stock_list_admin", superuser=True)
        cls.med = Medication.objects.create(
            name="List Paracetamol 500mg",
            code="TEST-LIST-PARA-500",
            unit="tablet",
            strength="500mg",
            form="Tablet",
            category="Analgesics",
            pack_size=10,
            is_active=True,
        )

    def setUp(self):
        self.client.force_authenticate(user=self.admin)
        self._make_request("received")
        self._make_request("received")
        self._make_request("pending")

    def _make_request(self, status):
        sr = StockRequest.objects.create(
            from_location="Store",
            to_location="Ward Care",
            requested_by=self.admin,
            status=status,
        )
        for _ in range(2):
            StockRequestItem.objects.create(
                request=sr,
                medication=self.med,
                quantity=Decimal("2"),
            )
        return sr

    def _list(self):
        return self.client.get(
            self.LIST_URL,
            {"show_all": "true", "page_size": 50},
            HTTP_HOST="localhost",
        )

    def test_list_stats_counts_all_statuses(self):
        response = self.client.get(
            self.STATS_URL,
            {"show_all": "true"},
            HTTP_HOST="localhost",
        )
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["total"], 3)
        self.assertEqual(response.data["confirmed"], 2)
        self.assertEqual(response.data["pending"], 1)

    def test_list_queries_do_not_grow_with_items(self):
        first = self._list()
        self.assertEqual(first.status_code, 200, first.data)
        self.assertEqual(first.data["count"], 3)
        self.assertEqual(first.data["results"][0]["items"][0]["medication_name"], self.med.name)

        with CaptureQueriesContext(connection) as before:
            self._list()
        self._make_request("pending")
        with CaptureQueriesContext(connection) as after:
            response = self._list()

        self.assertEqual(response.data["count"], 4)
        self.assertEqual(len(after), len(before))
