"""Removed report endpoints must stay removed."""
from rest_framework import status
from rest_framework.test import APITestCase

from common.tests.support import create_test_user


class RemovedReportRouteTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.admin = create_test_user("removed_routes_admin", superuser=True)

    def setUp(self):
        self.client.force_authenticate(user=self.admin)

    def test_clinic_attendance_endpoint_is_gone(self):
        """Unused duplicate of attendance-statistics; removing it is deliberate."""
        response = self.client.get("/api/v1/reports/clinic-attendance/?period=all")
        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)
