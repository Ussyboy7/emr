"""Disease Pattern and Top Diagnoses must stay in step.

Both endpoints are adapters over one ICD-10 ranking pipeline. These tests fail
if their aggregation, family grouping, limits, pagination, or totals drift.
"""
from datetime import date, time

from rest_framework import status
from rest_framework.test import APITestCase

from common.tests.support import create_test_user
from consultation.models import ConsultationRoom, ConsultationSession, Diagnosis, ICD10Code
from patients.models import Patient, Visit

DISEASE_PATTERN_URL = "/api/v1/reports/disease-pattern/"
TOP_DIAGNOSES_URL = "/api/v1/reports/top-diagnoses/"


class IcdDiagnosisRankingParityTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.admin = create_test_user("icd_parity_admin", superuser=True)

        cls.male_employee = Patient.objects.create(
            patient_id="ICD-PAR-M1",
            surname="Parity",
            first_name="Male",
            gender="male",
            date_of_birth=date(1985, 1, 1),
            category="employee",
        )
        cls.female_nonnpa = Patient.objects.create(
            patient_id="ICD-PAR-F1",
            surname="Parity",
            first_name="Female",
            gender="female",
            date_of_birth=date(1990, 2, 2),
            category="nonnpa",
        )
        cls.female_employee = Patient.objects.create(
            patient_id="ICD-PAR-F2",
            surname="Parity",
            first_name="Employee",
            gender="female",
            date_of_birth=date(1992, 3, 3),
            category="employee",
        )

        room = ConsultationRoom.objects.create(name="Parity Room", room_number="ICD-PR1")

        malaria = ICD10Code.objects.create(
            code="B54",
            description="Unspecified malaria",
            category="Infectious diseases",
            is_active=True,
        )
        falciparum = ICD10Code.objects.create(
            code="B50",
            description="Falciparum malaria",
            category="Infectious diseases",
            is_active=True,
        )
        hypertension = ICD10Code.objects.create(
            code="I10",
            description="Essential hypertension",
            category="Circulatory system",
            is_active=True,
        )

        cls._record(cls.male_employee, room, [(malaria, 2), (hypertension, 1)])
        cls._record(cls.female_nonnpa, room, [(malaria, 1), (hypertension, 2)])
        cls._record(cls.female_employee, room, [(falciparum, 1)])

    @classmethod
    def _record(cls, patient, room, coded_counts):
        """One completed visit + session per diagnosis line.

        A patient/visit/code triple is unique, so repeated codes need separate
        encounters.
        """
        for icd_code, count in coded_counts:
            for _ in range(count):
                visit = Visit.objects.create(
                    patient=patient,
                    date=date.today(),
                    time=time(10, 0),
                    status="completed",
                    visit_type="consultation",
                    clinic="GOPD",
                )
                session = ConsultationSession.objects.create(
                    room=room,
                    patient=patient,
                    doctor=cls.admin,
                    visit=visit,
                    status="completed",
                )
                Diagnosis.objects.create(
                    patient=patient,
                    visit=visit,
                    session=session,
                    icd10_code=icd_code,
                    status="confirmed",
                    certainty="confirmed",
                    diagnosed_by=cls.admin,
                )

    def setUp(self):
        self.client.force_authenticate(user=self.admin)

    def _get(self, url, **params):
        response = self.client.get(url, {"period": "all", **params})
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        return response.data

    def test_code_rows_and_summary_agree(self):
        pattern = self._get(DISEASE_PATTERN_URL)
        top = self._get(TOP_DIAGNOSES_URL, limit="all")

        pattern_by_code = {row["code"]: row for row in pattern["data"]}
        top_by_code = {row["code"]: row for row in top["data"]}
        self.assertEqual(set(pattern_by_code), set(top_by_code))

        for code, pattern_row in pattern_by_code.items():
            top_row = top_by_code[code]
            self.assertEqual(top_row["count"], pattern_row["total"])
            self.assertEqual(top_row["percentage"], pattern_row["percentage"])

        for key in ("total_diagnosis_lines", "distinct_icd10_codes", "grand_total"):
            self.assertEqual(top["summary"][key], pattern["summary"][key])
        self.assertEqual(top["summary"]["total_diagnosis_lines"], 7)
        self.assertEqual(top["summary"]["distinct_icd10_codes"], 3)

    def test_demographic_split_reconciles_with_totals(self):
        pattern = self._get(DISEASE_PATTERN_URL)
        summary = pattern["summary"]

        for row in pattern["data"]:
            self.assertEqual(row["employee"] + row["non_employee"], row["total"])
            self.assertEqual(row["male"] + row["female"], row["total"])

        self.assertEqual(
            summary["total_employee"] + summary["total_non_employee"],
            summary["grand_total"],
        )
        # B54 x3 (M2/F1), B50 x1 (F1), I10 x3 (M1/F2).
        self.assertEqual(summary["total_male"], 3)
        self.assertEqual(summary["total_female"], 4)

    def test_family_grouping_matches(self):
        pattern = self._get(DISEASE_PATTERN_URL, group_by="family")
        top = self._get(TOP_DIAGNOSES_URL, group_by="family", limit="all")

        pattern_by_code = {row["code"]: row for row in pattern["data"]}
        top_by_code = {row["code"]: row for row in top["data"]}
        self.assertEqual(set(pattern_by_code), set(top_by_code))

        malaria = pattern_by_code["B50–B54"]
        self.assertEqual(malaria["total"], 4)
        self.assertEqual(malaria["employee"], 3)
        self.assertEqual(malaria["non_employee"], 1)
        for code, pattern_row in pattern_by_code.items():
            top_row = top_by_code[code]
            self.assertEqual(top_row["count"], pattern_row["total"])
            self.assertEqual(top_row["codes_count"], pattern_row["codes_count"])
            self.assertEqual(top_row["percentage"], pattern_row["percentage"])

    def test_limit_and_pagination_match(self):
        pattern = self._get(DISEASE_PATTERN_URL, limit=1, page=1, page_size=1)
        top = self._get(TOP_DIAGNOSES_URL, limit=1, page=1, page_size=1)

        self.assertEqual(len(pattern["data"]), 1)
        self.assertEqual(len(top["data"]), 1)
        self.assertEqual(top["data"][0]["code"], pattern["data"][0]["code"])
        self.assertEqual(top["data"][0]["count"], pattern["data"][0]["total"])
        self.assertEqual(
            top["summary"]["ranking_count"], pattern["summary"]["ranking_count"]
        )
        self.assertEqual(
            top["summary"]["distinct_icd10_codes"],
            pattern["summary"]["distinct_icd10_codes"],
        )
