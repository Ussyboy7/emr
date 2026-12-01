import { describe, expect, it } from 'vitest';
import {
  executeDispenseRequests,
  resolveDispenseLines,
  type DispenseLineRequest,
} from './dispense-flow';

const batches = [
  { id: 'small-earlier', quantity: 7, expiryDate: '2027-01-01' },
  { id: 'enough-later', quantity: 4200, expiryDate: '2028-01-01' },
  { id: 'enough-earlier', quantity: 280, expiryDate: '2027-06-01' },
];

const line = (
  id: string,
  name: string,
  requestedStockQuantity: number,
  selectedBatchId?: string,
  remainingQuantity = requestedStockQuantity,
  stock = batches,
): DispenseLineRequest => ({
  id,
  name,
  requestedStockQuantity,
  coverageQuantity: requestedStockQuantity,
  remainingQuantity,
  unit: 'tablet',
  selectedBatchId,
  batches: stock,
});

describe('resolveDispenseLines', () => {
  it('replaces a selected batch that cannot cover quantity with a sufficient batch', () => {
    const result = resolveDispenseLines([
      line('natrilix', 'Natrilix SR 1.5mg', 30, 'small-earlier'),
    ]);

    expect(result.errors).toEqual([]);
    expect(result.lines.map(({ id, batchId }) => ({ id, batchId }))).toEqual([
      { id: 'natrilix', batchId: 'enough-earlier' },
    ]);
  });

  it('keeps a sufficient selected batch instead of switching to an earlier expiring one', () => {
    const result = resolveDispenseLines([
      line('natrilix', 'Natrilix SR 1.5mg', 30, 'enough-later'),
    ]);

    expect(result.errors).toEqual([]);
    expect(result.lines[0].batchId).toBe('enough-later');
  });

  it('validates every selected line and reports each line without a sufficient batch', () => {
    const result = resolveDispenseLines([
      line('natrilix', 'Natrilix SR 1.5mg', 30, 'small-earlier'),
      line('metformin', 'Metformin 1000mg', 60, undefined, 60, [
        { id: 'single-unit', quantity: 1, expiryDate: '2028-01-01' },
      ]),
    ]);

    expect(result.lines).toHaveLength(1);
    expect(result.errors).toEqual([
      {
        id: 'metformin',
        name: 'Metformin 1000mg',
        message: 'No single stock batch can cover 60 tablets.',
      },
    ]);
  });

  it('rejects dispensing more clinical quantity than the prescription has remaining', () => {
    const result = resolveDispenseLines([
      line('metformin', 'Metformin 1000mg', 30, 'enough-earlier', 20),
    ]);

    expect(result.lines).toEqual([]);
    expect(result.errors).toEqual([
      {
        id: 'metformin',
        name: 'Metformin 1000mg',
        message: 'Requested coverage exceeds the remaining prescribed quantity (20 tablets).',
      },
    ]);
  });
});

describe('executeDispenseRequests', () => {
  it('continues after a line fails and reports exact succeeded and failed lines', async () => {
    const requests = [
      { id: 'natrilix', name: 'Natrilix SR 1.5mg' },
      { id: 'metformin', name: 'Metformin 1000mg' },
      { id: 'amoxil', name: 'Amoxil 500mg' },
    ];
    const called: string[] = [];

    const result = await executeDispenseRequests(requests, async ({ id }) => {
      called.push(id);
      if (id === 'metformin') throw new Error('Insufficient stock');
      return `dispense-${id}`;
    });

    expect(called).toEqual(['natrilix', 'metformin', 'amoxil']);
    expect(result.successes).toEqual([
      { id: 'natrilix', name: 'Natrilix SR 1.5mg', value: 'dispense-natrilix' },
      { id: 'amoxil', name: 'Amoxil 500mg', value: 'dispense-amoxil' },
    ]);
    expect(result.failures).toEqual([
      { id: 'metformin', name: 'Metformin 1000mg', message: 'Insufficient stock' },
    ]);
  });
});
