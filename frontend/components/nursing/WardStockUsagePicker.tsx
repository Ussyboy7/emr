'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { pharmacyService } from '@/lib/services';
import { PHARMACY_LOCATIONS } from '@/lib/constants/pharmacy-locations';
import {
  createWardStockLine,
  wardStockLineTotal,
  type WardStockUsageLine,
} from '@/lib/nursing/ward-stock-usage';

type WardItem = {
  id: number;
  name: string;
  unit: string;
  strength?: string;
  available: number;
};

type WardBatch = {
  id: number;
  batch_number: string;
  expiry_date: string;
  quantity: number;
  unit: string;
};

type Props = {
  lines: WardStockUsageLine[];
  onChange: (lines: WardStockUsageLine[]) => void;
};

export function WardStockUsagePicker({ lines, onChange }: Props) {
  const [items, setItems] = useState<WardItem[]>([]);
  const [loadingItems, setLoadingItems] = useState(true);
  const [search, setSearch] = useState('');
  const [loadingLineKey, setLoadingLineKey] = useState<string | null>(null);
  const batchesCache = useRef<Record<number, WardBatch[]>>({});

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await pharmacyService.getWardStockSummary({
          location: PHARMACY_LOCATIONS.WARD_CARE,
          page_size: 200,
        });
        if (!active) return;
        const rows = (res.results || [])
          .map((m) => ({
            id: m.id,
            name: m.name,
            unit: m.unit || '',
            strength: m.strength || '',
            available: Number(m.store_quantity ?? 0),
          }))
          .filter((m) => m.available > 0)
          .sort((a, b) => a.name.localeCompare(b.name));
        setItems(rows);
      } catch (err) {
        console.error('Failed to load Ward Care stock:', err);
      } finally {
        if (active) setLoadingItems(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        (m.strength || '').toLowerCase().includes(q),
    );
  }, [items, search]);

  const loadBatches = useCallback(async (medicationId: number): Promise<WardBatch[]> => {
    const cached = batchesCache.current[medicationId];
    if (cached) return cached;
    const res = await pharmacyService.getInventory({
      medication: String(medicationId),
      location: PHARMACY_LOCATIONS.WARD_CARE,
      page_size: 100,
    });
    const batches: WardBatch[] = (res.results || [])
      .map((item: any) => ({
        id: Number(item.id),
        batch_number: String(item.batch_number || ''),
        expiry_date: String(item.expiry_date || ''),
        quantity: Number(item.quantity ?? 0),
        unit: String(item.unit || item.medication?.unit || ''),
      }))
      .filter((b: WardBatch) => b.quantity > 0)
      .sort((a: WardBatch, b: WardBatch) =>
        a.expiry_date.localeCompare(b.expiry_date),
      );
    batchesCache.current[medicationId] = batches;
    return batches;
  }, []);

  const updateLine = (key: string, patch: Partial<WardStockUsageLine>) => {
    onChange(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  };

  const handleMedicationChange = async (key: string, value: string) => {
    const id = Number(value);
    const item = items.find((m) => m.id === id);
    setLoadingLineKey(key);
    try {
      const batches = await loadBatches(id);
      const first = batches[0];
      updateLine(key, {
        medicationId: id,
        medicationName: item?.name || '',
        unit: item?.unit || first?.unit || '',
        inventoryItemId: first?.id ?? null,
        batchNumber: first?.batch_number ?? '',
        expiryDate: first?.expiry_date ?? '',
        available: first?.quantity ?? 0,
      });
    } catch (err) {
      console.error('Failed to load Ward Care batches:', err);
      updateLine(key, {
        medicationId: id,
        medicationName: item?.name || '',
        unit: item?.unit || '',
        inventoryItemId: null,
        batchNumber: '',
        expiryDate: '',
        available: 0,
      });
    } finally {
      setLoadingLineKey((cur) => (cur === key ? null : cur));
    }
  };

  const handleBatchChange = (line: WardStockUsageLine, value: string) => {
    if (line.medicationId == null) return;
    const batches = batchesCache.current[line.medicationId] || [];
    const batch = batches.find((b) => b.id === Number(value));
    if (!batch) return;
    updateLine(line.key, {
      inventoryItemId: batch.id,
      batchNumber: batch.batch_number,
      expiryDate: batch.expiry_date,
      available: batch.quantity,
      unit: batch.unit || line.unit,
    });
  };

  return (
    <div className="space-y-3 rounded-lg border border-border p-4">
      <div>
        <p className="text-sm font-medium">Ward Care stock used</p>
        <p className="text-xs text-muted-foreground">
          Pick the item and batch. Used quantity plus wastage is deducted from
          Ward Care stock when you save.
        </p>
      </div>

      {loadingItems ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading Ward Care stock...
        </div>
      ) : items.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No Ward Care stock is available.
        </p>
      ) : (
        <>
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search Ward Care stock"
          />
          {lines.map((line, index) => {
            const batches =
              line.medicationId != null
                ? batchesCache.current[line.medicationId] || []
                : [];
            const isLoadingBatches = loadingLineKey === line.key;
            const totalToDeduct = wardStockLineTotal(line);
            return (
              <div
                key={line.key}
                className="grid grid-cols-12 gap-2 items-end rounded-md bg-muted/40 p-2"
              >
                <div className="col-span-12 sm:col-span-4 space-y-1">
                  <Label className="text-xs">Item {index + 1} *</Label>
                  <Select
                    value={line.medicationId != null ? String(line.medicationId) : ''}
                    onValueChange={(v) => void handleMedicationChange(line.key, v)}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Select item" />
                    </SelectTrigger>
                    <SelectContent>
                      {filteredItems.map((m) => (
                        <SelectItem key={m.id} value={String(m.id)}>
                          {m.name}
                          {m.strength ? ` ${m.strength}` : ''} ({m.available}{' '}
                          {m.unit})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="col-span-12 sm:col-span-3 space-y-1">
                  <Label className="text-xs">Batch *</Label>
                  <Select
                    value={
                      line.inventoryItemId != null
                        ? String(line.inventoryItemId)
                        : ''
                    }
                    onValueChange={(v) => handleBatchChange(line, v)}
                    disabled={
                      line.medicationId == null || isLoadingBatches || batches.length === 0
                    }
                  >
                    <SelectTrigger>
                      <SelectValue
                        placeholder={
                          isLoadingBatches
                            ? 'Loading...'
                            : batches.length === 0
                              ? 'No batch in stock'
                              : 'Select batch'
                        }
                      />
                    </SelectTrigger>
                    <SelectContent>
                      {batches.map((b) => (
                        <SelectItem key={b.id} value={String(b.id)}>
                          {b.batch_number} — exp {b.expiry_date} ({b.quantity}{' '}
                          {b.unit})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="col-span-4 sm:col-span-2 space-y-1">
                  <Label className="text-xs">Used *</Label>
                  <Input
                    type="number"
                    min="0.01"
                    step="any"
                    max={line.available || undefined}
                    value={line.quantity}
                    onChange={(e) =>
                      updateLine(line.key, { quantity: e.target.value })
                    }
                    placeholder={line.available ? `Max ${line.available}` : 'Qty'}
                  />
                </div>
                <div className="col-span-4 sm:col-span-2 space-y-1">
                  <Label className="text-xs">Wasted</Label>
                  <Input
                    type="number"
                    min="0"
                    step="any"
                    max={line.available || undefined}
                    value={line.wastedQuantity}
                    onChange={(e) =>
                      updateLine(line.key, { wastedQuantity: e.target.value })
                    }
                    placeholder="0"
                  />
                </div>
                <div className="col-span-4 sm:col-span-1 flex justify-end">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => onChange(lines.filter((l) => l.key !== line.key))}
                    aria-label="Remove stock line"
                  >
                    <Trash2 className="h-4 w-4 text-destructive" />
                  </Button>
                </div>
                {Number(line.wastedQuantity || 0) > 0 ? (
                  <div className="col-span-12 space-y-1">
                    <Label className="text-xs">Wastage reason</Label>
                    <Input
                      value={line.wastageReason}
                      onChange={(e) =>
                        updateLine(line.key, { wastageReason: e.target.value })
                      }
                      placeholder="e.g. Broken vial, spilled, expired"
                      maxLength={200}
                    />
                  </div>
                ) : null}
                {line.batchNumber ? (
                  <p className="col-span-12 text-xs text-muted-foreground">
                    Available in batch {line.batchNumber}: {line.available}{' '}
                    {line.unit}
                    {totalToDeduct > 0 ? ` • Total to deduct: ${totalToDeduct} ${line.unit}` : ''}
                  </p>
                ) : null}
              </div>
            );
          })}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onChange([...lines, createWardStockLine()])}
          >
            <Plus className="h-4 w-4 mr-1" />
            Add item
          </Button>
        </>
      )}
    </div>
  );
}
