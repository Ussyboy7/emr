export type WardStockUsageLine = {
  key: string;
  medicationId: number | null;
  medicationName: string;
  unit: string;
  inventoryItemId: number | null;
  batchNumber: string;
  expiryDate: string;
  available: number;
  quantity: string;
  wastedQuantity: string;
  wastageReason: string;
};

export type WardStockUsagePayload = {
  inventory_item: number;
  quantity: number;
  wasted_quantity: number;
  wastage_reason?: string;
};

let lineCounter = 0;

export function createWardStockLine(): WardStockUsageLine {
  lineCounter += 1;
  return {
    key: `ws-${Date.now()}-${lineCounter}`,
    medicationId: null,
    medicationName: '',
    unit: '',
    inventoryItemId: null,
    batchNumber: '',
    expiryDate: '',
    available: 0,
    quantity: '',
    wastedQuantity: '',
    wastageReason: '',
  };
}

/** True when the line has no drug chosen yet and can be ignored. */
export function isBlankWardStockLine(line: WardStockUsageLine): boolean {
  return line.medicationId == null && line.inventoryItemId == null && !line.quantity.trim();
}

export function wardStockLineTotal(line: WardStockUsageLine): number {
  const used = Number(line.quantity);
  const wasted = Number(line.wastedQuantity || 0);
  return (Number.isFinite(used) ? used : 0) + (Number.isFinite(wasted) ? wasted : 0);
}

export function validateWardStockLines(lines: WardStockUsageLine[]): string | null {
  for (const line of lines) {
    if (isBlankWardStockLine(line)) continue;
    if (line.medicationId == null) return 'Select a Ward Care item for each stock line.';
    if (line.inventoryItemId == null) return `Select a batch for ${line.medicationName || 'the item'}.`;
    const qty = Number(line.quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      return `Enter a quantity more than 0 for ${line.medicationName || 'the item'}.`;
    }
    const wastedRaw = line.wastedQuantity.trim();
    const wasted = wastedRaw === '' ? 0 : Number(wastedRaw);
    if (!Number.isFinite(wasted) || wasted < 0) {
      return `Enter a valid wastage (0 or more) for ${line.medicationName || 'the item'}.`;
    }
    if (qty + wasted > line.available) {
      return `Not enough stock for ${line.medicationName}. Needed: ${qty + wasted} ${line.unit}. Available: ${line.available} ${line.unit}.`;
    }
  }
  return null;
}

export function toWardStockUsagePayload(
  lines: WardStockUsageLine[],
): WardStockUsagePayload[] {
  return lines
    .filter((line) => !isBlankWardStockLine(line))
    .map((line) => ({
      inventory_item: Number(line.inventoryItemId),
      quantity: Number(line.quantity),
      wasted_quantity: line.wastedQuantity.trim() === '' ? 0 : Number(line.wastedQuantity),
      wastage_reason:
        (line.wastedQuantity.trim() === '' ? 0 : Number(line.wastedQuantity)) > 0
          ? line.wastageReason.trim()
          : '',
    }));
}
