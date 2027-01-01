import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ExportReconciliationError } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { ME_1040ME_FIELDS } from "../../src/export/states/me-mo-field-maps.js";
import { AR_AR1000NR_FIELDS } from "../../src/export/states/pynr-ar-ms-field-maps.js";
import { planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { reconcileStateReadback } from "../../src/export/states/state-reconcile.js";
import { type StateResidency, type TaxReturnInput, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn, type TaxCalculationResult } from "../../src/tax/engine.js";
import type { StateReturnResult } from "../../src/tax/states/client.js";

const FED_SINGLE_STANDARD_CENTS = { 2025: 1_575_000, 2026: 1_610_000 } as const;
const AR_SINGLE_STANDARD_CENTS = { 2025: 247_000, 2026: 254_000 } as const;
const ME_SINGLE_STANDARD_CENTS = { 2025: 1_500_000, 2026: 1_570_000 } as const;

type SupportedYear = 2025 | 2026;
type ResidencyKind = "full_year" | "part_year" | "nonresident";

function makeArInput(
  taxYear: SupportedYear,
  residency: ResidencyKind,
  mortgageInterestCents: number,
  stateAndLocalTaxesCents: number,
): { input: TaxReturnInput; residencyEntry?: StateResidency } {
  const residencyEntry: StateResidency | undefined =
    residency === "full_year"
      ? undefined
      : residency === "part_year"
        ? {
            state: "AR",
            residency: "part_year",
            startDate: `${taxYear}-01-01`,
            endDate: `${taxYear}-06-30`,
            stateSourceIncomeCents: 4_000_000,
          }
        : { state: "AR", residency: "nonresident", stateSourceIncomeCents: 4_000_000 };
  const input = TaxReturnInputSchema.parse({
    taxYear,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: residency === "full_year" ? "AR" : "TX",
    ...(residencyEntry
      ? { partYearStates: [{ state: "TX", residency: "full_year", stateSourceIncomeCents: 6_000_000 }, residencyEntry] }
      : {}),
    w2s:
      residency === "full_year"
        ? [
            {
              id: "w1",
              owner: "primary",
              employer: "AR Employer",
              state: "AR",
              box1WagesCents: 8_000_000,
              box2FedWithheldCents: 800_000,
              box17StateWithheldCents: 250_000,
            },
          ]
        : [
            {
              id: "w1",
              owner: "primary",
              employer: "TX Employer",
              state: "TX",
              box1WagesCents: 6_000_000,
              box2FedWithheldCents: 600_000,
              box17StateWithheldCents: 0,
            },
            {
              id: "w2",
              owner: "primary",
              employer: "AR Employer",
              state: "AR",
              box1WagesCents: 4_000_000,
              box2FedWithheldCents: 400_000,
              box17StateWithheldCents: 100_000,
            },
          ],
    scheduleA: { mortgageInterestCents, stateAndLocalTaxesCents },
  });
  return { input, residencyEntry };
}

function makeMeInput(
  taxYear: SupportedYear,
  residency: ResidencyKind,
  mortgageInterestCents: number,
  stateAndLocalTaxesCents: number,
): { input: TaxReturnInput; residencyEntry?: StateResidency } {
  const residencyEntry: StateResidency | undefined =
    residency === "full_year"
      ? undefined
      : residency === "part_year"
        ? {
            state: "ME",
            residency: "part_year",
            startDate: `${taxYear}-01-01`,
            endDate: `${taxYear}-06-30`,
            stateSourceIncomeCents: 4_000_000,
          }
        : { state: "ME", residency: "nonresident", stateSourceIncomeCents: 4_000_000 };
  const input = TaxReturnInputSchema.parse({
    taxYear,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: residency === "full_year" ? "ME" : "TX",
    ...(residencyEntry
      ? { partYearStates: [{ state: "TX", residency: "full_year", stateSourceIncomeCents: 4_000_000 }, residencyEntry] }
      : {}),
    w2s:
      residency === "full_year"
        ? [
            {
              id: "w1",
              owner: "primary",
              employer: "ME Employer",
              state: "ME",
              box1WagesCents: 8_000_000,
              box2FedWithheldCents: 800_000,
              box17StateWithheldCents: 400_000,
            },
          ]
        : [
            {
              id: "w1",
              owner: "primary",
              employer: "TX Employer",
              state: "TX",
              box1WagesCents: 4_000_000,
              box2FedWithheldCents: 400_000,
              box17StateWithheldCents: 0,
            },
            {
              id: "w2",
              owner: "primary",
              employer: "ME Employer",
              state: "ME",
              box1WagesCents: 4_000_000,
              box2FedWithheldCents: 400_000,
              box17StateWithheldCents: 200_000,
            },
          ],
    scheduleA: { mortgageInterestCents, stateAndLocalTaxesCents },
  });
  return { input, residencyEntry };
}

function getStateRow(result: TaxCalculationResult, code: "AR" | "ME"): StateReturnResult {
  const row = result.stateReturns?.find((entry) => entry.code === code) ?? result.state;
  expect(row.code).toBe(code);
  return row;
}

function getSpec(input: TaxReturnInput, result: TaxCalculationResult, code: "AR" | "ME", key: string) {
  const plan = planStatePdfExports(input, result).find((entry) => entry.code === code);
  const spec = plan?.specs.find((entry) => entry.key === key);
  if (!spec) throw new Error(`Missing state template spec ${code}:${key}`);
  return spec;
}

function expectRadioMismatch(fn: () => void, expectedFieldSuffix: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ExportReconciliationError);
  if (caught instanceof ExportReconciliationError) {
    expect(caught.issues.some((issue) => issue.code === "radio_mismatch" && issue.field?.endsWith(expectedFieldSuffix) === true)).toBe(
      true,
    );
  }
}

describe("AR and ME state deductionUsed radio mapping and readback reconciliation", () => {
  it("AR-1000NR marks ARNR-2-59 Choice3 when AR itemizes and federal takes standard in TY2025 and TY2026", () => {
    const cases: readonly { taxYear: SupportedYear; mortgageCents: number; expectedLine27: string }[] = [
      { taxYear: 2025, mortgageCents: 1_000_000, expectedLine27: "10000" },
      { taxYear: 2026, mortgageCents: 960_000, expectedLine27: "9600" },
    ];
    for (const { taxYear, mortgageCents, expectedLine27 } of cases) {
      for (const residency of ["nonresident", "part_year"] as const) {
        const { input, residencyEntry } = makeArInput(taxYear, residency, mortgageCents, 0);
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        expect(result.federal.deductionUsed).toBe("standard");
        const stateRow = getStateRow(result, "AR");
        expect(stateRow.deductionUsed).toBe("itemized");
        const spec = getSpec(input, result, "AR", "ar_ar1000nr");
        const mapped = spec.mapFields(input, stateRow, result, residencyEntry);
        expect(mapped.text[AR_AR1000NR_FIELDS.deduction27ColA]).toBe(expectedLine27);
        expect(mapped.radios?.["ARNR-2-59"]).toBe("Choice3");
        expect(() => reconcileStateReadback(spec, mapped, input, stateRow, result, residencyEntry)).not.toThrow();
        const mismatched = { ...mapped, radios: { ...mapped.radios, "ARNR-2-59": "Choice2" } };
        expectRadioMismatch(() => reconcileStateReadback(spec, mismatched, input, stateRow, result, residencyEntry), ":ARNR-2-59");
      }
    }
  });

  it("ME-1040ME marks Type of filing Standard while checking Line 17a when federal itemizes and Maine takes standard", () => {
    const cases: readonly { taxYear: SupportedYear; expectedLine17: string }[] = [
      { taxYear: 2025, expectedLine17: "15000" },
      { taxYear: 2026, expectedLine17: "15700" },
    ];
    for (const { taxYear, expectedLine17 } of cases) {
      for (const residency of ["full_year", "part_year", "nonresident"] as const) {
        const { input, residencyEntry } = makeMeInput(taxYear, residency, 900_000, 1_000_000);
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        expect(result.federal.deductionUsed).toBe("itemized");
        const stateRow = getStateRow(result, "ME");
        expect(stateRow.deductionUsed).toBe("standard");
        expect(stateRow.lines.find((row) => row.line === "2")?.label).toBe("Maine standard deduction");
        const spec = getSpec(input, result, "ME", "me_1040me");
        const mapped = spec.mapFields(input, stateRow, result, residencyEntry);
        expect(mapped.text[ME_1040ME_FIELDS.deduction]).toBe(expectedLine17);
        expect(mapped.checkboxes[ME_1040ME_FIELDS.itemizedFederalCheckbox]).toBe(true);
        expect(mapped.radios?.["Type of filing"]).toBe("Standard");
        expect(() => reconcileStateReadback(spec, mapped, input, stateRow, result, residencyEntry)).not.toThrow();
        const mismatched = { ...mapped, radios: { ...mapped.radios, "Type of filing": "Itemized" } };
        expectRadioMismatch(() => reconcileStateReadback(spec, mismatched, input, stateRow, result, residencyEntry), ":Type of filing");
      }
    }
  });

  it("ME-1040ME marks Type of filing Itemized and labels engine line 2 as itemized across all residencies", () => {
    const cases: readonly { taxYear: SupportedYear; mortgageCents: number; expectedFedItemized: boolean }[] = [
      { taxYear: 2025, mortgageCents: 1_550_000, expectedFedItemized: false },
      { taxYear: 2025, mortgageCents: 2_000_000, expectedFedItemized: true },
      { taxYear: 2026, mortgageCents: 1_590_000, expectedFedItemized: false },
      { taxYear: 2026, mortgageCents: 2_000_000, expectedFedItemized: true },
    ];
    for (const { taxYear, mortgageCents, expectedFedItemized } of cases) {
      for (const residency of ["full_year", "part_year", "nonresident"] as const) {
        const { input, residencyEntry } = makeMeInput(taxYear, residency, mortgageCents, 0);
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        expect(result.federal.deductionUsed).toBe(expectedFedItemized ? "itemized" : "standard");
        const stateRow = getStateRow(result, "ME");
        expect(stateRow.deductionUsed).toBe("itemized");
        expect(stateRow.lines.find((row) => row.line === "2")?.label).toBe("Maine itemized deductions");
        const spec = getSpec(input, result, "ME", "me_1040me");
        const mapped = spec.mapFields(input, stateRow, result, residencyEntry);
        expect(mapped.checkboxes[ME_1040ME_FIELDS.itemizedFederalCheckbox]).toBe(expectedFedItemized);
        expect(mapped.radios?.["Type of filing"]).toBe("Itemized");
        expect(() => reconcileStateReadback(spec, mapped, input, stateRow, result, residencyEntry)).not.toThrow();
        const mismatched = { ...mapped, radios: { ...mapped.radios, "Type of filing": "Standard" } };
        expectRadioMismatch(() => reconcileStateReadback(spec, mismatched, input, stateRow, result, residencyEntry), ":Type of filing");
      }
    }
  });

  it("property: AR1000F and AR1000NR deduction radios match statutory Arkansas deduction rules regardless of federal choice", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<SupportedYear>(2025, 2026),
        fc.constantFrom<ResidencyKind>("full_year", "part_year", "nonresident"),
        fc.integer({ min: 0, max: 25_000 }).map((dollars) => dollars * 100),
        fc.integer({ min: 0, max: 25_000 }).map((dollars) => dollars * 100),
        (taxYear, residency, mortgageCents, saltCents) => {
          const { input, residencyEntry } = makeArInput(taxYear, residency, mortgageCents, saltCents);
          const result = calculateReturn(input);
          const stateRow = getStateRow(result, "AR");
          const expectedArItemized = mortgageCents > AR_SINGLE_STANDARD_CENTS[taxYear];
          const expectedFedItemized = mortgageCents + Math.min(saltCents, 4_000_000) > FED_SINGLE_STANDARD_CENTS[taxYear];
          expect(result.federal.deductionUsed).toBe(expectedFedItemized ? "itemized" : "standard");
          expect(stateRow.deductionUsed).toBe(expectedArItemized ? "itemized" : "standard");
          const expectedChoice = expectedArItemized ? "Choice3" : "Choice2";
          const wrongChoice = expectedArItemized ? "Choice2" : "Choice3";
          if (residency === "full_year") {
            const spec = getSpec(input, result, "AR", "ar_ar1000f");
            const mapped = spec.mapFields(input, stateRow, result);
            expect(mapped.radios?.["F_NR0-2-59"]).toBe(expectedChoice);
            expect(() => reconcileStateReadback(spec, mapped, input, stateRow, result)).not.toThrow();
            const flipped = { ...mapped, radios: { ...mapped.radios, "F_NR0-2-59": wrongChoice } };
            expectRadioMismatch(() => reconcileStateReadback(spec, flipped, input, stateRow, result), ":F_NR0-2-59");
          } else {
            const spec = getSpec(input, result, "AR", "ar_ar1000nr");
            const mapped = spec.mapFields(input, stateRow, result, residencyEntry);
            expect(mapped.radios?.["ARNR-2-59"]).toBe(expectedChoice);
            expect(() => reconcileStateReadback(spec, mapped, input, stateRow, result, residencyEntry)).not.toThrow();
            const flipped = { ...mapped, radios: { ...mapped.radios, "ARNR-2-59": wrongChoice } };
            expectRadioMismatch(() => reconcileStateReadback(spec, flipped, input, stateRow, result, residencyEntry), ":ARNR-2-59");
          }
        },
      ),
      { numRuns: 60 },
    );
  });

  it("property: ME-1040ME Type of filing radio and Line 17a match independent Maine and federal statutory deduction rules", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<SupportedYear>(2025, 2026),
        fc.constantFrom<ResidencyKind>("full_year", "part_year", "nonresident"),
        fc.integer({ min: 0, max: 25_000 }).map((dollars) => dollars * 100),
        fc.integer({ min: 0, max: 25_000 }).map((dollars) => dollars * 100),
        (taxYear, residency, mortgageCents, saltCents) => {
          const { input, residencyEntry } = makeMeInput(taxYear, residency, mortgageCents, saltCents);
          const result = calculateReturn(input);
          const stateRow = getStateRow(result, "ME");
          const expectedMeItemized = mortgageCents > ME_SINGLE_STANDARD_CENTS[taxYear];
          const expectedFedItemized = mortgageCents + Math.min(saltCents, 4_000_000) > FED_SINGLE_STANDARD_CENTS[taxYear];
          expect(result.federal.deductionUsed).toBe(expectedFedItemized ? "itemized" : "standard");
          expect(stateRow.deductionUsed).toBe(expectedMeItemized ? "itemized" : "standard");
          expect(stateRow.lines.find((row) => row.line === "2")?.label).toBe(
            expectedMeItemized ? "Maine itemized deductions" : "Maine standard deduction",
          );
          const spec = getSpec(input, result, "ME", "me_1040me");
          const mapped = spec.mapFields(input, stateRow, result, residencyEntry);
          expect(mapped.checkboxes[ME_1040ME_FIELDS.itemizedFederalCheckbox]).toBe(expectedFedItemized);
          expect(mapped.radios?.["Type of filing"]).toBe(expectedMeItemized ? "Itemized" : "Standard");
          expect(() => reconcileStateReadback(spec, mapped, input, stateRow, result, residencyEntry)).not.toThrow();
          const flipped = { ...mapped, radios: { ...mapped.radios, "Type of filing": expectedMeItemized ? "Standard" : "Itemized" } };
          expectRadioMismatch(() => reconcileStateReadback(spec, flipped, input, stateRow, result, residencyEntry), ":Type of filing");
        },
      ),
      { numRuns: 60 },
    );
  });
});
