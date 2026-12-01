import { describe, expect, it } from 'vitest';
import { getPrescriptionQueuePartialActionLabel } from './prescription-queue-action';

describe('getPrescriptionQueuePartialActionLabel', () => {
  it('shows Resume dispense when an active medication line remains', () => {
    expect(
      getPrescriptionQueuePartialActionLabel([
        { quantity: 10, dispensed_quantity: 10 },
        { quantity: 7, dispensed_quantity: 0 },
        { quantity: 5, dispensed_quantity: 0, prescribing_record_only: true },
      ]),
    ).toBe('Resume dispense');
  });

  it('shows Mark Complete only when every active line is fully accounted for', () => {
    expect(
      getPrescriptionQueuePartialActionLabel([
        { quantity: 10, dispensed_quantity: 10 },
        { quantity: 7, dispensed_quantity: 8 },
        { quantity: 5, dispensed_quantity: 0, prescribing_record_only: true },
      ]),
    ).toBe('Mark Complete');
  });
});
