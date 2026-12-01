"use client";

import { Eye } from "lucide-react";
import { DiagnosisSourceAuditPage } from "@/components/medical-records/DiagnosisSourceAuditPage";

export default function EyeDiagnosisSourceAuditReport() {
  return (
    <DiagnosisSourceAuditPage
      title="Eye Diagnosis Source Audit"
      apiPath="/reports/eye-diagnosis-source-audit/"
      filenamePrefix="eye_diagnosis_source_audit"
      icon={Eye}
      iconClass="text-cyan-500"
      description="Read-only audit of eye order diagnosis text and eye SOAP assessment text. It shows explicit ICD-10 codes, candidate descriptions, placeholders, and text that still needs review."
    />
  );
}
