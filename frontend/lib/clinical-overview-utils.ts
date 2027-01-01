import { toApiDateFromInstant } from '@/lib/dates';
import type { AnnualCheckup } from '@/lib/services';

export interface PatientHistoryData {
  consultations: any[];
  labResults: any[];
  imagingOrders: any[];
  prescriptions: any[];
  vitals: any[];
  physioOrders: any[];
  eyeOrders: any[];
  wardAdmissions: any[];
  certificates: any[];
  referrals: any[];
  clinicalDocuments: any[];
  medicalHistory: any;
  visits: any[];
  annualCheckups: AnnualCheckup[];
}

export type ClinicalOverviewPayload = {
  consultations?: { results: unknown[]; count: number };
  lab_results?: { results: unknown[]; count: number };
  radiology_reports?: { results: unknown[]; count: number };
  radiology_orders?: { results: unknown[]; count: number };
  prescriptions?: { results: unknown[]; count: number };
  vitals?: { results: unknown[]; count: number };
  physio_orders?: { results: unknown[]; count: number };
  eye_orders?: { results: unknown[]; count: number };
  ward_admissions?: { results: unknown[]; count: number };
  certificates?: { results: unknown[]; count: number };
  referrals?: { results: unknown[]; count: number };
  clinical_documents?: { results: unknown[]; count: number };
  visits: unknown[];
  annual_checkups?: { results: unknown[]; count: number };
  medical_history: unknown;
};

export function mapImagingOrdersFromOverview(orders: any[]): any[] {
  const imagingItems = (orders || []).flatMap((order: any) => {
    const studies = Array.isArray(order.studies) ? order.studies : [];
    return studies.map((study: any) => ({
      id: study?.id ?? `${order.id}-${study?.procedure ?? 'study'}`,
      order: order.id,
      order_id: order.order_id,
      patient: order.patient,
      patient_name: order.patient_name,
      patient_details: order.patient_details,
      created_at: study?.created_at ?? order.ordered_at,
      overall_status: null,
      priority: order.priority,
      location_clinic_name: study?.location_clinic_name ?? order.location_clinic_name,
      order_details: {
        id: order.id,
        order_id: order.order_id,
        doctor: order.doctor,
        doctor_name: order.doctor_name,
        doctor_specialty: order.doctor_details?.specialty ?? '',
        doctor_details: order.doctor_details,
        clinic: order.clinic,
        clinical_notes: order.clinical_notes,
        patient_details: order.patient_details,
      },
      study_details: study,
    }));
  });
  imagingItems.sort((a: any, b: any) => {
    const aDate = new Date(
      a?.study_details?.verified_at ||
        a?.study_details?.reported_at ||
        a?.study_details?.created_at ||
        a?.created_at ||
        0,
    ).getTime();
    const bDate = new Date(
      b?.study_details?.verified_at ||
        b?.study_details?.reported_at ||
        b?.study_details?.created_at ||
        b?.created_at ||
        0,
    ).getTime();
    return bDate - aDate;
  });
  return imagingItems;
}

/** Map verified radiology report rows (clinical-overview) for history View dialogs. */
export function mapRadiologyReportsToImagingItems(reports: any[]): any[] {
  return (reports || []).map((report: any) => {
    const study = report.study_details || {};
    return {
      ...report,
      id: study.id ?? report.id,
      order: report.order ?? study.order,
      order_id: report.order_id,
      patient: report.patient,
      patient_name: report.patient_name,
      patient_details: report.patient_details,
      created_at: study.verified_at ?? study.reported_at ?? study.created_at ?? report.created_at,
      location_clinic_name:
        report.location_clinic_name ??
        study.location_clinic_name ??
        report.order_details?.location_clinic_name,
      order_details: report.order_details,
      study_details: study,
    };
  });
}

function mergeImagingHistoryItems(reports: any[], orders: any[]): any[] {
  const byStudyId = new Map<string, any>();
  for (const item of mapImagingOrdersFromOverview(orders)) {
    const studyId = String(item.study_details?.id ?? item.id);
    byStudyId.set(studyId, item);
  }
  for (const item of mapRadiologyReportsToImagingItems(reports)) {
    const studyId = String(item.study_details?.id ?? item.id);
    byStudyId.set(studyId, item);
  }
  const merged = Array.from(byStudyId.values());
  merged.sort((a: any, b: any) => {
    const aDate = new Date(
      a?.study_details?.verified_at ||
        a?.study_details?.reported_at ||
        a?.study_details?.created_at ||
        a?.created_at ||
        0,
    ).getTime();
    const bDate = new Date(
      b?.study_details?.verified_at ||
        b?.study_details?.reported_at ||
        b?.study_details?.created_at ||
        b?.created_at ||
        0,
    ).getTime();
    return bDate - aDate;
  });
  return merged;
}

export function mapClinicalOverviewToPatientHistory(
  overview: ClinicalOverviewPayload,
): PatientHistoryData {
  const consultationRows = overview.consultations?.results || [];

  let combinedVisits: any[] = Array.isArray(overview.visits) ? [...overview.visits] : [];
  combinedVisits.sort((a, b) => {
    const dateA = toApiDateFromInstant(a.date);
    const dateB = toApiDateFromInstant(b.date);
    const timeA = String(a.time || '00:00:00');
    const timeB = String(b.time || '00:00:00');
    const ta = new Date(`${dateA}T${timeA}`).getTime();
    const tb = new Date(`${dateB}T${timeB}`).getTime();
    return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
  });

  const refList = [...(overview.referrals?.results || [])] as Array<{ referred_at?: string }>;
  refList.sort((a, b) => {
    const ta = new Date(a.referred_at || 0).getTime();
    const tb = new Date(b.referred_at || 0).getTime();
    return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
  });

  return {
    consultations: consultationRows,
    labResults: overview.lab_results?.results || [],
    imagingOrders: mergeImagingHistoryItems(
      overview.radiology_reports?.results || [],
      overview.radiology_orders?.results || [],
    ),
    prescriptions: overview.prescriptions?.results || [],
    vitals: overview.vitals?.results || [],
    physioOrders: overview.physio_orders?.results || [],
    eyeOrders: overview.eye_orders?.results || [],
    wardAdmissions: overview.ward_admissions?.results || [],
    certificates: overview.certificates?.results || [],
    referrals: refList,
    clinicalDocuments: overview.clinical_documents?.results || [],
    medicalHistory: overview.medical_history,
    visits: combinedVisits,
    annualCheckups: (overview.annual_checkups?.results || []) as AnnualCheckup[],
  };
}

function normalizeHistoryList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === 'string') return item.trim();
        if (item && typeof item === 'object') {
          const row = item as Record<string, unknown>;
          return String(row.name ?? row.label ?? row.value ?? '').trim();
        }
        return item == null ? '' : String(item).trim();
      })
      .filter(Boolean);
  }
  if (typeof value === 'string') {
    return value.split(/[,\n]/).map((item) => item.trim()).filter(Boolean);
  }
  return [];
}

export type MedicalHistorySummary = {
  allergies: string[];
  chronicConditions: string[];
  surgicalHistory: string[];
  familyHistory: string[];
  socialHistory: { smoking: string; alcohol: string; exercise: string; occupation: string };
  hasHistory: boolean;
  updatedAt: string | null;
  updatedByName: string | null;
  completedAt: string | null;
  skippedAt: string | null;
};

export function medicalHistorySummaryFromRecord(record: any | null | undefined): MedicalHistorySummary {
  const empty: MedicalHistorySummary = {
    allergies: [],
    chronicConditions: [],
    surgicalHistory: [],
    familyHistory: [],
    socialHistory: { smoking: '', alcohol: '', exercise: '', occupation: '' },
    hasHistory: false,
    updatedAt: null,
    updatedByName: null,
    completedAt: null,
    skippedAt: null,
  };
  if (!record || typeof record !== 'object') return empty;

  const allergies = normalizeHistoryList(record.allergies);
  const chronicConditions = Array.isArray(record.diagnoses)
    ? record.diagnoses
        .map((dx: any) => {
          if (!dx) return '';
          if (typeof dx === 'string') return dx.trim();
          const name = String(dx.name || dx.code || '').trim();
          const status = String(dx.status || '').trim();
          if (!name) return '';
          return status ? `${name} (${status})` : name;
        })
        .filter(Boolean)
    : normalizeHistoryList(record.chronic_conditions);

  const surgicalHistory = Array.isArray(record.surgical_history)
    ? record.surgical_history
        .map((item: any) => {
          if (!item) return '';
          if (typeof item === 'string') return item.trim();
          const procedure = String(item.procedure || item.name || '').trim();
          if (!procedure) return '';
          const date = String(item.date || '').trim();
          const hospital = String(item.hospital || '').trim();
          return [procedure, date, hospital].filter(Boolean).join(' — ');
        })
        .filter(Boolean)
    : normalizeHistoryList(record.surgical_history);

  const familyHistory = Array.isArray(record.family_history)
    ? record.family_history
        .map((item: any) => {
          if (!item) return '';
          if (typeof item === 'string') return item.trim();
          const relation = String(item.relation || '').trim();
          const condition = String(item.condition || item.name || '').trim();
          if (!condition) return '';
          return relation ? `${relation}: ${condition}` : condition;
        })
        .filter(Boolean)
    : normalizeHistoryList(record.family_history);

  const social = record.social_history && typeof record.social_history === 'object'
    ? record.social_history
    : {};
  const socialHistory = {
    smoking: String(social.smoking ?? record.smoking_status ?? '').trim(),
    alcohol: String(social.alcohol ?? record.alcohol_consumption ?? '').trim(),
    exercise: String(social.exercise ?? record.exercise_frequency ?? '').trim(),
    occupation: String(social.occupation ?? record.occupation ?? '').trim(),
  };

  const hasHistory = Boolean(
    allergies.length ||
    chronicConditions.length ||
    surgicalHistory.length ||
    familyHistory.length ||
    Object.values(socialHistory).some((value) => value.length > 0),
  );

  return {
    allergies,
    chronicConditions,
    surgicalHistory,
    familyHistory,
    socialHistory,
    hasHistory,
    updatedAt: record.updated_at || null,
    updatedByName: record.updated_by_name || null,
    completedAt: record.history_completed_at || null,
    skippedAt: record.history_skipped_at || null,
  };
}

export function medicalHistoryFormFromRecord(record: any | null | undefined) {
  const empty = {
    allergies: [] as string[],
    diagnoses: [] as Array<{
      code?: string;
      name: string;
      status: string;
      diagnosedDate?: string;
      treatingDoctor?: string;
    }>,
    surgicalHistory: [] as Array<{ procedure: string; date: string; hospital: string }>,
    familyHistory: [] as Array<{ relation: string; condition: string }>,
    socialHistory: { smoking: '', alcohol: '', exercise: '', occupation: '' },
  };
  if (!record) return empty;
  return {
    allergies: normalizeHistoryList(record.allergies),
    diagnoses: Array.isArray(record.diagnoses) ? record.diagnoses : [],
    surgicalHistory: Array.isArray(record.surgical_history) ? record.surgical_history : [],
    familyHistory: Array.isArray(record.family_history) ? record.family_history : [],
    socialHistory: {
      smoking: record.social_history?.smoking || '',
      alcohol: record.social_history?.alcohol || '',
      exercise: record.social_history?.exercise || '',
      occupation: record.social_history?.occupation || '',
    },
  };
}
