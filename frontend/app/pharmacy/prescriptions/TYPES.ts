// Type definitions for prescriptions page - no mock data dependencies

export type PrescriptionStatus = 'Pending' | 'Processing' | 'Ready' | 'Partially Dispensed' | 'Dispensed' | 'Cancelled';
export interface PatientInfo {
  name: string;
  id: string;
  mrn: string;
  age: number;
  gender: string;
  allergies: string[];
  phone: string;
}

export interface MedicationItem {
  id: string;
  name: string;
  dosage: string;
  frequency: string;
  duration: string;
  quantity: number;
  unit?: string;
  dosage_form?: string;
  strength?: string;
  dispensed_quantity?: number;
  route: string;
  instructions: string;
  status: 'Available' | 'Low Stock' | 'Out of Stock' | 'Dispensed' | 'Pending';
  stockLevel: number;
  generic?: number; // Generic medication ID if this is a generic prescription
  medication?: number; // Selected brand medication ID
  generic_name?: string; // Generic medication name
  substitution?: boolean; // Whether this is a substituted medication
  originalMedication?: string; // Original medication name if substituted
  substitution_reason?: string;
  substitution_notes?: string;
  substituted_at?: string;
  can_split_combo?: boolean;
  combo_components?: string[];
  /** Kept as read-only record after combo split */
  prescribing_record_only?: boolean;
  superseded_at?: string;
  superseded_split_into_ids?: number[];
}

export interface Prescription {
  id: string;
  patient: PatientInfo;
  medications: MedicationItem[];
  doctor: string;
  doctor_name?: string;
  clinic: string;
  location: string;
  location_clinic_name?: string;
  date: string;
  time: string;
  prescribed_at?: string;
  status: PrescriptionStatus;
  waitTime: number;
  clinicalNotes: string;
  specialInstructions: string;
  visitNotes?: string; // Notes / Special Instructions from visit
  patient_details?: any; // Additional patient details
  visit_details?: any; // Additional visit details
  dispense_lock?: {
    locked: boolean;
    locked_by_me: boolean;
    locked_by_id: number | null;
    locked_by_name: string | null;
    lock_heartbeat_at: string | null;
  };
}

export interface DrugInteraction {
  drug1: string;
  drug2: string;
  severity: 'Major' | 'Moderate' | 'Minor';
  description: string;
  recommendation: string;
}

export interface MedicationBatch {
  batchNumber: string;
  expiryDate: string;
  quantity: number;
}

export interface SubstituteOption {
  id: string;
  name: string;
  strength: string;
  dosageForm?: string;
  unit?: string;
  packSize?: number;
  route?: string;
  type: 'generic' | 'brand' | 'therapeutic';
  stock: number | null; // null means loading
  /** Generic rows: non-expired dispensary stock across brands (API annotation). */
  available_stock?: number;
  brand_count?: number;
  active_ingredient?: string;
  category?: string;
  expiryDate: string;
  daysToExpiry: number;
  unitPrice: number;
  isNearExpiry: boolean;
}
