import { describe, expect, it } from "vitest";

import {
  dedupeGenerics,
  dosageFamily,
  getSubstitutionFormConflict,
  hasDispensableStock,
  isSameTherapeuticClass,
} from "./substitute-options";

describe("dedupeGenerics", () => {
  it("collapses separator and spacing variants of the same presentation", () => {
    const rows = dedupeGenerics([
      { name: "Amoxicillin + clavulanic Acid", strength: "", dosage_form: "Tablet" },
      { name: "Amoxicillin/Clavulanic Acid", strength: "", dosage_form: "Tablet" },
      { name: "Amoxicillin + clavulanic Acid 625mg", strength: "625mg", dosage_form: "Tablet" },
    ]);
    expect(rows).toHaveLength(2);
  });

  it("keeps the stocked duplicate", () => {
    const rows = dedupeGenerics([
      { name: "Amlodipine/Valsartan", strength: "10mg/160mg", available_stock: 0 },
      { name: "Amlodipine / Valsartan", strength: "10mg/160mg", available_stock: 42 },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].available_stock).toBe(42);
  });
});

describe("availability", () => {
  it("treats only positive stock as dispensable", () => {
    expect(hasDispensableStock({ available_stock: 3 })).toBe(true);
    expect(hasDispensableStock({ available_stock: "0" })).toBe(false);
    expect(hasDispensableStock({})).toBe(false);
  });
});

describe("dosage form compatibility", () => {
  it("allows tablet to capsule", () => {
    expect(getSubstitutionFormConflict("tablet", "Tablet", "capsule", "Capsule")).toBeNull();
  });

  it("blocks tablet to syrup", () => {
    expect(getSubstitutionFormConflict("tablet", "Tablet", "ml", "Syrup")).toMatch(
      /Cannot substitute/,
    );
  });

  it("does not treat an injection solution as oral liquid", () => {
    expect(dosageFamily("Injection solution")).toBe("injection");
    expect(getSubstitutionFormConflict("tablet", "Tablet", "ml", "Injection solution")).toMatch(
      /Cannot substitute/,
    );
  });

  it("allows unknown catalogue forms", () => {
    expect(getSubstitutionFormConflict("tablet", "Tablet", "", "")).toBeNull();
  });
});

describe("isSameTherapeuticClass", () => {
  const origin = {
    name: "Diclofenac/Misoprostol",
    active_ingredient: "Diclofenac + Misoprostol",
    category: "NSAID with GI Protection",
  };

  it("matches a single ingredient of a combination", () => {
    expect(
      isSameTherapeuticClass(origin, {
        name: "Diclofenac",
        active_ingredient: "Diclofenac",
        category: "NSAID/Analgesic",
      }),
    ).toBe(true);
  });

  it("rejects an unrelated drug", () => {
    expect(
      isSameTherapeuticClass(origin, {
        name: "Albendazole",
        active_ingredient: "Albendazole",
        category: "Anthelmintics",
      }),
    ).toBe(false);
  });

  it("matches by category when ingredients are written differently", () => {
    expect(
      isSameTherapeuticClass(
        { name: "Amoxicillin", category: "Antibiotics" },
        { name: "Clarithromycin", category: "Antibiotics" },
      ),
    ).toBe(true);
  });
});
