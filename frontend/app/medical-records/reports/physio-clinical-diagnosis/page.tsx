"use client";

import { Activity } from "lucide-react";
import { ClinicalDiagnosisReportPage } from "@/components/medical-records/ClinicalDiagnosisReportPage";

export default function PhysioClinicalDiagnosisReport() {
  return (
    <ClinicalDiagnosisReportPage
      title="Physiotherapy Clinical Diagnosis (Legacy)"
      apiPath="/reports/physio-clinical-diagnosis/"
      filenamePrefix="physio_clinical_diagnosis"
      icon={Activity}
      iconClass="text-orange-500"
      subtitle="Read-only legacy view of referral and order diagnoses"
      filterDescription="Legacy all-source view. Counts structured diagnosis text from completed physiotherapy orders and their linked consultation only. No patient-wide or visit-wide historical fallback is used. Use the Clinic-Coded report for the physiotherapist's own ICD-10 picks."
      tableDescription="Multi-counts order and linked consultation diagnoses per completed session. Historical fallback and clinic-picker diagnoses are excluded."
    />
  );
}
