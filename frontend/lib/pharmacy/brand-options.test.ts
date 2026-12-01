import { describe, expect, it } from 'vitest';
import { mergeBrandOptions, type DispensableBrand } from './brand-options';

const catalogue = [
  { id: 384, name: 'Arthrotec 75mg', strength: '75mg', form: 'tablet', unit: 'tablet' },
  { id: 595, name: 'Voltaren SR 100mg', strength: '100mg', form: 'tablet', unit: 'tablet' },
];

const stocked = (overrides: Partial<DispensableBrand> = {}): DispensableBrand => ({
  id: '595',
  name: 'Voltaren SR 100mg',
  strength: '100mg',
  dosageForm: 'tablet',
  unit: 'tablet',
  type: 'brand',
  stock: 40,
  expiryDate: '2027-05-01',
  daysToExpiry: 120,
  unitPrice: 0,
  isNearExpiry: false,
  ...overrides,
});

describe('mergeBrandOptions', () => {
  it('keeps catalogue brands that have no dispensary stock', () => {
    const merged = mergeBrandOptions([], catalogue);

    expect(merged.map(({ id, name, stock }) => ({ id, name, stock }))).toEqual([
      { id: '384', name: 'Arthrotec 75mg', stock: 0 },
      { id: '595', name: 'Voltaren SR 100mg', stock: 0 },
    ]);
  });

  it('overlays stock and expiry onto the catalogue entry without duplicating it', () => {
    const merged = mergeBrandOptions([stocked()], catalogue);

    expect(merged).toHaveLength(2);
    const voltaren = merged.find((option) => option.id === '595');
    expect(voltaren).toMatchObject({
      name: 'Voltaren SR 100mg',
      stock: 40,
      expiryDate: '2027-05-01',
    });
    expect(merged.find((option) => option.id === '384')?.stock).toBe(0);
  });

  it('lists in-stock brands before out-of-stock ones', () => {
    const merged = mergeBrandOptions([stocked()], catalogue);

    expect(merged.map((option) => option.id)).toEqual(['595', '384']);
  });

  it('keeps a stocked brand that is missing from the catalogue response', () => {
    const merged = mergeBrandOptions(
      [stocked({ id: '999', name: 'Unlisted Brand', stock: 12 })],
      catalogue,
    );

    expect(merged.find((option) => option.id === '999')).toMatchObject({
      name: 'Unlisted Brand',
      stock: 12,
    });
  });
});
