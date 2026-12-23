import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/params-years.js";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { isMfsMandatoryItemized, resolveStateDeduction } from "../../src/tax/states/brackets.js";
import type { FilingStateCode } from "../../src/tax/states/types.js";

const TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];

const AFFECTED_DEDUCTION_STATES: readonly FilingStateCode[] = [
  "AL",
  "AR",
  "AZ",
  "CA",
  "DE",
  "DC",
  "GA",
  "HI",
  "KS",
  "KY",
  "MD",
  "ME",
  "MN",
  "MS",
  "NC",
  "NE",
  "NY",
  "OK",
  "RI",
  "VA",
];

const REFERENCE_MFS_STATES: readonly FilingStateCode[] = ["ID", "OR", "MO"];

const DEDUCTION_LINE_BY_STATE: Partial<Record<FilingStateCode, string>> = {
  AL: "3",
  AR: "3",
  AZ: "2",
  CA: "18",
  HI: "SD",
  KS: "3",
  KY: "2",
  ME: "2",
  MN: "4",
  MS: "3",
  NC: "11",
  NE: "3",
  NY: "34",
  RI: "4",
  VA: "11",
};

const MFS_FEDERAL_STD_DED_DOLLARS: Record<TaxYear, number> = { 2022: 12_950, 2023: 13_850, 2024: 14_600, 2025: 15_750, 2026: 16_100 };

function interestIncomeDraft(state: FilingStateCode, taxYear: TaxYear, overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: "mfs",
    state,
    form1099Ints: [{ id: "int-1", payer: "Synthetic Bank", box1InterestCents: d(60_000) }],
    ...overrides,
  };
}

function stateLineCents(result: ReturnType<typeof calculateReturn>, line: string): number {
  const row = result.state.lines.find((entry) => entry.line === line);
  if (row === undefined) throw new Error(`Missing state line ${line}`);
  return row.amountCents;
}

describe("MFS mandatory itemization shared helper", () => {
  it("identifies mandatory MFS itemization only when filingStatus is mfs and spouseItemizes is true", () => {
    const statuses: readonly FilingStatus[] = ["single", "mfj", "hoh", "mfs"];
    for (const filingStatus of statuses) {
      expect(isMfsMandatoryItemized({ filingStatus, spouseItemizes: false })).toBe(false);
      expect(isMfsMandatoryItemized({ filingStatus, spouseItemizes: true })).toBe(filingStatus === "mfs");
    }
  });

  it("forces zero standard deduction and selects itemized deduction when MFS spouse itemizes", () => {
    expect(resolveStateDeduction({ filingStatus: "mfs", spouseItemizes: true }, d(12_000), 0)).toEqual({
      standardDeductionCents: 0,
      deductionCents: 0,
      usedItemized: true,
    });
    expect(resolveStateDeduction({ filingStatus: "mfs", spouseItemizes: true }, d(12_000), d(1_500))).toEqual({
      standardDeductionCents: 0,
      deductionCents: d(1_500),
      usedItemized: true,
    });
    expect(resolveStateDeduction({ filingStatus: "mfs", spouseItemizes: false }, d(12_000), d(1_500))).toEqual({
      standardDeductionCents: d(12_000),
      deductionCents: d(12_000),
      usedItemized: false,
    });
    expect(resolveStateDeduction({ filingStatus: "single", spouseItemizes: true }, d(12_000), d(1_500))).toEqual({
      standardDeductionCents: d(12_000),
      deductionCents: d(12_000),
      usedItemized: false,
    });
    expect(resolveStateDeduction({ filingStatus: "mfs", spouseItemizes: false }, d(12_000), d(15_000))).toEqual({
      standardDeductionCents: d(12_000),
      deductionCents: d(15_000),
      usedItemized: true,
    });
  });
});

describe("cross-state MFS mandatory itemization across 2022-2026", () => {
  it("applies zero state standard deduction across all 20 affected states when spouseItemizes is true and scheduleA is omitted", () => {
    for (const state of AFFECTED_DEDUCTION_STATES) {
      for (const taxYear of TAX_YEARS) {
        const forcedZero = calculateReturn(interestIncomeDraft(state, taxYear, { spouseItemizes: true }));
        const unforced = calculateReturn(interestIncomeDraft(state, taxYear, { spouseItemizes: false }));

        expect(forcedZero.federal.deductionUsed).toBe("itemized");
        expect(forcedZero.federal.deductionCents).toBe(0);

        const dedLine = DEDUCTION_LINE_BY_STATE[state];
        if (dedLine !== undefined) {
          expect(stateLineCents(forcedZero, dedLine)).toBe(0);
          expect(stateLineCents(unforced, dedLine)).toBeGreaterThan(0);
        }

        if (state !== "AL") {
          expect(forcedZero.state.taxableIncomeCents).toBeGreaterThan(unforced.state.taxableIncomeCents);
        }
        if (state === "NC") {
          expect(stateLineCents(forcedZero, "11")).toBe(0);
        }
      }
    }
  });

  it("uses actual state itemized deductions below the standard deduction when spouseItemizes is true across all 20 states", () => {
    const smallScheduleA = { mortgageInterestCents: d(1_000) };
    for (const state of AFFECTED_DEDUCTION_STATES) {
      for (const taxYear of TAX_YEARS) {
        const forcedZero = calculateReturn(interestIncomeDraft(state, taxYear, { spouseItemizes: true }));
        const forcedSmall = calculateReturn(interestIncomeDraft(state, taxYear, { spouseItemizes: true, scheduleA: smallScheduleA }));
        const unforcedSmall = calculateReturn(interestIncomeDraft(state, taxYear, { spouseItemizes: false, scheduleA: smallScheduleA }));

        if (state === "RI") {
          expect(stateLineCents(forcedSmall, "4")).toBe(0);
          expect(forcedSmall.state.taxableIncomeCents).toBe(forcedZero.state.taxableIncomeCents);
          expect(forcedSmall.state.taxableIncomeCents).toBeGreaterThan(unforcedSmall.state.taxableIncomeCents);
        } else {
          const dedLine = DEDUCTION_LINE_BY_STATE[state];
          if (dedLine !== undefined) {
            expect(stateLineCents(forcedSmall, dedLine)).toBe(d(1_000));
          }
          if (state !== "AL") {
            expect(forcedZero.state.taxableIncomeCents - forcedSmall.state.taxableIncomeCents).toBe(d(1_000));
            expect(forcedSmall.state.taxableIncomeCents).toBeGreaterThan(unforcedSmall.state.taxableIncomeCents);
          }
        }
      }
    }
  });

  it("denies Arizona non-itemizer charitable add-on when MFS spouse itemizes", () => {
    for (const taxYear of [2025, 2026] as const) {
      const forced = calculateReturn(
        interestIncomeDraft("AZ", taxYear, { spouseItemizes: true, obbbDeductions: { nonItemizerCharitableCashCents: d(1_000) } }),
      );
      const unforced = calculateReturn(
        interestIncomeDraft("AZ", taxYear, { spouseItemizes: false, obbbDeductions: { nonItemizerCharitableCashCents: d(1_000) } }),
      );
      expect(stateLineCents(forced, "2")).toBe(0);
      expect(forced.state.taxableIncomeCents).toBe(d(60_000));
      expect(stateLineCents(unforced, "2")).toBeGreaterThan(d(MFS_FEDERAL_STD_DED_DOLLARS[taxYear]));
    }
  });

  it("keeps Wisconsin's independent sliding-scale standard deduction when spouseItemizes is true", () => {
    const smallScheduleA = { mortgageInterestCents: d(1_000) };
    for (const taxYear of TAX_YEARS) {
      const forcedZero = calculateReturn(interestIncomeDraft("WI", taxYear, { spouseItemizes: true }));
      const unforcedZero = calculateReturn(interestIncomeDraft("WI", taxYear, { spouseItemizes: false }));
      const forcedSmall = calculateReturn(interestIncomeDraft("WI", taxYear, { spouseItemizes: true, scheduleA: smallScheduleA }));
      const unforcedSmall = calculateReturn(interestIncomeDraft("WI", taxYear, { spouseItemizes: false, scheduleA: smallScheduleA }));
      expect(stateLineCents(forcedZero, "5")).toBe(stateLineCents(unforcedZero, "5"));
      expect(stateLineCents(forcedZero, "5")).toBeGreaterThan(0);
      expect(stateLineCents(forcedSmall, "5")).toBe(stateLineCents(unforcedZero, "5"));
      expect(forcedSmall.state.lines.find((row) => row.line === "13")?.amountCents ?? 0).toBe(
        unforcedSmall.state.lines.find((row) => row.line === "13")?.amountCents ?? 0,
      );
      expect(forcedSmall.state.totalTaxCents).toBe(unforcedSmall.state.totalTaxCents);
      expect(forcedZero.state.taxableIncomeCents).toBe(unforcedZero.state.taxableIncomeCents);
    }
  });

  it("preserves reference MFS mandatory itemization in ID, OR, and MO across 2022-2026", () => {
    const smallScheduleA = { mortgageInterestCents: d(1_000) };
    for (const state of REFERENCE_MFS_STATES) {
      for (const taxYear of TAX_YEARS) {
        const forcedZero = calculateReturn(interestIncomeDraft(state, taxYear, { spouseItemizes: true }));
        const forcedSmall = calculateReturn(interestIncomeDraft(state, taxYear, { spouseItemizes: true, scheduleA: smallScheduleA }));
        const unforced = calculateReturn(interestIncomeDraft(state, taxYear, { spouseItemizes: false }));

        expect(forcedZero.state.taxableIncomeCents).toBeGreaterThan(unforced.state.taxableIncomeCents);
        expect(forcedSmall.state.taxableIncomeCents).toBeLessThan(forcedZero.state.taxableIncomeCents);
      }
    }
  });
});

describe("MT, NM, and CO MFS SALT add-backs", () => {
  it("subtracts zero federal standard deduction when spouseItemizes is true and full MFS standard deduction when false", () => {
    for (const taxYear of TAX_YEARS) {
      const mfsStdDedCents = d(MFS_FEDERAL_STD_DED_DOLLARS[taxYear]);
      const scheduleA = { stateAndLocalTaxesCents: d(5_000), mortgageInterestCents: mfsStdDedCents - d(2_000) };
      const totalFederalItemizedCents = mfsStdDedCents + d(3_000);
      const expectedUnforcedAddbackCents = d(3_000);
      const expectedForcedAddbackCents = d(5_000);
      const expectedDeltaCents = expectedForcedAddbackCents - expectedUnforcedAddbackCents;

      const statesToCheck: readonly FilingStateCode[] = taxYear >= 2024 ? ["MT", "NM", "CO"] : ["NM", "CO"];
      for (const state of statesToCheck) {
        const baseDraft = interestIncomeDraft(state, taxYear, {
          form1099Ints: [{ id: "int-1", payer: "Synthetic Bank", box1InterestCents: d(100_000) }],
          scheduleA,
        });
        const forced = calculateReturn({ ...baseDraft, spouseItemizes: true });
        const unforced = calculateReturn({ ...baseDraft, spouseItemizes: false });

        expect(forced.federal.deductionUsed).toBe("itemized");
        expect(unforced.federal.deductionUsed).toBe("itemized");
        expect(forced.federal.deductionCents).toBe(totalFederalItemizedCents);
        expect(unforced.federal.deductionCents).toBe(totalFederalItemizedCents);

        expect(forced.state.taxableIncomeCents - unforced.state.taxableIncomeCents).toBe(expectedDeltaCents);
        expect(expectedDeltaCents).toBeGreaterThan(0);
      }
    }
  });
});
