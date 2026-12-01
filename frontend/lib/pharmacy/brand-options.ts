export interface DispensableBrand {
  id: string;
  name: string;
  strength: string;
  dosageForm?: string;
  unit?: string;
  packSize?: number;
  route?: string;
  type: 'brand';
  stock: number;
  expiryDate: string;
  daysToExpiry: number;
  unitPrice: number;
  isNearExpiry: boolean;
}

export type StockedBrandRow = Omit<DispensableBrand, 'type' | 'stock'> & {
  stock: number | null;
};

export interface BrandCatalogueEntry {
  id: number | string;
  name: string;
  strength?: string | null;
  form?: string | null;
  dosage_form?: string | null;
  unit?: string | null;
  pack_size?: number | string | null;
  route?: string | null;
}

const emptyBrand = (id: string): DispensableBrand => ({
  id,
  name: '',
  strength: '',
  type: 'brand',
  stock: 0,
  expiryDate: '',
  daysToExpiry: 0,
  unitPrice: 0,
  isNearExpiry: false,
});

/**
 * Brands for the selected generic: the catalogue defines what exists, dispensary
 * stock decides what is dispensable. Out-of-stock brands stay visible (stock 0)
 * so the UI can distinguish "no brand" from "no stock".
 */
export function mergeBrandOptions(
  stocked: StockedBrandRow[],
  catalogue: BrandCatalogueEntry[],
): DispensableBrand[] {
  const byId = new Map<string, DispensableBrand>();

  for (const entry of catalogue) {
    const id = String(entry.id);
    const packSize = Number(entry.pack_size);
    byId.set(id, {
      ...emptyBrand(id),
      name: entry.name || '',
      strength: entry.strength || '',
      dosageForm: entry.form || entry.dosage_form || '',
      unit: entry.unit || '',
      packSize: Number.isFinite(packSize) && packSize > 0 ? packSize : undefined,
      route: entry.route || '',
    });
  }

  for (const row of stocked) {
    const id = String(row.id);
    const stock = Number(row.stock) || 0;
    const catalogueEntry = byId.get(id);
    byId.set(
      id,
      catalogueEntry
        ? {
            ...catalogueEntry,
            stock,
            expiryDate: row.expiryDate || '',
            daysToExpiry: row.daysToExpiry ?? 0,
            unitPrice: row.unitPrice ?? 0,
            isNearExpiry: row.isNearExpiry ?? false,
          }
        : { ...row, id, stock, type: 'brand' },
    );
  }

  return [...byId.values()].sort((a, b) => {
    const stockDifference = b.stock - a.stock;
    if (stockDifference !== 0) return stockDifference;
    return a.name.localeCompare(b.name);
  });
}
