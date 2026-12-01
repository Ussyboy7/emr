"use client";

import { Eye } from "lucide-react";
import { ClinicalDiagnosisReportPage } from "@/components/medical-records/ClinicalDiagnosisReportPage";

export default function EyeClinicalDiagnosisReport() {
  return (
    <ClinicalDiagnosisReportPage
      title="Ophthalmology Clinical Diagnosis (Legacy)"
      apiPath="/reports/eye-clinical-diagnosis/"
      filenamePrefix="eye_clinical_diagnosis"
      icon={Eye}
      iconClass="text-cyan-500"
      subtitle="Read-only legacy view of referral and order diagnoses"
      filterDescription="Legacy all-source view. Counts structured diagnosis text from completed ophthalmology orders and their linked consultation only. No patient-wide or visit-wide historical fallback is used. Use the Clinic-Coded report for the eye clinician's own ICD-10 picks."
      tableDescription="Multi-counts order and linked consultation diagnoses per completed session. Historical fallback and clinic-picker diagnoses are excluded."
    />
  );
}
