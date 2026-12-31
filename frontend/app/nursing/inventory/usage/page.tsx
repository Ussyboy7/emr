"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowLeft,
  ClipboardList,
  Loader2,
  Pencil,
  Pill,
  Search,
  TrendingUp,
  Undo2,
  Users,
} from 'lucide-react';
import { DashboardLayout } from '@/components/shared/DashboardLayout';
import { StandardPagination } from '@/components/shared/StandardPagination';
import { useNursingPageAuth } from '@/hooks/use-nursing-page-auth';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { useReloadOnFocus } from '@/hooks/use-reload-on-focus';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { MODAL_SIZES } from '@/components/ui/modal-sizes';
import { formatDisplayDateTime } from '@/lib/dates';
import { pharmacyService } from '@/lib/services';
import { toast } from 'sonner';

type UsageRow = {
  id: number;
  usage_id: string;
  medication_name: string;
  batch_number: string;
  patient_name: string;
  patient_patient_id: string;
  procedure_code: string | null;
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
};

export default function WardStockUsagePage() {
  const { handleAuthError } = useNursingPageAuth();
  const [rows, setRows] = useState<UsageRow[]>([]);
  const [count, setCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [stats, setStats] = useState({
    totalRecords: 0,
    totalUsed: 0,
    totalWasted: 0,
    totalPatients: 0,
  });
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(25);
  const hasLoadedRef = useRef(false);
  const requestSeqRef = useRef(0);

  const [patientSearch, setPatientSearch] = useState('');
  const [drugSearch, setDrugSearch] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const [editing, setEditing] = useState<UsageRow | null>(null);
  const [editUsed, setEditUsed] = useState('');
  const [editWasted, setEditWasted] = useState('');
  const [editReason, setEditReason] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const [undoing, setUndoing] = useState<UsageRow | null>(null);
  const [savingUndo, setSavingUndo] = useState(false);

  const debouncedPatient = useDebouncedValue(patientSearch, 300);
  const debouncedDrug = useDebouncedValue(drugSearch, 300);

  const loadUsage = useCallback(
    async (opts: { silent?: boolean } = {}) => {
      const requestId = ++requestSeqRef.current;
      try {
        if (!opts.silent && !hasLoadedRef.current) {
          setLoading(true);
        } else if (!opts.silent) {
          setRefreshing(true);
        }
        setError(null);
        const filterParams = {
          patient_search: debouncedPatient.trim() || undefined,
          drug_search: debouncedDrug.trim() || undefined,
          date_from: dateFrom || undefined,
          date_to: dateTo || undefined,
        };
        const [res, s] = await Promise.all([
          pharmacyService.getWardStockUsages({
            page,
            page_size: itemsPerPage,
            ...filterParams,
          }),
          pharmacyService.getWardStockUsageStats(filterParams),
        ]);
        if (requestId !== requestSeqRef.current) return;
        setRows(res.results || []);
        setCount(res.count || 0);
        setStats({
          totalRecords: s.total_records ?? 0,
          totalUsed: Number(s.total_used ?? 0),
          totalWasted: Number(s.total_wasted ?? 0),
          totalPatients: s.total_patients ?? 0,
        });
      } catch (err) {
        if (requestId !== requestSeqRef.current) return;
        if (handleAuthError(err)) return;
        console.error('Error loading ward stock usage records:', err);
        if (!opts.silent) {
          setError(
            err instanceof Error ? err.message : 'Failed to load stock usage records',
          );
        }
      } finally {
        if (requestId === requestSeqRef.current) {
          hasLoadedRef.current = true;
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [
      page,
      itemsPerPage,
      debouncedPatient,
      debouncedDrug,
      dateFrom,
      dateTo,
      handleAuthError,
    ],
  );

  useEffect(() => {
    void loadUsage();
  }, [loadUsage]);

  useReloadOnFocus(
    useCallback(() => {
      void loadUsage({ silent: true });
    }, [loadUsage]),
  );

  const clearFilters = () => {
    setPatientSearch('');
    setDrugSearch('');
    setDateFrom('');
    setDateTo('');
    setPage(1);
  };

  const openEdit = (row: UsageRow) => {
    setEditing(row);
    setEditUsed(String(Number(row.quantity)));
    setEditWasted(String(Number(row.wasted_quantity || 0)));
    setEditReason(row.wastage_reason || '');
    setEditNotes(row.notes || '');
  };

  const saveEdit = async () => {
    if (!editing || savingEdit) return;
    const used = Number(editUsed);
    const wasted = editWasted.trim() === '' ? 0 : Number(editWasted);
    if (!Number.isFinite(used) || used <= 0) {
      toast.error('Used quantity must be more than 0.');
      return;
    }
    if (!Number.isFinite(wasted) || wasted < 0) {
      toast.error('Wastage must be 0 or more.');
      return;
    }
    setSavingEdit(true);
    try {
      await pharmacyService.updateWardStockUsage(editing.id, {
        quantity: used,
        wasted_quantity: wasted,
        wastage_reason: editReason.trim(),
        notes: editNotes,
      });
      toast.success('Usage record updated. Stock batch adjusted.');
      setEditing(null);
      await loadUsage({ silent: true });
    } catch (err) {
      if (handleAuthError(err)) return;
      toast.error(err instanceof Error ? err.message : 'Failed to update usage record');
    } finally {
      setSavingEdit(false);
    }
  };

  const confirmUndo = async () => {
    if (!undoing || savingUndo) return;
    setSavingUndo(true);
    try {
      await pharmacyService.reverseWardStockUsage(undoing.id);
      toast.success('Usage record undone. Stock returned to batch.');
      setUndoing(null);
      await loadUsage({ silent: true });
    } catch (err) {
      if (handleAuthError(err)) return;
      toast.error(err instanceof Error ? err.message : 'Failed to undo usage record');
    } finally {
      setSavingUndo(false);
    }
  };

  return (
    <DashboardLayout>
      <div className="container mx-auto p-4 sm:p-6 space-y-4 sm:space-y-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold text-foreground flex items-center gap-3">
              <ClipboardList className="h-8 w-8 text-teal-500" />
              Ward Stock Usage
            </h1>
            <p className="text-muted-foreground mt-1">
              Saved Ward Care stock used for patients
            </p>
          </div>
          <div className="flex gap-2">
            <Button asChild variant="outline">
              <Link href="/nursing/inventory">
                <ArrowLeft className="h-4 w-4 mr-2" />
                Back to Ward Stock
              </Link>
            </Button>
          </div>
        </div>

        {/* Stats cards */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <Card>
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm text-muted-foreground">Total Records</p>
                  <p className="text-2xl sm:text-3xl font-bold text-teal-600">
                    {stats.totalRecords}
                  </p>
                </div>
                <ClipboardList className="h-6 w-6 text-teal-500" />
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm text-muted-foreground">Total Used</p>
                  <p className="text-2xl sm:text-3xl font-bold text-emerald-600">
                    {stats.totalUsed.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                  </p>
                </div>
                <TrendingUp className="h-6 w-6 text-emerald-500" />
              </div>
            </CardContent>
          </Card>
          <Card className={stats.totalWasted > 0 ? 'border-amber-200 dark:border-amber-800' : ''}>
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm text-muted-foreground">Total Wasted</p>
                  <p className="text-2xl sm:text-3xl font-bold text-amber-600">
                    {stats.totalWasted.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                  </p>
                </div>
                <AlertTriangle className="h-6 w-6 text-amber-500" />
              </div>
              {stats.totalWasted > 0 && (
                <p className="text-xs text-amber-600 mt-1">Stock discarded</p>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm text-muted-foreground">Patients</p>
                  <p className="text-2xl sm:text-3xl font-bold text-blue-600">
                    {stats.totalPatients}
                  </p>
                </div>
                <Users className="h-6 w-6 text-blue-500" />
              </div>
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardContent className="p-4">
            <div className="flex items-center justify-between gap-2 mb-3">
              <p className="text-sm font-medium text-foreground">Filters</p>
              <Button type="button" variant="ghost" size="sm" onClick={clearFilters}>
                Clear filters
              </Button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div>
                <Label>Patient</Label>
                <div className="relative mt-1">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input
                    placeholder="Name or patient ID"
                    value={patientSearch}
                    onChange={(e) => {
                      setPatientSearch(e.target.value);
                      setPage(1);
                    }}
                    className="pl-10"
                  />
                </div>
              </div>
              <div>
                <Label>Drug</Label>
                <Input
                  placeholder="Drug or generic name"
                  value={drugSearch}
                  onChange={(e) => {
                    setDrugSearch(e.target.value);
                    setPage(1);
                  }}
                  className="mt-1"
                />
              </div>
              <div>
                <Label>From date</Label>
                <Input
                  type="date"
                  value={dateFrom}
                  onChange={(e) => {
                    setDateFrom(e.target.value);
                    setPage(1);
                  }}
                  className="mt-1"
                />
              </div>
              <div>
                <Label>To date</Label>
                <Input
                  type="date"
                  value={dateTo}
                  onChange={(e) => {
                    setDateTo(e.target.value);
                    setPage(1);
                  }}
                  className="mt-1"
                />
              </div>
            </div>
          </CardContent>
        </Card>

        <div className="flex justify-between items-center gap-2 px-1">
          <p className="text-sm text-muted-foreground">
            Showing <span className="font-medium text-foreground">{rows.length}</span> of{' '}
            <span className="font-medium text-foreground">{count}</span> records
          </p>
          {refreshing && (
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" />
              Updating...
            </span>
          )}
        </div>

        <div className="space-y-3">
          {loading ? (
            <Card>
              <CardContent className="p-12 text-center">
                <Loader2 className="h-12 w-12 mx-auto mb-4 animate-spin text-muted-foreground" />
                <p className="text-muted-foreground">Loading usage records...</p>
              </CardContent>
            </Card>
          ) : error ? (
            <Card>
              <CardContent className="p-8 text-center text-muted-foreground">
                <AlertTriangle className="h-12 w-12 mx-auto mb-4 opacity-50" />
                <p className="text-red-600 dark:text-red-400">{error}</p>
                <Button
                  variant="outline"
                  className="mt-4"
                  onClick={() => void loadUsage()}
                >
                  Retry
                </Button>
              </CardContent>
            </Card>
          ) : rows.length === 0 ? (
            <Card>
              <CardContent className="py-12 text-center text-muted-foreground">
                <ClipboardList className="h-12 w-12 mx-auto mb-4 opacity-50" />
                <p className="font-medium mb-1">No usage records found</p>
                <p className="text-sm">Try adjusting your search or filters</p>
              </CardContent>
            </Card>
          ) : (
            rows.map((row) => {
              const used = Number(row.quantity);
              const wasted = Number(row.wasted_quantity || 0);
              return (
                <Card
                  key={row.id}
                  className={`border-l-4 hover:shadow-md transition-shadow ${
                    row.is_reversed
                      ? 'border-l-gray-300 opacity-70'
                      : 'border-l-teal-500'
                  }`}
                >
                  <CardContent className="py-3 px-4">
                    <div className="flex items-start gap-3">
                      <div
                        className={`w-9 h-9 rounded-full flex items-center justify-center flex-shrink-0 ${
                          row.is_reversed
                            ? 'bg-gray-100 dark:bg-gray-800'
                            : 'bg-teal-100 dark:bg-teal-900/30'
                        }`}
                      >
                        <Pill
                          className={`h-4 w-4 ${
                            row.is_reversed
                              ? 'text-gray-500'
                              : 'text-teal-600 dark:text-teal-400'
                          }`}
                        />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2 flex-wrap min-w-0">
                            <span className="font-semibold text-foreground truncate">
                              {row.medication_name}
                            </span>
                            <Badge variant="outline" className="text-[10px] px-1.5 py-0">
                              Used {used} {row.unit}
                            </Badge>
                            {wasted > 0 ? (
                              <Badge
                                variant="outline"
                                className="text-[10px] px-1.5 py-0 bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-300"
                              >
                                Wasted {wasted} {row.unit}
                              </Badge>
                            ) : null}
                            {row.is_reversed ? (
                              <Badge variant="outline" className="text-[10px] px-1.5 py-0">
                                Undone
                              </Badge>
                            ) : null}
                          </div>
                          <div className="flex items-center gap-0.5 flex-shrink-0">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-7 px-2 text-xs"
                              disabled={row.is_reversed}
                              onClick={() => openEdit(row)}
                              title="Edit usage record"
                            >
                              <Pencil className="h-3.5 w-3.5 sm:mr-1" />
                              <span className="hidden sm:inline">Edit</span>
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-7 px-2 text-xs text-destructive hover:text-destructive"
                              disabled={row.is_reversed}
                              onClick={() => setUndoing(row)}
                              title="Undo usage record"
                            >
                              <Undo2 className="h-3.5 w-3.5 sm:mr-1" />
                              <span className="hidden sm:inline">Undo</span>
                            </Button>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground mt-1">
                          <span>
                            <span className="font-medium text-foreground">
                              {row.patient_name}
                            </span>{' '}
                            <span>({row.patient_patient_id})</span>
                          </span>
                          <span>Batch {row.batch_number || '—'}</span>
                          {row.procedure_code ? <span>{row.procedure_code}</span> : null}
                        </div>
                        {row.wastage_reason ? (
                          <p className="text-xs text-muted-foreground mt-1">
                            <span className="font-medium text-foreground/80">
                              Wastage reason:
                            </span>{' '}
                            {row.wastage_reason}
                          </p>
                        ) : null}
                        {row.notes ? (
                          <p className="text-xs text-muted-foreground mt-1">
                            <span className="font-medium text-foreground/80">Notes:</span>{' '}
                            {row.notes}
                          </p>
                        ) : null}
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground mt-1">
                          <span>{formatDisplayDateTime(row.administered_at)}</span>
                          <span>{row.usage_id}</span>
                          <span>Given by {row.administered_by_name || '—'}</span>
                          {row.is_reversed && row.reversed_by_name ? (
                            <span>
                              Undone by {row.reversed_by_name}
                              {row.reversed_at
                                ? ` on ${formatDisplayDateTime(row.reversed_at)}`
                                : ''}
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              );
            })
          )}
        </div>

        {!loading && !error && count > 0 && (
          <Card className="p-4">
            <StandardPagination
              currentPage={page}
              totalItems={count}
              itemsPerPage={itemsPerPage}
              onPageChange={setPage}
              onItemsPerPageChange={setItemsPerPage}
              itemName="records"
            />
          </Card>
        )}
      </div>

      <Dialog
        open={editing != null}
        onOpenChange={(open) => {
          if (!open && !savingEdit) setEditing(null);
        }}
      >
        <DialogContent className={MODAL_SIZES.sm2}>
          <DialogHeader>
            <DialogTitle>Edit usage record</DialogTitle>
            <DialogDescription>
              {editing
                ? `${editing.usage_id} · ${editing.medication_name} · batch ${editing.batch_number || '—'}`
                : ''}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div>
              <Label>Used ({editing?.unit || 'units'})</Label>
              <Input
                type="number"
                min="0.01"
                step="any"
                value={editUsed}
                onChange={(e) => setEditUsed(e.target.value)}
                className="mt-1"
              />
            </div>
            <div>
              <Label>Wasted ({editing?.unit || 'units'})</Label>
              <Input
                type="number"
                min="0"
                step="any"
                value={editWasted}
                onChange={(e) => setEditWasted(e.target.value)}
                className="mt-1"
              />
            </div>
            <div>
              <Label>Wastage reason</Label>
              <Input
                value={editReason}
                onChange={(e) => setEditReason(e.target.value)}
                placeholder="e.g. Broken vial, spilled, expired"
                maxLength={200}
                className="mt-1"
              />
            </div>
            <div>
              <Label>Notes</Label>
              <Input
                value={editNotes}
                onChange={(e) => setEditNotes(e.target.value)}
                placeholder="Optional note"
                className="mt-1"
              />
            </div>
            <p className="text-xs text-muted-foreground">
              The batch stock changes by the difference between the old and new total (used + wasted).
            </p>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={savingEdit}
              onClick={() => setEditing(null)}
            >
              Cancel
            </Button>
            <Button type="button" disabled={savingEdit} onClick={() => void saveEdit()}>
              {savingEdit ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : null}
              Save changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={undoing != null}
        onOpenChange={(open) => {
          if (!open && !savingUndo) setUndoing(null);
        }}
      >
        <DialogContent className={MODAL_SIZES.xs}>
          <DialogHeader>
            <DialogTitle>Undo usage record</DialogTitle>
            <DialogDescription>
              This returns the used and wasted stock to the batch.
            </DialogDescription>
          </DialogHeader>
          {undoing ? (
            <div className="rounded-lg bg-muted/50 p-3 text-sm space-y-1">
              <p className="font-medium">
                {Number(undoing.quantity)} {undoing.unit} used,{' '}
                {Number(undoing.wasted_quantity || 0)} {undoing.unit} wasted
              </p>
              <p className="text-muted-foreground">
                {undoing.medication_name} · batch {undoing.batch_number || '—'} ·{' '}
                {undoing.patient_name}
              </p>
              <p className="text-xs text-muted-foreground">
                {Number(undoing.quantity) + Number(undoing.wasted_quantity || 0)}{' '}
                {undoing.unit} will return to stock.
              </p>
            </div>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={savingUndo}
              onClick={() => setUndoing(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={savingUndo}
              onClick={() => void confirmUndo()}
            >
              {savingUndo ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : null}
              Undo record
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </DashboardLayout>
  );
}
