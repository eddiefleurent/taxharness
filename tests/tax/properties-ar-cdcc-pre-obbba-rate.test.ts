import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { AR_STATE_MODULE } from "../../src/tax/states/jurisdictions/ar.js";
import type { StateFederalContext } from "../../src/tax/states/types.js";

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

function makeW2(id: string, owner: "primary" | "spouse", wagesDollars: number): NonNullable<TaxReturnInputDraft["w2s"]>[number] {
  return {
    id,
    owner,
    employer: "Synthetic Employer",
    state: "AR",
    box1WagesCents: d(wagesDollars),
    box2FedWithheldCents: 0,
    box16StateWagesCents: d(wagesDollars),
  };
}

function makeDependents(count: number): NonNullable<TaxReturnInputDraft["federalDependentCredits"]> {
  return { dependents: Array.from({ length: count }, (_, idx) => ({ age: 4 + idx, qualifyingChildUnder17: true })) };
}

function makeArDraft(
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  agiDollars: number,
  persons: number,
  expensesDollars: number,
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  const primaryWages = filingStatus === "mfj" ? Math.ceil(agiDollars / 2) : agiDollars;
  const spouseWages = filingStatus === "mfj" ? Math.floor(agiDollars / 2) : 0;
  const w2s =
    filingStatus === "mfj"
      ? [makeW2("p", "primary", primaryWages), makeW2("s", "spouse", spouseWages)]
      : [makeW2("p", "primary", primaryWages)];
  return {
    taxYear,
    state: "AR",
    filingStatus,
    roundingMode: "cents",
    w2s,
    dependentCareExpensesCents: d(expensesDollars),
    dependentCareQualifyingPersons: persons,
    federalDependentCredits: makeDependents(persons),
    ...extra,
  };
}

function expectedArCdccCents(filingStatus: FilingStatus, agiDollars: number, persons: number, expensesDollars: number): number {
  const primaryWages = filingStatus === "mfj" ? Math.ceil(agiDollars / 2) : agiDollars;
  const spouseWages = filingStatus === "mfj" ? Math.floor(agiDollars / 2) : 0;
  const earnedCapDollars = filingStatus === "mfj" ? Math.min(primaryWages, spouseWages) : primaryWages;
  const fedCapDollars = persons >= 2 ? 6_000 : persons === 1 ? 3_000 : 0;
  const eligibleDollars = Math.max(0, Math.min(expensesDollars, fedCapDollars, earnedCapDollars));
  const preObbbaRatePct = statutoryPreObbbaRatePercent(agiDollars);
  const preObbbaTentativeCents = Math.round((d(eligibleDollars) * preObbbaRatePct) / 100);
  return Math.round((preObbbaTentativeCents * 20) / 100);
}

describe("Arkansas CDCC pre-OBBBA rate schedule (Ark. Code Ann. § 26-51-502(a))", () => {
  it("computes $240 AR CDCC and $525 AR tax for TY2026 MFJ ($50,000 AGI, 2 children, $6,000 expenses)", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2026,
      state: "AR",
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [makeW2("p", "primary", 30_000), makeW2("s", "spouse", 20_000)],
      dependentCareQualifyingPersons: 2,
    };
    const withCare = calculateReturn({ ...base, dependentCareExpensesCents: d(6_000) });
    const withoutCare = calculateReturn({ ...base, dependentCareExpensesCents: 0 });

    expect(withCare.invariants).toEqual([]);
    expect(withoutCare.invariants).toEqual([]);
    expect(withCare.federal.form2441?.applicableRatePercent).toBe(35);

    const arCdccDeltaCents = lineOf(withCare.state.lines, "7") - lineOf(withoutCare.state.lines, "7");
    expect(arCdccDeltaCents).toBe(d(240));
    expect(withCare.state.totalTaxCents).toBe(d(525));
    expect(withoutCare.state.totalTaxCents - withCare.state.totalTaxCents).toBe(d(240));
  });

  it("computes $264 AR CDCC and $714 AR tax for TY2026 Single ($40,000 AGI, 2 children, $6,000 expenses)", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2026,
      state: "AR",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [makeW2("p", "primary", 40_000)],
      dependentCareQualifyingPersons: 2,
    };
    const withCare = calculateReturn({ ...base, dependentCareExpensesCents: d(6_000) });
    const withoutCare = calculateReturn({ ...base, dependentCareExpensesCents: 0 });

    expect(withCare.invariants).toEqual([]);
    expect(withoutCare.invariants).toEqual([]);
    expect(withCare.federal.form2441?.applicableRatePercent).toBe(37);

    const arCdccDeltaCents = lineOf(withCare.state.lines, "7") - lineOf(withoutCare.state.lines, "7");
    expect(arCdccDeltaCents).toBe(d(264));
    expect(withCare.state.totalTaxCents).toBe(d(714));
    expect(withoutCare.state.totalTaxCents - withCare.state.totalTaxCents).toBe(d(264));
  });

  it("matches statutory pre-OBBBA AGI phase-down boundaries identically in TY2025 and TY2026 across Single, HoH, and MFJ", () => {
    const boundaryCases: readonly (readonly [agiDollars: number, expectedRatePct: number])[] = [
      [15_000, 35],
      [15_001, 34],
      [43_000, 21],
      [43_001, 20],
      [50_000, 20],
      [75_000, 20],
      [150_000, 20],
      [200_000, 20],
    ];

    for (const filingStatus of ["single", "hoh", "mfj"] as const) {
      for (const [agiDollars, expectedRatePct] of boundaryCases) {
        const expensesDollars = 6_000;
        const expectedCdccCents = Math.round((Math.round((d(expensesDollars) * expectedRatePct) / 100) * 20) / 100);

        for (const taxYear of [2025, 2026] as const) {
          const withCare = calculateReturn(makeArDraft(taxYear, filingStatus, agiDollars, 2, expensesDollars));
          const withoutCare = calculateReturn(makeArDraft(taxYear, filingStatus, agiDollars, 2, 0));
          expect(withCare.invariants).toEqual([]);
          expect(withoutCare.invariants).toEqual([]);

          const preCreditTax = lineOf(withCare.state.lines, "6");
          const baseCredits = lineOf(withoutCare.state.lines, "7");
          if (preCreditTax >= baseCredits + expectedCdccCents) {
            expect(lineOf(withCare.state.lines, "7") - baseCredits).toBe(expectedCdccCents);
          } else {
            expect(withCare.state.totalTaxCents).toBe(0);
          }
        }
      }
    }
  });

  it("preserves MFS disqualification and MFS exception pre-OBBBA scaling in TY2026", () => {
    const mfsBarred = calculateReturn(makeArDraft(2026, "mfs", 40_000, 2, 6_000));
    const mfsNoCare = calculateReturn(makeArDraft(2026, "mfs", 40_000, 2, 0));
    expect(mfsBarred.invariants).toEqual([]);
    expect(lineOf(mfsBarred.state.lines, "7")).toBe(lineOf(mfsNoCare.state.lines, "7"));
    expect(mfsBarred.state.totalTaxCents).toBe(mfsNoCare.state.totalTaxCents);

    const mfsException = calculateReturn(makeArDraft(2026, "mfs", 40_000, 2, 6_000, { dependentCareMfsException: true }));
    expect(mfsException.invariants).toEqual([]);
    expect(lineOf(mfsException.state.lines, "7") - lineOf(mfsNoCare.state.lines, "7")).toBe(d(264));
  });

  it("applies pre-OBBBA CDCC inside the Arkansas TY2026 low-income tax table", () => {
    const withCare = calculateReturn(makeArDraft(2026, "mfj", 36_000, 2, 2_000));
    const withoutCare = calculateReturn(makeArDraft(2026, "mfj", 36_000, 2, 0));

    expect(withCare.invariants).toEqual([]);
    expect(withoutCare.invariants).toEqual([]);
    expect(withCare.federal.form2441?.applicableRatePercent).toBe(39);

    const expectedCdccCents = expectedArCdccCents("mfj", 36_000, 2, 2_000);
    expect(expectedCdccCents).toBe(d(96));
    expect(withoutCare.state.totalTaxCents - withCare.state.totalTaxCents).toBe(expectedCdccCents);
  });

  it("falls back to rate-ratio rescaling when form2441EligibleExpensesCents is undefined and clamps negative expenses", () => {
    const input = TaxReturnInputSchema.parse(makeArDraft(2026, "mfj", 50_000, 2, 6_000));
    const math = makeLineMath("cents");
    const baseFederal: StateFederalContext = {
      agiCents: d(50_000),
      totalIncomeCents: d(50_000),
      taxableIncomeCents: d(20_000),
      totalFederalTaxCents: d(2_000),
      federalIncomeTaxCents: d(2_000),
      federalIncomeTaxAfterCreditsCents: 0,
      federalNetInvestmentIncomeTaxCents: 0,
      deductionCents: d(30_000),
      qbiDeductionCents: 0,
      wagesCents: d(50_000),
      taxableInterestCents: 0,
      ordinaryDividendsCents: 0,
      usTreasuryInterestCents: 0,
      usTreasuryDividendCents: 0,
      netLongTermGainLossCents: 0,
      netShortTermGainLossCents: 0,
      combinedCapitalGainLossCents: 0,
      earnedIncomeCreditCents: 0,
      childAndDependentCareCreditCents: d(2_100),
      childAndDependentCareTentativeCreditCents: d(2_100),
      childTaxCreditAndOdcCents: 0,
      additionalChildTaxCreditCents: 0,
      form2441CreditRatePercent: 35,
    };

    const rescaled = AR_STATE_MODULE.calculate(input, baseFederal, math);
    const noCare = AR_STATE_MODULE.calculate(
      input,
      { ...baseFederal, childAndDependentCareCreditCents: 0, childAndDependentCareTentativeCreditCents: 0, form2441CreditRatePercent: 0 },
      math,
    );
    expect(lineOf(rescaled.state.lines, "7") - lineOf(noCare.state.lines, "7")).toBe(d(240));

    const negativeExpenses = AR_STATE_MODULE.calculate(input, { ...baseFederal, form2441EligibleExpensesCents: -d(1_000) }, math);
    expect(lineOf(negativeExpenses.state.lines, "7")).toBe(lineOf(noCare.state.lines, "7"));
  });

  it("uses AR2441 $5,000 exclusion cap for 2026 joint filers with > $5,000 federally excluded care benefits (reduced and zeroed federal base)", () => {
    const makeJointBenefitsDraft = (box10Dollars: number, expensesDollars: number): TaxReturnInputDraft => ({
      taxYear: 2026,
      state: "AR",
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [{ ...makeW2("p", "primary", 30_000), box10DependentCareBenefitsCents: d(box10Dollars) }, makeW2("s", "spouse", 20_000)],
      dependentCareExpensesCents: d(expensesDollars),
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: makeDependents(2),
    });

    const reducedFed = calculateReturn(makeJointBenefitsDraft(5_500, 6_000));
    const reducedFedNoCare = calculateReturn({
      ...makeJointBenefitsDraft(0, 0),
      w2s: [makeW2("p", "primary", 30_500), makeW2("s", "spouse", 20_000)],
    });
    expect(reducedFed.invariants).toEqual([]);
    expect(reducedFed.federal.form2441?.eligibleExpensesCents).toBe(d(500));
    expect(lineOf(reducedFed.state.lines, "IRC129-ADD")).toBe(d(500));
    expect(lineOf(reducedFed.state.lines, "7") - lineOf(reducedFedNoCare.state.lines, "7")).toBe(d(40));

    const zeroedFed = calculateReturn(makeJointBenefitsDraft(6_000, 6_000));
    const zeroedFedNoCare = calculateReturn({
      ...makeJointBenefitsDraft(0, 0),
      w2s: [makeW2("p", "primary", 31_000), makeW2("s", "spouse", 20_000)],
    });
    expect(zeroedFed.invariants).toEqual([]);
    expect(zeroedFed.federal.form2441?.eligibleExpensesCents).toBe(0);
    expect(zeroedFed.federal.childAndDependentCareCreditCents).toBe(0);
    expect(lineOf(zeroedFed.state.lines, "IRC129-ADD")).toBe(d(1_000));
    expect(lineOf(zeroedFed.state.lines, "7") - lineOf(zeroedFedNoCare.state.lines, "7")).toBe(d(40));

    fc.assert(
      fc.property(
        fc.integer({ min: 22_000, max: 80_000 }),
        fc.integer({ min: 22_000, max: 80_000 }),
        fc.integer({ min: 5_050, max: 7_500 }),
        fc.integer({ min: 0, max: 2_500 }),
        fc.constantFrom(1, 2),
        (primaryWages, spouseWages, box10Dollars, extraExpensesDollars, persons) => {
          const expensesDollars = box10Dollars + extraExpensesDollars;
          const withBenefits = calculateReturn({
            taxYear: 2026,
            state: "AR",
            filingStatus: "mfj",
            roundingMode: "cents",
            w2s: [
              { ...makeW2("p", "primary", primaryWages), box10DependentCareBenefitsCents: d(box10Dollars) },
              makeW2("s", "spouse", spouseWages),
            ],
            dependentCareExpensesCents: d(expensesDollars),
            dependentCareQualifyingPersons: persons,
            federalDependentCredits: makeDependents(persons),
          });
          const addbackDollars = box10Dollars - 5_000;
          const baselineNoCare = calculateReturn({
            taxYear: 2026,
            state: "AR",
            filingStatus: "mfj",
            roundingMode: "cents",
            w2s: [makeW2("p", "primary", primaryWages + addbackDollars), makeW2("s", "spouse", spouseWages)],
            dependentCareExpensesCents: 0,
            dependentCareQualifyingPersons: persons,
            federalDependentCredits: makeDependents(persons),
          });
          expect(withBenefits.invariants).toEqual([]);
          expect(baselineNoCare.invariants).toEqual([]);
          const arCapDollars = persons >= 2 ? 6_000 : 3_000;
          const arEligibleDollars = Math.max(0, Math.min(expensesDollars - 5_000, arCapDollars - 5_000, primaryWages, spouseWages));
          const preObbbaAgiDollars = primaryWages + spouseWages + addbackDollars;
          const preObbbaRatePct = statutoryPreObbbaRatePercent(preObbbaAgiDollars);
          const expectedCdccCents = Math.round((Math.round((d(arEligibleDollars) * preObbbaRatePct) / 100) * 20) / 100);
          expect(lineOf(withBenefits.state.lines, "7") - lineOf(baselineNoCare.state.lines, "7")).toBe(expectedCdccCents);
          expect(baselineNoCare.state.totalTaxCents - withBenefits.state.totalTaxCents).toBe(expectedCdccCents);
        },
      ),
      { numRuns: 50, seed: 0x41_52_129 },
    );
  });

  it("satisfies independent pre-OBBBA oracle across randomized AGI, filing statuses, dependents, and expenses", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("single" as const, "hoh" as const, "mfj" as const),
        fc.integer({ min: 40_000, max: 200_000 }),
        fc.integer({ min: 1, max: 3 }),
        fc.integer({ min: 500, max: 8_000 }),
        (filingStatus, agiDollars, persons, expensesDollars) => {
          const expectedCdccCents = expectedArCdccCents(filingStatus, agiDollars, persons, expensesDollars);

          for (const taxYear of [2025, 2026] as const) {
            const withCare = calculateReturn(makeArDraft(taxYear, filingStatus, agiDollars, persons, expensesDollars));
            const withoutCare = calculateReturn(makeArDraft(taxYear, filingStatus, agiDollars, persons, 0));
            expect(withCare.invariants).toEqual([]);
            expect(withoutCare.invariants).toEqual([]);

            const deltaCredits = lineOf(withCare.state.lines, "7") - lineOf(withoutCare.state.lines, "7");
            expect(deltaCredits).toBe(expectedCdccCents);
            expect(withoutCare.state.totalTaxCents - withCare.state.totalTaxCents).toBe(expectedCdccCents);
          }
        },
      ),
      { numRuns: 60, seed: 0x41_52_26 },
    );
  });
});
