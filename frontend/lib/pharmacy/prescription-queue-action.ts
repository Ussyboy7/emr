export interface PrescriptionQueueMedicationLine {
  quantity: number | string;
  dispensed_quantity?: number | string | null;
  prescribing_record_only?: boolean;
  superseded_at?: string | null;
}

export function hasRemainingPrescriptionMedication(
  medications: PrescriptionQueueMedicationLine[],
): boolean {
  return medications.some((medication) => {
    if (medication.prescribing_record_only || medication.superseded_at) return false;
    return Number(medication.quantity || 0) - Number(medication.dispensed_quantity || 0) > 0;
  });
}

export function getPrescriptionQueuePartialActionLabel(
  medications: PrescriptionQueueMedicationLine[],
): 'Resume dispense' | 'Mark Complete' {
  return hasRemainingPrescriptionMedication(medications) ? 'Resume dispense' : 'Mark Complete';
}
