import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number): number => Math.round(dollars * 100);

const PRE_OBBBA_CDCC_BRACKETS: readonly (readonly [maxAgiDollars: number, ratePercent: number])[] = [
  [15_000, 35],
  [17_000, 34],
  [19_000, 33],
  [21_000, 32],
  [23_000, 31],
  [25_000, 30],
  [27_000, 29],
  [29_000, 28],
  [31_000, 27],
  [33_000, 26],
  [35_000, 25],
  [37_000, 24],
  [39_000, 23],
  [41_000, 22],
  [43_000, 21],
  [Number.POSITIVE_INFINITY, 20],
];

function statutoryPreObbbaRatePercent(agiDollars: number): number {
  for (const [maxAgi, rate] of PRE_OBBBA_CDCC_BRACKETS) {
    if (agiDollars <= maxAgi) return rate;
  }
  return 20;
}

const lineOf = (rows: readonly { line: string; amountCents: number }[], line: string): number =>
  rows.find((row) => row.line === line)?.amountCents ?? 0;

function makeW2(
  id: string,
  owner: "primary" | "spouse",
  wagesDollars: number,
  box10BenefitsDollars = 0,
): NonNullable<TaxReturnInputDraft["w2s"]>[number] {
  return {
    id,
    owner,
    employer: "Synthetic Employer",
    state: "WI",
    box1WagesCents: d(wagesDollars),
    box2FedWithheldCents: 0,
    box16StateWagesCents: d(wagesDollars),
    ...(box10BenefitsDollars > 0 ? { box10DependentCareBenefitsCents: d(box10BenefitsDollars) } : {}),
  };
}

function makeDependents(count: number): NonNullable<TaxReturnInputDraft["federalDependentCredits"]> {
  return { dependents: Array.from({ length: count }, (_, idx) => ({ age: 4 + idx, qualifyingChildUnder17: true })) };
}

describe("Wisconsin CDCC pre-OBBBA rate schedule (Wis. Stat. § 71.07(9g)(b))", () => {
  it("matches statutory pre-OBBBA boundary rates for 1 and 2+ qualifying persons in TY2025 and TY2026", () => {
    const boundaryCases: readonly (readonly [agiDollars: number, expectedRatePct: number])[] = [
      [15_000, 35],
      [15_001, 34],
      [43_000, 21],
      [43_001, 20],
      [130_000, 20],
      [150_000, 20],
      [180_000, 20],
      [200_000, 20],
    ];

    for (const taxYear of [2025, 2026] as const) {
      for (const [agiDollars, expectedRatePct] of boundaryCases) {
        for (const persons of [1, 2] as const) {
          const expensesDollars = persons === 1 ? 10_000 : 20_000;
          const result = calculateReturn({
            taxYear,
            state: "WI",
            filingStatus: "hoh",
            roundingMode: "cents",
            w2s: [makeW2("p", "primary", agiDollars)],
            dependentCareExpensesCents: d(expensesDollars),
            dependentCareQualifyingPersons: persons,
            federalDependentCredits: makeDependents(persons),
          });
          expect(result.invariants).toEqual([]);
          const allowableDollars = Math.min(expensesDollars, agiDollars);
          const expectedCreditCents = Math.round((d(allowableDollars) * expectedRatePct) / 100);
          expect(lineOf(result.state.lines, "14")).toBe(expectedCreditCents);
        }
      }
    }
  });

  it("does not leak TY2026 federal OBBBA Form 2441 rates into Wisconsin Line 14 for MFJ high-AGI returns", () => {
    for (const agiDollars of [130_000, 150_000, 180_000] as const) {
      const halfWages = agiDollars / 2;
      const makeInput = (taxYear: TaxYear): TaxReturnInputDraft => ({
        taxYear,
        state: "WI",
        filingStatus: "mfj",
        roundingMode: "cents",
        w2s: [makeW2("p", "primary", halfWages), makeW2("s", "spouse", halfWages)],
        dependentCareExpensesCents: d(20_000),
        dependentCareQualifyingPersons: 2,
        federalDependentCredits: makeDependents(2),
      });

      const res2025 = calculateReturn(makeInput(2025));
      const res2026 = calculateReturn(makeInput(2026));
      expect(res2025.invariants).toEqual([]);
      expect(res2026.invariants).toEqual([]);
      expect(lineOf(res2025.state.lines, "14")).toBe(d(4_000));
      expect(lineOf(res2026.state.lines, "14")).toBe(d(4_000));
      expect(res2026.federal.form2441?.applicableRatePercent).toBeGreaterThan(20);
    }
  });

  it("applies the pre-OBBBA rate schedule identically in TY2025 and TY2026 across $15,000-$200,000 AGI", () => {
    runProperty({
      name: "WI CDCC pre-OBBBA rate across AGI brackets",
      runs: 80,
      baseSeed: 0x57_49_26,
      generate: (rng) => ({
        filingStatus: rng.pick(["single", "hoh", "mfj"] as const),
        agiDollars: rng.int(15_000, 200_000),
        persons: rng.pick([1, 2, 3] as const),
        expensesDollars: rng.int(500, 25_000),
      }),
      check: ({ filingStatus, agiDollars, persons, expensesDollars }) => {
        const primaryWages = filingStatus === "mfj" ? Math.ceil(agiDollars / 2) : agiDollars;
        const spouseWages = filingStatus === "mfj" ? Math.floor(agiDollars / 2) : 0;
        const w2s =
          filingStatus === "mfj"
            ? [makeW2("p", "primary", primaryWages), makeW2("s", "spouse", spouseWages)]
            : [makeW2("p", "primary", primaryWages)];
        const earnedCapDollars = filingStatus === "mfj" ? Math.min(primaryWages, spouseWages) : primaryWages;
        const wiCapDollars = persons >= 2 ? 20_000 : 10_000;
        const allowableDollars = Math.min(expensesDollars, wiCapDollars, earnedCapDollars);
        const expectedRatePct = statutoryPreObbbaRatePercent(agiDollars);
        const expectedCreditCents = Math.round((d(allowableDollars) * expectedRatePct) / 100);

        for (const taxYear of [2025, 2026] as const) {
          const result = calculateReturn({
            taxYear,
            state: "WI",
            filingStatus,
            roundingMode: "cents",
            w2s,
            dependentCareExpensesCents: d(expensesDollars),
            dependentCareQualifyingPersons: persons,
            federalDependentCredits: makeDependents(persons),
          });
          expect(result.invariants).toEqual([]);
          expect(lineOf(result.state.lines, "14")).toBe(expectedCreditCents);
        }
      },
    });
  });

  it("preserves MFS bar, earned-income cap, and $5,000/$2,500 employer benefit exclusion caps in TY2026", () => {
    const mfsBarred = calculateReturn({
      taxYear: 2026,
      state: "WI",
      filingStatus: "mfs",
      roundingMode: "cents",
      w2s: [makeW2("p", "primary", 80_000)],
      dependentCareExpensesCents: d(10_000),
      dependentCareQualifyingPersons: 1,
      federalDependentCredits: makeDependents(1),
    });
    expect(mfsBarred.invariants).toEqual([]);
    expect(lineOf(mfsBarred.state.lines, "14")).toBe(0);

    const earnedCapped = calculateReturn({
      taxYear: 2026,
      state: "WI",
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [makeW2("p", "primary", 120_000), makeW2("s", "spouse", 4_000)],
      dependentCareExpensesCents: d(15_000),
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: makeDependents(2),
    });
    expect(earnedCapped.invariants).toEqual([]);
    expect(lineOf(earnedCapped.state.lines, "14")).toBe(d(4_000 * 0.2));

    const employerBenefitCapped = calculateReturn({
      taxYear: 2026,
      state: "WI",
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [makeW2("p", "primary", 80_000, 7_500), makeW2("s", "spouse", 50_000)],
      dependentCareExpensesCents: d(10_000),
      dependentCareQualifyingPersons: 1,
      federalDependentCredits: makeDependents(1),
    });
    expect(employerBenefitCapped.invariants).toEqual([]);
    expect(lineOf(employerBenefitCapped.state.lines, "SCH-I")).toBe(d(2_500));
    expect(lineOf(employerBenefitCapped.state.lines, "14")).toBe(d(5_000 * 0.2));
  });
});
