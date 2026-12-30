"""Tests for CSR -> Employee conversion."""
from datetime import date, time

from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from audit.models import ActivityLog
from organization.models import Clinic, Department
from patients.models import Patient, Visit
from permissions.models import Role, UserRole

User = get_user_model()


def _user(username: str, pages: list[str], **kwargs) -> User:
    user = User.objects.create_user(
        username=username,
        password="testpass123",
        first_name="Test",
        last_name="User",
        **kwargs,
    )
    role = Role.objects.create(
        name=f"role-{username}",
        type="custom",
        permissions=pages,
    )
    UserRole.objects.create(user=user, role=role)
    return user


class ConvertCsrToEmployeeTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.clinic = Clinic.objects.create(name="MR Clinic", code="MRC")
        cls.dept = Department.objects.create(
            location_clinic=cls.clinic, name="Medical Records", code="MR"
        )
        cls.csr_patient = Patient.objects.create(
            patient_id="NN-CSR-01",
            category="nonnpa",
            nonnpa_type="CSR",
            surname="Convert",
            first_name="Me",
            gender="male",
            date_of_birth=date(1990, 1, 1),
        )
        cls.visit = Visit.objects.create(
            patient=cls.csr_patient,
            visit_type="consultation",
            date=date(2026, 1, 10),
            time=time(9, 0),
        )
        cls.employee_patient = Patient.objects.create(
            patient_id="E-EXIST-01",
            category="employee",
            employee_type="Staff",
            surname="Existing",
            first_name="Worker",
            gender="female",
            date_of_birth=date(1992, 2, 2),
            personal_number="EXIST-01",
        )
        cls.mro = _user(
            "mro-convert",
            ["/medical-records/patients"],
            department=cls.dept,
            system_role="Medical Records Officer",
        )
        cls.head = _user(
            "head-convert",
            ["/medical-records/patients"],
            department=cls.dept,
            system_role="Medical Records Officer",
        )
        cls.dept.head = cls.head
        cls.dept.save(update_fields=["head"])

    def setUp(self):
        self.client = APIClient()

    def _convert(self, client_user, payload=None):
        self.client.force_authenticate(user=client_user)
        return self.client.patch(
            f"/api/v1/patients/{self.csr_patient.pk}/convert-to-employee/",
            payload if payload is not None else {
                "personal_number": "PN-EMP-001",
                "employee_type": "Staff",
                "division": "ICT",
                "location": "Head Office",
            },
            format="json",
        )

    def test_plain_mro_cannot_convert_csr_to_employee(self):
        res = self._convert(self.mro)
        self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)
        self.csr_patient.refresh_from_db()
        self.assertEqual(self.csr_patient.category, "nonnpa")

    def test_head_can_convert_csr_to_employee_on_same_record(self):
        original_pk = self.csr_patient.pk
        res = self._convert(self.head)
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data["patient"]["id"], original_pk)

        self.csr_patient.refresh_from_db()
        self.assertEqual(self.csr_patient.pk, original_pk)
        self.assertEqual(self.csr_patient.category, "employee")
        self.assertEqual(self.csr_patient.patient_id, "E-PN-EMP-001")
        self.assertEqual(self.csr_patient.personal_number, "PN-EMP-001")
        self.assertEqual(self.csr_patient.employee_type, "Staff")
        self.assertEqual(self.csr_patient.division, "ICT")
        self.assertIsNone(self.csr_patient.nonnpa_type)

        # Existing visits stay attached to the same patient record.
        self.assertEqual(Visit.objects.filter(patient_id=original_pk).count(), 1)

        log = ActivityLog.objects.filter(
            action="convert_to_employee",
            object_type="patient",
            object_id=str(original_pk),
        ).first()
        self.assertIsNotNone(log)
        self.assertEqual(log.user_id, self.head.pk)
        self.assertEqual(log.old_values.get("category"), "nonnpa")
        self.assertEqual(log.new_values.get("category"), "employee")

    def test_rejects_non_csr_patient(self):
        self.client.force_authenticate(user=self.head)
        res = self.client.patch(
            f"/api/v1/patients/{self.employee_patient.pk}/convert-to-employee/",
            {"personal_number": "PN-NEW-999"},
            format="json",
        )
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("Only CSR patients", res.data["error"])

    def test_rejects_missing_personal_number(self):
        res = self._convert(self.head, {"personal_number": ""})
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("Personal number is required", res.data["error"])

    def test_rejects_duplicate_personal_number(self):
        res = self._convert(self.head, {"personal_number": "EXIST-01"})
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.csr_patient.refresh_from_db()
        self.assertEqual(self.csr_patient.category, "nonnpa")

    def test_rejects_invalid_employee_type(self):
        res = self._convert(
            self.head, {"personal_number": "PN-EMP-002", "employee_type": "Contract"}
        )
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("Employee type", res.data["error"])
