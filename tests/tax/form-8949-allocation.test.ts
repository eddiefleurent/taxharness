import { describe, expect, it } from "vitest";
import { allocateForm8949Lots } from "../../src/export/federal/capital-form-amounts.js";
import type { CapitalLot } from "../../src/tax/core/schemas.js";

function makeLot(overrides: Partial<CapitalLot> & { id: string; proceedsCents: number; costBasisCents: number }): CapitalLot {
  return {
    source: "1099-b",
    broker: "Broker",
    description: overrides.id,
    term: "short",
    covered: true,
    washSaleDisallowedCents: 0,
    ...overrides,
  };
}

describe("allocateForm8949Lots", () => {
  it("returns an empty array for empty inputs in both rounding modes", () => {
    expect(allocateForm8949Lots([], "wholeDollar")).toEqual([]);
    expect(allocateForm8949Lots([], "cents")).toEqual([]);
  });

  it("preserves exact ColumnCents, box ordering, and original lotIndex in cents mode", () => {
    const lots: CapitalLot[] = [
      makeLot({ id: "crypto-g", source: "crypto", term: "short", covered: true, proceedsCents: 10_040, costBasisCents: 5_025 }),
      makeLot({
        id: "stock-d",
        source: "1099-b",
        term: "long",
        covered: true,
        proceedsCents: 20_070,
        costBasisCents: 12_030,
        adjustmentCents: -150,
        adjustmentCode: "B",
      }),
      makeLot({
        id: "stock-a",
        source: "1099-b",
        term: "short",
        covered: true,
        proceedsCents: 10_040,
        costBasisCents: 15_015,
        washSaleDisallowedCents: 245,
      }),
    ];

    const allocated = allocateForm8949Lots(lots, "cents");

    expect(allocated.map((entry) => ({ lotIndex: entry.lotIndex, box: entry.box, id: entry.lot.id }))).toEqual([
      { lotIndex: 2, box: "A", id: "stock-a" },
      { lotIndex: 0, box: "G", id: "crypto-g" },
      { lotIndex: 1, box: "D", id: "stock-d" },
    ]);
    expect(allocated[0]?.amount).toEqual({ proceedsCents: 10_040, basisCents: 15_015, adjustmentCents: 245, gainLossCents: -4_730 });
    expect(allocated[1]?.amount).toEqual({ proceedsCents: 10_040, basisCents: 5_025, adjustmentCents: 0, gainLossCents: 5_015 });
    expect(allocated[2]?.amount).toEqual({ proceedsCents: 20_070, basisCents: 12_030, adjustmentCents: -150, gainLossCents: 7_890 });
  });

  it("allocates whole dollars across multi-box groups while preserving original lotIndex and box order", () => {
    const lots: CapitalLot[] = [
      makeLot({ id: "g-first", source: "crypto", term: "short", covered: true, proceedsCents: 1_040, costBasisCents: 540 }),
      makeLot({ id: "a-first", source: "1099-b", term: "short", covered: true, proceedsCents: 1_040, costBasisCents: 540 }),
      makeLot({ id: "g-second", source: "crypto", term: "short", covered: true, proceedsCents: 1_040, costBasisCents: 540 }),
      makeLot({ id: "a-second", source: "1099-b", term: "short", covered: true, proceedsCents: 1_040, costBasisCents: 540 }),
    ];

    const allocated = allocateForm8949Lots(lots, "wholeDollar");

    expect(allocated.map((entry) => ({ lotIndex: entry.lotIndex, box: entry.box, id: entry.lot.id }))).toEqual([
      { lotIndex: 1, box: "A", id: "a-first" },
      { lotIndex: 3, box: "A", id: "a-second" },
      { lotIndex: 0, box: "G", id: "g-first" },
      { lotIndex: 2, box: "G", id: "g-second" },
    ]);

    for (const entry of allocated) {
      expect(entry.amount.proceedsCents % 100).toBe(0);
      expect(entry.amount.basisCents % 100).toBe(0);
      expect(entry.amount.adjustmentCents % 100).toBe(0);
      expect(entry.amount.gainLossCents).toBe(entry.amount.proceedsCents - entry.amount.basisCents + entry.amount.adjustmentCents);
    }

    const totalProceeds = allocated.reduce((sum, entry) => sum + entry.amount.proceedsCents, 0);
    const totalBasis = allocated.reduce((sum, entry) => sum + entry.amount.basisCents, 0);
    const totalGain = allocated.reduce((sum, entry) => sum + entry.amount.gainLossCents, 0);
    expect(totalProceeds).toBe(4_200);
    expect(totalBasis).toBe(2_200);
    expect(totalGain).toBe(2_000);
  });

  it("allocates negative and mixed adjustments in wholeDollar mode without losing cents conservation", () => {
    const lots: CapitalLot[] = [
      makeLot({
        id: "neg-1",
        term: "long",
        covered: false,
        proceedsCents: 5_040,
        costBasisCents: 4_030,
        adjustmentCents: -140,
        adjustmentCode: "B",
      }),
      makeLot({
        id: "neg-2",
        source: "crypto",
        term: "long",
        covered: false,
        proceedsCents: 6_040,
        costBasisCents: 3_030,
        adjustmentCents: -140,
        adjustmentCode: "O",
      }),
      makeLot({
        id: "neg-3",
        term: "long",
        covered: false,
        proceedsCents: 7_040,
        costBasisCents: 2_030,
        adjustmentCents: -140,
        adjustmentCode: "B",
      }),
    ];

    const allocated = allocateForm8949Lots(lots, "wholeDollar");

    expect(allocated.map((entry) => ({ lotIndex: entry.lotIndex, box: entry.box }))).toEqual([
      { lotIndex: 0, box: "E" },
      { lotIndex: 2, box: "E" },
      { lotIndex: 1, box: "K" },
    ]);

    for (const entry of allocated) {
      expect(Math.abs(entry.amount.adjustmentCents % 100)).toBe(0);
      expect(entry.amount.gainLossCents).toBe(entry.amount.proceedsCents - entry.amount.basisCents + entry.amount.adjustmentCents);
    }

    const totalProceeds = allocated.reduce((sum, entry) => sum + entry.amount.proceedsCents, 0);
    const totalBasis = allocated.reduce((sum, entry) => sum + entry.amount.basisCents, 0);
    const totalAdjustment = allocated.reduce((sum, entry) => sum + entry.amount.adjustmentCents, 0);
    const totalGain = allocated.reduce((sum, entry) => sum + entry.amount.gainLossCents, 0);
    expect(totalProceeds).toBe(18_100);
    expect(totalBasis).toBe(9_100);
    expect(totalAdjustment).toBe(-400);
    expect(totalGain).toBe(8_600);
  });

  it("supports custom boxGroups ordering and filtering", () => {
    const lots: CapitalLot[] = [
      makeLot({ id: "box-a", term: "short", covered: true, proceedsCents: 1_000, costBasisCents: 500 }),
      makeLot({ id: "box-d", term: "long", covered: true, proceedsCents: 2_000, costBasisCents: 1_000 }),
      makeLot({ id: "box-b", term: "short", covered: false, proceedsCents: 3_000, costBasisCents: 1_500 }),
    ];

    const allocated = allocateForm8949Lots(lots, "cents", [["D"], ["A"]]);

    expect(allocated.map((entry) => ({ lotIndex: entry.lotIndex, box: entry.box, id: entry.lot.id }))).toEqual([
      { lotIndex: 1, box: "D", id: "box-d" },
      { lotIndex: 0, box: "A", id: "box-a" },
    ]);
  });

  it("uses overflow-checked form8949GainLossCents when computing gainLossCents", () => {
    const lots: CapitalLot[] = [
      makeLot({ id: "overflow", term: "short", covered: true, proceedsCents: Number.MAX_SAFE_INTEGER, costBasisCents: -100 }),
    ];

    expect(() => allocateForm8949Lots(lots, "wholeDollar")).toThrow(RangeError);
    expect(() => allocateForm8949Lots(lots, "cents")).toThrow(RangeError);
  });
});
