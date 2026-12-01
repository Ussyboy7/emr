"use client";

import { Eye } from "lucide-react";
import { ClinicalDiagnosisReportPage } from "@/components/medical-records/ClinicalDiagnosisReportPage";

export default function EyeClinicCodedDiagnosisReport() {
  return (
    <ClinicalDiagnosisReportPage
      title="Eye Clinic-Coded Diagnosis"
      apiPath="/reports/eye-clinic-coded-diagnosis/"
      filenamePrefix="eye_clinic_coded_diagnosis"
      icon={Eye}
      iconClass="text-cyan-500"
      subtitle="Clinic-recorded ICD-10 diagnoses from completed sessions"
      filterDescription="Counts only ICD-10 codes explicitly saved with the eye clinic ICD-10 picker. Referral and order free text are excluded; use Eye Diagnosis Source Audit to review that text."
      tableDescription="Multi-counts only the eye clinic's own ICD-10 picks per completed session. Referral and order text are not counted."
      showUncodedSessions
    />
  );
}
