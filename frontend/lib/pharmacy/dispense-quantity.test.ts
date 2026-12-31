import { describe, expect, it } from "vitest";
import {
  canChoosePrescriptionQuantityEntryMode,
  formatInventoryStockDisplay,
  formatPackDisplay,
  getDefaultQuantityEntryModeForPrescription,
  getPrescriptionDispenseMode,
  toInventoryUnits,
} from "./dispense-quantity";

describe("prescription dispense quantity", () => {
  const capsuleMed = {
    unit: "capsule",
    pack_size: 10,
    dispense_mode: "pack_only" as const,
  };

  it("promotes pack_only capsule stock to pack_or_units for Rx", () => {
    expect(getPrescriptionDispenseMode(capsuleMed, "capsule")).toBe("pack_or_units");
    expect(canChoosePrescriptionQuantityEntryMode(capsuleMed, "capsule")).toBe(true);
  });

  it("defaults prescription entry to units for tablet/capsule lines", () => {
    expect(
      getDefaultQuantityEntryModeForPrescription("pack_only", {
        medication: capsuleMed,
        prescribedUnit: "capsule",
      })
    ).toBe("units");
  });

  it("converts display quantity in units without multiplying pack size", () => {
    expect(
      toInventoryUnits(3, capsuleMed, "units", { prescribedUnit: "capsule" })
    ).toBe(3);
  });

  it("still defaults to pack for bottle stock in prescription context", () => {
    const bottleMed = { unit: "bottle", pack_size: 100, dispense_mode: "pack_only" as const };
    expect(getPrescriptionDispenseMode(bottleMed, "ml")).toBe("pack_only");
    expect(
      getDefaultQuantityEntryModeForPrescription("pack_only", {
        medication: bottleMed,
        prescribedUnit: "ml",
      })
    ).toBe("pack");
  });

  it("formats pack display with singular and plural pack labels", () => {
    expect(formatPackDisplay(10, 10)).toBe("1 pack (10 units)");
    expect(formatPackDisplay(20, 10)).toBe("2 packs (20 units)");
  });

  it("formats inventory stock with packs and unit label", () => {
    expect(formatInventoryStockDisplay(9000, 10, "capsule")).toBe(
      "900 packs (9,000 capsules)"
    );
    expect(formatInventoryStockDisplay(9005, 10, "capsule")).toBe(
      "9,005 capsules (900 packs + 5 loose)"
    );
    expect(formatInventoryStockDisplay(50, 1, "tablet")).toBe("50 tablets");
  });
});
