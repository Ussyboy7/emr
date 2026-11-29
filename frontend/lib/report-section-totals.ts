/** Primary headline total for one comprehensive-report section card. */

export interface BundledSectionReport {
  error?: string;
  summary?: Record<string, unknown>;
  data?: unknown[];
  [key: string]: unknown;
}

/**
 * Headline metric key(s) per section, in preference order. The BTMC matrix
 * reports `grand_total_all` at the report root and has no `summary`/`data` at
 * all; other sections use a meaningful summary key rather than `grand_total`
 * (e.g. radiology publishes `total_studies`, referrals `total_referrals`).
 */
const PRIMARY_TOTAL_KEYS: Record<string, string[]> = {
  attendance_statistics: ["grand_total_all"],
  attendance_summary: ["grand_total"],
  laboratory_attendance: ["grand_total"],
  radiological_services: ["total_studies", "grand_total"],
  observation_admissions: ["total_admission_events", "distinct_patients"],
  referral_tracking: ["total_referrals", "total"],
  physio_clinical_diagnosis: ["grand_total"],
  eye_clinical_diagnosis: ["grand_total"],
  disease_pattern: ["total_diagnosis_lines", "grand_total"],
  disease_pattern_compared: ["distinct_icd10_codes", "ranking_count"],
};

const FALLBACK_TOTAL_KEYS = [
  "grand_total",
  "total_admission_events",
  "total_diagnosis_lines",
  "total_referrals",
  "total",
];

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function sectionPrimaryTotal(
  key: string,
  report: BundledSectionReport | undefined | null,
): number {
  if (!report || report.error) return 0;
  const summary = (report.summary ?? {}) as Record<string, unknown>;
  const keys = [...(PRIMARY_TOTAL_KEYS[key] ?? []), ...FALLBACK_TOTAL_KEYS];
  for (const candidate of keys) {
    const value = asNumber(summary[candidate]) ?? asNumber(report[candidate]);
    if (value !== null) return value;
  }
  return Array.isArray(report.data) ? report.data.length : 0;
}
