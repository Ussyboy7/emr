"use client";

import { Activity } from "lucide-react";
import { ClinicalDiagnosisReportPage } from "@/components/medical-records/ClinicalDiagnosisReportPage";

export default function PhysioClinicCodedDiagnosisReport() {
  return (
    <ClinicalDiagnosisReportPage
      title="Physiotherapy Clinic-Coded Diagnosis"
      apiPath="/reports/physio-clinic-coded-diagnosis/"
      filenamePrefix="physio_clinic_coded_diagnosis"
      icon={Activity}
      iconClass="text-orange-500"
      subtitle="Clinic-recorded ICD-10 diagnoses from completed sessions"
      filterDescription="Counts only ICD-10 codes explicitly saved with the physiotherapy ICD-10 picker. Referral and order free text are excluded; use Physio Diagnosis Source Audit to review that text."
      tableDescription="Multi-counts only the physiotherapy clinic's own ICD-10 picks per completed session. Referral and order text are not counted."
      showUncodedSessions
    />
  );
}
