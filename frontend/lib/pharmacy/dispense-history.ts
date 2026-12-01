import { formatDisplayDateMedium, formatDisplayTime } from '@/lib/dates';
import { formatIssuedQuantityDisplay } from './dispense-quantity';
import { formatWaitMinutes, waitMinutesBetween } from './wait-duration';

export interface DispenseHistoryLinePayload {
  id: number;
  dispense_id: string;
  medication_name: string;
  prescribed_generic_name?: string;
  prescribed_medication_name?: string;
  prescribed_unit?: string;
  dispense_context?: 'as_selected_brand' | 'brand_selected_from_generic' | 'substituted' | '';
  quantity: number | string;
  unit?: string;
  quantity_entry_mode?: 'pack' | 'units' | '';
  medication_pack_size?: number | null;
  dispensed_at: string;
}

export interface DispenseHistoryPrescriptionLinePayload {
  id: number;
  medication_name: string;
  quantity: number | string;
  unit: string;
  dispensed_quantity: number | string;
  status: 'Dispensed' | 'Partially dispensed' | 'Not dispensed' | 'Superseded';
  superseded_at?: string | null;
  dispenses: DispenseHistoryLinePayload[];
}

export interface DispenseHistoryGroupPayload {
  id: number;
  prescription: number;
  prescription_id: string;
  patient_name?: string;
  patient_details?: {
    id?: number;
    name?: string;
    patient_id?: string;
    age?: number;
    gender?: string;
    photo?: string | null;
  };
  doctor_name?: string;
  dispensed_by_name?: string;
  dispensing_started_at?: string | null;
  first_dispensed_at?: string;
  dispensed_at: string;
  location_clinic_name?: string | null;
  status?: string;
  substitutions?: number;
  prescription_lines: DispenseHistoryPrescriptionLinePayload[];
  medications: DispenseHistoryLinePayload[];
}

export interface DispenseHistoryRecord {
  id: string;
  prescriptionId: string;
  patient: { name: string; id: string; mrn: string; age: number; gender: string; photo?: string | null };
  medications: Array<{
    prescribed: string;
    dispensed: string;
    quantity: number;
    quantityDisplay: string;
    unit?: string;
    prescribedUnit?: string;
    isSubstituted: boolean;
    context?: 'as_selected_brand' | 'brand_selected_from_generic' | 'substituted';
  }>;
  prescriptionLines: Array<{
    id: number;
    name: string;
    prescribedQuantity: number;
    prescribedUnit: string;
    dispensedQuantity: number;
    dispensedUnit: string;
    status: 'Dispensed' | 'Partially dispensed' | 'Not dispensed' | 'Superseded';
    dispenses: Array<{
      id: number;
      dispensed: string;
      quantity: number;
      quantityDisplay: string;
      unit: string;
      isSubstituted: boolean;
      context?: 'as_selected_brand' | 'brand_selected_from_generic' | 'substituted';
    }>;
  }>;
  doctor: string;
  pharmacist: string;
  dispensedAt: string;
  date: string;
  time: string;
  status: string;
  waitTime: string;
  substitutions: number;
  location_clinic_name?: string;
}

export function mapDispenseHistoryGroup(
  group: DispenseHistoryGroupPayload,
): DispenseHistoryRecord {
  const patientDetails = group.patient_details || {};
  const mapDispenseLine = (line: DispenseHistoryLinePayload) => {
    const context = (line.dispense_context || undefined) as
      | 'as_selected_brand'
      | 'brand_selected_from_generic'
      | 'substituted'
      | undefined;
    const prescribedName =
      context === 'brand_selected_from_generic'
        ? line.prescribed_generic_name || ''
        : line.prescribed_medication_name || '';
    const quantity = Number(line.quantity || 0);
    return {
      prescribed: prescribedName,
      dispensed: line.medication_name || '',
      quantity,
      quantityDisplay: formatIssuedQuantityDisplay(
        quantity,
        { pack_size: line.medication_pack_size, unit: line.unit },
        line.quantity_entry_mode,
      ),
      unit: line.unit || '',
      prescribedUnit: line.prescribed_unit || '',
      isSubstituted: context === 'substituted',
      context,
    };
  };
  const medications = (group.medications || []).map(mapDispenseLine);
  const prescriptionLines = (group.prescription_lines || []).map((line) => ({
    id: line.id,
    name: line.medication_name,
    prescribedQuantity: Number(line.quantity || 0),
    prescribedUnit: line.unit || '',
    dispensedQuantity: Number(line.dispensed_quantity || 0),
    dispensedUnit: line.unit || '',
    status: line.status,
    dispenses: (line.dispenses || []).map((dispenseLine) => ({
      ...mapDispenseLine(dispenseLine),
      id: dispenseLine.id,
    })).map((dispense) => ({
      id: dispense.id,
      dispensed: dispense.dispensed,
      quantity: dispense.quantity,
      quantityDisplay: dispense.quantityDisplay,
      unit: dispense.unit || '',
      isSubstituted: dispense.isSubstituted,
      context: dispense.context,
    })),
  }));

  return {
    id: String(group.id ?? group.prescription ?? group.prescription_id),
    prescriptionId: group.prescription_id || String(group.prescription ?? ''),
    patient: {
      name: group.patient_name || patientDetails.name || '',
      id: patientDetails.id != null ? String(patientDetails.id) : '',
      mrn: patientDetails.patient_id || '',
      age: patientDetails.age || 0,
      gender: patientDetails.gender || '',
      photo: patientDetails.photo || null,
    },
    medications,
    prescriptionLines,
    doctor: group.doctor_name || '',
    pharmacist: group.dispensed_by_name || '',
    dispensedAt: group.dispensed_at,
    date: formatDisplayDateMedium(group.dispensed_at),
    time: formatDisplayTime(group.dispensed_at),
    status: group.status || 'Dispensed',
    waitTime: formatWaitMinutes(
      waitMinutesBetween(group.dispensing_started_at, group.dispensed_at),
    ),
    substitutions:
      group.substitutions ?? medications.filter((med) => med.isSubstituted).length,
    location_clinic_name: group.location_clinic_name || '',
  };
}
