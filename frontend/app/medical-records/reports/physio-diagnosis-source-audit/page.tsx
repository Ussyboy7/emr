"use client";

import { Activity } from "lucide-react";
import { DiagnosisSourceAuditPage } from "@/components/medical-records/DiagnosisSourceAuditPage";

export default function PhysioDiagnosisSourceAuditReport() {
  return (
    <DiagnosisSourceAuditPage
      title="Physiotherapy Diagnosis Source Audit"
      apiPath="/reports/physio-diagnosis-source-audit/"
      filenamePrefix="physio_diagnosis_source_audit"
      icon={Activity}
      iconClass="text-orange-500"
      description="Read-only audit of physiotherapy order diagnosis text and session clinical reasoning. It shows explicit ICD-10 codes, candidate descriptions, placeholders, and text that still needs review."
    />
  );
}
