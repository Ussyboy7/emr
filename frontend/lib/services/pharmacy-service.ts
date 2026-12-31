"use client";

/**
 * Pharmacy API service
 */
import { apiFetch, buildQueryString } from '../api-client';
import { peekServerTodayApi, toApiDateFromInstant } from '../dates';
import { PHARMACY_LOCATIONS } from '@/lib/constants/pharmacy-locations';
import { MAX_LIST_PAGE_SIZE, DEFAULT_CATALOG_PAGE_SIZE } from '../pagination-constants';
import type { DispenseHistoryGroupPayload } from '../pharmacy/dispense-history';
import { logError, logWarn } from '../client-logger';
import type { PartialUpdate, ApiResponse } from '../types/common';

function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `disp-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

const toFiniteNumber = (value: unknown): number | undefined => {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
};

const normalizeMedication = (med: Record<string, unknown> | Medication): Medication => {
  const minStock = toFiniteNumber((med as any).min_stock_level);
  return {
    ...(med as Partial<Medication>),
    min_stock_level: minStock ?? 0,
  } as Medication;
};

export interface Prescription {
  id: number;
  prescription_id: string;
  patient: number;
  patient_name?: string;
  patient_details?: Record<string, unknown>; // Additional patient information (optional)
  doctor?: number;
  doctor_name?: string;
  visit?: number;
  clinic?: string;
  location?: string;
  date?: string;
  time?: string;
  status: 'pending' | 'dispensing' | 'partially_dispensed' | 'dispensed' | 'cancelled';
  diagnosis?: string;
  notes?: string;
  medications: PrescriptionItem[];
  prescribed_at: string;
  created_at?: string;
  dispensed_at?: string;
  dispensed_by_name?: string;
  dispense_lock?: {
    locked: boolean;
    locked_by_me: boolean;
    locked_by_id: number | null;
    locked_by_name: string | null;
    lock_heartbeat_at: string | null;
  };
  merged_into_existing?: boolean;
}

export interface PrescriptionItem {
  id: number;
  prescription: number;
  medication?: number; // Optional (Brand)
  generic?: number; // Optional (Generic)
  medication_name?: string;
  quantity: number;
  unit?: string; // Made optional since transformMedications might not provide it
  dosage_form?: string;
  strength?: string;
  dose?: string;
  dosage?: string;
  frequency?: string;
  duration?: string;
  route?: string;
  instructions?: string;
  dispensed_quantity: number;
  is_dispensed: boolean;
  // Frontend-calculated properties
  remaining_quantity?: number;
  substitution?: Record<string, unknown>;
  originalMedication?: Record<string, unknown>;
  stockLevel?: number;
  medication_details?: Record<string, unknown>;
  can_split_combo?: boolean;
  combo_components?: string[];
  /** Original combo line kept after split; not for dispensing */
  superseded_at?: string | null;
  superseded_split_into_ids?: number[];
  prescribing_record_only?: boolean;
}

export interface Medication {
  id: number;
  name: string;
  generic_name?: string;
  generic?: {
    id: number;
    name: string;
    active_ingredient?: string;
    strength?: string;
    dosage_form?: string;
    route?: string;
    atc_code?: string | null;
  };
  code: string;
  unit: string;
  strength?: string;
  form?: string;
  category?: string;
  manufacturer?: string;
  pack_size?: number;
  dispense_mode?: "pack_only" | "units_only" | "pack_or_units";
  prescription_required?: boolean;
  min_stock_level?: number;
  is_active: boolean;
  store_quantity?: string | number;
  nearest_expiry?: string | null;
  batch_count?: number;
}

export interface GenericMedication {
  id: number;
  name: string;
  active_ingredient?: string;
  category?: string;
  strength?: string;
  dosage_form?: string;
  unit?: string;
  route?: string;
  atc_code?: string | null;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface MedicationInventory {
  id: number;
  medication: number;
  medication_name?: string;
  batch_number: string;
  expiry_date: string;
  quantity: number;
  unit: string;
  min_stock_level: number;
  location?: string;
  supplier?: string;
  received_unit_type?: string;
  received_unit_quantity?: number;
  received_at?: string;
  received_by?: number;
  received_by_name?: string;
  created_at?: string;
  is_low_stock?: boolean;
  is_expired?: boolean;
}

export type BatchStockEventType =
  | 'initial_receive'
  | 'receive'
  | 'adjustment'
  | 'duplicate_merge'
  | 'opening_balance'
  | 'update';

export interface BatchAdjustmentHistory {
  id: number;
  batch_inventory: number;
  medication_name?: string;
  batch_number?: string;
  event_type?: BatchStockEventType;
  event_label?: string;
  quantity_before: number;
  quantity_after: number;
  quantity_unit: string;
  adjustment_reason: string;
  reason_display?: string;
  adjustment_notes?: string;
  received_unit_type?: string;
  received_unit_quantity?: number;
  created_by?: number;
  created_by_name?: string;
  created_at: string;
  is_synthetic?: boolean;
}

export interface Dispense {
  id: number;
  dispense_id: string;
  prescription: number;
  medication: number;
  medication_name?: string;
  medication_pack_size?: number | null;
  quantity: number;
  unit: string;
  quantity_entry_mode?: 'pack' | 'units' | '';
  dispense_context?: string;
  prescribed_generic_name?: string;
  prescribed_medication_name?: string;
  prescribed_unit?: string;
  prescription_details?: Record<string, unknown>;
  batch_number?: string;
  dispensed_by?: number;
  dispensed_by_name?: string;
  dispensed_at: string;
  location_clinic_name?: string;
}

export interface StockRequestIssuedLine {
  id: number;
  medication?: number;
  medication_name?: string;
  batch_number?: string;
  expiry_date?: string | null;
  quantity: number | string;
}

export interface StockRequestItem {
  id?: number;
  request?: number;
  medication?: number | null;
  generic?: number | null;
  generic_name?: string;
  medication_name?: string;
  medication_pack_size?: number | null;
  quantity: number;
  unit?: string;
  fulfilled_quantity?: number;
  notes?: string;
  issued_lines?: StockRequestIssuedLine[];
}

export interface StockRequest {
  id: number;
  request_id: string;
  status: 'pending' | 'approved' | 'partially_fulfilled' | 'fulfilled' | 'received' | 'rejected' | 'cancelled';
  from_location: string;
  to_location: string;
  requested_by?: number;
  requested_by_name?: string;
  clinic_name?: string;
  approved_by?: number;
  approved_by_name?: string;
  approved_at?: string;
  confirmed_by?: number;
  confirmed_by_name?: string;
  confirmed_at?: string;
  confirmed_notes?: string;
  notes?: string;
  created_at: string;
  updated_at: string;
  items: StockRequestItem[];
}

export interface HodStockIssue {
  id: number;
  issue_id: string;
  medication: number;
  medication_name?: string;
  medication_details?: Medication;
  inventory_item?: number;
  quantity: number | string;
  unit: string;
  quantity_entry_mode?: "pack" | "units" | "";
  medication_pack_size?: number | null;
  batch_number?: string;
  patient_name?: string;
  patient_mrn?: string;
  reason?: string;
  notes?: string;
  issued_by?: number;
  issued_by_name?: string;
  issued_at: string;
}

export interface StockIssueLine {
  id: number;
  issue: number;
  medication: number;
  medication_name?: string;
  medication_pack_size?: number | null;
  source_inventory_item: number;
  destination_inventory_item: number;
  source_batch?: string;
  source_expiry?: string;
  quantity: number;
  unit?: string;
}

export interface StockIssue {
  id: number;
  issue_id: string;
  request?: number;
  request_id?: string | null;
  issued_by?: number;
  issued_by_name?: string;
  issued_at: string;
  notes?: string;
  lines: StockIssueLine[];
}

class PharmacyService {
  /**
   * Get all prescriptions
   */
  async getPrescriptions(params?: {
    patient?: string;
    doctor?: string;
    status?: string;
    search?: string;
    page?: number;
    page_size?: number;
    consultation_session?: number;
    gender?: string;
    date_preset?: 'all' | 'today' | 'week' | 'month' | string;
  }): Promise<{ results: Prescription[]; count: number }> {
    const query = buildQueryString(params || {});
    return apiFetch<{ results: Prescription[]; count: number }>(`/pharmacy/prescriptions/${query}`);
  }

  /** Full-queue counts (same filters as the list; not limited to one page). */
  async getPrescriptionQueueStats(params?: {
    search?: string;
    status?: string;
    gender?: string;
    date_preset?: string;
  }): Promise<{
    pending: number;
    processing: number;
    partially_dispensed: number;
    dispensed: number;
    total: number;
  }> {
    const query = buildQueryString(params || {});
    const url = query ? `/pharmacy/prescriptions/queue-stats/${query}` : '/pharmacy/prescriptions/queue-stats/';
    return apiFetch(url);
  }

  /**
   * Get a single prescription
   */
  async getPrescription(prescriptionId: number): Promise<Prescription> {
    return apiFetch<Prescription>(`/pharmacy/prescriptions/${prescriptionId}/`);
  }

  async getPrescriptionDispenseContext(prescriptionId: number): Promise<{
    prescription_id: number;
    line_context: Array<{
      item_id: number;
      medication_id: number | null;
      stock: number;
      default_batch_id: string | null;
      remaining_quantity: number;
      batches: Array<{
        id: string;
        batchNumber: string;
        quantity: number;
        expiryDate: string;
        receivedDate: string;
      }>;
    }>;
  }> {
    return apiFetch(`/pharmacy/prescriptions/${prescriptionId}/dispense-context/`);
  }

  /**
   * Create a prescription
   */
  async createPrescription(data: Partial<Prescription>): Promise<Prescription> {
    return apiFetch<Prescription>('/pharmacy/prescriptions/', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updatePrescription(prescriptionId: number, data: Partial<Prescription>): Promise<Prescription> {
    return apiFetch<Prescription>(`/pharmacy/prescriptions/${prescriptionId}/`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  }

  async updatePrescriptionStatus(prescriptionId: number, status: Prescription['status'], notes?: string): Promise<Prescription> {
    return this.updatePrescription(prescriptionId, { status, notes });
  }

  async claimDispense(prescriptionId: number): Promise<Prescription> {
    return apiFetch<Prescription>(`/pharmacy/prescriptions/${prescriptionId}/claim-dispense/`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  async heartbeatDispense(prescriptionId: number): Promise<Prescription> {
    return apiFetch<Prescription>(`/pharmacy/prescriptions/${prescriptionId}/heartbeat-dispense/`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  async releaseDispense(prescriptionId: number): Promise<Prescription> {
    return apiFetch<Prescription>(`/pharmacy/prescriptions/${prescriptionId}/release-dispense/`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  async cancelPrescription(prescriptionId: number | string, reason?: string): Promise<Prescription> {
    return apiFetch<Prescription>(`/pharmacy/prescriptions/${prescriptionId}/cancel/`, {
      method: 'POST',
      body: JSON.stringify({ reason: reason || '' }),
    });
  }

  /**
   * Dispense medication from a prescription
   */
  async dispense(
    prescriptionId: number,
    itemId: number,
    quantity: number,
    batchOrInventoryId?: number,
    notes?: string,
    coverageQuantity?: number,
    options?: { useReceiptLine?: boolean; quantityEntryMode?: "pack" | "units" }
  ): Promise<Dispense> {
    const body: Record<string, unknown> = {
      item_id: itemId,
      quantity,
      coverage_quantity: coverageQuantity,
      notes: notes || '',
    };
    if (options?.quantityEntryMode) {
      body.quantity_entry_mode = options.quantityEntryMode;
    }
    // Prescription dispensing uses Dispensary batches (DispensaryReceiptLine); send as receipt_line_id
    if (batchOrInventoryId != null) {
      if (options?.useReceiptLine !== false) {
        body.receipt_line_id = batchOrInventoryId;
      } else {
        body.inventory_id = batchOrInventoryId;
      }
    }
    return apiFetch<Dispense>(`/pharmacy/prescriptions/${prescriptionId}/dispense/`, {
      method: 'POST',
      // The API client reuses this header when it retries a failed request, so
      // a timeout after a committed dispense cannot create a second row.
      headers: { 'Idempotency-Key': createIdempotencyKey() },
      body: JSON.stringify(body),
    });
  }

  async substitutePrescriptionItem(
    prescriptionId: string | number,
    itemId: string | number,
    newMedicationId: string | number,
    reason: string,
    notes: string
  ): Promise<Prescription> {
    return apiFetch<Prescription>(`/pharmacy/prescriptions/${prescriptionId}/substitute-item/`, {
      method: 'POST',
      body: JSON.stringify({
        item_id: itemId,
        new_medication_id: newMedicationId,
        reason: reason,
        notes: notes
      })
    });
  }

  async splitComboPrescriptionItem(
    prescriptionId: string | number,
    itemId: string | number,
  ): Promise<Prescription> {
    return apiFetch<Prescription>(`/pharmacy/prescriptions/${prescriptionId}/split-combo-item/`, {
      method: 'POST',
      body: JSON.stringify({
        item_id: itemId,
      }),
    });
  }

  async markPrescriptionAsCompleted(prescriptionId: string | number): Promise<Prescription> {
    return apiFetch<Prescription>(`/pharmacy/prescriptions/${prescriptionId}/complete_dispensing/`, {
      method: 'POST'
    });
  }

  async recalculatePrescriptionStatus(prescriptionId: string | number): Promise<Prescription> {
    return apiFetch<Prescription>(`/pharmacy/prescriptions/${prescriptionId}/recalculate_status/`, {
      method: 'POST'
    });
  }

  /**
   * Get medications
   */
  async getMedications(params?: {
    form?: string;
    category?: string;
    search?: string;
    page?: number;
    page_size?: number;
    generic?: number;
  }): Promise<{ results: Medication[]; count: number }> {
    const query = buildQueryString({ ...(params || {}), __ts: Date.now() } as any);
    const res = await apiFetch<{ results: Medication[]; count: number }>(`/pharmacy/medications/${query}`);
    return {
      ...res,
      results: (res.results || []).map((m) => normalizeMedication(m)),
    };
  }

  /** Top medication match for a name search (interactions, substitutes). */
  async resolveMedication(search: string): Promise<Medication | null> {
    try {
      const query = buildQueryString({ search: search.trim() });
      const res = await apiFetch<Medication>(`/pharmacy/medications/resolve/${query}`);
      return normalizeMedication(res);
    } catch {
      return null;
    }
  }

  async getMedication(id: number): Promise<Medication> {
    const res = await apiFetch<Medication>(`/pharmacy/medications/${id}/?__ts=${Date.now()}`);
    return normalizeMedication(res);
  }

  /**
   * Central store medications with aggregated stock (paginated).
   */
  async getStoreStockSummary(params: {
    location?: string;
    page?: number;
    page_size?: number;
    search?: string;
    category?: string;
    stock_status?: string;
  }): Promise<{
    results: Array<
      Medication & {
        store_quantity?: string | number;
        nearest_expiry?: string | null;
        batch_count?: number;
      }
    >;
    count: number;
  }> {
    const query = buildQueryString({ ...(params || {}), __ts: Date.now() } as any);
    const res = await apiFetch<{
      results: Array<
        Medication & {
          store_quantity?: string | number;
          nearest_expiry?: string | null;
          batch_count?: number;
        }
      >;
      count: number;
    }>(`/pharmacy/medications/store-stock-summary/${query}`);
    return {
      ...res,
      results: (res.results || []).map((m) => normalizeMedication(m as Medication)),
    };
  }

  async getStoreStockStats(params?: { location?: string }): Promise<{
    total_medications: number;
    out_of_stock: number;
    low_stock: number;
    near_expiry: number;
    expired: number;
    total_units: string | number;
  }> {
    const query = buildQueryString({ ...(params || {}), __ts: Date.now() } as any);
    return apiFetch(`/pharmacy/medications/store-stock-stats/${query}`);
  }

  /**
   * Nursing requisition catalog with server-side tab and generic-name
   * filtering, plus Central Store stock.
   */
  async getNursingRequisitionCatalog(params: {
    catalog?: "all" | "iv_fluids" | "injectables" | "wound" | "consumables";
    search?: string;
    page?: number;
    page_size?: number;
  }): Promise<{ results: Medication[]; count: number }> {
    const query = buildQueryString({
      catalog: params.catalog,
      search: params.search,
      page: params.page,
      page_size: params.page_size,
      __ts: Date.now(),
    } as any);
    const res = await apiFetch<{ results: Medication[]; count: number }>(
      `/pharmacy/medications/nursing-catalog/${query}`
    );
    return {
      ...res,
      results: (res.results || []).map((m) => normalizeMedication(m)),
    };
  }

  /**
   * Get generic medications
   */
  async getGenericMedications(params?: {
    search?: string;
    page?: number;
    page_size?: number;
    is_active?: boolean;
  }): Promise<{ results: GenericMedication[]; count: number }> {
    const query = buildQueryString(params || {});
    const res = await apiFetch<{ results: GenericMedication[]; count: number }>(`/pharmacy/generics/${query}`);
    return res;
  }

  /**
   * Get medications for prescription (from Store master list)
   * Doctor sees all available medications in the hospital
   */
  async getMedicationsForPrescription(params?: {
    search?: string;
    page?: number;
    page_size?: number;
  }): Promise<{ results: Medication[]; count: number }> {
    const query = buildQueryString(params || {});
    // Get inventory from Store location (the master list)
    const inventory = await this.getInventory({
      location: PHARMACY_LOCATIONS.STORE,
      page_size: params?.page_size || DEFAULT_CATALOG_PAGE_SIZE,
      ...params,
    });
    
    // Extract unique medications and return
    // Since each medication may have multiple batches, deduplicate
    const medicationMap = new Map<number, Medication>();
    
    inventory.results.forEach((item: MedicationInventory) => {
      const med = item as any;
      if (med.medication && typeof med.medication === 'object') {
        medicationMap.set(med.medication.id, normalizeMedication(med.medication));
      }
    });
    
    return {
      results: Array.from(medicationMap.values()),
      count: medicationMap.size,
    };
  }

  /**
   * Create a medication (master data)
   */
  async createMedication(data: {
    name: string;
    generic_id?: number;
    code: string;
    unit: string;
    strength?: string;
    form?: string;
    category?: string;
    manufacturer?: string;
    pack_size?: number;
    dispense_mode?: Medication["dispense_mode"];
    prescription_required?: boolean;
    min_stock_level?: number;
    is_active?: boolean;
  }): Promise<Medication> {
    const res = await apiFetch<Medication>('/pharmacy/medications/', {
      method: 'POST',
      body: JSON.stringify({
        name: data.name,
        generic_id: data.generic_id ?? undefined,
        code: data.code,
        unit: data.unit,
        strength: data.strength || '',
        form: data.form || '',
        category: data.category || '',
        manufacturer: data.manufacturer || '',
        pack_size: data.pack_size ?? null,
        dispense_mode: data.dispense_mode || 'pack_or_units',
        prescription_required: !!data.prescription_required,
        min_stock_level: data.min_stock_level ?? 0,
        is_active: data.is_active ?? true,
      }),
    });
    return normalizeMedication(res);
  }

  /**
   * Update a medication
   */
  async updateMedication(id: number, data: Partial<Medication>): Promise<Medication> {
    const res = await apiFetch<Medication>(`/pharmacy/medications/${id}/`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
    return normalizeMedication(res);
  }

  /**
   * Ward stock summary grouped by medication (one row per drug, all batches summed).
   */
  async getWardStockSummary(params: {
    location?: string;
    page?: number;
    page_size?: number;
    search?: string;
    medication__category?: string;
    stock_status?: string;
  }): Promise<{
    results: Array<
      Medication & {
        store_quantity?: string | number;
        nearest_expiry?: string | null;
        batch_count?: number;
        location_min_stock?: string | number;
      }
    >;
    count: number;
  }> {
    const query = buildQueryString({ ...(params || {}), __ts: Date.now() } as any);
    const res = await apiFetch<{
      results: Array<
        Medication & {
          store_quantity?: string | number;
          nearest_expiry?: string | null;
          batch_count?: number;
          location_min_stock?: string | number;
        }
      >;
      count: number;
    }>(`/pharmacy/inventory/ward-stock/${query}`);
    return {
      ...res,
      results: (res.results || []).map(
        (m) => normalizeMedication(m as Medication) as typeof m,
      ),
    };
  }

  /**
   * Ward stock stats for the current filter set (grouped by medication).
   */
  async getWardStockStats(params: {
    location?: string;
    expiring_within_days?: number;
    search?: string;
    medication__category?: string;
    stock_status?: string;
  }): Promise<{
    total: number;
    out_of_stock: number;
    low_stock: number;
    expiring_soon: number;
    expired: number;
    total_units: string | number;
  }> {
    const query = buildQueryString({
      location: params.location,
      expiring_within_days: params.expiring_within_days || undefined,
      search: params.search || undefined,
      medication__category: params.medication__category || undefined,
      stock_status: params.stock_status || undefined,
    });
    const path = query
      ? `/pharmacy/inventory/ward-stock-stats/${query}`
      : '/pharmacy/inventory/ward-stock-stats/';
    return apiFetch(path);
  }

  /**
   * Saved Ward Care stock usage records (filter by patient, drug and date).
   */
  async getWardStockUsages(params?: {
    page?: number;
    page_size?: number;
    patient_search?: string;
    drug_search?: string;
    date_from?: string;
    date_to?: string;
    patient?: number | string;
    medication?: number | string;
  }): Promise<{
    results: Array<{
      id: number;
      usage_id: string;
      medication: number;
      medication_name: string;
      inventory_item: number;
      batch_number: string;
      patient: number;
      patient_name: string;
      patient_patient_id: string;
      procedure: number | null;
      procedure_code: string | null;
      nursing_order_code: string | null;
      location: string;
      quantity: string | number;
      wasted_quantity: string | number;
      wastage_reason: string;
      unit: string;
      administered_by_name: string | null;
      administered_at: string;
      notes: string;
      reversed_at: string | null;
      reversed_by_name: string | null;
      is_reversed: boolean;
    }>;
    count: number;
  }> {
    const query = buildQueryString(params || {});
    return apiFetch(`/pharmacy/ward-stock-usages/${query}`);
  }

  /**
   * Summary cards for the current ward stock usage filters.
   */
  async getWardStockUsageStats(params?: {
    patient_search?: string;
    drug_search?: string;
    date_from?: string;
    date_to?: string;
    patient?: number | string;
    medication?: number | string;
  }): Promise<{
    total_records: number;
    total_used: string | number;
    total_wasted: string | number;
    total_patients: number;
  }> {
    const query = buildQueryString(params || {});
    return apiFetch(`/pharmacy/ward-stock-usages/stats/${query}`);
  }

  /** Edit used/wasted quantity and wastage reason on a saved usage record. */
  async updateWardStockUsage(
    id: number,
    data: {
      quantity?: number;
      wasted_quantity?: number;
      wastage_reason?: string;
      notes?: string;
    },
  ): Promise<any> {
    return apiFetch(`/pharmacy/ward-stock-usages/${id}/`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  }

  /** Undo a saved usage record and return its stock to the batch. */
  async reverseWardStockUsage(id: number): Promise<any> {
    return apiFetch(`/pharmacy/ward-stock-usages/${id}/reverse/`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  /**
   * Get medication inventory
   */
  async getInventory(params?: {
    medication?: string;
    location?: string;
    search?: string;
    page?: number;
    page_size?: number;
    medication__category?: string;
    medication__generic?: number;
    stock_status?: string;
  }): Promise<{ results: MedicationInventory[]; count: number }> {
    const query = buildQueryString(params || {});
    // Use the correct inventory endpoint
    const res = await apiFetch<{ results: MedicationInventory[]; count: number } | MedicationInventory[]>(
      `/pharmacy/inventory/${query}`
    );
    const rawList = Array.isArray(res) ? res : res?.results || [];
    const normalized = {
      ...(Array.isArray(res) ? { count: res.length } : res),
      results: rawList,
    };
    return {
      ...normalized,
      results: (normalized.results || []).map((item) => {
        const medItem = item as MedicationInventory;
        if (medItem?.medication && typeof medItem.medication === 'object') {
          return { ...medItem, medication: normalizeMedication(medItem.medication as Record<string, unknown>) } as any;
        }
        return medItem;
      }),
    } as typeof normalized;
  }

  /**
   * Inventory tab counts + total units via a single aggregate endpoint.
   */
  async getInventoryStats(params: {
    location: string;
    expiring_within_days?: number;
    medication__category?: string;
    stock_status?: string;
    search?: string;
  }): Promise<{
    total: number;
    out_of_stock: number;
    low_stock: number;
    expiring_soon: number;
    expired: number;
    total_units: string | number;
  }> {
    const query = buildQueryString({
      location: params.location,
      search: params.search || undefined,
      medication__category: params.medication__category || undefined,
      stock_status: params.stock_status || undefined,
    });
    const path = query
      ? `/pharmacy/inventory/list-stats/${query}`
      : '/pharmacy/inventory/list-stats/';
    return apiFetch(path);
  }

  /**
   * Create/add inventory item
   */
  async createInventoryItem(data: {
    medication: number;
    batch_number: string;
    expiry_date: string;
    quantity: number;
    unit: string;
    min_stock_level?: number;
    location?: string;
    supplier?: string;
    purchase_price?: number;
  }): Promise<MedicationInventory> {
    // Backend expects `medication_id` for writes (serializer keeps `medication` read-only).
    const payload = { ...data, medication_id: data.medication } as any;
    delete (payload as any).medication;
    return apiFetch<MedicationInventory>('/pharmacy/inventory/', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  /**
   * Update inventory item
   */
  async updateInventoryItem(id: number, data: Partial<MedicationInventory>): Promise<MedicationInventory> {
    return apiFetch<MedicationInventory>(`/pharmacy/inventory/${id}/`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  }

  /**
   * Get adjustment history for a batch
   */
  async getBatchAdjustmentHistory(inventoryId: number): Promise<BatchAdjustmentHistory[]> {
    return apiFetch<BatchAdjustmentHistory[]>(
      `/pharmacy/inventory/${inventoryId}/adjustment_history/`
    );
  }

  /**
   * Record a quantity adjustment for a batch
   */
  async recordBatchAdjustment(
    inventoryId: number,
    data: {
      quantity_after: number;
      adjustment_reason: string;
      adjustment_notes?: string;
    }
  ): Promise<BatchAdjustmentHistory> {
    return apiFetch<BatchAdjustmentHistory>(
      `/pharmacy/inventory/${inventoryId}/record_adjustment/`,
      {
        method: 'POST',
        body: JSON.stringify(data),
      }
    );
  }

  /**
   * Get medication field choices (dropdowns)
   */
  async getMedicationChoices(): Promise<{
    strength: Record<string, string>;
    form: Record<string, string>;
    category: Record<string, string>;
  }> {
    return apiFetch<any>('/pharmacy/medications/choices/');
  }

  /**
   * Get inventory alerts
   */
  async getInventoryAlerts(params?: {
    type?: 'low_stock' | 'expiring' | 'expired' | 'all';
    page?: number;
    page_size?: number;
  }): Promise<{ results: MedicationInventory[]; count: number }> {
    const query = buildQueryString(params || {});
    return apiFetch<{ results: MedicationInventory[]; count: number }>(
      `/pharmacy/inventory-alerts/${query}`
    );
  }

  /**
   * Get inventory alert summary
   */
  async getInventoryAlertSummary(): Promise<{
    low_stock_count: number;
    expiring_count: number;
    expired_count: number;
    total_alerts: number;
  }> {
    return apiFetch<any>('/pharmacy/inventory-alerts/summary/');
  }

  /**
   * Get dispense history
   */
  async getDispenseHistory(params?: {
    prescription?: string;
    medication?: string;
    page?: number;
    page_size?: number;
    search?: string;
    gender?: string;
    date_preset?: string;
    group_by?: 'prescription';
  }): Promise<{ results: DispenseHistoryGroupPayload[]; count: number }> {
    const query = buildQueryString(params || {});
    const url = query ? `/pharmacy/history/${query}` : '/pharmacy/history/';
    return await apiFetch<{ results: DispenseHistoryGroupPayload[]; count: number }>(url);
  }

  /** Dispense KPIs for the same filter set as the history list. */
  async getDispenseHistorySummaryStats(params?: {
    search?: string;
    gender?: string;
    date_preset?: string;
  }): Promise<{
    total: number;
    today: number;
    substitutions: number;
    avg_wait_minutes: number;
  }> {
    const query = buildQueryString(params || {});
    const url = query
      ? `/pharmacy/history/summary-stats/${query}`
      : '/pharmacy/history/summary-stats/';
    return apiFetch(url);
  }

  /**
   * Get pharmacy statistics
   */
  async getRecentActivities(limit: number = 10): Promise<Array<{
    id: string;
    type: 'prescription_created' | 'prescription_dispensed' | 'inventory_updated' | 'dispensing_event';
    title: string;
    description: string;
    timestamp: string;
    icon: string;
    color: string;
  }>> {
    try {
      // Get recent prescriptions (created and dispensed)
      const prescriptionsResponse = await this.getPrescriptions({ page: 1, page_size: limit });
      const prescriptions = prescriptionsResponse.results;

      const activities: Array<{
        id: string;
        type: 'prescription_created' | 'prescription_dispensed' | 'inventory_updated' | 'dispensing_event';
        title: string;
        description: string;
        timestamp: string;
        icon: string;
        color: string;
      }> = [];

      prescriptions.forEach((rx) => {
        // Prescription created activity
        const patientName = rx.patient_name || 'Unknown Patient';
        const statusText = (rx as any).status === 'pending' ? 'awaiting review' :
                          (rx as any).status === 'approved' ? 'ready for dispensing' :
                          (rx as any).status === 'dispensed' ? 'completed' : (rx as any).status;

        activities.push({
          id: `rx_created_${rx.id}`,
          type: 'prescription_created',
          title: 'New Prescription',
          description: `${patientName} - ${statusText}`,
          timestamp: rx.prescribed_at || rx.created_at || new Date().toISOString(),
          icon: 'clipboard-list',
          color: 'blue'
        });

        // If dispensed, add dispensing activity
        if (rx.dispensed_at) {
          activities.push({
            id: `rx_dispensed_${rx.id}`,
            type: 'prescription_dispensed',
            title: 'Prescription Filled',
            description: `${rx.patient_name || 'Unknown Patient'} - medications dispensed`,
            timestamp: rx.dispensed_at,
            icon: 'check-circle',
            color: 'green'
          });
        }
      });

      // Sort by timestamp (most recent first) and limit
      return activities
        .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
        .slice(0, limit);

    } catch (error) {
      logError('Error fetching recent pharmacy activities:', error);
      return [];
    }
  }

  async getStats(): Promise<{
    pendingRx: number;
    dispensedToday: number;
    lowStock: number;
    totalInventory: number;
  }> {
    return apiFetch('/pharmacy/prescriptions/home-stats/');
  }

  /**
   * Stock requests (Inventory -> Store)
   */
  async getStockRequests(params?: {
    status?: string;
    search?: string;
    page?: number;
    page_size?: number;
    to_location?: string;
    from_location?: string;
    date_after?: string;
    date_before?: string;
    [key: string]: string | number | undefined;
  }): Promise<{ results: StockRequest[]; count: number }> {
    const query = buildQueryString(params || {});
    return apiFetch<{ results: StockRequest[]; count: number }>(`/pharmacy/stock-requests/${query}`);
  }

  async getStockRequestListStats(params?: {
    search?: string;
    to_location?: string;
    from_location?: string;
    date_after?: string;
    date_before?: string;
    show_all?: string;
    [key: string]: string | undefined;
  }): Promise<{
    total: number;
    pending: number;
    approved: number;
    confirmed: number;
    awaitingConfirmation: number;
  }> {
    const query = buildQueryString(params || {});
    const path = query
      ? `/pharmacy/stock-requests/list-stats/?${query.slice(1)}`
      : '/pharmacy/stock-requests/list-stats/';
    return apiFetch(path);
  }

  async createStockRequest(data: {
    notes?: string;
    items: Array<{
      medication: number;
      quantity: number;
      notes?: string;
    }>;
  }): Promise<StockRequest> {
    return apiFetch<StockRequest>('/pharmacy/stock-requests/', {
      method: 'POST',
      body: JSON.stringify({
        from_location: PHARMACY_LOCATIONS.STORE,
        to_location: PHARMACY_LOCATIONS.DISPENSARY,
        notes: data.notes || '',
        items: data.items.map((i) => ({
          medication: i.medication,
          quantity: i.quantity,
          notes: i.notes || '',
        })),
      }),
    });
  }

  async createNursingStockRequest(data: {
    notes?: string;
    items: Array<{
      generic: number;
      quantity: number;
      notes?: string;
    }>;
  }): Promise<StockRequest> {
    return apiFetch<StockRequest>('/pharmacy/stock-requests/', {
      method: 'POST',
      body: JSON.stringify({
        from_location: PHARMACY_LOCATIONS.STORE,
        to_location: PHARMACY_LOCATIONS.WARD_CARE,
        notes: data.notes || '',
        items: data.items.map((i) => ({
          generic: i.generic,
          quantity: i.quantity,
          notes: i.notes || '',
        })),
      }),
    });
  }

  /** Active generic medications for ward requests (search by generic name). */
  async getNursingGenerics(params: {
    search?: string;
    page?: number;
    page_size?: number;
  }): Promise<{ results: GenericMedication[]; count: number }> {
    const query = buildQueryString({
      search: params.search,
      page: params.page,
      page_size: params.page_size,
    });
    return apiFetch<{ results: GenericMedication[]; count: number }>(
      `/pharmacy/medications/nursing-generics/${query}`
    );
  }

  async approveStockRequest(id: number): Promise<StockRequest> {
    return apiFetch<StockRequest>(`/pharmacy/stock-requests/${id}/approve/`, {
      method: 'POST',
    });
  }

  async rejectStockRequest(id: number): Promise<StockRequest> {
    // Fallback to PATCH if custom action is not found
    return apiFetch<StockRequest>(`/pharmacy/stock-requests/${id}/`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'rejected' })
    });
  }

  async cancelStockRequest(id: number): Promise<StockRequest> {
    // Fallback to PATCH if custom action is not found
    return apiFetch<StockRequest>(`/pharmacy/stock-requests/${id}/`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'cancelled' })
    });
  }

  async updateStockRequestItems(id: number, items: Array<{ id: number; quantity: number }>): Promise<{ message: string; request: StockRequest }> {
    const res = await apiFetch<{ message?: string; request?: StockRequest }>(
      `/pharmacy/stock-requests/${id}/update_items/`,
      { method: 'POST', body: JSON.stringify({ items }) }
    );
    return {
      message: (res as any)?.message ?? 'Quantities updated',
      request: (res as any)?.request ?? res as StockRequest
    };
  }

  async fulfillStockRequest(
    id: number,
    issuances?: Array<{ item: number; inventory_item: number; quantity: number }>,
  ): Promise<{ request: StockRequest; issue: StockIssue }> {
    return apiFetch<{ request: StockRequest; issue: StockIssue }>(`/pharmacy/stock-requests/${id}/fulfill/`, {
      method: 'POST',
      body: JSON.stringify(issuances && issuances.length > 0 ? { issuances } : {}),
    });
  }

  async confirmStockRequest(id: number, confirmedNotes?: string): Promise<{ message: string; request: StockRequest }> {
    return apiFetch<{ message: string; request: StockRequest }>(`/pharmacy/stock-requests/${id}/confirm_receipt/`, {
      method: 'POST',
      body: JSON.stringify({ confirmed_notes: confirmedNotes || '' }),
    });
  }

  async createHodFromStoreStockRequest(data: {
    notes?: string;
    items: Array<{ medication: number; quantity: number; notes?: string }>;
  }): Promise<StockRequest> {
    return apiFetch<StockRequest>('/pharmacy/stock-requests/', {
      method: 'POST',
      body: JSON.stringify({
        from_location: PHARMACY_LOCATIONS.STORE,
        to_location: PHARMACY_LOCATIONS.HOD_STORE,
        notes: data.notes || '',
        items: data.items.map((i) => ({
          medication: i.medication,
          quantity: i.quantity,
          notes: i.notes || '',
        })),
      }),
    });
  }

  async createHodToStoreStockRequest(data: {
    notes?: string;
    items: Array<{ medication: number; quantity: number; notes?: string }>;
  }): Promise<StockRequest> {
    return apiFetch<StockRequest>('/pharmacy/stock-requests/', {
      method: 'POST',
      body: JSON.stringify({
        from_location: PHARMACY_LOCATIONS.HOD_STORE,
        to_location: PHARMACY_LOCATIONS.STORE,
        notes: data.notes || '',
        items: data.items.map((i) => ({
          medication: i.medication,
          quantity: i.quantity,
          notes: i.notes || '',
        })),
      }),
    });
  }

  async getHodStockIssues(params?: {
    search?: string;
    date_preset?: string;
    page?: number;
    page_size?: number;
  }): Promise<{ results: HodStockIssue[]; count: number }> {
    const query = buildQueryString(params || {});
    return apiFetch<{ results: HodStockIssue[]; count: number }>(
      `/pharmacy/hod-stock-issues/${query}`
    );
  }

  async getHodStockIssueSummaryStats(params?: {
    search?: string;
    date_preset?: string;
  }): Promise<{ total: number; today: number; total_quantity: string }> {
    const query = buildQueryString(params || {});
    const path = query
      ? `/pharmacy/hod-stock-issues/summary-stats/?${query.slice(1)}`
      : '/pharmacy/hod-stock-issues/summary-stats/';
    return apiFetch(path);
  }

  async createHodStockIssue(data: {
    medication: number;
    quantity: number;
    quantity_entry_mode?: "pack" | "units";
    inventory_item_id?: number;
    patient_name?: string;
    patient_mrn?: string;
    reason?: string;
    notes?: string;
  }): Promise<HodStockIssue> {
    return apiFetch<HodStockIssue>('/pharmacy/hod-stock-issues/', {
      method: 'POST',
      body: JSON.stringify({
        medication: data.medication,
        quantity: data.quantity,
        quantity_entry_mode: data.quantity_entry_mode || 'units',
        inventory_item_id: data.inventory_item_id,
        patient_name: data.patient_name || '',
        patient_mrn: data.patient_mrn || '',
        reason: data.reason || '',
        notes: data.notes || '',
      }),
    });
  }

  /**
   * Stock issues (receipt history from Central Store to Dispensary)
   */
  async getStockIssues(params?: {
    to_location?: string;
    page?: number;
    page_size?: number;
  }): Promise<{ results: StockIssue[]; count: number }> {
    const query = buildQueryString(params || {});
    return apiFetch<{ results: StockIssue[]; count: number }>(`/pharmacy/stock-issues/${query}`);
  }

  /**
   * Generics (parent medications)
   */
  async getGenerics(params?: {
    search?: string;
    route?: string;
    dosage_form?: string;
    /** Rank and restrict to generics related to this one (substitute picker). */
    related_to_generic?: number | string;
    page?: number;
    page_size?: number;
  }): Promise<{ results: GenericMedication[]; count: number }> {
    const query = buildQueryString({
      ...params,
      // Add a timestamp to bust cache if needed
      __ts: Date.now()
    });
    return apiFetch<{ results: GenericMedication[]; count: number }>(`/pharmacy/generics/${query}`);
  }

  /**
   * Get generics specifically for prescription creation
   * This endpoint includes available brands for each generic
   */
  async getGenericsForPrescription(params?: {
    search?: string;
    page?: number;
    page_size?: number;
  }): Promise<{ results: GenericMedication[]; count: number }> {
    const query = buildQueryString({
      ...params,
      __ts: Date.now()
    });
    return apiFetch<{ results: GenericMedication[]; count: number }>(`/pharmacy/generics/for_prescription/${query}`);
  }

  async createGeneric(data: {
    name: string;
    active_ingredient?: string;
    category?: string;
    strength?: string;
    dosage_form?: string;
    unit?: string;
    route?: string;
    atc_code?: string;
  }): Promise<GenericMedication> {
    return apiFetch<GenericMedication>('/pharmacy/generics/', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateGeneric(id: number, data: Partial<GenericMedication>): Promise<GenericMedication> {
    return apiFetch<GenericMedication>(`/pharmacy/generics/${id}/`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  }

  async deleteGeneric(id: number): Promise<void> {
    await apiFetch<void>(`/pharmacy/generics/${id}/`, {
      method: 'DELETE',
    });
  }

  /**
   * Get medication batches for a medication
   */
  async getMedicationBatches(medicationId: number): Promise<MedicationBatch[]> {
    if (!medicationId) {
      logWarn('getMedicationBatches called with invalid ID:', medicationId);
      return [];
    }
    
    try {
      const inventory = await this.getInventory({
        medication: medicationId.toString(),
        location: PHARMACY_LOCATIONS.DISPENSARY,
      });
      
      return inventory.results
        .map((item: MedicationInventory) => ({
          id: item.id.toString(),
          batchNumber: item.batch_number,
          quantity: Number(item.quantity),
          expiryDate: item.expiry_date,
          receivedDate: toApiDateFromInstant((item as any).created_at),
          supplier: item.supplier || '',
          unitCost: Number((item as any).purchase_price) || 0,
        }))
        // Sort by expiry date ascending (FEFO - First Expired First Out)
        .sort((a, b) => {
          if (!a.expiryDate) return 1;
          if (!b.expiryDate) return -1;
          return new Date(a.expiryDate).getTime() - new Date(b.expiryDate).getTime();
        });
    } catch (error) {
      logError('Error fetching medication batches:', error);
      return [];
    }
  }

  /**
   * Get substitute medications for a medication
   */
  async getSubstitutes(medicationId: number): Promise<SubstituteOption[]> {
    // Get the medication first
    const medication = await apiFetch<Medication>(`/pharmacy/medications/${medicationId}/`);
    
    // Search for medications with same generic name or similar
    const substitutes = await this.getMedications({ 
      search: medication.generic_name || medication.name,
      page: 1 
    });
    
    // Filter out the same medication and transform
    return substitutes.results
      .filter(m => m.id !== medicationId)
      .map(m => ({
        id: m.id.toString(),
        name: m.name,
        type: m.generic_name ? 'generic' : 'brand',
        stock: 0, // Would need to get from inventory
        expiryDate: '',
        unitPrice: 0,
        isNearExpiry: false,
        daysToExpiry: 0,
      }));
  }

  /**
   * Get available brands for a generic medication that are in stock.
   *
   * The API aggregates non-expired dispensary stock in a single query; the old
   * implementation issued one inventory request per brand.
   */
  async getAvailableBrands(genericId: number): Promise<Medication[]> {
    try {
      const response = await apiFetch<Medication[] | { results: Medication[] }>(
        `/pharmacy/generics/${genericId}/available-brands/`
      );
      return Array.isArray(response) ? response : response.results || [];
    } catch (error) {
      logError('Error fetching available brands:', error);
      return [];
    }
  }

  // Get prescription details with generic information
  async getPrescriptionWithGenerics(prescriptionId: number): Promise<any> {
    try {
      return await apiFetch<any>(`/pharmacy/prescriptions/${prescriptionId}/`);
    } catch (error) {
      logError('Error fetching prescription with generics:', error);
      throw error;
    }
  }

  // Update prescription item to select specific brand
  async selectBrandForPrescriptionItem(prescriptionItemId: number, medicationId: number): Promise<any> {
    try {
      return await apiFetch<any>(`/pharmacy/prescription-items/${prescriptionItemId}/`, {
        method: 'PATCH',
        body: JSON.stringify({
          medication: medicationId
      }),
      });
    } catch (error) {
      logError('Error selecting brand for prescription item:', error);
      throw error;
    }
  }

  /**
   * Check drug interactions.
   *
   * Pass either `genericIds` (preferred — interactions are evaluated at the
   * active-ingredient level) or `medicationIds` (legacy brand-level PKs,
   * resolved server-side to their parent generic). At least one list with
   * two or more entries is required; anything smaller short-circuits to an
   * empty array.
   */
  async checkInteractions(
    input: number[] | { genericIds?: number[]; medicationIds?: number[] }
  ): Promise<DrugInteraction[]> {
    const genericIds = Array.isArray(input) ? [] : (input.genericIds ?? []);
    const medicationIds = Array.isArray(input) ? input : (input.medicationIds ?? []);

    if ((genericIds.length + medicationIds.length) < 2) {
      return [];
    }

    try {
      const body: { generic_ids?: number[]; medication_ids?: number[] } = {};
      if (genericIds.length) body.generic_ids = genericIds;
      if (medicationIds.length) body.medication_ids = medicationIds;

      const response = await apiFetch<{ interactions: DrugInteraction[] }>(
        '/pharmacy/prescriptions/check_interactions/',
        {
          method: 'POST',
          body: JSON.stringify(body),
        }
      );
      return response.interactions || [];
    } catch (error) {
      logError('Error checking drug interactions:', error);
      return [];
    }
  }

  async getAnalyticsSummary(period: URLSearchParams | { start: string; end: string }): Promise<PharmacyAnalyticsSummary> {
    const query =
      period instanceof URLSearchParams
        ? `?${period.toString()}`
        : buildQueryString({ start: period.start, end: period.end });
    return apiFetch<PharmacyAnalyticsSummary>(`/pharmacy/analytics/summary/${query}`);
  }
}

interface MedicationBatch {
  id: string;
  batchNumber: string;
  quantity: number;
  expiryDate: string;
  receivedDate: string;
  supplier: string;
  unitCost: number;
}

interface SubstituteOption {
  id: string;
  name: string;
  type: 'generic' | 'brand' | 'alternative';
  stock: number;
  expiryDate: string;
  unitPrice: number;
  isNearExpiry: boolean;
  daysToExpiry: number;
}

export interface DrugInteraction {
  drug1: string;
  drug2: string;
  severity: 'Major' | 'Moderate' | 'Minor';
  description: string;
  recommendation: string;
}

export interface PharmacyWaitingTimeMetrics {
  measured_total: number;
  average_total_minutes: number | null;
  median_total_minutes: number | null;
  p90_total_minutes: number | null;
  longest_total_minutes: number | null;
  measured_queue: number;
  average_queue_minutes: number | null;
  median_queue_minutes: number | null;
  p90_queue_minutes: number | null;
  measured_dispensing: number;
  average_dispensing_minutes: number | null;
  median_dispensing_minutes: number | null;
  p90_dispensing_minutes: number | null;
  within_target: number;
  within_target_percentage: number | null;
}

export interface PharmacyWaitingTimeSummary extends PharmacyWaitingTimeMetrics {
  completed_prescriptions: number;
}

export interface PharmacyWaitingTimePeriodRow extends PharmacyWaitingTimeMetrics {
  sn: number;
  period_label: string;
  completed: number;
}

export interface PharmacyWaitingTimePharmacistRow extends PharmacyWaitingTimeMetrics {
  pharmacist_id: number | null;
  pharmacist: string;
  completed: number;
}

export interface PharmacyWaitingTimeQueueStats {
  as_of: string;
  window_hours: number;
  active_prescriptions: number;
  average_wait_minutes: number | null;
  longest_wait_minutes: number | null;
  over_30_days: number;
  by_status: Partial<Record<'pending' | 'dispensing' | 'partially_dispensed', number>>;
}

export type PharmacyWaitingTimeCurrentQueue = PharmacyWaitingTimeQueueStats;
export type PharmacyWaitingTimeBacklog = PharmacyWaitingTimeQueueStats;

export interface PharmacyWaitingTime {
  target_minutes: number;
  summary: PharmacyWaitingTimeSummary;
  data: PharmacyWaitingTimePeriodRow[];
  by_pharmacist: PharmacyWaitingTimePharmacistRow[];
  current_queue: PharmacyWaitingTimeCurrentQueue;
  backlog: PharmacyWaitingTimeBacklog;
  methodology: Record<string, string>;
}

export interface PharmacyAnalyticsScope {
  kind: 'facility' | 'all_facilities' | 'unassigned';
  label: string;
  facility_id: number | null;
  facility_name: string | null;
}

export interface PharmacyWaitingTimeReport extends PharmacyWaitingTime {
  period_start: string;
  period_end: string;
  group_by: 'day' | 'week' | 'month';
  group_by_label: string;
}

export interface PharmacyAnalyticsSummary {
  scope?: PharmacyAnalyticsScope;
  period: { start: string; end: string };
  dispensing: {
    dispense_events: number;
    total_quantity_all_units: number;
    note: string;
    prescriptions_with_activity: number;
    unique_patients: number;
  };
  prescribing: {
    new_prescriptions: number;
    by_status: Record<string, number>;
  };
  waiting_time?: PharmacyWaitingTime;
  hod_store?: {
    issue_events: number;
    total_quantity_all_units: number;
    note: string;
    by_day: Array<{
      date: string | null;
      issue_events: number;
      total_quantity: number;
    }>;
    top_medications_by_quantity: Array<{
      medication_id: number;
      name: string;
      issue_events: number;
      total_quantity: number;
    }>;
  };
  patients_by_gender: Record<string, number>;
  patients_by_category: Record<string, number>;
  npa_staff_linked_vs_non_npa: { npa_staff_linked: number; non_npa: number };
  by_day: Array<{
    date: string;
    dispense_events: number;
    total_quantity: number;
    prescriptions: number;
  }>;
  by_month?: Array<{
    month: string;
    dispense_events: number;
    total_quantity: number;
    prescriptions: number;
  }>;
  by_week?: Array<{
    week: string;
    dispense_events: number;
    total_quantity: number;
    prescriptions: number;
  }>;
  by_bimonth?: Array<{
    bimonth: string;
    dispense_events: number;
    total_quantity: number;
    prescriptions: number;
  }>;
  by_quarter?: Array<{
    quarter: string;
    dispense_events: number;
    total_quantity: number;
    prescriptions: number;
  }>;
  by_halfyear?: Array<{
    halfyear: string;
    dispense_events: number;
    total_quantity: number;
    prescriptions: number;
  }>;
  top_medications_by_quantity: Array<{
    medication_id: number;
    name: string;
    dispense_events: number;
    total_quantity: number;
  }>;
  top_medications_by_events: Array<{
    medication_id: number;
    name: string;
    dispense_events: number;
  }>;
}

export const pharmacyService = new PharmacyService();
