import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/params-years.js";
import type { RoundingMode, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const FEDERAL_EIC_CENTS = 408_900;

function eicReturn(age: number, wagesCents = 1_200_000, roundingMode: RoundingMode = "wholeDollar"): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "hoh",
    state: "MA",
    roundingMode,
    w2s: [
      {
        id: "w2-1",
        owner: "primary",
        employer: "Primary Co",
        state: "MA",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 0,
        box17StateWithheldCents: 0,
      },
    ],
    federalDependentCredits: {
      primaryTin: "work_ssn",
      specialSituations: false,
      dependents: [{ age, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
    },
    earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
  };
}

function lineOf(lines: readonly { line: string; amountCents: number }[], code: string): number {
  return lines.find((l) => l.line === code)?.amountCents ?? 0;
}

describe("MA credits: days-based EITC, nonresident exclusion, and gross tax (2025 audit P1-8/P1-17)", () => {
  it("P1-8: part-year MA EITC uses residentDays/365, not the income ratio", () => {
    const base = eicReturn(17);
    expect(calculateReturn(base).federal.earnedIncomeCreditCents).toBe(FEDERAL_EIC_CENTS);

    const result = calculateReturn({
      ...base,
      partYearStates: [{ state: "MA", residency: "part_year", apportionmentRatio: 0.5, residentDays: 200 }],
    });
    expect(result.invariants).toEqual([]);
    const row = result.stateReturns![0]!;
    expect(row.refundableCreditsCents).toBe(89_600);
    expect(lineOf(row.lines, "47")).toBe(89_600);
    expect(lineOf(row.lines, "50")).toBe(0);
    expect(row.apportionedTaxBeforeCreditsCents).toBe(row.totalTaxCents);
    expect(row.refundCents - row.amountOwedCents).toBe(
      row.withholdingCents + row.estimatedPaymentsCents + (row.refundableCreditsCents ?? 0) - row.totalTaxCents,
    );

    const byDates = calculateReturn({
      ...base,
      partYearStates: [{ state: "MA", residency: "part_year", apportionmentRatio: 0.5, startDate: "2025-01-01", endDate: "2025-07-19" }],
    }).stateReturns![0]!;
    expect(byDates.refundableCreditsCents).toBe(89_600);
    expect(lineOf(byDates.lines, "47")).toBe(89_600);
  });

  it("P1-8: full-year nonresident MA EITC is 0 on Form 1-NR/PY", () => {
    const result = calculateReturn({
      ...eicReturn(17),
      partYearStates: [{ state: "MA", residency: "nonresident", apportionmentRatio: 0.5 }],
    });
    expect(result.invariants).toEqual([]);
    const row = result.stateReturns![0]!;
    expect(row.refundableCreditsCents ?? 0).toBe(0);
    expect(lineOf(row.lines, "47")).toBe(0);
    expect(row.refundCents).toBe(0);
    expect(row.amountOwedCents).toBe(row.totalTaxCents);
  });

  it("P1-17: full-year MA total tax is gross before the refundable CFTC", () => {
    const result = calculateReturn(eicReturn(3, 6_000_000));
    expect(result.invariants).toEqual([]);
    const state = result.state;
    expect(state.totalTaxCents).toBe(251_000);
    expect(state.refundableCreditsCents).toBe(44_000);
    expect(lineOf(state.lines, "5")).toBe(251_000);
    expect(lineOf(state.lines, "4c")).toBe(44_000);
    expect(lineOf(state.lines, "46")).toBe(44_000);
    expect(lineOf(state.lines, "43")).toBe(0);
    expect(state.refundCents).toBe(0);
    expect(state.amountOwedCents).toBe(207_000);
    expect(state.refundCents - state.amountOwedCents).toBe(
      state.withholdingCents + state.estimatedPaymentsCents + (state.refundableCreditsCents ?? 0) - state.totalTaxCents,
    );

    const fullYearRow = calculateReturn({ ...eicReturn(3, 6_000_000), partYearStates: [{ state: "MA", residency: "full_year" }] })
      .stateReturns![0]!;
    expect(fullYearRow.apportionedTaxBeforeCreditsCents).toBe(251_000);
    expect(fullYearRow.totalTaxCents).toBe(251_000);
    expect(fullYearRow.refundableCreditsCents).toBe(44_000);
    expect(fullYearRow.amountOwedCents).toBe(207_000);
  });

  it("CFTC on Form 1-NR/PY: part-year is prorated by days and nonresident is excluded", () => {
    const ages = eicReturn(3, 6_000_000, "cents");
    const partYear = calculateReturn({
      ...ages,
      partYearStates: [{ state: "MA", residency: "part_year", apportionmentRatio: 0.5, residentDays: 182 }],
    }).stateReturns![0]!;
    expect(lineOf(partYear.lines, "50")).toBe(21_938);
    expect(partYear.refundCents - partYear.amountOwedCents).toBe(
      partYear.withholdingCents + partYear.estimatedPaymentsCents + (partYear.refundableCreditsCents ?? 0) - partYear.totalTaxCents,
    );

    const nonresident = calculateReturn({ ...ages, partYearStates: [{ state: "MA", residency: "nonresident", apportionmentRatio: 0.5 }] })
      .stateReturns![0]!;
    expect(lineOf(nonresident.lines, "50")).toBe(0);
    expect(lineOf(nonresident.lines, "47")).toBe(0);
    expect(nonresident.refundableCreditsCents ?? 0).toBe(0);
  });

  it("property: part-year MA EITC is invariant to the income ratio and grows with resident days", () => {
    runProperty({
      name: "MA_EITC_DAYS_NOT_INCOME_RATIO",
      runs: 24,
      baseSeed: 0x4d41_5008,
      generate: (rng) => ({ ratio: rng.pick([0.25, 0.5, 0.75] as const), residentDays: rng.pick([100, 200, 300, 365] as const) }),
      check: ({ ratio, residentDays }) => {
        const atRatio = (r: number) =>
          calculateReturn({
            ...eicReturn(17),
            partYearStates: [{ state: "MA", residency: "part_year", apportionmentRatio: r, residentDays }],
          }).stateReturns![0]!;
        const row = atRatio(ratio);
        expect(lineOf(row.lines, "47")).toBe(row.refundableCreditsCents ?? 0);
        expect(atRatio(0.25).refundableCreditsCents ?? 0).toBe(row.refundableCreditsCents ?? 0);
        expect(atRatio(0.75).refundableCreditsCents ?? 0).toBe(row.refundableCreditsCents ?? 0);
        const fewerDays = calculateReturn({
          ...eicReturn(17),
          partYearStates: [
            { state: "MA", residency: "part_year", apportionmentRatio: ratio, residentDays: Math.max(0, residentDays - 100) },
          ],
        }).stateReturns![0]!;
        expect(fewerDays.refundableCreditsCents ?? 0).toBeLessThanOrEqual(row.refundableCreditsCents ?? 0);
        expect(row.refundCents - row.amountOwedCents).toBe(
          row.withholdingCents + row.estimatedPaymentsCents + (row.refundableCreditsCents ?? 0) - row.totalTaxCents,
        );
      },
    });
  });

  it("property: nonresident MA refundable credits are always zero and gross tax reconciles", () => {
    runProperty({
      name: "MA_NONRESIDENT_NO_REFUNDABLE_CREDITS",
      runs: 24,
      baseSeed: 0x4d41_5009,
      generate: (rng) => ({
        age: rng.pick([3, 17, 70] as const),
        ratio: rng.pick([0.25, 0.5, 0.75, 1] as const),
        wages: rng.pick([d(12_000), d(30_000), d(60_000)] as const),
      }),
      check: ({ age, ratio, wages }) => {
        const result = calculateReturn({
          ...eicReturn(age, wages),
          partYearStates: [{ state: "MA", residency: "nonresident", apportionmentRatio: ratio }],
        });
        expect(result.invariants).toEqual([]);
        const row = result.stateReturns![0]!;
        expect(row.refundableCreditsCents ?? 0).toBe(0);
        expect(lineOf(row.lines, "47")).toBe(0);
        expect(lineOf(row.lines, "50")).toBe(0);
        expect(row.apportionedTaxBeforeCreditsCents).toBeGreaterThanOrEqual(row.totalTaxCents);
        expect(row.refundCents - row.amountOwedCents).toBe(
          row.withholdingCents + row.estimatedPaymentsCents + (row.refundableCreditsCents ?? 0) - row.totalTaxCents,
        );
      },
    });
  });

  it("property: full-year MA gross tax does not drop when a refundable CFTC is added", () => {
    runProperty({
      name: "MA_GROSS_TAX_BEFORE_REFUNDABLE_CREDITS",
      runs: 24,
      baseSeed: 0x4d41_5017,
      generate: (rng) => ({ wages: rng.pick([d(40_000), d(60_000), d(80_000)] as const) }),
      check: ({ wages }) => {
        const withCftc = calculateReturn(eicReturn(3, wages)).state;
        const withoutCftc = calculateReturn(eicReturn(17, wages)).state;
        expect(withCftc.totalTaxCents).toBe(withoutCftc.totalTaxCents);
        expect((withCftc.refundableCreditsCents ?? 0) - (withoutCftc.refundableCreditsCents ?? 0)).toBeGreaterThanOrEqual(44_000 - 100);
        expect(lineOf(withCftc.lines, "5")).toBe(withCftc.totalTaxCents);
        expect(lineOf(withCftc.lines, "43") + lineOf(withCftc.lines, "46")).toBe(withCftc.refundableCreditsCents ?? 0);
        for (const state of [withCftc, withoutCftc]) {
          expect(state.refundCents - state.amountOwedCents).toBe(
            state.withholdingCents + state.estimatedPaymentsCents + (state.refundableCreditsCents ?? 0) - state.totalTaxCents,
          );
        }
      },
    });
  });
});
