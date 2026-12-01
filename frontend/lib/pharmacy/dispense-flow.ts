export interface DispenseBatchCandidate {
  id: string;
  quantity: number;
  expiryDate?: string | null;
  receivedDate?: string | null;
}

export interface DispenseLineRequest {
  id: string;
  name: string;
  requestedStockQuantity: number;
  coverageQuantity: number;
  remainingQuantity: number;
  unit: string;
  selectedBatchId?: string;
  batches: DispenseBatchCandidate[];
}

export interface ResolvedDispenseLine extends DispenseLineRequest {
  batchId: string;
}

export interface DispenseLineValidationError {
  id: string;
  name: string;
  message: string;
}

export interface LooseBatchCandidate {
  id?: string | number | null;
  quantity?: number | string | null;
  expiryDate?: string | null;
  receivedDate?: string | null;
}

/** Normalize inventory/receipt batch shapes into candidates the dispense flow can compare. */
export function toBatchCandidates(batches: LooseBatchCandidate[]): DispenseBatchCandidate[] {
  return batches
    .map((batch) => ({
      id: batch.id == null ? '' : String(batch.id),
      quantity: Number(batch.quantity || 0),
      expiryDate: batch.expiryDate ?? null,
      receivedDate: batch.receivedDate ?? null,
    }))
    .filter((batch) => batch.id.length > 0);
}

/**
 * Single source of truth for batch preselection: FEFO order, requiring one batch
 * to cover the full requested quantity. Keeps a still-adequate selection.
 */
export function findCoveringBatch(
  batches: DispenseBatchCandidate[],
  requestedQuantity: number,
  selectedBatchId?: string,
): string | undefined {
  const ordered = [...batches].sort((a, b) => {
    const expiryA = a.expiryDate || '9999-12-31';
    const expiryB = b.expiryDate || '9999-12-31';
    if (expiryA !== expiryB) return expiryA.localeCompare(expiryB);
    return (a.receivedDate || '').localeCompare(b.receivedDate || '');
  });
  const selected = ordered.find((batch) => batch.id === selectedBatchId);
  if (selected && selected.quantity >= requestedQuantity) return selected.id;
  return ordered.find((batch) => batch.quantity >= requestedQuantity)?.id;
}

export function resolveDispenseLines(lines: DispenseLineRequest[]): {
  lines: ResolvedDispenseLine[];
  errors: DispenseLineValidationError[];
} {
  const resolved: ResolvedDispenseLine[] = [];
  const errors: DispenseLineValidationError[] = [];

  for (const line of lines) {
    if (line.requestedStockQuantity <= 0 || line.coverageQuantity <= 0) {
      errors.push({ id: line.id, name: line.name, message: 'Enter a quantity greater than zero.' });
      continue;
    }
    if (line.coverageQuantity > line.remainingQuantity) {
      errors.push({
        id: line.id,
        name: line.name,
        message: `Requested coverage exceeds the remaining prescribed quantity (${line.remainingQuantity} ${line.unit}${line.remainingQuantity === 1 || line.unit.endsWith('s') ? '' : 's'}).`,
      });
      continue;
    }

    const batchId = findCoveringBatch(
      line.batches,
      line.requestedStockQuantity,
      line.selectedBatchId,
    );

    if (!batchId) {
      errors.push({
        id: line.id,
        name: line.name,
        message: `No single stock batch can cover ${line.requestedStockQuantity} ${line.unit}${line.requestedStockQuantity === 1 || line.unit.endsWith('s') ? '' : 's'}.`,
      });
      continue;
    }

    resolved.push({ ...line, batchId });
  }

  return { lines: resolved, errors };
}

export interface DispenseRequestLine {
  id: string;
  name: string;
}

export async function executeDispenseRequests<T, R>(
  lines: T[],
  dispense: (line: T) => Promise<R>,
): Promise<{
  successes: Array<{ id: string; name: string; value: R }>;
  failures: Array<{ id: string; name: string; message: string }>;
}> {
  const successes: Array<{ id: string; name: string; value: R }> = [];
  const failures: Array<{ id: string; name: string; message: string }> = [];

  for (const line of lines) {
    const { id, name } = line as T & DispenseRequestLine;
    try {
      const value = await dispense(line);
      successes.push({ id, name, value });
    } catch (error) {
      failures.push({
        id,
        name,
        message: error instanceof Error ? error.message : String(error || 'Unknown error'),
      });
    }
  }

  return { successes, failures };
}
