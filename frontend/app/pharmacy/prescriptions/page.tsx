"use client";

import { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { usePharmacyPageAuth } from '@/hooks/use-pharmacy-page-auth';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { StandardPagination } from '@/components/shared/StandardPagination';
import { DashboardLayout } from '@/components/shared/DashboardLayout';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Separator } from "@/components/ui/separator";
import { toast } from "sonner";
import { formatDisplayDate, formatDisplayDateMedium, formatDisplayDateTime, formatDisplayTime, toApiDateFromInstant } from '@/lib/dates';
import { pharmacyService, type Prescription as ApiPrescription, type PrescriptionItem } from '@/lib/services';
import {
  getPrescriptionQueuePartialActionLabel,
  hasRemainingPrescriptionMedication,
} from '@/lib/pharmacy/prescription-queue-action';
import { PHARMACY_LOCATIONS } from '@/lib/constants/pharmacy-locations';
import {
  executeDispenseRequests,
  findCoveringBatch,
  resolveDispenseLines,
  toBatchCandidates,
  type DispenseLineRequest,
} from '@/lib/pharmacy/dispense-flow';
import { mergeBrandOptions } from '@/lib/pharmacy/brand-options';
import {
  dedupeGenerics,
  getSubstitutionFormConflict,
  hasDispensableStock,
  isSameTherapeuticClass,
  normalizeLabel,
} from '@/lib/pharmacy/substitute-options';
import { PatientAvatar } from "@/components/shared/PatientAvatar";
import { resolvePatientPhoto } from "@/lib/patient-photo";
import { DispenseMedicationLineCard, DispenseMedicationListHeader } from "@/components/pharmacy/DispenseMedicationLineCard";
import { PrescriptionPatientContext } from "@/components/pharmacy/PrescriptionPatientContext";
import { PharmacyPatientPrescriptionHistory } from "@/components/pharmacy/PharmacyPatientPrescriptionHistory";
import {
  PrescriptionMedicationViewLine,
  PrescriptionMedicationViewListHeader,
} from "@/components/pharmacy/PrescriptionMedicationViewLine";
import { Icd10DiagnosesBlock } from '@/components/medical/Icd10DiagnosesBlock';
import { joinDisplayParts } from '@/lib/utils/clinic-utils';
import { MAX_LIST_PAGE_SIZE } from '@/lib/pagination-constants';
import {
  defaultEntryModeForPrescriptionDispense,
  PharmacyPackQuantityFields,
} from '@/components/pharmacy/PharmacyPackQuantityFields';
import {
  toInventoryUnits,
  usesPackQuantityEntry,
  formatInventoryStockDisplay,
  type QuantityEntryMode,
} from '@/lib/pharmacy/dispense-quantity';
import { 
  ClipboardList, Search, Eye, Clock, CheckCircle2, CheckCircle, Pill, Calendar,
  AlertTriangle, Package, Activity, Stethoscope,
  ArrowRight, XCircle, Printer, ShieldAlert, ArrowRightLeft, Info,
  Beaker, Loader2, Tag, GitBranch
} from 'lucide-react';
import type { Prescription, PrescriptionStatus, DrugInteraction, MedicationBatch, SubstituteOption, MedicationItem } from './TYPES';

// Substitution reasons
const substitutionReasons = [
  { value: 'brand_selection', label: 'Brand Selection', icon: '🏷️', description: 'Selecting specific brand for generic prescription' },
  { value: 'out_of_stock', label: 'Out of Stock', icon: '📦', description: 'Original medication not available' },
  { value: 'near_expiry', label: 'Near Expiry Stock', icon: '⏰', description: 'Pushing out stock close to expiration' },
  { value: 'patient_preference', label: 'Patient Preference', icon: '👤', description: 'Patient requested different brand/generic' },
  { value: 'clinical_decision', label: 'Clinical Decision', icon: '⚕️', description: 'Pharmacist/doctor clinical recommendation' },
  { value: 'formulary_change', label: 'Formulary Change', icon: '📋', description: 'Hospital formulary updated' },
  { value: 'allergy_concern', label: 'Allergy/Sensitivity', icon: '⚠️', description: 'Concern about patient reaction' },
  { value: 'other', label: 'Other', icon: '📝', description: 'Other reason - specify in notes' },
];

const debugPharmacy = (...args: any[]) => {
  if (typeof window === 'undefined') return;
  try {
    if (window.localStorage?.getItem('debug_pharmacy') === '1') {
      console.log(...args);
    }
  } catch {
  }
};

// Batch data caching to avoid repeated API calls
const batchCache = new Map<number, { data: any[], timestamp: number }>();
const CACHE_DURATION = 5 * 60 * 1000; // 5 minutes

const getCachedBatches = async (medicationId: number) => {
  const now = Date.now();
  const cached = batchCache.get(medicationId);

  if (cached && (now - cached.timestamp) < CACHE_DURATION) {
    debugPharmacy('Using cached batches for medication', medicationId);
    return cached.data;
  }

  debugPharmacy('Fetching fresh batches for medication', medicationId);
  try {
    const batches = await pharmacyService.getMedicationBatches(medicationId);
    batchCache.set(medicationId, { data: batches, timestamp: now });
    return batches;
  } catch (error) {
    console.error('Error fetching medication batches:', error);
    return [];
  }
};

// Medication details caching
const medicationCache = new Map<number, { data: any, timestamp: number }>();
const MED_CACHE_DURATION = 10 * 60 * 1000; // 10 minutes

const getCachedMedication = async (medicationId: number) => {
  const now = Date.now();
  const cached = medicationCache.get(medicationId);

  if (cached && (now - cached.timestamp) < MED_CACHE_DURATION) {
    debugPharmacy('Using cached medication details for', medicationId);
    return cached.data;
  }

  debugPharmacy('Fetching fresh medication details for', medicationId);
  try {
    const med = await pharmacyService.getMedication(medicationId);
    medicationCache.set(medicationId, { data: med, timestamp: now });
    return med;
  } catch (error) {
    console.error('Error fetching medication details:', error);
    return null;
  }
};

/** Parse prescription / line-item ids from UI state (string or number). */
const parseNumericId = (value: unknown): number | undefined => {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string') {
    const t = value.trim();
    if (!t) return undefined;
    const n = Number(t);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
};

const mapApiPrescriptionStatusToUi = (s: string | undefined, fallback: string): string => {
  if (!s) return fallback;
  if (s === 'pending') return 'Pending';
  if (s === 'dispensing') return 'Processing';
  if (s === 'dispensed') return 'Dispensed';
  if (s === 'partially_dispensed') return 'Partially Dispensed';
  if (s === 'cancelled') return 'Cancelled';
  return fallback;
};

const isActiveDispenseLine = (m: any) => !m?.prescribing_record_only;

const lineRemainingQty = (med: any) =>
  Math.max(0, Number(med.quantity || 0) - Number(med.dispensed_quantity || med.dispensed || 0));

const summarizeActiveMedications = (meds: any[]) => {
  const active = meds.filter(isActiveDispenseLine);
  const remainingCount = active.filter((m) => lineRemainingQty(m) > 0).length;
  return { activeCount: active.length, remainingCount };
};

const getMedicationStatusLabel = (status: string): string => {
  switch (status) {
    case 'Available':
      return 'Ready to dispense';
    case 'Low Stock':
      return 'Low stock';
    case 'Out of Stock':
      return 'Out of stock';
    case 'Pending':
      return 'Needs brand';
    case 'Partially Dispensed':
      return 'Partially dispensed';
    case 'Dispensed':
      return 'Dispensed';
    case 'Over-dispensed':
      return 'Over-dispensed';
    default:
      return status;
  }
};

/** Prescribed ingredient PK — API links dispensary rows (brand medications) to this generic. */
const resolveGenericIdForBrandSelect = (med: any): number | null => {
  const idFromUrlTail = (s: string): number | undefined => {
    const m = String(s).trim().match(/(\d+)\/?$/);
    if (!m) return undefined;
    const n = parseInt(m[1], 10);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };
  const candidates: unknown[] = [
    med?.generic,
    med?.generic_id,
    med?.medication_details?.generic_id,
    med?.medication_details?.generic,
    med?.medication_details?.type === 'generic' ? med?.medication_details?.id : undefined,
  ];
  for (const c of candidates) {
    if (c == null) continue;
    if (typeof c === 'string' && (c.includes('/') || c.includes('http'))) {
      const fromUrl = idFromUrlTail(c);
      if (fromUrl != null) return fromUrl;
    }
    const raw = typeof c === 'object' && c !== null && 'id' in c ? (c as { id: unknown }).id : c;
    const id = parseNumericId(raw);
    if (id != null && id > 0) return id;
  }
  return null;
};

/** e.g. Amoxicillin + 500mg → "Amoxicillin 500mg" (fixes jammed names like Amoxicillin500mg). */
const formatMedicationDisplayName = (med: {
  name?: string | null;
  strength?: string | null;
}): string => {
  const name = String(med.name || "").trim();
  const strength = String(med.strength || "").trim();
  if (!name) return strength;
  if (!strength) return name;
  const compactName = name.replace(/\s+/g, "").toLowerCase();
  const compactStrength = strength.replace(/\s+/g, "").toLowerCase();
  if (compactName.endsWith(compactStrength)) {
    const base = name.slice(0, name.length - strength.length).trim() || name.replace(new RegExp(`${strength}$`, "i"), "").trim();
    return base ? `${base} ${strength}` : name;
  }
  if (name.toLowerCase().includes(strength.toLowerCase())) return name;
  return `${name} ${strength}`;
};

const formatGenericPresentation = (option: {
  strength?: string;
  dosageForm?: string;
  route?: string;
}): string => {
  return [option.strength, option.dosageForm, option.route].filter(Boolean).join(" • ");
};

/** Batch is expired only if calendar expiry is strictly before today (local). */
const isBatchExpired = (exp: string | undefined): boolean => {
  if (!exp) return false;
  const day = toApiDateFromInstant(exp) || String(exp).slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return new Date(exp) < new Date(new Date().setHours(0, 0, 0, 0));
  const expUtc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const now = new Date();
  const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return expUtc < todayUtc;
};

/** DRF may return `{ results }` or a raw array for inventory list. */
const rowsFromInventoryPayload = (payload: unknown): any[] => {
  if (payload == null) return [];
  if (Array.isArray(payload)) return payload;
  const r = payload as { results?: unknown };
  return Array.isArray(r.results) ? r.results : [];
};

// Check for drug interactions using pharmacy service
const checkInteractions = async (medications: string[]): Promise<DrugInteraction[]> => {
  try {
    // Extract medication IDs from the prescription medications
    const medicationIds: number[] = [];

    // For each medication name, try to find its ID
    for (const medName of medications) {
      try {
        // Search for medication by name to get ID
        const searchResults = await pharmacyService.resolveMedication(medName);
        if (searchResults) {
          medicationIds.push(searchResults.id);
        }
      } catch (err) {
        console.warn(`Could not find medication ID for ${medName}:`, err);
      }
    }

    if (medicationIds.length >= 2) {
      return await pharmacyService.checkInteractions(medicationIds);
    }

    return [];
  } catch (err) {
    console.error('Error checking drug interactions:', err);
    toast.error('Failed to check drug interactions');
    return [];
  }
};

// Get medication batches - uses pharmacyService

// Get substitutes for medication using pharmacy service API
const getSubstitutesForMedication = async (medicationName: string): Promise<SubstituteOption[]> => {
  try {
    // First find the medication ID by name
    const match = await pharmacyService.resolveMedication(medicationName);
    if (!match) {
      console.warn(`No medication found for name: ${medicationName}`);
      return [];
    }

    const medicationId = match.id;

    // Get substitutes using the pharmacy service API
    const substitutes = await pharmacyService.getSubstitutes(medicationId);

    // Enhance substitutes with additional data from inventory
    const enhancedSubstitutes: SubstituteOption[] = await Promise.all(
      substitutes.map(async (substitute) => {
        try {
          const batches = await pharmacyService.getMedicationBatches(Number(substitute.id));
          const stock = batches.reduce((total, b) => total + Number(b.quantity || 0), 0);
          const firstExpiry = batches.find((b) => Boolean(b.expiryDate))?.expiryDate || '';
          const expiryDate = firstExpiry ? formatDisplayDate(firstExpiry) : '';
          const daysToExpiry = firstExpiry
            ? Math.ceil((new Date(firstExpiry).getTime() - Date.now()) / (1000 * 60 * 60 * 24))
            : 0;
          const isNearExpiry = firstExpiry ? daysToExpiry <= 90 : false;

          return {
            id: substitute.id,
            name: substitute.name,
            strength: '', // Not available from API, leave empty
            type: substitute.type === 'generic' ? 'generic' : substitute.type === 'brand' ? 'brand' : 'therapeutic',
            stock,
            expiryDate,
            daysToExpiry,
            unitPrice: substitute.unitPrice,
            isNearExpiry,
          };
        } catch (err) {
          console.warn(`Error enhancing substitute ${substitute.name}:`, err);
          return {
            id: substitute.id,
            name: substitute.name,
            strength: '',
            type: substitute.type === 'generic' ? 'generic' : substitute.type === 'brand' ? 'brand' : 'therapeutic',
            stock: substitute.stock,
            expiryDate: substitute.expiryDate,
            daysToExpiry: substitute.daysToExpiry,
            unitPrice: substitute.unitPrice,
            isNearExpiry: substitute.isNearExpiry,
          };
        }
      })
    );

    return enhancedSubstitutes;
  } catch (err) {
    console.error('Error loading substitutes:', err);
    toast.error('Failed to load medication substitutes');
    return [];
  }
};

export default function PrescriptionsPage() {
  const { ready, handleAuthError } = usePharmacyPageAuth();
  const [prescriptions, setPrescriptions] = useState<Prescription[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearchQuery = useDebouncedValue(searchQuery, 300);
  const [statusFilter, setStatusFilter] = useState('all');
  const [dateFilter, setDateFilter] = useState('today');
  const [genderFilter, setGenderFilter] = useState('all');
  
  // Pagination state
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(50);
  const [totalCount, setTotalCount] = useState(0);
  const [queueStats, setQueueStats] = useState<{
    pending: number;
    processing: number;
    partially_dispensed: number;
    dispensed: number;
    total: number;
  } | null>(null);
  const [queueStatsLoading, setQueueStatsLoading] = useState(true);
  const [isLoadingPrescriptions, setIsLoadingPrescriptions] = useState(false);
  const silentPollLockRef = useRef(false);
  const userLoadInFlightRef = useRef(false);

  const [showViewModal, setShowViewModal] = useState(false);
  const [showDispenseModal, setShowDispenseModal] = useState(false);
  const [showSubstitutionModal, setShowSubstitutionModal] = useState(false);

  // Modal states (declared before load effects — hooks order)
  const [selectedPrescription, setSelectedPrescription] = useState<Prescription | null>(null);
  const [selectedPrescriptionMedications, setSelectedPrescriptionMedications] = useState<any[]>([]);

  const [selectedMedications, setSelectedMedications] = useState<string[]>([]);
  const [dispenseQuantities, setDispenseQuantities] = useState<Record<string, number>>({});
  const [dispenseCoverageQuantities, setDispenseCoverageQuantities] = useState<Record<string, number>>({});
  const [dispenseEntryModes, setDispenseEntryModes] = useState<Record<string, QuantityEntryMode>>({});
  const [dispenseNotes, setDispenseNotes] = useState('');
  const [selectedBatches, setSelectedBatches] = useState<Record<string, string>>({});
  const [medicationBatches, setMedicationBatches] = useState<Record<string, MedicationBatch[]>>({});
  const [substitutionMed, setSubstitutionMed] = useState<MedicationItem | null>(null);
  const [detectedInteractions, setDetectedInteractions] = useState<DrugInteraction[]>([]);
  const [interactionAcknowledged, setInteractionAcknowledged] = useState(false);
  const [dispenseSubmitting, setDispenseSubmitting] = useState(false);

  // Substitution form state
  const [substitutionForm, setSubstitutionForm] = useState({
    reason: '',
    selectedSubstitute: '',
    selectedSubstituteBrand: '', // When substituting with generic, pharmacist picks brand
    notes: '',
  });
  const [availableSubstitutes, setAvailableSubstitutes] = useState<SubstituteOption[]>([]);
  const [allAvailableMedications, setAllAvailableMedications] = useState<SubstituteOption[]>([]);
  const [substituteSearchQuery, setSubstituteSearchQuery] = useState('');
  const [substituteSearchResults, setSubstituteSearchResults] = useState<SubstituteOption[]>([]);
  const [substituteBrandOptions, setSubstituteBrandOptions] = useState<SubstituteOption[]>([]);
  const [substituteSearchTotal, setSubstituteSearchTotal] = useState(0);
  const [substituteSearchPage, setSubstituteSearchPage] = useState(1);
  const [isLoadingMoreSubstitutes, setIsLoadingMoreSubstitutes] = useState(false);
  const [substituteOrigin, setSubstituteOrigin] = useState<{
    genericId: number | string | null;
    name: string;
    activeIngredient: string;
    category: string;
    unit: string;
    dosageForm: string;
    comboComponents: string[];
  } | null>(null);
  const substituteSearchSeqRef = useRef(0);
  const substituteSearchResultsRef = useRef<SubstituteOption[]>([]);
  substituteSearchResultsRef.current = substituteSearchResults;
  const [isSearchingSubstitutes, setIsSearchingSubstitutes] = useState(false);
  const [isLoadingSubstituteBrands, setIsLoadingSubstituteBrands] = useState(false);
  const [brandSelectionTargetName, setBrandSelectionTargetName] = useState('');
  const [brandSelectionMode, setBrandSelectionMode] = useState<'select' | 'switch'>('select');

  // Performance optimizations - Caching and loading states
  const [isLoadingBrands, setIsLoadingBrands] = useState(false);
  const [isLoadingSubstitutes, setIsLoadingSubstitutes] = useState(false);
  const medicationsCache = useRef<SubstituteOption[] | null>(null);
  const genericsCache = useRef<SubstituteOption[] | null>(null);
  const brandSelectionTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const substituteTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const brandSelectionGenericIdRef = useRef<number | null>(null);
  const substituteExcludeGenericIdRef = useRef<number | null>(null);
  const dispensaryBrandSearchSeqRef = useRef(0);

  // Print functionality
  const [printing, setPrinting] = useState(false);
  const [splittingComboItemId, setSplittingComboItemId] = useState<string | null>(null);
  const [splitComboAlertOpen, setSplitComboAlertOpen] = useState(false);
  const [medToSplit, setMedToSplit] = useState<any>(null);

  const formatSubstitutionReason = (value?: string | null) => {
    if (!value) return '';
    return substitutionReasons.find((reason) => reason.value === value)?.label || value;
  };

  // Transform medication data with status determination
  const transformMedications = (medications: any[], prescriptionStatus: string) => {
    debugPharmacy('Transforming medications:', medications);
    return medications.map((med: any) => {
      if ((med as any).prescribing_record_only || (med as any).superseded_at) {
        const record = {
          id: med.id.toString(),
          name: med.medication_name || med.medication_details?.name || '',
          dosage: med.dose || med.dosage || '',
          frequency: med.frequency || med.frequency_display || '',
          duration: med.duration || '',
          quantity: Number(med.quantity || 0),
          unit: med.unit || med.medication_details?.unit || '',
          dosage_form: med.dosage_form || med.medication_details?.form || '',
          strength: med.strength || med.medication_details?.strength || '',
          dispensed_quantity: Number(med.dispensed_quantity || 0),
          stock_dispensed_quantity: Number(med.stock_dispensed_quantity || 0),
          stock_dispensed_unit: med.stock_dispensed_unit || med.medication_details?.unit || '',
          remaining_quantity: Math.max(0, Number(med.quantity || 0) - Number(med.dispensed_quantity || 0)),
          route: med.route || med.route_display || 'Oral',
          instructions: med.instructions || '',
          status: 'Dispensed' as const,
          stockLevel: 0,
          medication_details: med.medication_details,
          type: med.medication_details?.type || 'generic',
          generic: med.generic || med.medication_details?.generic_id || null,
          medication: med.medication || med.medication_details?.medication_id || null,
          substitution: Boolean(med.substituted_from_name) || Boolean(med.substitution),
          originalMedication: med.substituted_from_name || med.originalMedication,
          substitution_reason: formatSubstitutionReason(med.substitution_reason),
          substitution_notes: med.substitution_notes || '',
          substituted_at: med.substituted_at || undefined,
          can_split_combo: false,
          combo_components: Array.isArray((med as any).combo_components) ? (med as any).combo_components : [],
          prescribing_record_only: true,
          superseded_at: (med as any).superseded_at,
          superseded_split_into_ids: Array.isArray((med as any).superseded_split_into_ids)
            ? (med as any).superseded_split_into_ids
            : [],
        };
        debugPharmacy(`Prescribing record (superseded) ${med.id}:`, record);
        return record;
      }

      // Determine medication status - prioritize dispense status over stock availability
      let status: 'Available' | 'Low Stock' | 'Out of Stock' | 'Pending' | 'Dispensed' | 'Partially Dispensed' | 'Over-dispensed' = 'Pending';

      // Convert to numbers for proper comparison
      const dispensedQty = Number(med.dispensed_quantity || 0);
      const prescribedQty = Number(med.quantity || 0);

      // Check if medication has been over-dispensed (dispensed > prescribed)
      if (dispensedQty > prescribedQty) {
        status = 'Over-dispensed';
      }
      // Check if medication is fully dispensed
      else if (med.is_dispensed || Math.max(0, prescribedQty - dispensedQty) <= 0) {
        status = 'Dispensed';
      }
      // Check if medication has been partially dispensed (dispensed > 0 but < prescribed)
      else if (dispensedQty > 0) {
        status = 'Partially Dispensed';
      }
      // For medications that haven't been dispensed, check stock availability
      else if (med.medication_details?.current_stock !== undefined) {
        const stock = med.medication_details.current_stock;
        if (stock === 0) status = 'Out of Stock';
        else if (stock < 50) status = 'Low Stock';
        else status = 'Available';
      }
      // Check if it's a Generic (no stock info directly)
      else if (med.medication_details?.type === 'generic') {
         status = 'Pending'; // Needs brand selection
      }
      // If no stock info available, check prescription status
      else if (prescriptionStatus === 'dispensed' || prescriptionStatus === 'Dispensed') {
        status = 'Dispensed';
      } else {
        status = 'Pending';
      }

      const transformedMed = {
        id: med.id.toString(),
        name: med.medication_name || med.medication_details?.name || '',
        dosage: med.dose || med.dosage || '',
        frequency: med.frequency || med.frequency_display || '',
        duration: med.duration || '',
        quantity: Number(med.quantity || 0),
        unit: med.unit || med.medication_details?.unit || '',
        dosage_form: med.dosage_form || med.medication_details?.form || '',
        strength: med.strength || med.medication_details?.strength || '',
        dispensed_quantity: Number(med.dispensed_quantity || 0),
        stock_dispensed_quantity: Number(med.stock_dispensed_quantity || 0),
        stock_dispensed_unit: med.stock_dispensed_unit || med.medication_details?.unit || '',
        remaining_quantity: Math.max(0, Number(med.quantity || 0) - Number(med.dispensed_quantity || 0)),
        route: med.route || med.route_display || 'Oral',
        instructions: med.instructions || '',
        status,
        stockLevel: med.medication_details?.current_stock || 0,
        medication_details: med.medication_details,
        type: med.medication_details?.type || 'brand',
        generic: med.generic || med.medication_details?.generic_id || null, // Add generic field for brand selection logic
        medication: med.medication || med.medication_details?.medication_id || null, // Add medication field
        substitution: Boolean(med.substituted_from_name) || Boolean(med.substitution),
        originalMedication: med.substituted_from_name || med.originalMedication,
        substitution_reason: formatSubstitutionReason(med.substitution_reason),
        substitution_notes: med.substitution_notes || '',
        substituted_at: med.substituted_at || undefined,
        can_split_combo: Boolean((med as any).can_split_combo),
        combo_components: Array.isArray((med as any).combo_components) ? (med as any).combo_components : [],
        prescribing_record_only: false,
      };
      
      // Debug: Log the transformed medication
      debugPharmacy(`Transformed medication ${med.id}:`, transformedMed);
      
      return transformedMed;
    });
  };

  const loadPrescriptions = async (opts?: { silent?: boolean }) => {
    const silent = opts?.silent;
    if (!silent) {
      if (userLoadInFlightRef.current) {
        return;
      }
      userLoadInFlightRef.current = true;
      setIsLoadingPrescriptions(true);
      setLoading(true);
      setError(null);
    } else {
      if (userLoadInFlightRef.current) {
        return;
      }
      if (silentPollLockRef.current) {
        return;
      }
      silentPollLockRef.current = true;
    }

    try {
      const response = await pharmacyService.getPrescriptions({
        status: statusFilter !== 'all' ? statusFilter : undefined,
        page: currentPage,
        page_size: itemsPerPage,
        search: debouncedSearchQuery.trim() || undefined,
        gender: genderFilter !== 'all' ? genderFilter : undefined,
        date_preset: dateFilter !== 'all' ? dateFilter : undefined,
      });
      setTotalCount(response.count || response.results.length);
      // Transform API data - extract patient and visit details
      const transformed = await Promise.all(response.results.map(async (rx: any) => {
        // Extract patient details from prescription or visit
        const patientDetails = rx.patient_details || {};
        const visitDetails = rx.visit_details || {};
        const patientId = rx.patient?.toString() || patientDetails.id || '';
        let patientName = rx.patient_name ?? patientDetails.name ?? '';
        const patientIdentifier = patientDetails.patient_id || '';


        // Handle patient age - use direct age field, or calculate from DOB if age is 0/null
        let patientAge = patientDetails.age || 0;
        if (patientAge === 0 && patientDetails.date_of_birth) {
          try {
            const birthDate = new Date(patientDetails.date_of_birth);
            const today = new Date();
            patientAge = today.getFullYear() - birthDate.getFullYear();
            const monthDiff = today.getMonth() - birthDate.getMonth();
            if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birthDate.getDate())) {
              patientAge--;
            }
          } catch (error) {
            patientAge = 0;
          }
        }

        const patientGender = patientDetails.gender || '';
        const patientPhone = patientDetails.phone_number || patientDetails.phone || '';
        const patientAllergies = patientDetails.allergies || [];
        
        // Extract visit/clinic details
        const clinic = visitDetails.clinic || (visitDetails.consultation_room?.name) || '';
        const location = patientDetails.location || visitDetails.location || '';
        const locationClinicName = rx.location_clinic_name || '';
        const visitNotes = visitDetails.clinical_notes || undefined;
        
        // Extract doctor details
        const doctorName = rx.doctor_name || '';
        const doctorId = rx.doctor?.toString() || '';
        
        // Calculate wait time with safeguards
        let waitTime = 0;
        try {
          const prescribedAt = new Date(rx.prescribed_at);
          const now = new Date();

          // Validate the date is reasonable (not too old)
          const daysDiff = (now.getTime() - prescribedAt.getTime()) / (1000 * 60 * 60 * 24);
          if (daysDiff > 365) {
            // If prescription is more than a year old, cap at 24 hours for demo purposes
            waitTime = 1440; // 24 hours in minutes
          } else if (daysDiff < 0) {
            // If prescription date is in future, show 0
            waitTime = 0;
          } else {
            waitTime = Math.floor((now.getTime() - prescribedAt.getTime()) / 60000); // minutes
          }

          // Cap at 48 hours for display purposes
          if (waitTime > 2880) {
            waitTime = 2880;
          }
        } catch (error) {
          console.warn('Error calculating wait time for prescription:', rx.id, error);
          waitTime = 0;
        }
        
        // Transform medications
        const medications = transformMedications(rx.medications || [], rx.status);
        
        const patientObj = {
          name: patientName,
          id: patientId,
          mrn: patientIdentifier,
          age: patientAge,
          gender: patientGender,
          allergies: patientAllergies,
          phone: patientPhone,
          photo: patientDetails.photo || null,
        };

        // Ensure patient object is never undefined
        if (!patientObj.name) {
          console.error('🚨 CRITICAL: Patient name is still undefined!', {
            patientName,
            patientObj,
            rx_id: rx.id,
            rx_patient_name: rx.patient_name,
            patientDetails
          });
          patientObj.name = '';
        }

        return {
          id: rx.id?.toString() || rx.prescription_id || '',
          patient: patientObj,
          // Preserve API fields for modal access
          patient_details: patientDetails,
          visit_details: visitDetails,
          doctor_name: doctorName,
          medications,
          doctor: doctorName,
          clinic,
          location,
          location_clinic_name: locationClinicName,
          date: toApiDateFromInstant(rx.prescribed_at),
          time: formatDisplayTime(rx.prescribed_at),
          status:
            rx.status === 'pending'
              ? 'Pending'
              : rx.status === 'dispensing'
                ? 'Processing'
                : rx.status === 'dispensed'
                  ? 'Dispensed'
                  : rx.status === 'partially_dispensed'
                    ? 'Partially Dispensed'
                    : rx.status === 'cancelled'
                      ? 'Cancelled'
                      : 'Pending',
          waitTime,
          clinicalNotes: rx.diagnosis || '',
          specialInstructions: rx.notes || '',
          visitNotes, // Notes / Special Instructions from visit
          prescribed_at: rx.prescribed_at,
          dispense_lock: rx.dispense_lock || undefined,
        };
      }));
      setPrescriptions(transformed as Prescription[]);
    } catch (err: any) {
      if (handleAuthError(err)) return;
      if (!silent) {
        setError(err.message || 'Failed to load prescriptions');
      }
      console.error('Error loading prescriptions:', err);
    } finally {
      if (!silent) {
        userLoadInFlightRef.current = false;
        setLoading(false);
        setIsLoadingPrescriptions(false);
      } else {
        silentPollLockRef.current = false;
      }
    }
  };

  const loadQueueStats = async () => {
    setQueueStatsLoading(true);
    try {
      const s = await pharmacyService.getPrescriptionQueueStats({
        search: debouncedSearchQuery.trim() || undefined,
        status: statusFilter !== 'all' ? statusFilter : undefined,
        gender: genderFilter !== 'all' ? genderFilter : undefined,
        date_preset: dateFilter !== 'all' ? dateFilter : undefined,
      });
      setQueueStats(s);
    } catch (e) {
      if (handleAuthError(e)) return;
      console.error('Failed to load prescription queue stats', e);
      setQueueStats(null);
    } finally {
      setQueueStatsLoading(false);
    }
  };

  useEffect(() => {
    if (!ready) return;
    void loadQueueStatsRef.current();
  }, [debouncedSearchQuery, statusFilter, genderFilter, dateFilter, ready]);

  const loadQueueStatsRef = useRef(loadQueueStats);
  loadQueueStatsRef.current = loadQueueStats;

  const loadPrescriptionsRef = useRef(loadPrescriptions);
  loadPrescriptionsRef.current = loadPrescriptions;

  useEffect(() => {
    if (!ready) return;
    void loadPrescriptionsRef.current();
  }, [currentPage, itemsPerPage, statusFilter, debouncedSearchQuery, genderFilter, dateFilter, ready]);

  const closeDispenseModal = useCallback(async () => {
    const rxId = selectedPrescription?.id;
    setShowDispenseModal(false);
    if (rxId) {
      try {
        await pharmacyService.releaseDispense(Number(rxId));
      } catch (e) {
        console.warn('Failed to release dispense lock', e);
      }
      void loadPrescriptionsRef.current({ silent: true });
      void loadQueueStatsRef.current();
    }
  }, [selectedPrescription?.id]);

  useEffect(() => {
    if (!showDispenseModal || !selectedPrescription?.id) return;
    const rxId = Number(selectedPrescription.id);
    const id = setInterval(() => {
      void pharmacyService.heartbeatDispense(rxId).catch((e) => {
        console.warn('Dispense lock heartbeat failed', e);
      });
    }, 60_000);
    return () => clearInterval(id);
  }, [showDispenseModal, selectedPrescription?.id]);

  useEffect(() => {
    if (!ready) return;
    if (showViewModal || showDispenseModal || showSubstitutionModal) {
      return;
    }
    const id = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void loadPrescriptionsRef.current({ silent: true });
      void loadQueueStatsRef.current();
    }, 30000);
    return () => clearInterval(id);
  }, [
    ready,
    showViewModal,
    showDispenseModal,
    showSubstitutionModal,
    currentPage,
    itemsPerPage,
    statusFilter,
    debouncedSearchQuery,
    genderFilter,
    dateFilter,
  ]);

  // Status update functionality

  // Helper functions for filtering
  const normalizeGender = (value: unknown): string => {
    const v = String(value || '').trim().toLowerCase();
    if (v === 'm') return 'male';
    if (v === 'f') return 'female';
    return v;
  };

  const isClinicalLiquidUnit = (unit?: string): boolean => {
    const normalized = String(unit || '').trim().toLowerCase();
    return normalized === 'ml' || normalized === 'milliliter' || normalized === 'milliliters';
  };

  const isPackDispenseMedication = (med: any): boolean => {
    const inventoryUnit = String(med?.medication_details?.unit || '').trim().toLowerCase();
    const hasPackUnit = inventoryUnit === 'bottle' || inventoryUnit === 'bottles';
    return isClinicalLiquidUnit(med?.unit) && hasPackUnit;
  };

  const getPackSizeMl = (med: any): number | null => {
    const raw = Number(med?.medication_details?.pack_size);
    return Number.isFinite(raw) && raw > 0 ? raw : null;
  };

  const getDefaultDispenseQuantity = (med: any): number => {
    const remaining = Math.max(0, Number((med as any).remaining_quantity ?? med?.quantity ?? 0));
    if (!isPackDispenseMedication(med)) return remaining;
    const packSizeMl = getPackSizeMl(med);
    if (packSizeMl) return Math.max(1, Math.ceil(remaining / packSizeMl));
    return 1;
  };

  const getDefaultCoverageQuantity = (med: any): number => {
    return Math.max(0, Number((med as any).remaining_quantity ?? med?.quantity ?? 0));
  };

  const usesTabletPackEntry = (med: any): boolean => {
    if (isPackDispenseMedication(med)) return false;
    const details = med?.medication_details;
    if (!details) return false;
    return usesPackQuantityEntry(details);
  };

  const getDispenseEntryMode = (med: any, medId: string): QuantityEntryMode => {
    return (
      dispenseEntryModes[medId] ??
      defaultEntryModeForPrescriptionDispense(med?.medication_details || {}, med?.unit)
    );
  };

  const getPrescriptionInventoryUnits = (
    displayQty: number,
    med: any,
    entryMode: QuantityEntryMode
  ): number => {
    return toInventoryUnits(displayQty, med.medication_details, entryMode, { prescribedUnit: med?.unit });
  };

  const getInventoryQuantityForDispense = (
    med: any,
    medId: string,
    entryMode = getDispenseEntryMode(med, medId),
    displayQty = dispenseQuantities[medId] ?? getDefaultDispenseQuantity(med),
  ): number => {
    if (!usesTabletPackEntry(med)) return displayQty;
    return getPrescriptionInventoryUnits(displayQty, med, entryMode);
  };

  /**
   * Substitute: server-side generic search.
   * Select Brand: merge the generic's brand catalogue with dispensary stock so
   * out-of-stock brands stay visible; text filtering happens client-side.
   */
  const performSubstituteSearch = async (
    query: string,
    reason?: string,
    page = 1,
    append = false
  ) => {
    const isAppending = append && page > 1;
    if (isAppending) setIsLoadingMoreSubstitutes(true);
    else setIsSearchingSubstitutes(true);
    try {
      const searchReason = reason || substitutionForm.reason;
      if (searchReason === 'brand_selection') {
        const genericId = brandSelectionGenericIdRef.current;
        if (!genericId) {
          setSubstituteSearchResults([]);
          return;
        }
        const seq = ++dispensaryBrandSearchSeqRef.current;

        const aggregateRows = (items: any[]): SubstituteOption[] => {
          const byMed = new Map<number, { med: any; stock: number; unit: string; packSize?: number; expiryDate: string; isNearExpiry: boolean }>();
          for (const item of items) {
            const med = (item as any).medication;
            const medId = typeof med === 'object' && med?.id != null ? Number(med.id) : Number((item as any).medication);
            if (!Number.isFinite(medId) || !medId) continue;
            const qty = Number(
              (item as any).quantity ?? (item as any).quantity_remaining ?? 0,
            );
            const exp = (item as any).expiry_date;
            if (isBatchExpired(exp)) continue;
            const medObj = typeof med === 'object' && med ? med : { id: medId, name: (item as any).medication_name || '', strength: '' };
            const rowUnit =
              String(medObj.unit || (item as any).unit || medObj.form || medObj.generic?.unit || "").trim();
            const rowPackSize = Number(medObj.pack_size);
            const packSize = Number.isFinite(rowPackSize) && rowPackSize > 0 ? rowPackSize : undefined;
            const existing = byMed.get(medId);
            if (!existing) {
              const daysToExpiry = exp ? Math.ceil((new Date(exp).getTime() - Date.now()) / (1000 * 60 * 60 * 24)) : 0;
              byMed.set(medId, {
                med: medObj,
                stock: qty,
                unit: rowUnit,
                packSize,
                expiryDate: exp ? formatDisplayDate(exp) : '',
                isNearExpiry: daysToExpiry <= 90,
              });
            } else {
              existing.stock += qty;
              if (!existing.unit && rowUnit) existing.unit = rowUnit;
              if (!existing.packSize && packSize) existing.packSize = packSize;
              if (exp) {
                const existingExp = existing.expiryDate ? new Date(existing.expiryDate) : null;
                const newExp = new Date(exp);
                if (!existingExp || newExp.getTime() < existingExp.getTime()) {
                  existing.expiryDate = formatDisplayDate(exp);
                  const daysToExpiry = Math.ceil((newExp.getTime() - Date.now()) / (1000 * 60 * 60 * 24));
                  existing.isNearExpiry = daysToExpiry <= 90;
                }
              }
            }
          }
          return Array.from(byMed.values())
            .filter(({ stock }) => stock > 0)
            .map(({ med, stock, unit, packSize, expiryDate, isNearExpiry }) => ({
              id: String(med.id),
              name: med.name,
              strength: med.strength || med.form || '',
              dosageForm: med.form || med.dosage_form || med.generic?.dosage_form || '',
              unit,
              packSize,
              route: med.route || med.generic?.route || '',
              type: 'brand' as const,
              stock,
              expiryDate,
              daysToExpiry: 0,
              unitPrice: 0,
              isNearExpiry,
            }))
            .sort((a, b) => (Number(b.stock) || 0) - (Number(a.stock) || 0));
        };

        const baseParams = {
          location: PHARMACY_LOCATIONS.DISPENSARY,
          medication__generic: genericId,
          page: 1,
          page_size: MAX_LIST_PAGE_SIZE,
        } as const;

        // The catalogue says which brands exist; dispensary stock says which can
        // be dispensed now. Merge both so an out-of-stock brand is visible rather
        // than indistinguishable from a brand that does not exist.
        const [inventoryRes, catalogueRes] = await Promise.all([
          pharmacyService.getInventory({ ...baseParams }),
          pharmacyService.getMedications({ generic: genericId, page_size: MAX_LIST_PAGE_SIZE }),
        ]);
        const options = mergeBrandOptions(
          aggregateRows(rowsFromInventoryPayload(inventoryRes)),
          catalogueRes.results || [],
        );
        if (seq !== dispensaryBrandSearchSeqRef.current) return;
        setSubstituteSearchResults(options);
      } else {
        // Substitute: related generics by default; a 2+ character query opens
        // the full catalogue (related rows still rank first server-side).
        const seq = ++substituteSearchSeqRef.current;
        const search = query.trim().length >= 2 ? query.trim() : undefined;
        const relatedId = substituteExcludeGenericIdRef.current;
        const results = await pharmacyService.getGenerics({
          ...(search && { search }),
          ...(relatedId && { related_to_generic: relatedId }),
          page,
          page_size: 50,
        });
        if (seq !== substituteSearchSeqRef.current) return;

        const options: SubstituteOption[] = dedupeGenerics(
          results.results
            .filter((g) => !relatedId || g.id !== relatedId)
            .map((g: any) => ({
              id: g.id.toString(),
              name: g.name,
              strength: g.strength || '',
              dosageForm: g.dosage_form || '',
              unit: g.unit || '',
              route: g.route || '',
              active_ingredient: g.active_ingredient || '',
              category: g.category || '',
              available_stock: Number(g.available_stock || 0),
              brand_count: Number(g.brand_count || 0),
              type: 'generic' as const,
              stock: Number(g.available_stock || 0),
              expiryDate: '',
              daysToExpiry: 0,
              unitPrice: 0,
              isNearExpiry: false,
            }))
        );
        setSubstituteSearchResults((previous) =>
          isAppending ? dedupeGenerics([...previous, ...options]) : options
        );
        setSubstituteSearchTotal(Number(results.count || 0));
        setSubstituteSearchPage(page);
      }
    } catch (error) {
      console.error('Search failed:', error);
      if (!isAppending) setSubstituteSearchResults([]);
    } finally {
      if (isAppending) setIsLoadingMoreSubstitutes(false);
      else setIsSearchingSubstitutes(false);
    }
  };

  const performSubstituteSearchRef = useRef(performSubstituteSearch);
  performSubstituteSearchRef.current = performSubstituteSearch;

  const openBrandSelectionForMed = useCallback(async (med: any) => {
    setSubstitutionMed(med);
    setSubstituteSearchResults([]);
    setSubstitutionForm({
      reason: 'brand_selection',
      selectedSubstitute: '',
      selectedSubstituteBrand: '',
      notes: '',
    });
    setSubstituteSearchQuery('');
    setBrandSelectionTargetName('');
    setBrandSelectionMode('select');
    setShowSubstitutionModal(true);
    setIsLoadingBrands(true);
    try {
      let genericId = resolveGenericIdForBrandSelect(med);
      let targetName = med.name || med.medication_details?.name || '';
      if (!genericId && med.medication) {
        const medDetail = await getCachedMedication(Number(med.medication));
        genericId =
          parseNumericId(medDetail?.generic?.id) ??
          resolveGenericIdForBrandSelect(medDetail) ??
          null;
        const g = medDetail?.generic as { name?: string } | undefined;
        targetName = (g && typeof g === 'object' && g.name) || targetName;
      }
      setBrandSelectionTargetName(targetName);
      brandSelectionGenericIdRef.current = genericId;
      if (genericId) {
        await performSubstituteSearchRef.current('', 'brand_selection');
      } else {
        setSubstituteSearchResults([]);
        toast.error('Prescribed ingredient not found for this line');
      }
    } catch (err) {
      console.error('Failed to load brand data:', err);
      setSubstituteSearchResults([]);
      toast.error('Failed to load brands');
    } finally {
      setIsLoadingBrands(false);
    }
  }, []);

  const openSubstitutionForMed = useCallback(async (med: any) => {
    setSubstitutionMed(med);
    setSubstituteSearchResults([]);
    setSubstituteBrandOptions([]);
    setSubstituteSearchTotal(0);
    setSubstituteSearchPage(1);
    substituteSearchSeqRef.current += 1;
    setSubstitutionForm({
      reason: 'out_of_stock',
      selectedSubstitute: '',
      selectedSubstituteBrand: '',
      notes: '',
    });
    setSubstituteSearchQuery('');
    brandSelectionGenericIdRef.current = null;
    const details = med?.medication_details || {};
    const detailsGeneric = details?.generic || {};
    setSubstituteOrigin({
      genericId: null,
      name: med?.generic_name || med?.name || details?.name || '',
      activeIngredient:
        detailsGeneric?.active_ingredient || details?.active_ingredient || '',
      category: detailsGeneric?.category || details?.category || '',
      unit: med?.unit || details?.unit || '',
      dosageForm: med?.dosage_form || details?.dosage_form || details?.form || '',
      comboComponents: Array.isArray(med?.combo_components) ? med.combo_components : [],
    });
    setShowSubstitutionModal(true);
    setIsLoadingSubstitutes(true);
    try {
      let genericId = resolveGenericIdForBrandSelect(med);
      if (!genericId && med.medication) {
        const medDetail = await getCachedMedication(Number(med.medication));
        genericId =
          parseNumericId(medDetail?.generic?.id) ??
          resolveGenericIdForBrandSelect(medDetail) ??
          null;
      }
      substituteExcludeGenericIdRef.current = genericId;
      setSubstituteOrigin((origin) =>
        origin ? { ...origin, genericId } : origin
      );
      await performSubstituteSearchRef.current('', 'substitute');
    } catch (err) {
      console.error('Failed to load substitute options:', err);
      setSubstituteSearchResults([]);
      toast.error('Failed to load substitute options');
    } finally {
      setIsLoadingSubstitutes(false);
    }
  }, []);

  // Load brands when pharmacist selects a generic in Substitute modal
  useEffect(() => {
    if (substitutionForm.reason === 'brand_selection' || !substitutionForm.selectedSubstitute || !substitutionMed) return;
    const selected = substituteSearchResultsRef.current.find(
      (s) => s.id === substitutionForm.selectedSubstitute,
    );
    if (!selected || selected.type !== 'generic') {
      setSubstituteBrandOptions([]);
      setSubstitutionForm((f) => ({ ...f, selectedSubstituteBrand: '' }));
      return;
    }
    let cancelled = false;
    const loadBrands = async () => {
      setIsLoadingSubstituteBrands(true);
      setSubstituteBrandOptions([]);
      setSubstitutionForm((f) => ({ ...f, selectedSubstituteBrand: '' }));
      try {
        const brands = await pharmacyService.getAvailableBrands(Number(selected.id));
        if (cancelled) return;
        const options: SubstituteOption[] = brands.map((b: any) => ({
          id: b.id.toString(),
          name: b.name,
          strength: b.strength || '',
          dosageForm: b.form || b.dosage_form || b.generic?.dosage_form || '',
          unit: b.unit || b.generic?.unit || '',
          packSize: Number.isFinite(Number(b.pack_size)) && Number(b.pack_size) > 0 ? Number(b.pack_size) : undefined,
          type: 'brand' as const,
          stock: Math.round(Number(b.available_stock) || 0),
          expiryDate: '',
          daysToExpiry: 0,
          unitPrice: 0,
          isNearExpiry: false,
        }));
        setSubstituteBrandOptions(options);
        // Deliberately no auto-select: the pharmacist must see which brand the
        // line will be dispensed as, exactly like the Select Brand flow.
      } catch (err) {
        if (!cancelled) setSubstituteBrandOptions([]);
      } finally {
        if (!cancelled) setIsLoadingSubstituteBrands(false);
      }
    };
    loadBrands();
    return () => { cancelled = true; };
  }, [substitutionForm.reason, substitutionForm.selectedSubstitute, substitutionMed]);

  // Reset to page 1 when filters change
  useEffect(() => {
    setCurrentPage(1);
  }, [debouncedSearchQuery, statusFilter, dateFilter, genderFilter]);

  const stats = useMemo(
    () => ({
      pending: queueStats?.pending ?? 0,
      processing: queueStats?.processing ?? 0,
      partiallyDispensed: queueStats?.partially_dispensed ?? 0,
      dispensed: queueStats?.dispensed ?? 0,
      total: queueStats?.total ?? 0,
    }),
    [queueStats],
  );

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'Pending': return 'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-900/30 dark:text-amber-400';
      case 'Processing': return 'bg-blue-100 text-blue-800 border-blue-200 dark:bg-blue-900/30 dark:text-blue-400';
      case 'Ready': return 'bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-400';
      case 'Partially Dispensed': return 'bg-violet-100 text-violet-800 border-violet-200 dark:bg-violet-900/30 dark:text-violet-400';
      case 'Dispensed': return 'bg-green-100 text-green-800 border-green-200 dark:bg-green-900/30 dark:text-green-400';
      case 'On Hold':
      case 'Cancelled': return 'bg-red-100 text-red-800 border-red-200 dark:bg-red-900/30 dark:text-red-400';
      default: return 'bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-400';
    }
  };

  const getMedicationStatusColor = (status: string) => {
    switch (status) {
      case 'Available': return 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400';
      case 'Low Stock': return 'bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400';
      case 'Out of Stock': return 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400';
      case 'Pending': return 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-400';
      case 'Dispensed': return 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400';
      case 'Partially Dispensed': return 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400';
      case 'Over-dispensed': return 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400';
      default: return 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-400';
    }
  };

  const handleViewDetails = async (prescription: Prescription) => {
    try {
      const freshPrescription = await pharmacyService.getPrescription(Number(prescription.id));

      const transformedMedications = transformMedications(freshPrescription.medications || [], freshPrescription.status);

      const hydratedPrescription = {
        ...prescription,
        ...(freshPrescription as any),
        medications: transformedMedications,
        status:
          freshPrescription.status === 'pending' ? 'Pending' :
          freshPrescription.status === 'dispensing' ? 'Processing' :
          freshPrescription.status === 'dispensed' ? 'Dispensed' :
          freshPrescription.status === 'partially_dispensed' ? 'Partially Dispensed' :
          prescription.status,
      };
      setSelectedPrescription(hydratedPrescription as any);
      setSelectedPrescriptionMedications(transformedMedications);
      setShowViewModal(true);
    } catch (error) {
      console.error('Error fetching prescription details:', error);
      if (handleAuthError(error)) return;
      toast.error('Failed to load prescription details. Please try again.');
    }
  };

  const handleMarkAsCompleted = async (prescription: Prescription) => {
    try {
      await pharmacyService.markPrescriptionAsCompleted(prescription.id);
      toast.success('Prescription marked as completed');
      await loadPrescriptions(); // Reload to show updated status
    } catch (error: any) {
      console.error('Error marking prescription as completed:', error);
      toast.error(`Failed to mark prescription as completed: ${error.message || 'Unknown error'}`);
    }
  };

  const handleStartDispense = async (prescription: Prescription) => {
    let freshRx: any = null;
    try {
      // Exclusive soft-lock: blocks other pharmacists while this modal is open.
      freshRx = await pharmacyService.claimDispense(Number(prescription.id));
    } catch (e: any) {
      const lockedBy = e?.body?.locked_by_name || e?.apiMessage;
      if (e?.status === 409 || lockedBy) {
        toast.error(
          lockedBy
            ? `${lockedBy} is already dispensing this prescription`
            : 'Another pharmacist is already dispensing this prescription',
        );
      } else {
        console.error('Error claiming prescription for dispense:', e);
        toast.error(e?.message || 'Failed to open prescription for dispensing');
      }
      return;
    }
    const uiStatus =
      freshRx?.status === 'pending' ? 'Pending' :
      freshRx?.status === 'dispensing' ? 'Processing' :
      freshRx?.status === 'dispensed' ? 'Dispensed' :
      freshRx?.status === 'partially_dispensed' ? 'Partially Dispensed' :
      prescription.status;
    const hydrated = freshRx
      ? { ...prescription, ...freshRx, status: uiStatus, dispense_lock: freshRx.dispense_lock }
      : { ...prescription, status: uiStatus };
    setSelectedPrescription(hydrated as any);
    const transformedMedications = transformMedications(hydrated.medications || [], hydrated.status);
    setSelectedPrescriptionMedications(transformedMedications);

    const initialQuantities: Record<string, number> = {};
    const initialCoverageQuantities: Record<string, number> = {};
    const initialEntryModes: Record<string, QuantityEntryMode> = {};
    const initialSelection: string[] = [];
    const initialBatches: Record<string, string> = {};
    const loadedBatches: Record<string, MedicationBatch[]> = {};
    const rxMedById = new Map<string, any>(
      Array.isArray((freshRx as any)?.medications)
        ? (freshRx as any).medications.map((m: any) => [String(m.id), m])
        : []
    );
    const lineContextByItemId = new Map<string, {
      medication_id: number | null;
      stock: number;
      default_batch_id: string | null;
      remaining_quantity: number;
      batches: Array<MedicationBatch & { id: string; receivedDate?: string; supplier?: string; unitCost?: number }>;
    }>();
    try {
      const dispenseCtx = await pharmacyService.getPrescriptionDispenseContext(Number(hydrated.id));
      for (const line of dispenseCtx.line_context || []) {
        lineContextByItemId.set(String(line.item_id), {
          medication_id: line.medication_id,
          stock: Number(line.stock || 0),
          default_batch_id: line.default_batch_id || null,
          remaining_quantity: Number(line.remaining_quantity || 0),
          batches: (line.batches || []).map((b) => ({
            id: b.id,
            batchNumber: b.batchNumber,
            quantity: Number(b.quantity || 0),
            expiryDate: b.expiryDate,
            receivedDate: b.receivedDate,
            supplier: '',
            unitCost: 0,
          })),
        });
      }
    } catch (ctxErr) {
      console.warn('Failed to load dispense context, falling back to per-item fetch:', ctxErr);
    }
    for (const med of transformedMedications.filter((m: any) => isActiveDispenseLine(m))) {
      if (med.status === 'Available' || med.status === 'Low Stock' || med.status === 'Pending') {
        const entryMode = defaultEntryModeForPrescriptionDispense(med.medication_details || {}, med.unit);
        initialEntryModes[med.id] = entryMode;
        initialQuantities[med.id] = getDefaultDispenseQuantity(med);
        initialCoverageQuantities[med.id] = usesTabletPackEntry(med)
          ? getPrescriptionInventoryUnits(getDefaultDispenseQuantity(med), med, entryMode)
          : getDefaultCoverageQuantity(med);
        if (med.status !== 'Pending') initialSelection.push(med.id);
      }
    }

    // Open immediately, then hydrate batch/stock details in background.
    setDispenseQuantities(initialQuantities);
    setDispenseCoverageQuantities(initialCoverageQuantities);
    setDispenseEntryModes(initialEntryModes);
    setSelectedMedications(initialSelection);
    setSelectedBatches(initialBatches);
    setDispenseNotes('');
    setShowDispenseModal(true);

    const pickInitialBatchId = (
      med: any,
      batches: Parameters<typeof toBatchCandidates>[0],
      preferredBatchId?: string | null,
    ): string | undefined => {
      const requestedStockQuantity = getInventoryQuantityForDispense(
        med,
        String(med.id),
        initialEntryModes[med.id],
        getDefaultDispenseQuantity(med),
      );
      return findCoveringBatch(
        toBatchCandidates(batches),
        requestedStockQuantity,
        preferredBatchId ?? undefined,
      );
    };

    // Load batches for each medication
    const batchPromises = transformedMedications.filter((m: any) => isActiveDispenseLine(m)).map(async (med) => {
      // Include Pending items (Generics) so they appear in the list, but don't try to load batches for them yet
      if (med.status === 'Available' || med.status === 'Low Stock' || med.status === 'Pending') {
        // Load batches for this medication
        try {
          const ctx = lineContextByItemId.get(String(med.id));
          if (ctx && Array.isArray(ctx.batches)) {
            loadedBatches[med.id] = ctx.batches;
            const batchId = pickInitialBatchId(med, ctx.batches, ctx.default_batch_id);
            if (batchId) initialBatches[med.id] = batchId;
            return;
          }

          const rxMed = rxMedById.get(String(med.id));
          if (rxMed && rxMed.medication) {
            const batches = await pharmacyService.getMedicationBatches(Number(rxMed.medication));
            loadedBatches[med.id] = batches;
            const batchId = pickInitialBatchId(med, batches);
            if (batchId) initialBatches[med.id] = batchId;
          }
        } catch (err) {
          console.error(`Error loading batches for ${med.name}:`, err);
        }
      }
    });
    
    await Promise.all(batchPromises);
    setMedicationBatches(loadedBatches);
    setSelectedBatches(initialBatches);

    const medsWithDispensaryStock = transformedMedications.map((m: any) => {
      if (m.prescribing_record_only) return m;
      const batches = loadedBatches[m.id];
      if (!Array.isArray(batches)) return m;
      const stock = batches.reduce((total, b) => total + Number(b.quantity || 0), 0);

      const dispensedQty = Number(m.dispensed_quantity || 0);
      const prescribedQty = Number(m.quantity || 0);
      const remainingQty = Math.max(0, prescribedQty - dispensedQty);

      let status = m.status;
      if (status !== 'Pending' && status !== 'Dispensed' && status !== 'Over-dispensed' && remainingQty > 0) {
        if (stock === 0) status = 'Out of Stock';
        else if (stock < 50) status = 'Low Stock';
        else status = 'Available';
      }

      return {
        ...m,
        stockLevel: stock,
        status,
      };
    });
    setSelectedPrescriptionMedications(medsWithDispensaryStock);
    
    // Check for drug interactions
    const medNames = transformedMedications.filter((m: any) => isActiveDispenseLine(m)).map((m) => m.name).filter(Boolean);
    const interactions = await checkInteractions(medNames);
    setDetectedInteractions(interactions);
    setInteractionAcknowledged(interactions.length === 0);
  };

  const handleMedicationSelection = async (medId: string, checked: boolean, quantity: number) => {
    if (checked) {
      const med = selectedPrescriptionMedications.find(m => m.id === medId);
      const defaultDispenseQty = med ? getDefaultDispenseQuantity(med) : quantity;
      const defaultCoverageQty = med ? getDefaultCoverageQuantity(med) : quantity;
      setSelectedMedications(prev => [...prev, medId]);
      const entryMode = med?.medication_details
        ? defaultEntryModeForPrescriptionDispense(med.medication_details, med.unit)
        : "units";
      setDispenseEntryModes(prev => ({ ...prev, [medId]: entryMode }));
      setDispenseQuantities(prev => ({ ...prev, [medId]: defaultDispenseQty }));
      setDispenseCoverageQuantities(prev => ({
        ...prev,
        [medId]: med && usesTabletPackEntry(med)
          ? getPrescriptionInventoryUnits(defaultDispenseQty, med, entryMode)
          : defaultCoverageQty,
      }));
      
      // Load batches for this medication when selected
      if (selectedPrescription) {
        try {
          const med = selectedPrescriptionMedications.find(m => m.id === medId);
          if (med) {
            // Get prescription detail to find medication ID
            const prescriptionId = parseInt(selectedPrescription.id) || selectedPrescription.id;
            const rxDetail = await pharmacyService.getPrescription(typeof prescriptionId === 'number' ? prescriptionId : parseInt(prescriptionId));
            const rxMed = rxDetail.medications.find((m: any) => m.id.toString() === medId);
            if (rxMed && rxMed.medication) {
              const batches = await pharmacyService.getMedicationBatches(rxMed.medication);
              setMedicationBatches(prev => ({ ...prev, [medId]: batches }));
              if (batches.length > 0) {
                setSelectedBatches(prev => ({ ...prev, [medId]: batches[0].id }));
              }
            }
          }
        } catch (err) {
          console.error(`Error loading batches for medication ${medId}:`, err);
        }
      }
    } else {
      setSelectedMedications(prev => prev.filter(id => id !== medId));
      setDispenseQuantities(prev => {
        const newQty = { ...prev };
        delete newQty[medId];
        return newQty;
      });
      setDispenseCoverageQuantities(prev => {
        const next = { ...prev };
        delete next[medId];
        return next;
      });
      setDispenseEntryModes(prev => {
        const next = { ...prev };
        delete next[medId];
        return next;
      });
      setSelectedBatches(prev => {
        const newBatches = { ...prev };
        delete newBatches[medId];
        return newBatches;
      });
    }
  };

  const handleDispense = async () => {
    if (!selectedPrescription || selectedMedications.length === 0) {
      toast.error('Please select medications to dispense');
      return;
    }

    const linesToValidate: DispenseLineRequest[] = [];
    for (const medId of selectedMedications) {
      const med = selectedPrescriptionMedications.find((candidate) => candidate.id === medId);
      if (!med) {
        toast.error(`Medication line ${medId} is no longer available.`);
        return;
      }
      const displayQty = dispenseQuantities[medId] ?? getDefaultDispenseQuantity(med);
      const entryMode = getDispenseEntryMode(med, medId);
      const requestedStockQuantity = getInventoryQuantityForDispense(med, medId, entryMode, displayQty);
      const coverageQuantity = usesTabletPackEntry(med)
        ? getPrescriptionInventoryUnits(displayQty, med, entryMode)
        : (dispenseCoverageQuantities[medId] ?? getDefaultCoverageQuantity(med));
      let rawBatches: Array<MedicationBatch & { id?: string | number; receivedDate?: string }> =
        medicationBatches[medId] || [];
      if (!rawBatches.length && med.medication) {
        try {
          rawBatches = await getCachedBatches(med.medication as number);
        } catch (error) {
          console.error(`Failed to refresh batches for ${med.name}:`, error);
        }
      }
      const batches = toBatchCandidates(rawBatches);
      linesToValidate.push({
        id: medId,
        name: med.name,
        requestedStockQuantity,
        coverageQuantity,
        remainingQuantity: Math.max(0, Number(med.quantity || 0) - Number(med.dispensed_quantity || 0)),
        unit: med.unit || 'units',
        selectedBatchId: selectedBatches[medId],
        batches,
      });
    }

    const validation = resolveDispenseLines(linesToValidate);
    if (validation.errors.length > 0) {
      const messages = validation.errors.map((failure) => `${failure.name}: ${failure.message}`);
      toast.error(`Cannot dispense yet:\n${messages.join('\n')}`);
      return;
    }
    setSelectedBatches((current) => ({
      ...current,
      ...Object.fromEntries(validation.lines.map((line) => [line.id, line.batchId])),
    }));

    setDispenseSubmitting(true);
    try {
      await proceedWithDispense(validation.lines);
    } catch (error) {
      console.error('Unexpected dispense flow error:', error);
      toast.error(error instanceof Error ? error.message : 'Dispense processing stopped unexpectedly. Please review the selected lines and retry.');
    } finally {
      setDispenseSubmitting(false);
    }
  };

  const handleSplitComboMedication = async (med: any) => {
    const rxId = parseNumericId(selectedPrescription?.id);
    const itemId = parseNumericId(med?.id);
    if (rxId === undefined || itemId === undefined) {
      toast.error('Invalid prescription or line. Close and re-open dispensing for this prescription.');
      return;
    }
    if (splittingComboItemId) return;
    const medRowId = String(med.id);
    setSplittingComboItemId(medRowId);
    try {
      const fresh = await pharmacyService.getPrescription(rxId);
      const stillThere = (fresh.medications || []).some((m: PrescriptionItem) => Number(m.id) === itemId);
      if (!stillThere) {
        toast.info('That line is no longer on this prescription (it may have been updated).');
        const transformed = transformMedications(fresh.medications || [], fresh.status || '');
        setSelectedPrescriptionMedications(transformed);
        setSelectedMedications((prev) => prev.filter((id) => id !== medRowId));
        setSelectedBatches((prev) => {
          const next = { ...prev };
          delete next[medRowId];
          return next;
        });
        setSelectedPrescription((prev: any) =>
          prev ? { ...prev, status: mapApiPrescriptionStatusToUi(fresh.status, prev.status) } : prev
        );
        await loadPrescriptions({ silent: true });
        return;
      }

      const splitResponse: any = await pharmacyService.splitComboPrescriptionItem(rxId, itemId);
      const refreshed = await pharmacyService.getPrescription(rxId);
      const transformed = transformMedications(
        refreshed.medications || [],
        refreshed.status || String(selectedPrescription?.status ?? '')
      );
      setSelectedPrescriptionMedications(transformed);
      setSelectedMedications((prev) => prev.filter((id) => id !== medRowId));
      setSelectedBatches((prev) => {
        const next = { ...prev };
        delete next[medRowId];
        return next;
      });
      setSelectedPrescription((prev: any) =>
        prev ? { ...prev, status: mapApiPrescriptionStatusToUi(refreshed.status, prev.status) } : prev
      );
      const autoCreated = splitResponse?.split_warnings?.auto_created_components;
      if (Array.isArray(autoCreated) && autoCreated.length > 0) {
        toast.info(
          `Split completed. Auto-created placeholder generic(s): ${autoCreated.join(', ')}. Please substitute/select brands during dispensing.`
        );
      }
      toast.success(`Split ${med.name} into components`);
      await loadPrescriptions({ silent: true });
    } catch (err: any) {
      console.error('Error splitting combo medication:', err);
      const msg = String(err?.message || '');
      const isNotFound = msg.includes('not found') || err?.status === 404;
      if (isNotFound) {
        toast.error('That line no longer exists on this prescription. Refreshing from server.');
        try {
          const fresh = await pharmacyService.getPrescription(rxId);
          const transformed = transformMedications(fresh.medications || [], fresh.status || '');
          setSelectedPrescriptionMedications(transformed);
          setSelectedPrescription((prev: any) =>
            prev ? { ...prev, status: mapApiPrescriptionStatusToUi(fresh.status, prev.status) } : prev
          );
          await loadPrescriptions({ silent: true });
        } catch {
          // ignore secondary fetch errors
        }
        return;
      }
      const missing =
        (err as any)?.body &&
        typeof (err as any).body === 'string' &&
        (err as any).body.includes('missing_components');
      if (missing) {
        toast.error('Cannot split combo: one or more components are missing in Generic master');
      } else {
        toast.error(err?.message || 'Failed to split combo medication');
      }
    } finally {
      setSplittingComboItemId(null);
    }
  };

  const proceedWithDispense = async (validatedLines: Array<DispenseLineRequest & { batchId: string }>) => {
    const prescriptionId = parseInt(selectedPrescription!.id) || selectedPrescription!.id;
    const numericPrescriptionId = typeof prescriptionId === 'number' ? prescriptionId : parseInt(prescriptionId);
    const { successes, failures } = await executeDispenseRequests(validatedLines, async (line) => {
      const med = selectedPrescriptionMedications.find((candidate) => candidate.id === line.id);
      if (!med) throw new Error('Medication line is no longer available.');
      const entryMode = getDispenseEntryMode(med, line.id);
      return pharmacyService.dispense(
        numericPrescriptionId,
        parseInt(line.id),
        line.requestedStockQuantity,
        parseInt(line.batchId),
        dispenseNotes,
        line.coverageQuantity,
        usesTabletPackEntry(med) ? { quantityEntryMode: entryMode } : undefined,
      );
    });

    const failedIds = failures.map((failure) => failure.id);
    const remainingSelected = validatedLines.filter((line) => failedIds.includes(line.id)).map((line) => line.id);
    setSelectedMedications(remainingSelected);
    setSelectedBatches((current) => Object.fromEntries(
      Object.entries(current).filter(([id]) => remainingSelected.includes(id)),
    ));

    if (successes.length > 0) {
      successes.forEach((success) => {
        const med = selectedPrescriptionMedications.find((candidate) => candidate.id === success.id);
        if (med?.medication) batchCache.delete(med.medication as number);
      });
      await pharmacyService.recalculatePrescriptionStatus(numericPrescriptionId).catch((error) => {
        console.warn('Could not recalculate prescription status after dispensing:', error);
      });
    }

    if (successes.length > 0) {
      toast.success(`Succeeded: ${successes.map((line) => line.name).join(', ')}`);
    }
    if (failures.length > 0) {
      toast.error(`Failed: ${failures.map((line) => `${line.name} — ${line.message}`).join('; ')}`);
      const freshFailedBatches: Record<string, MedicationBatch[]> = {};
      await Promise.all(failures.map(async (failure) => {
        const med = selectedPrescriptionMedications.find((candidate) => candidate.id === failure.id);
        if (!med?.medication) return;
        const batches = await pharmacyService.getMedicationBatches(med.medication).catch(() => []);
        freshFailedBatches[failure.id] = batches;
        batchCache.delete(med.medication as number);
      }));
      setMedicationBatches((current) => ({ ...current, ...freshFailedBatches }));
      await loadPrescriptions({ silent: true }).catch((error) => {
        console.warn('Could not refresh the prescription queue after partial success:', error);
      });
      return;
    }

    toast.success(`All ${successes.length} selected medication line(s) dispensed successfully.`);
    setShowDispenseModal(false);
    setSelectedPrescription(null);
    setSelectedMedications([]);
    setDispenseQuantities({});
    setDispenseCoverageQuantities({});
    setDispenseEntryModes({});
    setDispenseNotes('');
    setSelectedBatches({});
    if (selectedPrescription?.id) {
      await pharmacyService.releaseDispense(Number(selectedPrescription.id)).catch(() => {
        /* Status has advanced with successful dispensing. */
      });
    }
    await loadPrescriptions({ silent: true }).catch((error) => {
      console.warn('Could not refresh the prescription queue after dispensing:', error);
    });
  };

  const handleQuickDispense = async (prescription: Prescription) => {
    // Transform medications and quick dispense all available ones
    const transformedMeds = transformMedications(prescription.medications, prescription.status);
    const availableMeds = transformedMeds.filter(m => m.status === 'Available' || m.status === 'Low Stock');
    
    if (availableMeds.length === 0) {
      toast.error('No available medications to dispense');
      return;
    }

    try {
      // Get prescription ID (may be prescription_id string or numeric id)
      const prescriptionId = parseInt(prescription.id) || prescription.id;
      const numericPrescriptionId = typeof prescriptionId === 'number' ? prescriptionId : parseInt(prescriptionId);
      
      // Get full prescription details to access medication IDs
      const rxDetail = await pharmacyService.getPrescription(numericPrescriptionId);
      
      // Load batches for all medications first
      const batchMap: Record<string, number | undefined> = {};
      
      await Promise.all(availableMeds.map(async (med) => {
        try {
          const rxMed = rxDetail.medications.find((m: any) => m.id.toString() === med.id);
          if (rxMed && rxMed.medication) {
            const batches = await pharmacyService.getMedicationBatches(rxMed.medication);
            if (batches.length > 0) {
              batchMap[med.id] = parseInt(batches[0].id);
            }
          }
        } catch (err) {
          console.error(`Error loading batches for ${med.name}:`, err);
        }
      }));
      
      // Dispense each available medication
      const dispensePromises = availableMeds.map(async (med) => {
        const quantity = getDefaultDispenseQuantity(med);
        const coverageQuantity = getDefaultCoverageQuantity(med);
        const inventoryId = batchMap[med.id];
        
        try {
          await pharmacyService.dispense(
            numericPrescriptionId,
            parseInt(med.id),
            quantity,
            inventoryId,
            'Quick dispense',
            coverageQuantity
          );
        } catch (err: any) {
          console.error(`Error dispensing ${med.name}:`, err);
          throw err;
        }
      });

      await Promise.all(dispensePromises);

      toast.success(`${availableMeds.length} medication(s) dispensed successfully for ${prescription.patient.name}`);

      // Small delay to prevent UI freeze, then reload prescriptions
      setTimeout(async () => {
        try {
          await loadPrescriptions();
        } catch (err) {
          console.error('Error reloading prescriptions after dispense:', err);
        }
      }, 100);
    } catch (err: any) {
      toast.error(err.message || 'Failed to dispense medications');
      console.error('Error dispensing medications:', err);
    }
  };


  const handlePrintPrescription = async (prescription: Prescription, type: 'label' | 'receipt' = 'label') => {
    try {
      setPrinting(true);

      // Create printable content
      const printContent = generatePrintablePrescription(prescription, type);

      // Open print dialog
      const printWindow = window.open('', '_blank', 'width=800,height=600');
      if (!printWindow) {
        toast.error('Please allow popups for printing');
        return;
      }

      printWindow.document.write(printContent);
      printWindow.document.close();
      printWindow.focus();

      // Wait for content to load then print
      printWindow.onload = () => {
        printWindow.print();
        printWindow.close();
      };

      toast.success(`${type === 'label' ? 'Label' : 'Receipt'} sent to printer`);
    } catch (err: any) {
      console.error('Error printing prescription:', err);
      toast.error('Failed to print prescription');
    } finally {
      setPrinting(false);
    }
  };

  const generatePrintablePrescription = (prescription: Prescription, type: 'label' | 'receipt'): string => {
    const isLabel = type === 'label';
    const transformedMeds = transformMedications(prescription.medications, prescription.status);

    return `
      <!DOCTYPE html>
      <html>
        <head>
          <title>${isLabel ? 'Prescription Label' : 'Prescription Receipt'} - ${prescription.patient.name}</title>
          <style>
            body {
              font-family: 'Courier New', monospace;
              font-size: ${isLabel ? '12px' : '14px'};
              line-height: 1.4;
              margin: 0;
              padding: 20px;
              max-width: ${isLabel ? '400px' : '600px'};
            }
            .header {
              text-align: center;
              border-bottom: 2px solid #000;
              padding-bottom: 10px;
              margin-bottom: 15px;
            }
            .hospital-name {
              font-size: ${isLabel ? '16px' : '20px'};
              font-weight: bold;
              margin-bottom: 5px;
            }
            .prescription-info {
              margin: 15px 0;
            }
            .patient-info, .medication {
              margin: 10px 0;
              padding: 8px;
              border: 1px solid #ddd;
              border-radius: 4px;
            }
            .medication-list {
              margin: 15px 0;
            }
            .medication-item {
              margin: 8px 0;
              padding: 8px;
              border-left: 3px solid #007bff;
              background: #f8f9fa;
            }
            .footer {
              margin-top: 20px;
              text-align: center;
              font-size: ${isLabel ? '10px' : '12px'};
              color: #666;
            }
            .instructions {
              background: #fff3cd;
              border: 1px solid #ffeaa7;
              padding: 10px;
              margin: 10px 0;
              border-radius: 4px;
            }
            @media print {
              html, body { height: auto !important; overflow: visible !important; margin: 0; }
              .no-print { display: none; }
            }
          </style>
        </head>
        <body>
          <div class="header">
            <div class="hospital-name">Medical Center Pharmacy</div>
            <div>Prescription ${type.toUpperCase()}</div>
          </div>

          <div class="prescription-info">
            ${[
              `<strong>Rx ID:</strong> ${prescription.id}`,
              (prescription.date || prescription.time)
                ? `<strong>Date:</strong> ${`${prescription.date || ''} ${prescription.time || ''}`.trim()}`
                : '',
              prescription.doctor ? `<strong>Doctor:</strong> ${prescription.doctor}` : '',
              prescription.clinic ? `<strong>Clinic:</strong> ${prescription.clinic}` : '',
              (prescription as any).location_clinic_name ? `<strong>Location:</strong> ${(prescription as any).location_clinic_name}` : '',
            ].filter(Boolean).join('<br>')}
          </div>

          <div class="patient-info">
            ${[
              `<strong>Patient:</strong> ${prescription.patient.name}`,
              prescription.patient.mrn ? `<strong>Patient ID:</strong> ${prescription.patient.mrn}` : '',
              prescription.patient.allergies?.length > 0 ? `<strong>Allergies:</strong> ${prescription.patient.allergies.join(', ')}` : '',
            ].filter(Boolean).join('<br>')}
          </div>

          <div class="medication-list">
            <strong>Medications:</strong>
            ${transformedMeds.map(med => {
              const medLines = [
                `<strong>${med.name}</strong>`,
                med.dosage != null && String(med.dosage).trim() !== '' ? `Dose: ${med.dosage}` : '',
                med.quantity != null && String(med.quantity).trim() !== '' ? `Quantity: ${med.quantity}` : '',
                med.route != null && String(med.route).trim() !== '' ? `Route: ${med.route}` : '',
                med.frequency != null && String(med.frequency).trim() !== '' ? `Frequency: ${med.frequency}` : '',
                med.duration != null && String(med.duration).trim() !== '' ? `Duration: ${med.duration}` : '',
                med.instructions ? `Instructions: ${med.instructions}` : '',
              ].filter(Boolean).join('<br>');
              return `<div class="medication-item">${medLines}</div>`;
            }).join('')}
          </div>

          ${prescription.specialInstructions ? `
            <div class="instructions">
              <strong>Special Instructions:</strong><br>
              ${prescription.specialInstructions}
            </div>
          ` : ''}

          ${prescription.clinicalNotes ? `
            <div class="medication">
              <strong>Clinical Notes:</strong><br>
              ${prescription.clinicalNotes}
            </div>
          ` : ''}

          <div class="footer">
            <div>Status: ${prescription.status}</div>
            <div>Printed: ${formatDisplayDateTime(new Date())}</div>
            ${isLabel ? '<div>⚠️ Keep out of reach of children</div>' : ''}
          </div>
        </body>
      </html>
    `;
  };

  // Cleanup timeouts on component unmount
  useEffect(() => {
    return () => {
      if (brandSelectionTimeoutRef.current) {
        clearTimeout(brandSelectionTimeoutRef.current);
      }
      if (substituteTimeoutRef.current) {
        clearTimeout(substituteTimeoutRef.current);
      }
    };
  }, []);

  const brandSelectionQuery = substituteSearchQuery.trim().toLowerCase();
  const brandSelectionOptions =
    substitutionForm.reason === 'brand_selection' && brandSelectionQuery
      ? substituteSearchResults.filter((option) =>
          String(option.name || '').toLowerCase().includes(brandSelectionQuery),
        )
      : substituteSearchResults;
  const hasAnyBrandOption = substituteSearchResults.length > 0;
  const hasInStockBrandOption = substituteSearchResults.some(
    (option) => (Number(option.stock) || 0) > 0,
  );
  const selectedBrandOption = substituteSearchResults.find(
    (option) => option.id === substitutionForm.selectedSubstitute,
  );
  const selectedBrandOutOfStock =
    substitutionForm.reason === 'brand_selection' &&
    selectedBrandOption !== undefined &&
    (selectedBrandOption.stock ?? 0) <= 0;

  // Substitute-mode derived state: availability, form safety, class warning.
  const selectedSubstituteOption = substituteSearchResults.find(
    (option) => option.id === substitutionForm.selectedSubstitute,
  );
  const substituteIsGeneric = selectedSubstituteOption?.type === 'generic';
  const substituteFormConflict =
    substituteIsGeneric && substituteOrigin
      ? getSubstitutionFormConflict(
          substituteOrigin.unit,
          substituteOrigin.dosageForm,
          selectedSubstituteOption?.unit,
          selectedSubstituteOption?.dosageForm,
        )
      : null;
  const substituteCrossClass =
    Boolean(substituteIsGeneric && selectedSubstituteOption && substituteOrigin) &&
    !isSameTherapeuticClass(
      {
        name: substituteOrigin?.name,
        active_ingredient: substituteOrigin?.activeIngredient,
        category: substituteOrigin?.category,
      },
      {
        name: selectedSubstituteOption?.name,
        active_ingredient: selectedSubstituteOption?.active_ingredient,
        category: selectedSubstituteOption?.category,
      },
    );
  const substituteCandidateText = normalizeLabel(
    `${selectedSubstituteOption?.name || ''} ${selectedSubstituteOption?.active_ingredient || ''}`,
  );
  const substituteDropsCombo =
    (substituteOrigin?.comboComponents.length ?? 0) > 1 &&
    substituteIsGeneric &&
    Boolean(selectedSubstituteOption) &&
    !substituteOrigin!.comboComponents.every((component) =>
      substituteCandidateText.includes(normalizeLabel(component)),
    );
  const selectedGenericOutOfStock =
    substituteIsGeneric &&
    selectedSubstituteOption !== undefined &&
    !hasDispensableStock(selectedSubstituteOption);
  const canLoadMoreSubstitutes =
    substitutionForm.reason !== 'brand_selection' &&
    substituteSearchResults.length < substituteSearchTotal &&
    substituteSearchPage * 50 < substituteSearchTotal;

  return (
    <DashboardLayout>
      <div className="container mx-auto p-4 sm:p-6 space-y-4 sm:space-y-6">
        {/* Header */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold text-foreground flex items-center gap-3">
              <ClipboardList className="h-8 w-8 text-violet-500" />
              Prescriptions Queue
            </h1>
            <p className="text-muted-foreground mt-1">Process and dispense prescriptions from doctors</p>
          </div>
        </div>

        {/* Stats Cards — workflow */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <Card>
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm text-muted-foreground">Pending</p>
                  <p className="text-2xl sm:text-3xl font-bold text-amber-500 tabular-nums mt-1">
                    {queueStatsLoading ? '—' : stats.pending.toLocaleString()}
                  </p>
                </div>
                <div className="p-3 rounded-full bg-amber-500/10">
                  <Clock className="h-5 w-5 text-amber-500" />
                </div>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm text-muted-foreground">Processing</p>
                  <p className="text-2xl sm:text-3xl font-bold text-blue-500 tabular-nums mt-1">
                    {queueStatsLoading ? '—' : stats.processing.toLocaleString()}
                  </p>
                </div>
                <div className="p-3 rounded-full bg-blue-500/10">
                  <Activity className="h-5 w-5 text-blue-500" />
                </div>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm text-muted-foreground">Partial</p>
                  <p className="text-2xl sm:text-3xl font-bold text-violet-500 tabular-nums mt-1">
                    {queueStatsLoading ? '—' : stats.partiallyDispensed.toLocaleString()}
                  </p>
                </div>
                <div className="p-3 rounded-full bg-violet-500/10">
                  <GitBranch className="h-5 w-5 text-violet-500" />
                </div>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm text-muted-foreground">Fully dispensed</p>
                  <p className="text-2xl sm:text-3xl font-bold text-emerald-500 tabular-nums mt-1">
                    {queueStatsLoading ? '—' : stats.dispensed.toLocaleString()}
                  </p>
                </div>
                <div className="p-3 rounded-full bg-emerald-500/10">
                  <CheckCircle2 className="h-5 w-5 text-emerald-500" />
                </div>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Filters */}
        <Card>
          <CardContent className="p-4">
            <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-3">
              <div className="relative flex-1 min-w-[min(100%,16rem)]">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input 
                  placeholder="Search by patient name or ID..." 
                  value={searchQuery} 
                  onChange={(e) => setSearchQuery(e.target.value)} 
                  className="pl-10" 
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Select value={dateFilter} onValueChange={setDateFilter}>
                  <SelectTrigger className="w-[120px]"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Time</SelectItem>
                    <SelectItem value="today">Today</SelectItem>
                    <SelectItem value="week">This Week</SelectItem>
                    <SelectItem value="month">This Month</SelectItem>
                  </SelectContent>
                </Select>
                <Select value={statusFilter} onValueChange={setStatusFilter}>
                  <SelectTrigger className="w-[150px]"><SelectValue placeholder="Status" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Status</SelectItem>
                    <SelectItem value="pending">Pending</SelectItem>
                    <SelectItem value="dispensing">Processing</SelectItem>
                    <SelectItem value="dispensed">Dispensed</SelectItem>
                    <SelectItem value="partially_dispensed">Partially Dispensed</SelectItem>
                    <SelectItem value="cancelled">Cancelled</SelectItem>
                  </SelectContent>
                </Select>
                <Select value={genderFilter} onValueChange={setGenderFilter}>
                  <SelectTrigger className="w-[120px]"><SelectValue placeholder="Gender" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Gender</SelectItem>
                    <SelectItem value="male">Male</SelectItem>
                    <SelectItem value="female">Female</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Prescriptions List */}
        <div className="space-y-3">
          {loading ? (
            <Card>
              <CardContent className="p-8 text-center text-muted-foreground">
                <Loader2 className="h-12 w-12 mx-auto mb-4 animate-spin opacity-50" />
                <p>Loading prescriptions...</p>
              </CardContent>
            </Card>
          ) : error ? (
            <Card>
              <CardContent className="p-8 text-center text-muted-foreground">
                <AlertTriangle className="h-12 w-12 mx-auto mb-4 opacity-50" />
                <p className="text-red-600 dark:text-red-400">{error}</p>
                <Button variant="outline" className="mt-4" onClick={() => void loadPrescriptions()}>Retry</Button>
              </CardContent>
            </Card>
          ) : prescriptions.length > 0 ? (
            prescriptions.map((rx) => (
              <Card
                key={rx.id}
                className="border-l-4 border-l-violet-500 hover:shadow-md transition-shadow"
              >
                <CardContent className="py-3 px-4">
                  <div className="flex items-center gap-3">
                    {/* Avatar */}
                    <PatientAvatar name={rx.patient.name} photoUrl={resolvePatientPhoto(rx.patient)} size="sm" />
                    
                    {/* Info */}
                    <div className="flex-1 min-w-0">
                      {/* Row 1: Name + Badges + Meds + Actions */}
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 flex-wrap min-w-0">
                          <span className="font-semibold text-foreground truncate">{rx.patient.name}</span>
                          <Badge variant="outline" className={`text-[10px] px-1.5 py-0 ${getStatusColor(rx.status)}`}>{rx.status}</Badge>
                          {rx.dispense_lock?.locked && !rx.dispense_lock.locked_by_me && (
                            <Badge variant="outline" className="text-[10px] px-1.5 py-0 bg-amber-500/10 text-amber-700 border-amber-500/30">
                              In use by {rx.dispense_lock.locked_by_name || 'another pharmacist'}
                            </Badge>
                          )}
                          {rx.medications.slice(0, 2).map((med) => (
                            <Badge key={med.id} variant="secondary" className="text-[10px] px-1.5 py-0 flex items-center gap-1">
                              <span>{med.name.split(' ')[0]} ×{med.quantity}</span>
                              {/* Substitution indicator removed from list view for compatibility */}
                            </Badge>
                          ))}
                          {rx.medications.length > 2 && <span className="text-[10px] text-muted-foreground">+{rx.medications.length - 2}</span>}
                        </div>
                        <div className="flex items-center gap-1 flex-shrink-0">
                          {/* View Details button for all prescriptions */}
                          <Button variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={() => handleViewDetails(rx)}>
                            <Eye className="h-4 w-4 text-muted-foreground hover:text-primary" />
                          </Button>

                          {/* Dispense/Complete buttons based on status */}
                          {(rx.status === 'Pending' || rx.status === 'Processing' || rx.status === 'Ready') && (
                            <Button
                              size="sm"
                              className="h-7 px-2 bg-violet-600 hover:bg-violet-700 text-white text-xs"
                              onClick={() => handleStartDispense(rx)}
                              disabled={Boolean(rx.dispense_lock?.locked && !rx.dispense_lock.locked_by_me)}
                              title={
                                rx.dispense_lock?.locked && !rx.dispense_lock.locked_by_me
                                  ? `${rx.dispense_lock.locked_by_name || 'Another pharmacist'} is dispensing`
                                  : undefined
                              }
                            >
                              <Package className="h-3 w-3 mr-1" />Dispense
                            </Button>
                          )}

                          {/* Smart completion for partially dispensed prescriptions */}
                          {rx.status === 'Partially Dispensed' && (() => {
                            const actionLabel = getPrescriptionQueuePartialActionLabel(rx.medications);
                            const hasRemaining = hasRemainingPrescriptionMedication(rx.medications);
                            return (
                              <Button
                                size="sm"
                                className={`h-7 px-2 text-white text-xs ${
                                  hasRemaining
                                    ? 'bg-blue-600 hover:bg-blue-700'
                                    : 'bg-green-600 hover:bg-green-700'
                                }`}
                                disabled={Boolean(
                                  hasRemaining &&
                                  rx.dispense_lock?.locked &&
                                  !rx.dispense_lock.locked_by_me
                                )}
                                onClick={() => {
                                  if (hasRemaining) {
                                    handleStartDispense(rx);
                                  } else {
                                    handleMarkAsCompleted(rx);
                                  }
                                }}
                                title={
                                  hasRemaining && rx.dispense_lock?.locked && !rx.dispense_lock.locked_by_me
                                    ? `${rx.dispense_lock.locked_by_name || 'Another pharmacist'} is dispensing`
                                    : hasRemaining
                                      ? 'Resume dispensing remaining medications'
                                      : 'Mark prescription as fully completed'
                                }
                              >
                                {hasRemaining ? (
                                  <>
                                    <Package className="h-3 w-3 mr-1" />
                                    {actionLabel}
                                  </>
                                ) : (
                                  <>
                                    <CheckCircle className="h-3 w-3 mr-1" />
                                    {actionLabel}
                                  </>
                                )}
                              </Button>
                            );
                          })()}
                        </div>
                      </div>
                      
                      {/* Row 2: Details */}
                      <div className="flex items-center gap-2 text-xs text-muted-foreground mt-1 flex-wrap">
                        <span>{rx.patient.mrn}</span>
                        <span>•</span>
                        <span>{rx.patient.age > 0 ? `${rx.patient.age}y` : 'Age unknown'} {rx.patient.gender}</span>
                        <span>•</span>
                        <span className="flex items-center gap-1"><Stethoscope className="h-3 w-3" />{rx.doctor}</span>
                        {rx.date ? (
                          <>
                            <span>•</span>
                            <span>{rx.date}{rx.time ? ` ${rx.time}` : ''}</span>
                          </>
                        ) : null}
                        {((rx as any).patient_details?.allergies?.length > 0) && (
                          <span className="text-red-600 dark:text-red-400 flex items-center gap-1">
                            <AlertTriangle className="h-3 w-3" />Allergies
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </CardContent>
              </Card>
            ))
          ) : (
            <Card>
              <CardContent className="py-12 text-center">
                <ClipboardList className="h-12 w-12 mx-auto mb-4 text-muted-foreground" />
                <p className="text-lg font-medium mb-1">No prescriptions found</p>
                <p className="text-sm text-muted-foreground">Try adjusting your search or filters</p>
              </CardContent>
            </Card>
          )}
        </div>

        {/* Pagination */}
        {prescriptions.length > 0 && (
          <Card className="p-4">
            <StandardPagination
              currentPage={currentPage}
              totalItems={totalCount}
              itemsPerPage={itemsPerPage}
              onPageChange={setCurrentPage}
              onItemsPerPageChange={(newSize) => {
                setItemsPerPage(newSize);
                setCurrentPage(1);
              }}
              itemName="prescriptions"
            />
          </Card>
        )}

        {/* View Details Modal */}
        <Dialog open={showViewModal} onOpenChange={setShowViewModal}>
          <DialogContent className="w-[95vw] sm:max-w-[1000px] max-h-[90vh] overflow-hidden flex flex-col">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Pill className="h-5 w-5 text-violet-500" />
                Prescription · RX {selectedPrescription?.id}
              </DialogTitle>
              <DialogDescription>
                View prescription details and patient information
              </DialogDescription>
            </DialogHeader>
            
            {selectedPrescription && (
              <div className="overflow-y-auto max-h-[65vh] space-y-4">
                <PrescriptionPatientContext
                  prescription={selectedPrescription}
                  statusBadge={{
                    label: selectedPrescription.status.replace('_', ' ').replace(/\b\w/g, (l) => l.toUpperCase()),
                    className: getStatusColor(selectedPrescription.status),
                  }}
                />

                <Icd10DiagnosesBlock diagnoses={(selectedPrescription as any).icd10_diagnoses} compact />

                {/* Clinical Notes */}
                {selectedPrescription.clinicalNotes && (
                  <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-3">
                    <div className="font-medium text-blue-700 dark:text-blue-400 mb-1">Clinical Notes</div>
                    <p className="text-sm text-blue-900 dark:text-blue-300">{selectedPrescription.clinicalNotes}</p>
                  </div>
                )}

                {/* Special Instructions */}
                {selectedPrescription.specialInstructions && (
                  <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg p-3">
                    <div className="font-medium text-amber-700 dark:text-amber-400 mb-1">Special Instructions</div>
                    <p className="text-sm text-amber-900 dark:text-amber-300">{selectedPrescription.specialInstructions}</p>
                  </div>
                )}

                {/* Visit Notes / Special Instructions */}
                {selectedPrescription.visitNotes && (
                  <div className="bg-teal-50 dark:bg-teal-900/20 border border-teal-200 dark:border-teal-800 rounded-lg p-3">
                    <div className="font-medium text-teal-700 dark:text-teal-400 mb-1">Visit Notes / Special Instructions</div>
                    <p className="text-sm text-teal-900 dark:text-teal-300">{selectedPrescription.visitNotes}</p>
                  </div>
                )}

                {/* Medications */}
                <div>
                  {(() => {
                    const { activeCount, remainingCount } = summarizeActiveMedications(selectedPrescriptionMedications);
                    return (
                  <h4 className="font-semibold mb-3 flex items-center gap-2">
                    <Pill className="h-4 w-4 text-violet-500" />
                        Medications ({activeCount})
                        {remainingCount > 0 ? (
                          <span className="text-sm font-normal text-muted-foreground">
                            · {remainingCount} line{remainingCount === 1 ? '' : 's'} remaining
                            </span>
                        ) : null}
                      </h4>
                    );
                  })()}
                  <div className="border rounded-lg overflow-hidden divide-y">
                    <PrescriptionMedicationViewListHeader />
                    {selectedPrescriptionMedications.filter(isActiveDispenseLine).map((med) => (
                      <PrescriptionMedicationViewLine key={med.id} med={med} />
                    ))}
                  </div>
                </div>

                <PharmacyPatientPrescriptionHistory
                  patientDbId={
                    (selectedPrescription.patient_details as { id?: number } | undefined)?.id ??
                    (/^\d+$/.test(selectedPrescription.patient.id)
                      ? Number(selectedPrescription.patient.id)
                      : null)
                  }
                  currentPrescriptionId={selectedPrescription.id}
                  patient={{
                    name: selectedPrescription.patient.name,
                    patientId:
                      selectedPrescription.patient.mrn ||
                      selectedPrescription.patient.id ||
                      '',
                    age: selectedPrescription.patient.age,
                    gender: selectedPrescription.patient.gender,
                  }}
                />
              </div>
            )}

            <DialogFooter className="flex gap-2">
              <Button variant="outline" onClick={() => setShowViewModal(false)}>Close</Button>
              <Button
                variant="outline"
                onClick={() => selectedPrescription && handlePrintPrescription(selectedPrescription, 'receipt')}
                disabled={printing}
              >
                <Printer className="h-4 w-4 mr-2" />
                {printing ? 'Printing...' : 'Print Receipt'}
              </Button>
              {selectedPrescription && (selectedPrescription.status === 'Pending' || selectedPrescription.status === 'Processing' || selectedPrescription.status === 'Ready') && (
                <Button
                  className="bg-violet-600 hover:bg-violet-700"
                  disabled={Boolean(
                    selectedPrescription.dispense_lock?.locked &&
                      !selectedPrescription.dispense_lock.locked_by_me
                  )}
                  title={
                    selectedPrescription.dispense_lock?.locked &&
                    !selectedPrescription.dispense_lock.locked_by_me
                      ? `${selectedPrescription.dispense_lock.locked_by_name || 'Another pharmacist'} is dispensing`
                      : undefined
                  }
                  onClick={() => {
                    setShowViewModal(false);
                    handleStartDispense(selectedPrescription);
                  }}
                >
                  <Package className="h-4 w-4 mr-2" />
                  Dispense
                </Button>
              )}
              {selectedPrescription && selectedPrescription.status === 'Partially Dispensed' && (
                <Button
                  className="bg-blue-600 hover:bg-blue-700"
                  disabled={Boolean(
                    selectedPrescription.dispense_lock?.locked &&
                      !selectedPrescription.dispense_lock.locked_by_me
                  )}
                  title={
                    selectedPrescription.dispense_lock?.locked &&
                    !selectedPrescription.dispense_lock.locked_by_me
                      ? `${selectedPrescription.dispense_lock.locked_by_name || 'Another pharmacist'} is dispensing`
                      : undefined
                  }
                  onClick={() => {
                    setShowViewModal(false);
                    handleStartDispense(selectedPrescription);
                  }}
                >
                  <Package className="h-4 w-4 mr-2" />
                  Resume dispense
                </Button>
              )}
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Enhanced Dispense Modal */}
        <Dialog
          open={showDispenseModal}
          onOpenChange={(open) => {
            if (dispenseSubmitting) return;
            if (!open) {
              void closeDispenseModal();
            } else {
              setShowDispenseModal(true);
            }
          }}
        >
          <DialogContent className="w-[95vw] sm:max-w-[1000px] max-h-[90vh] overflow-hidden flex flex-col">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Package className="h-5 w-5 text-violet-500" />
                Dispense Prescription
              </DialogTitle>
              <DialogDescription>
                Review medications, check interactions, and dispense for {selectedPrescription?.patient.name}
              </DialogDescription>
            </DialogHeader>
            
            {selectedPrescription && (
              <div className="overflow-y-auto max-h-[65vh] space-y-4">
                <PrescriptionPatientContext
                  prescription={selectedPrescription}
                  statusBadge={{
                    label: selectedPrescription.status,
                    className: getStatusColor(selectedPrescription.status),
                  }}
                />

                <Icd10DiagnosesBlock diagnoses={(selectedPrescription as any).icd10_diagnoses} compact />

                {/* Dispensing History */}
                {selectedPrescriptionMedications.some(med => isActiveDispenseLine(med) && (med.dispensed_quantity || med.dispensed || 0) > 0) && (
                  <div>
                    <h4 className="font-medium mb-2 flex items-center gap-2 text-blue-700 dark:text-blue-400">
                      <Package className="h-4 w-4" />
                      Dispensing history
                    </h4>
                    <div className="border rounded-lg overflow-hidden divide-y">
                      <PrescriptionMedicationViewListHeader />
                      {selectedPrescriptionMedications
                        .filter(med => isActiveDispenseLine(med) && (med.dispensed_quantity || med.dispensed || 0) > 0)
                        .map((med) => (
                          <PrescriptionMedicationViewLine key={med.id} med={med} />
                        ))}
                    </div>
                  </div>
                )}

                {/* Drug Interactions Alert */}
                {detectedInteractions.length > 0 && (
                  <div className={`rounded-lg p-4 border-2 ${interactionAcknowledged ? 'border-amber-300 bg-amber-50 dark:bg-amber-900/20' : 'border-red-500 bg-red-50 dark:bg-red-900/20'}`}>
                    <div className="flex items-center gap-2 mb-3">
                      <ShieldAlert className={`h-5 w-5 ${interactionAcknowledged ? 'text-amber-600' : 'text-red-600'}`} />
                      <span className={`font-semibold ${interactionAcknowledged ? 'text-amber-800 dark:text-amber-400' : 'text-red-800 dark:text-red-400'}`}>
                        Drug Interactions Detected ({detectedInteractions.length})
                      </span>
                    </div>
                    <div className="space-y-2">
                      {detectedInteractions.map((interaction, idx) => (
                        <div key={idx} className="p-3 rounded bg-white dark:bg-gray-800 border">
                          <div className="flex items-center gap-2 mb-1">
                            <Badge className={
                              interaction.severity === 'Major' ? 'bg-red-500' :
                              interaction.severity === 'Moderate' ? 'bg-amber-500' : 'bg-blue-500'
                            }>
                              {interaction.severity}
                            </Badge>
                            <span className="font-medium text-sm">{interaction.drug1} + {interaction.drug2}</span>
                          </div>
                          <p className="text-xs text-muted-foreground">{interaction.description}</p>
                          <p className="text-xs text-blue-600 dark:text-blue-400 mt-1">
                            <Info className="h-3 w-3 inline mr-1" />
                            {interaction.recommendation}
                          </p>
                        </div>
                      ))}
                    </div>
                    {!interactionAcknowledged && (
                      <Button 
                        variant="outline" 
                        size="sm" 
                        className="mt-3 border-red-300 text-red-700 hover:bg-red-100"
                        onClick={() => setInteractionAcknowledged(true)}
                      >
                        <CheckCircle2 className="h-4 w-4 mr-2" />
                        I acknowledge these interactions
                      </Button>
                    )}
                  </div>
                )}

                {/* Medications to Dispense */}
                <div>
                  {(() => {
                    const actionable = selectedPrescriptionMedications.filter(
                      (med: any) =>
                        isActiveDispenseLine(med) &&
                        (med.status === 'Available' ||
                          med.status === 'Low Stock' ||
                          med.status === 'Out of Stock' ||
                          med.status === 'Partially Dispensed' ||
                          med.status === 'Pending'),
                    );
                    const { remainingCount } = summarizeActiveMedications(actionable);
                    return (
                      <h4 className="font-medium mb-3 flex items-center gap-2 flex-wrap">
                    <Pill className="h-4 w-4 text-violet-500" />
                        Medications ({actionable.length})
                        {remainingCount > 0 ? (
                          <span className="text-sm font-normal text-muted-foreground">
                            · {remainingCount} line{remainingCount === 1 ? '' : 's'} to dispense
                          </span>
                        ) : null}
                  </h4>
                    );
                  })()}
                  <div className="border rounded-lg overflow-hidden divide-y">
                    <DispenseMedicationListHeader />
                    {selectedPrescriptionMedications
                      .filter(
                        (med: any) =>
                          isActiveDispenseLine(med) &&
                          (med.status === 'Available' ||
                            med.status === 'Low Stock' ||
                            med.status === 'Out of Stock' ||
                            med.status === 'Partially Dispensed' ||
                            med.status === 'Pending')
                      )
                      .map((med) => (
                        <DispenseMedicationLineCard
                          key={med.id} 
                          med={med}
                          isSelected={selectedMedications.includes(med.id)}
                          batches={medicationBatches[med.id] || []}
                          dispenseQuantities={dispenseQuantities}
                          dispenseCoverageQuantities={dispenseCoverageQuantities}
                          dispenseEntryModes={dispenseEntryModes}
                          isLoadingBrands={isLoadingBrands}
                          isLoadingSubstitutes={isLoadingSubstitutes}
                          splittingComboItemId={splittingComboItemId}
                          splitComboAlertOpen={splitComboAlertOpen}
                          onSplitComboAlertOpenChange={setSplitComboAlertOpen}
                          medToSplit={medToSplit}
                          onMedToSplit={setMedToSplit}
                          onToggleSelect={(checked) =>
                            handleMedicationSelection(
                                med.id,
                              checked,
                              Math.max(0, Number((med as any).remaining_quantity ?? med.quantity ?? 0)),
                            )
                          }
                          onRowActivate={() => {
                            const isSelected = selectedMedications.includes(med.id);
                                  handleMedicationSelection(
                                    med.id,
                                    !isSelected,
                              Math.max(0, Number((med as any).remaining_quantity ?? med.quantity ?? 0)),
                            );
                          }}
                          onDispenseQuantitiesChange={(medId, value) =>
                            setDispenseQuantities((prev) => ({ ...prev, [medId]: value }))
                          }
                          onDispenseCoverageChange={(medId, value) =>
                            setDispenseCoverageQuantities((prev) => ({ ...prev, [medId]: value }))
                          }
                          onDispenseEntryModeChange={(medId, mode) =>
                            setDispenseEntryModes((prev) => ({ ...prev, [medId]: mode }))
                          }
                          onOpenBrandSelection={openBrandSelectionForMed}
                          onOpenSubstitution={openSubstitutionForMed}
                          onConfirmSplitCombo={handleSplitComboMedication}
                          getDefaultDispenseQuantity={getDefaultDispenseQuantity}
                          getDefaultCoverageQuantity={getDefaultCoverageQuantity}
                        />
                      ))}
                  </div>
                </div>


                {/* Dispense Notes */}
                <div>
                  <Label>Dispense Notes (Optional)</Label>
                  <Textarea
                    value={dispenseNotes}
                    onChange={(e) => setDispenseNotes(e.target.value)}
                    placeholder="Add any notes about the dispensing, patient counseling, or special instructions..."
                    rows={2}
                    className="mt-1"
                  />
                </div>

                <PharmacyPatientPrescriptionHistory
                  patientDbId={
                    (selectedPrescription.patient_details as { id?: number } | undefined)?.id ??
                    (/^\d+$/.test(selectedPrescription.patient.id)
                      ? Number(selectedPrescription.patient.id)
                      : null)
                  }
                  currentPrescriptionId={selectedPrescription.id}
                  patient={{
                    name: selectedPrescription.patient.name,
                    patientId:
                      selectedPrescription.patient.mrn ||
                      selectedPrescription.patient.id ||
                      '',
                    age: selectedPrescription.patient.age,
                    gender: selectedPrescription.patient.gender,
                  }}
                />
              </div>
            )}

            <DialogFooter className="flex flex-col sm:flex-row gap-2">
              <Button
                variant="outline"
                disabled={dispenseSubmitting}
                onClick={() => {
                  setSelectedMedications([]);
                  setDispenseQuantities({});
                  setDispenseCoverageQuantities({});
                  setDispenseEntryModes({});
                  setSelectedBatches({});
                  void closeDispenseModal();
                }}
              >
                Cancel
              </Button>
              <Button
                variant="outline"
                className="gap-2"
                onClick={() => selectedPrescription && handlePrintPrescription(selectedPrescription, 'label')}
                disabled={printing || dispenseSubmitting}
              >
                <Printer className="h-4 w-4" />
                {printing ? 'Printing...' : 'Print Label'}
              </Button>
              <Button 
                onClick={handleDispense}
                disabled={dispenseSubmitting || selectedMedications.length === 0 || (detectedInteractions.length > 0 && !interactionAcknowledged)}
                className="bg-violet-600 hover:bg-violet-700"
              >
                <Package className="h-4 w-4 mr-2" />
                {dispenseSubmitting ? 'Dispensing...' : `Dispense (${selectedMedications.length}) Medication${selectedMedications.length !== 1 ? 's' : ''}`}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Simplified Substitution Modal */}
        <Dialog open={showSubstitutionModal} onOpenChange={setShowSubstitutionModal}>
          <DialogContent className="w-[95vw] sm:max-w-[600px] max-h-[90vh] overflow-hidden flex flex-col">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                {substitutionForm.reason === 'brand_selection' ? (
                  <>
                    <Tag className="h-5 w-5 text-blue-500" />
                    Select Brand for Dispensing
                    {isLoadingBrands && <span className="text-xs font-normal text-muted-foreground ml-2">(Loading...)</span>}
                  </>
                ) : (
                  <>
                    <ArrowRightLeft className="h-5 w-5 text-amber-500" />
                    Substitute Medication
                    {isLoadingSubstitutes && <span className="text-xs font-normal text-muted-foreground ml-2">(Loading...)</span>}
                  </>
                )}
              </DialogTitle>
              <DialogDescription>
                {substitutionForm.reason === 'brand_selection' 
                  ? `Select the specific brand of ${brandSelectionTargetName || substitutionMed?.name} to dispense`
                  : `Substitute ${substitutionMed?.name} with an alternative`
                }
              </DialogDescription>
            </DialogHeader>
            
            {substitutionMed && (
              <div className="overflow-y-auto max-h-[55vh] space-y-4">
                {/* Original Medication - what the doctor ordered */}
                <div className="p-3 rounded-lg bg-muted/50 border">
                  <p className="text-xs text-muted-foreground mb-1">Original Medication (Doctor&apos;s order)</p>
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="font-medium">
                        {formatMedicationDisplayName({
                          name: substitutionMed.name,
                          strength: (substitutionMed as any).strength,
                        })}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {substitutionMed.route}
                        {substitutionMed.frequency ? ` • ${substitutionMed.frequency}` : ''}
                        {substitutionMed.duration ? ` • ${substitutionMed.duration}` : ''}
                        {` • Qty: ${substitutionMed.quantity}`}
                      </p>
                    </div>
                    <Badge variant="outline" className={getMedicationStatusColor(substitutionMed.status)}>
                      {substitutionMed.status}
                    </Badge>
                  </div>
                </div>

                {/* Reason for Substitution - Only show for non-brand selection */}
                {substitutionForm.reason !== 'brand_selection' && (
                  <div>
                    <Label className="text-sm">Reason for Substitution *</Label>
                    <Select 
                      value={substitutionForm.reason} 
                      onValueChange={(v) => setSubstitutionForm({ ...substitutionForm, reason: v })}
                    >
                      <SelectTrigger className="mt-1">
                        <SelectValue placeholder="Select reason..." />
                      </SelectTrigger>
                      <SelectContent>
                        {substitutionReasons.filter(reason => reason.value !== 'brand_selection').map((reason) => (
                          <SelectItem key={reason.value} value={reason.value}>
                            <span className="flex items-center gap-2">
                              <span>{reason.icon}</span>
                              <span>{reason.label}</span>
                            </span>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}

                {/* Brand Selection Indicator */}
                {substitutionForm.reason === 'brand_selection' && (
                  <div className="flex items-center gap-2 p-3 bg-blue-50 rounded-lg border border-blue-200">
                    <Tag className="h-4 w-4 text-blue-500" />
                    <span className="font-medium text-blue-800">Brand Selection Mode</span>
                    <span className="text-xs text-blue-600">Selecting specific brand for generic prescription</span>
                  </div>
                )}

                {/* Combination banner: substituting one generic drops the other components */}
                {substitutionForm.reason !== 'brand_selection' &&
                  (substituteOrigin?.comboComponents.length ?? 0) > 1 && (
                  <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 space-y-2 dark:border-amber-700 dark:bg-amber-900/20">
                    <p className="text-sm font-medium text-amber-900 dark:text-amber-200">
                      Combination product: {substituteOrigin?.comboComponents.join(' + ')}
                    </p>
                    <p className="text-xs text-amber-800 dark:text-amber-300">
                      A single generic cannot replace every ingredient. Split the line into its
                      components to dispense each one, or choose a combination that contains all of them.
                    </p>
                    {substitutionMed?.can_split_combo && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="gap-1.5"
                        onClick={() => {
                          if (!substitutionMed) return;
                          setShowSubstitutionModal(false);
                          void handleSplitComboMedication(substitutionMed);
                        }}
                      >
                        <GitBranch className="h-3.5 w-3.5" />
                        Split into components
                      </Button>
                    )}
                  </div>
                )}

                {/* Search for Substitute */}
                <div>
                  <Label className="text-sm">
                    {substitutionForm.reason === 'brand_selection' ? 'Search Brand' : 'Search all generics'}
                  </Label>
                  <div className="relative mt-1">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input
                      value={substituteSearchQuery}
                      onChange={(e) => {
                        const val = e.target.value;
                        setSubstituteSearchQuery(val);
                        // Debounced server-side search to avoid UI stalls
                        if (brandSelectionTimeoutRef.current) clearTimeout(brandSelectionTimeoutRef.current);
                        if (substituteTimeoutRef.current) clearTimeout(substituteTimeoutRef.current);
                        if (substitutionForm.reason === 'brand_selection') {
                          brandSelectionTimeoutRef.current = setTimeout(() => {
                            void performSubstituteSearch(val, 'brand_selection');
                          }, 220);
                        } else {
                          substituteTimeoutRef.current = setTimeout(() => {
                            void performSubstituteSearch(val, 'substitute');
                          }, 260);
                        }
                      }}
                      placeholder={
                        substitutionForm.reason === 'brand_selection'
                          ? 'Type to filter brands...'
                          : 'Search generics...'
                      }
                      className="pl-10"
                    />
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">
                    {substitutionForm.reason === 'brand_selection'
                      ? 'Find the specific brand to dispense'
                      : substituteSearchQuery.trim().length === 1
                        ? 'Type at least 2 characters to search the full catalogue; leave empty for related alternatives.'
                        : 'Related alternatives are listed by default. Type 2+ characters to search the full catalogue.'}
                  </p>
                </div>

                {/* Available Substitutes - Brands for Select Brand, Generics for Substitute */}
                <div className="space-y-2 max-h-[180px] overflow-y-auto border rounded-lg p-2">
                  {isSearchingSubstitutes ? (
                    <div className="flex items-center justify-center py-8 text-muted-foreground">
                      <Loader2 className="h-6 w-6 animate-spin mr-2" />
                      Searching...
                    </div>
                  ) : (() => {
                    const displayedOptions =
                      substitutionForm.reason === 'brand_selection'
                        ? brandSelectionOptions
                        : substituteSearchResults;
                    return displayedOptions.length > 0 ? (
                      displayedOptions.map(sub => {
                        const brandOutOfStock =
                          substitutionForm.reason === 'brand_selection' &&
                          (Number(sub.stock) || 0) <= 0;
                        const genericOutOfStock =
                          substitutionForm.reason !== 'brand_selection' &&
                          sub.type === 'generic' &&
                          !hasDispensableStock(sub);
                        const optionDisabled = brandOutOfStock || genericOutOfStock;
                        return (
                            <button
                              type="button"
                              key={sub.id}
                              disabled={optionDisabled}
                              aria-pressed={substitutionForm.selectedSubstitute === sub.id}
                              onClick={() => {
                                if (optionDisabled) return;
                                setSubstitutionForm({ ...substitutionForm, selectedSubstitute: sub.id });
                              }}
                              title={optionDisabled ? `${sub.name} has no dispensable stock` : undefined}
                              className={`w-full text-left p-2.5 rounded-lg border transition-all ${
                                optionDisabled
                                  ? 'border-dashed border-muted-foreground/40 bg-muted/20 opacity-70 cursor-not-allowed'
                                  : substitutionForm.selectedSubstitute === sub.id
                                    ? 'border-amber-500 bg-amber-50 dark:bg-amber-900/20 cursor-pointer'
                                    : 'border-transparent hover:border-amber-300 hover:bg-muted/50 cursor-pointer'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-medium text-sm">{sub.name}</span>
                                  <Badge variant="outline" className={`text-[10px] px-1.5 py-0 ${
                                    sub.type === 'generic' ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400' :
                                    sub.type === 'brand' ? 'bg-violet-100 text-violet-700 dark:bg-violet-900/30 dark:text-violet-400' :
                                    'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400'
                                  }`}>
                                    {sub.type}
                                  </Badge>
                                  {brandOutOfStock && (
                                    <Badge className="text-[10px] px-1.5 py-0 bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300">
                                      Out of stock
                                    </Badge>
                                  )}
                                  {genericOutOfStock && (
                                    <Badge className="text-[10px] px-1.5 py-0 bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300">
                                      No dispensable stock
                                    </Badge>
                                  )}
                                  {sub.type === 'generic' && !genericOutOfStock && (
                                    <Badge className="text-[10px] px-1.5 py-0 bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">
                                      In stock
                                    </Badge>
                                  )}
                                  {sub.isNearExpiry && (
                                    <Badge className="text-[10px] px-1.5 py-0 bg-amber-500 text-white">
                                      Near Expiry
                                    </Badge>
                                  )}
                                  </div>
                                  {sub.type === 'generic' && formatGenericPresentation(sub) ? (
                                    <p className="text-xs text-muted-foreground mt-0.5">
                                      {formatGenericPresentation(sub)}
                                    </p>
                                  ) : null}
                                  {sub.type === 'brand' && (sub.strength || sub.dosageForm) ? (
                                    <p className="text-xs text-muted-foreground mt-0.5">
                                      {formatGenericPresentation(sub)}
                                    </p>
                                  ) : null}
                                </div>
                                {substitutionForm.selectedSubstitute === sub.id && (
                                  <CheckCircle2 className="h-4 w-4 text-amber-500 flex-shrink-0" />
                                )}
                              </div>
                              {sub.type === 'generic' ? (
                                <div className="flex items-center gap-3 text-xs text-muted-foreground mt-1">
                                  <span>
                                    Available:{' '}
                                    <strong className={genericOutOfStock ? 'text-red-600' : 'text-emerald-600'}>
                                      {Math.round(Number(sub.available_stock || 0)).toLocaleString()}
                                    </strong>
                                  </span>
                                  {typeof sub.brand_count === 'number' && (
                                    <span>
                                      {sub.brand_count} {sub.brand_count === 1 ? 'brand' : 'brands'} in catalogue
                                    </span>
                                  )}
                                </div>
                              ) : (
                                <div className="flex items-center gap-3 text-xs text-muted-foreground mt-1">
                                  <span>
                                    Stock:{' '}
                                    <strong className={(sub.stock || 0) < 50 ? 'text-red-600' : 'text-emerald-600'}>
                                      {formatInventoryStockDisplay(sub.stock ?? 0, sub.packSize, sub.unit)}
                                    </strong>
                                  </span>
                                  {sub.expiryDate ? (
                                    <span>Exp: <strong className={sub.isNearExpiry ? 'text-amber-600' : ''}>{sub.expiryDate}</strong></span>
                                  ) : null}
                                </div>
                              )}
                            </button>
                        );
                      })
                  ) : substitutionForm.reason === 'brand_selection' ? (
                    <div className="text-center py-8 text-muted-foreground text-sm">
                      {hasAnyBrandOption
                        ? `No brands match “${substituteSearchQuery.trim()}”.`
                        : 'No brands are defined for this generic in the catalogue.'}
                    </div>
                  ) : (
                    <div className="text-center py-8 text-muted-foreground text-sm">
                      {substituteSearchQuery.trim().length >= 2
                        ? `No substitute generics found matching "${substituteSearchQuery}"`
                        : substituteSearchQuery.trim().length === 1
                          ? 'Type at least 2 characters to search all generics.'
                          : 'No related alternatives are defined for this generic. Search to look across the full catalogue.'}
                    </div>
                  )
                })()}
                </div>

                {substitutionForm.reason !== 'brand_selection' &&
                  substituteSearchResults.length > 0 && (
                  <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span>
                      Showing {substituteSearchResults.length} of{' '}
                      {Math.max(substituteSearchTotal, substituteSearchResults.length)}
                    </span>
                    {canLoadMoreSubstitutes && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="gap-1.5"
                        disabled={isLoadingMoreSubstitutes}
                        onClick={() => {
                          void performSubstituteSearch(
                            substituteSearchQuery,
                            'substitute',
                            substituteSearchPage + 1,
                            true,
                          );
                        }}
                      >
                        {isLoadingMoreSubstitutes && (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        )}
                        Load more
                      </Button>
                    )}
                  </div>
                )}

                {substitutionForm.reason === 'brand_selection' &&
                  !isSearchingSubstitutes &&
                  !isLoadingBrands &&
                  !hasInStockBrandOption && (
                  <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 space-y-2 dark:border-amber-700 dark:bg-amber-900/20">
                    <p className="text-sm font-medium text-amber-900 dark:text-amber-200">
                      {hasAnyBrandOption
                        ? 'No in-stock brands for this generic.'
                        : 'No brands are defined for this generic.'}
                    </p>
                    <p className="text-xs text-amber-800 dark:text-amber-300">
                      {hasAnyBrandOption
                        ? 'The brand exists in the catalogue but has no dispensary stock. Split the combination into its components, or substitute another generic.'
                        : 'Split the combination into its components, or substitute another generic.'}
                    </p>
                    <div className="flex flex-wrap gap-2 pt-1">
                      {substitutionMed?.can_split_combo && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="gap-1.5"
                          onClick={() => {
                            if (!substitutionMed) return;
                            setShowSubstitutionModal(false);
                            void handleSplitComboMedication(substitutionMed);
                          }}
                        >
                          <GitBranch className="h-3.5 w-3.5" />
                          Split into components
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="gap-1.5"
                        onClick={() => {
                          if (substitutionMed) void openSubstitutionForMed(substitutionMed);
                        }}
                      >
                        <ArrowRightLeft className="h-3.5 w-3.5" />
                        Substitute another generic
                      </Button>
                    </div>
                  </div>
                )}

                {/* Brand selection when substituting with generic */}
                {substitutionForm.reason !== 'brand_selection' &&
                  substituteSearchResults.find((s) => s.id === substitutionForm.selectedSubstitute)?.type === 'generic' && (
                  <div className="space-y-2">
                    <Label className="text-sm">Select brand to dispense *</Label>
                    {isLoadingSubstituteBrands ? (
                      <div className="flex items-center gap-2 py-4 text-muted-foreground">
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Loading brands...
                      </div>
                    ) : substituteBrandOptions.length > 0 ? (
                      <div className="space-y-2 max-h-[140px] overflow-y-auto border rounded-lg p-2">
                        {substituteBrandOptions.map((brand) => (
                          <button
                            type="button"
                            key={brand.id}
                            onClick={() =>
                              setSubstitutionForm((f) => ({ ...f, selectedSubstituteBrand: brand.id }))
                            }
                            aria-pressed={substitutionForm.selectedSubstituteBrand === brand.id}
                            className={`w-full text-left p-2.5 rounded-lg border cursor-pointer transition-all ${
                              substitutionForm.selectedSubstituteBrand === brand.id
                                ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-900/20'
                                : 'border-transparent hover:border-emerald-300 hover:bg-muted/50'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="min-w-0 flex-1">
                              <span className="font-medium text-sm">{brand.name}</span>
                                {(brand.strength || brand.dosageForm) ? (
                                  <p className="text-xs text-muted-foreground mt-0.5">
                                    {formatGenericPresentation(brand)}
                                  </p>
                                ) : null}
                              </div>
                              {substitutionForm.selectedSubstituteBrand === brand.id && (
                                <CheckCircle2 className="h-4 w-4 text-emerald-500 flex-shrink-0" />
                              )}
                            </div>
                            <div className="flex items-center gap-3 text-xs text-muted-foreground mt-1">
                              <span>
                                Stock:{' '}
                                <strong
                                  className={
                                    (brand.stock || 0) < 50 ? 'text-red-600' : 'text-emerald-600'
                                  }
                                >
                                  {formatInventoryStockDisplay(brand.stock ?? 0, brand.packSize, brand.unit)}
                                </strong>
                              </span>
                            </div>
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="text-sm text-muted-foreground py-2">
                        No brands have dispensable stock for this generic. Go back and choose another
                        generic, or split the combination.
                      </p>
                    )}
                  </div>
                )}

                {/* Notes */}
                <div>
                  <Label className="text-sm">Notes (Optional)</Label>
                  <Input
                    value={substitutionForm.notes}
                    onChange={(e) => setSubstitutionForm({ ...substitutionForm, notes: e.target.value })}
                    placeholder="Additional notes..."
                    className="mt-1"
                  />
                </div>

                {/* Substitution safety warnings */}
                {substitutionForm.reason !== 'brand_selection' &&
                  substituteIsGeneric &&
                  (substituteFormConflict || substituteDropsCombo || substituteCrossClass) && (
                  <div className="space-y-2">
                    {substituteFormConflict && (
                      <div className="rounded-lg border border-red-300 bg-red-50 p-3 dark:border-red-800 dark:bg-red-900/20">
                        <p className="text-sm font-medium text-red-800 dark:text-red-300">
                          This substitution cannot be recorded
                        </p>
                        <p className="text-xs text-red-700 dark:text-red-400 mt-1">
                          {substituteFormConflict}
                        </p>
                      </div>
                    )}
                    {substituteDropsCombo && (
                      <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 dark:border-amber-700 dark:bg-amber-900/20">
                        <p className="text-sm font-medium text-amber-900 dark:text-amber-200">
                          Other ingredients would be dropped
                        </p>
                        <p className="text-xs text-amber-800 dark:text-amber-300 mt-1">
                          {substituteOrigin?.comboComponents.join(' + ')} is a combination. Selecting{' '}
                          {selectedSubstituteOption?.name} replaces the whole line and omits the other
                          ingredient(s). Split the line if the patient needs each component.
                        </p>
                      </div>
                    )}
                    {substituteCrossClass && !substituteDropsCombo && (
                      <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 dark:border-amber-700 dark:bg-amber-900/20">
                        <p className="text-sm font-medium text-amber-900 dark:text-amber-200">
                          Different therapeutic class
                        </p>
                        <p className="text-xs text-amber-800 dark:text-amber-300 mt-1">
                          {selectedSubstituteOption?.name} does not share an ingredient or category with{' '}
                          {substituteOrigin?.name}. Confirm the clinical rationale before continuing.
                        </p>
                      </div>
                    )}
                  </div>
                )}

                {/* Summary */}
                {substitutionForm.reason &&
                  substitutionForm.selectedSubstitute &&
                  (substitutionForm.reason === 'brand_selection' ||
                    substituteSearchResults.find((s) => s.id === substitutionForm.selectedSubstitute)?.type !== 'generic' ||
                    substitutionForm.selectedSubstituteBrand) && (
                  <div className={`p-3 rounded-lg border ${
                    substitutionForm.reason === 'brand_selection'
                      ? 'bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800'
                      : 'bg-emerald-50 dark:bg-emerald-900/20 border-emerald-200 dark:border-emerald-800'
                  }`}>
                    <div className="flex items-center gap-2 text-sm">
                      {substitutionForm.reason === 'brand_selection'
                        ? <Tag className="h-4 w-4 text-blue-600" />
                        : <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                      }
                      <span className={substitutionForm.reason === 'brand_selection' ? "text-blue-700 dark:text-blue-400" : "text-emerald-700 dark:text-emerald-400"}>
                        {substitutionForm.reason === 'brand_selection' ? (
                          <>Dispensing <strong>{(substituteSearchResults.find(s => s.id === substitutionForm.selectedSubstitute))?.name}</strong> for <strong>{substitutionMed.name}</strong></>
                        ) : (() => {
                          const sel = substituteSearchResults.find((s) => s.id === substitutionForm.selectedSubstitute);
                          const brandName =
                            sel?.type === 'generic' && substitutionForm.selectedSubstituteBrand
                              ? substituteBrandOptions.find((b) => b.id === substitutionForm.selectedSubstituteBrand)?.name
                              : sel?.name;
                          return (
                            <>
                              <strong>{substitutionMed.name}</strong> → <strong>{brandName || sel?.name}</strong>
                            </>
                          );
                        })()}
                      </span>
                    </div>
                    <p className={`text-xs mt-1 ${
                      substitutionForm.reason === 'brand_selection' ? 'text-blue-600 dark:text-blue-500' : 'text-emerald-600 dark:text-emerald-500'
                    }`}>
                      Action: {substitutionReasons.find(r => r.value === substitutionForm.reason)?.label}
                    </p>
                  </div>
                )}
              </div>
            )}
            
            <DialogFooter>
              <Button variant="outline" onClick={() => setShowSubstitutionModal(false)}>Cancel</Button>
              <Button
                className={substitutionForm.reason === 'brand_selection' ? "bg-blue-600 hover:bg-blue-700" : "bg-amber-500 hover:bg-amber-600"}
                disabled={
                  !substitutionForm.reason ||
                  !substitutionForm.selectedSubstitute ||
                  selectedBrandOutOfStock ||
                  selectedGenericOutOfStock ||
                  Boolean(substituteFormConflict) ||
                  (substitutionForm.reason !== 'brand_selection' &&
                    substituteSearchResults.find((s) => s.id === substitutionForm.selectedSubstitute)?.type === 'generic' &&
                    !substitutionForm.selectedSubstituteBrand)
                }
                onClick={async () => {
                  if (!selectedPrescription) return;

                  // Check both availableSubstitutes (suggested) and allAvailableMedications (searched)
                  const selectedSub = substituteSearchResults.find(s => s.id === substitutionForm.selectedSubstitute);
                  if (selectedSub && substitutionMed) {
                    try {
                      let medicationIdToUse = selectedSub.id;
                      let resolvedMedicationName = selectedSub.name;

                      if (selectedSub.type === 'generic') {
                        const brandId = substitutionForm.selectedSubstituteBrand;
                        let brand = substituteBrandOptions.find((b) => b.id === brandId);
                        if (!brand && brandId) {
                          try {
                            const genericId = Number(selectedSub.id);
                            const refreshedBrands = await pharmacyService.getMedications({
                              generic: genericId,
                              page_size: MAX_LIST_PAGE_SIZE,
                            });
                            const mapped = (refreshedBrands.results || []).map((b: any) => ({
                              id: String(b.id),
                              name: b.name || '',
                              strength: b.strength || '',
                              type: 'brand' as const,
                              stock: null,
                              expiryDate: '',
                              daysToExpiry: 0,
                              unitPrice: 0,
                              isNearExpiry: false,
                            }));
                            brand = mapped.find((b) => b.id === brandId);
                            if (mapped.length > 0) {
                              setSubstituteBrandOptions(mapped);
                            }
                          } catch (err) {
                            console.error('Failed to refresh brand list for generic substitution:', err);
                          }
                        }
                        if (!brand) {
                          toast.error(`Please select a brand to dispense for "${selectedSub.name}"`);
                          return;
                        }
                        medicationIdToUse = brand.id;
                        resolvedMedicationName = brand.name;
                      }
                      
                      // Call API to persist the substitution
                      await pharmacyService.substitutePrescriptionItem(
                        selectedPrescription.id,
                        substitutionMed.id, // prescription item ID
                        medicationIdToUse, // new medication ID
                        substitutionForm.reason,
                        substitutionForm.notes
                      );
                      
                      // Reload prescriptions list to reflect substitution in the UI
                      await loadPrescriptions();

                      const prescriptionId = parseInt(String(selectedPrescription.id)) || Number(selectedPrescription.id);
                      const refreshed = await pharmacyService.getPrescription(prescriptionId);
                      let transformed = transformMedications(refreshed.medications as any, selectedPrescription.status);

                      if (substitutionMed) {
                        const selectedMedicationDetails = await pharmacyService.getMedication(Number(medicationIdToUse));
                        const batches = await pharmacyService.getMedicationBatches(Number(medicationIdToUse));
                        setMedicationBatches(prev => ({
                          ...prev,
                          [substitutionMed.id]: batches
                        }));
                        if (batches.length > 0) {
                          setSelectedBatches(prev => ({
                            ...prev,
                            [substitutionMed.id]: batches[0].id
                          }));
                        }

                        const stock = batches.reduce((total, b) => total + Number(b.quantity || 0), 0);
                        const previousBrandName = substitutionMed.name;
                        const preservedOriginalMedication =
                          substitutionForm.reason === 'brand_selection'
                            ? (substitutionMed as any).originalMedication
                            : substitutionMed.name;
                        transformed = transformed.map((m: any) => {
                          if (m.id !== substitutionMed.id) return m;
                          const dispensedQty = Number(m.dispensed_quantity || 0);
                          const prescribedQty = Number(m.quantity || 0);
                          const remainingQty = Math.max(0, prescribedQty - dispensedQty);
                          let status = m.status;
                          if (remainingQty > 0) {
                            if (stock === 0) status = 'Out of Stock';
                            else if (stock < 50) status = 'Low Stock';
                            else status = 'Available';
                          }
                          return {
                            ...m,
                            name: resolvedMedicationName,
                            medication: Number(medicationIdToUse),
                            medication_details: {
                              ...(m.medication_details || {}),
                              id: selectedMedicationDetails.id,
                              medication_id: selectedMedicationDetails.id,
                              name: selectedMedicationDetails.name,
                              unit: selectedMedicationDetails.unit || m.medication_details?.unit,
                              form: selectedMedicationDetails.form || m.medication_details?.form,
                              strength: selectedMedicationDetails.strength || m.medication_details?.strength,
                              pack_size: selectedMedicationDetails.pack_size ?? m.medication_details?.pack_size,
                              dispense_mode:
                                selectedMedicationDetails.dispense_mode ?? m.medication_details?.dispense_mode,
                              type: 'brand',
                            },
                            stockLevel: stock,
                            status,
                            substitution: {
                              reason: substitutionForm.reason,
                              medication_id: medicationIdToUse,
                              name: resolvedMedicationName,
                              ...(substitutionForm.reason === 'brand_selection'
                                ? {
                                    previous_brand: previousBrandName,
                                    is_first_brand_selection: !Boolean((substitutionMed as any).medication),
                                  }
                                : {}),
                            },
                            originalMedication: preservedOriginalMedication,
                          };
                        });
                      }

                      setSelectedPrescriptionMedications(transformed);
                      setSelectedPrescription((prev: any) => prev ? { ...prev, medications: transformed } : prev);

                      if (substitutionForm.reason === 'brand_selection') {
                        const mid = String(substitutionMed.id);
                        const updatedRow = transformed.find((m: any) => m.id === mid);
                        if (updatedRow) {
                          setSelectedMedications((prev) => (prev.includes(mid) ? prev : [...prev, mid]));
                          setDispenseQuantities((prev) => ({
                            ...prev,
                            [mid]: prev[mid] ?? getDefaultDispenseQuantity(updatedRow),
                          }));
                          setDispenseCoverageQuantities((prev) => ({
                            ...prev,
                            [mid]: prev[mid] ?? getDefaultCoverageQuantity(updatedRow),
                          }));
                        }
                      }

                      const actionType = substitutionForm.reason === 'brand_selection' ? 'Brand Selection' : 'Substitution';
                      toast.success(`${actionType}: ${substitutionMed.name} → ${resolvedMedicationName}`);
                      setShowSubstitutionModal(false);

                      // Reset form
                      setSubstitutionForm({ reason: '', selectedSubstitute: '', selectedSubstituteBrand: '', notes: '' });
                      setSubstituteSearchQuery('');

                    } catch (error) {
                      console.error('❌ Substitution failed:', error);
                      toast.error(`Failed to substitute medication: ${(error as any).message || 'Unknown error'}`);
                    }
                  }
                }}
              >
                <ArrowRightLeft className="h-4 w-4 mr-2" />
                Confirm
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

      </div>
    </DashboardLayout>
  );
}
