import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/index.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { buildCalculatedStateResult, splitRefundableCredits } from "../../src/tax/states/brackets.js";
import { CALCULATED_STATES } from "../../src/tax/states/index.js";
import { loadStateModule } from "../../src/tax/states/loader.js";
import { proratedDeductionApportionment, ratioOfTaxApportionment } from "../../src/tax/states/part-year-methods.js";
import type { FilingStateCode, StateFederalContext } from "../../src/tax/states/types.js";
import { runProperty } from "../helpers/property-harness.js";

function w2(
  id: string,
  state: FilingStateCode,
  box1WagesCents: number,
  box16StateWagesCents = box1WagesCents,
  box17StateWithheldCents = 0,
) {
  return {
    id,
    owner: "primary" as const,
    employer: `${state} Employer`,
    box1WagesCents,
    box2FedWithheldCents: 0,
    state,
    box16StateWagesCents,
    box17StateWithheldCents,
  };
}

function findStateReturn(result: ReturnType<typeof calculateReturn>, code: FilingStateCode) {
  const row = result.stateReturns?.find((item) => item.code === code);
  if (!row) throw new Error(`Missing state return for ${code}`);
  return row;
}

describe("Shared pre-refundable OSTC tax tracking helpers", () => {
  it("splitRefundableCredits returns pre-refundable ostcEligibleTaxCents alongside net tax and excess refundable", () => {
    const partial = splitRefundableCredits(d(1_693), d(1_000));
    expect(partial).toEqual({
      totalTaxCents: d(693),
      refundableCreditsCents: 0,
      ostcEligibleTaxCents: d(1_693),
      absorbedRefundableCreditsCents: d(1_000),
    });

    const excess = splitRefundableCredits(d(800), d(1_200));
    expect(excess).toEqual({
      totalTaxCents: 0,
      refundableCreditsCents: d(400),
      ostcEligibleTaxCents: d(800),
      absorbedRefundableCreditsCents: d(800),
    });
  });

  it("buildCalculatedStateResult emits taxAfterNonrefundableCents as ostcEligibleTaxCents unless explicitly overridden", () => {
    const math = makeLineMath("wholeDollar");
    const parsed = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "CO",
      w2s: [w2("w1", "CO", d(50_000))],
    });

    const defaulted = buildCalculatedStateResult(parsed, math, {
      code: "CO",
      formName: "DR 0104",
      taxableIncomeCents: d(35_000),
      totalTaxCents: d(1_540),
      refundableCreditsCents: d(1_000),
      lines: [],
    });
    expect(defaulted.state.totalTaxCents).toBe(d(540));
    expect(defaulted.ostcEligibleTaxCents).toBe(d(1_540));

    const overridden = buildCalculatedStateResult(parsed, math, {
      code: "CO",
      formName: "DR 0104",
      taxableIncomeCents: d(35_000),
      totalTaxCents: d(540),
      ostcEligibleTaxCents: d(1_540),
      refundableCreditsCents: 0,
      lines: [],
    });
    expect(overridden.state.totalTaxCents).toBe(d(540));
    expect(overridden.ostcEligibleTaxCents).toBe(d(1_540));
  });

  it("ratioOfTaxApportionment and proratedDeductionApportionment populate pre-refundable ostcEligibleTaxCents", () => {
    const math = makeLineMath("wholeDollar");
    const parsed = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "RI",
      w2s: [w2("w1", "RI", d(60_000))],
    });
    const resident = buildCalculatedStateResult(parsed, math, {
      code: "RI",
      formName: "RI-1040",
      taxableIncomeCents: d(45_000),
      totalTaxCents: d(1_800),
      refundableCreditsCents: d(1_000),
      lines: [],
    });
    const ratioApp = ratioOfTaxApportionment("RI", "Form RI-1040NR", resident, d(60_000), math);
    const ratioRes = ratioApp.calculate({ state: "RI", residency: "part_year", stateSourceIncomeCents: d(30_000) }, { num: 1n, den: 2n });
    expect(ratioRes.totalTaxCents).toBe(d(400));
    expect(ratioRes.ostcEligibleTaxCents).toBe(d(900));

    const proratedApp = proratedDeductionApportionment(
      {
        code: "LA",
        formName: "Form IT-540B",
        totalIncomeCents: d(60_000),
        deductionCents: d(10_000),
        taxBeforeCredits: (taxable) => Math.round(taxable * 0.04),
        credits: { nonrefundableCents: d(200), refundableCents: d(1_000) },
        lines: { income: "1", deduction: "3", taxable: "4", tax: "5" },
      },
      math,
    );
    const proratedRes = proratedApp.calculate(
      { state: "LA", residency: "part_year", stateSourceIncomeCents: d(30_000) },
      { num: 1n, den: 2n },
    );
    expect(proratedRes.ostcEligibleTaxCents).toBe(d(900));
    expect(proratedRes.totalTaxCents).toBe(d(400));
  });
});

describe("NJ-to-NY commuter scenario with refundable NJ Child Tax Credit", () => {
  it("recovers full pre-refundable NJ OSTC ($1,686) and full $400 NJ Child Tax Credit on $60,000 NY wages", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "NJ",
      w2s: [w2("w1", "NY", d(60_000), d(60_000), d(3_000))],
      federalDependentCredits: { dependents: [{ age: 4, qualifyingChildUnder17: true }] },
      partYearStates: [
        { state: "NJ", residency: "full_year" },
        { state: "NY", residency: "nonresident", stateSourceIncomeCents: d(60_000) },
      ],
    };

    const result = calculateReturn(draft);
    expect(result.invariants).toEqual([]);

    const nj = findStateReturn(result, "NJ");
    expect(nj.otherStateTaxCreditCents).toBe(d(1_686));
    expect(nj.apportionedTaxBeforeCreditsCents).toBe(d(1_286));
    expect(nj.totalTaxCents).toBe(0);
    expect(nj.refundableCreditsCents).toBe(d(400));
    expect(nj.refundCents).toBe(d(400));
    expect(nj.amountOwedCents).toBe(0);
  });

  it("recovers full pre-refundable NJ OSTC and full $1,000 NJ Child Tax Credit at the <=$30,000 top CTC tier", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "NJ",
      w2s: [w2("w1", "NY", d(30_000), d(30_000), d(1_500))],
      federalDependentCredits: { dependents: [{ age: 4, qualifyingChildUnder17: true }] },
      partYearStates: [
        { state: "NJ", residency: "full_year" },
        {
          state: "NY",
          residency: "nonresident",
          stateSourceIncomeCents: d(30_000),
          doubleTaxedIncomeCents: d(30_000),
          actualOtherStateTaxPaidCents: d(1_500),
        },
      ],
    };

    const result = calculateReturn(draft);
    expect(result.invariants).toEqual([]);

    const nj = findStateReturn(result, "NJ");
    expect(nj.otherStateTaxCreditCents).toBe(d(412));
    expect(nj.totalTaxCents).toBe(0);
    expect(nj.refundableCreditsCents).toBe(d(1_000));
    expect(nj.refundCents).toBe(d(1_000));
    expect(nj.amountOwedCents).toBe(0);
  });
});

describe("Multistate refundable credit preservation across full-year and part-year states", () => {
  const fullYearCases: readonly {
    state: FilingStateCode;
    otherState: FilingStateCode;
    wagesCents: number;
    draftOverrides: Partial<TaxReturnInputDraft>;
  }[] = [
    {
      state: "NJ",
      otherState: "NY",
      wagesCents: d(60_000),
      draftOverrides: { federalDependentCredits: { dependents: [{ age: 4, qualifyingChildUnder17: true }] } },
    },
    {
      state: "MN",
      otherState: "CA",
      wagesCents: d(35_000),
      draftOverrides: {
        federalDependentCredits: { dependents: [{ age: 5, qualifyingChildUnder17: true }] },
        earnedIncomeCredit: { qualifyingChildrenCount: 1 },
      },
    },
    {
      state: "PA",
      otherState: "NY",
      wagesCents: d(45_000),
      draftOverrides: {
        dependentCareExpensesCents: d(3_000),
        dependentCareQualifyingPersons: 1,
        federalDependentCredits: { dependents: [{ age: 4, qualifyingChildUnder17: true }] },
      },
    },
    {
      state: "HI",
      otherState: "CA",
      wagesCents: d(45_000),
      draftOverrides: {
        dependentCareExpensesCents: d(3_000),
        dependentCareQualifyingPersons: 1,
        federalDependentCredits: { dependents: [{ age: 4, qualifyingChildUnder17: true }] },
      },
    },
    {
      state: "CO",
      otherState: "CA",
      wagesCents: d(45_000),
      draftOverrides: { federalDependentCredits: { dependents: [{ age: 4, qualifyingChildUnder17: true }] } },
    },
    {
      state: "CT",
      otherState: "NY",
      wagesCents: d(35_000),
      draftOverrides: {
        federalDependentCredits: { dependents: [{ age: 4, qualifyingChildUnder17: true }] },
        earnedIncomeCredit: { qualifyingChildrenCount: 1 },
      },
    },
    {
      state: "MI",
      otherState: "NY",
      wagesCents: d(35_000),
      draftOverrides: {
        federalDependentCredits: { dependents: [{ age: 4, qualifyingChildUnder17: true }] },
        earnedIncomeCredit: { qualifyingChildrenCount: 1 },
      },
    },
  ];

  for (const tc of fullYearCases) {
    it(`preserves refundable credits after OSTC for full-year ${tc.state} resident with out-of-state tax paid`, () => {
      const baseDraft: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "wholeDollar",
        state: tc.state,
        w2s: [w2("w1", tc.otherState, tc.wagesCents, tc.wagesCents, 0)],
        ...tc.draftOverrides,
      };
      const singleState = calculateReturn(baseDraft);
      const multiState = calculateReturn({
        ...baseDraft,
        partYearStates: [
          { state: tc.state, residency: "full_year" },
          {
            state: tc.otherState,
            residency: "nonresident",
            stateSourceIncomeCents: tc.wagesCents,
            doubleTaxedIncomeCents: tc.wagesCents,
            actualOtherStateTaxPaidCents: d(15_000),
          },
        ],
      });
      expect(multiState.invariants).toEqual([]);

      const row = findStateReturn(multiState, tc.state);
      const preRefundableTax = row.otherStateTaxCreditCents;
      const singleNetTaxPosition = singleState.state.totalTaxCents - (singleState.state.refundableCreditsCents ?? 0);
      const multiNetTaxPosition = row.totalTaxCents - (row.refundableCreditsCents ?? 0);

      expect(preRefundableTax).toBeGreaterThan(row.apportionedTaxBeforeCreditsCents);
      expect(row.totalTaxCents).toBe(0);
      expect(row.refundableCreditsCents ?? 0).toBeGreaterThan(singleState.state.refundableCreditsCents ?? 0);
      expect(singleNetTaxPosition - multiNetTaxPosition).toBe(preRefundableTax);
    });
  }

  for (const tc of fullYearCases) {
    it(`preserves prorated refundable credits after OSTC for part-year ${tc.state} resident`, () => {
      const halfWages = Math.round(tc.wagesCents / 2);
      const draft: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "wholeDollar",
        state: tc.state,
        w2s: [w2("w1", tc.otherState, tc.wagesCents, tc.wagesCents, 0)],
        ...tc.draftOverrides,
        partYearStates: [
          {
            state: tc.state,
            residency: "part_year",
            startDate: "2025-01-01",
            endDate: "2025-06-30",
            residentDays: 181,
            stateSourceIncomeCents: halfWages,
          },
          {
            state: tc.otherState,
            residency: "nonresident",
            stateSourceIncomeCents: halfWages,
            doubleTaxedIncomeCents: halfWages,
            actualOtherStateTaxPaidCents: d(15_000),
          },
        ],
      };

      const result = calculateReturn(draft);
      expect(result.invariants).toEqual([]);

      const row = findStateReturn(result, tc.state);
      expect(row.totalTaxCents).toBe(0);
      expect(row.otherStateTaxCreditCents).toBeGreaterThanOrEqual(row.apportionedTaxBeforeCreditsCents);
      if (tc.state !== "CT") {
        expect(row.refundableCreditsCents ?? 0).toBeGreaterThan(0);
      }
    });
  }
});

describe("Shared invariant across all registered state modules", () => {
  it("emits defined ostcEligibleTaxCents >= post-refundable totalTaxCents for every calculated state module with refundable credits", async () => {
    const math = makeLineMath("wholeDollar");
    const sampleInputs: readonly TaxReturnInputDraft[] = [
      {
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "wholeDollar",
        state: "NJ",
        w2s: [w2("w1", "NJ", d(35_000))],
        dependentCareExpensesCents: d(3_000),
        dependentCareQualifyingPersons: 1,
        federalDependentCredits: { dependents: [{ age: 4, qualifyingChildUnder17: true }] },
        earnedIncomeCredit: { qualifyingChildrenCount: 1 },
      },
      {
        taxYear: 2025,
        filingStatus: "mfj",
        roundingMode: "wholeDollar",
        state: "NJ",
        w2s: [w2("w1", "NJ", d(55_000))],
        federalDependentCredits: { dependents: [{ age: 3, qualifyingChildUnder17: true }] },
        earnedIncomeCredit: { qualifyingChildrenCount: 1 },
      },
    ];

    const excludedLocalSurtaxStates = new Set<FilingStateCode>(["CA", "IA", "IN", "MD", "NY"]);

    for (const draft of sampleInputs) {
      const baseReturn = calculateReturn(draft);
      const federal: StateFederalContext = {
        agiCents: baseReturn.federal.agiCents,
        taxableIncomeCents: baseReturn.federal.taxableIncomeCents,
        totalFederalTaxCents: baseReturn.federal.totalTaxCents,
        federalIncomeTaxCents: baseReturn.federal.totalTaxCents,
        federalIncomeTaxAfterCreditsCents: baseReturn.federal.totalTaxCents,
        federalNetInvestmentIncomeTaxCents: 0,
        deductionCents: baseReturn.federal.deductionCents,
        qbiDeductionCents: 0,
        wagesCents: baseReturn.federal.agiCents,
        taxableInterestCents: 0,
        ordinaryDividendsCents: 0,
        investmentIncomeCents: 0,
        netShortTermGainLossCents: 0,
        netLongTermGainLossCents: 0,
        combinedCapitalGainLossCents: 0,
        childTaxCreditAndOdcCents: baseReturn.federal.childTaxCreditAndOdcCents ?? 0,
        additionalChildTaxCreditCents: baseReturn.federal.additionalChildTaxCreditCents ?? 0,
        usTreasuryInterestCents: 0,
        usTreasuryDividendCents: 0,
        eicEarnedIncomeCents: baseReturn.federal.agiCents,
        earnedIncomeCreditCents: baseReturn.federal.earnedIncomeCreditCents,
        childAndDependentCareCreditCents: baseReturn.federal.childAndDependentCareCreditCents,
        childAndDependentCareTentativeCreditCents: baseReturn.federal.childAndDependentCareCreditCents,
      };

      for (const code of CALCULATED_STATES) {
        const mod = await loadStateModule(code);
        if (!mod) continue;
        const parsed = TaxReturnInputSchema.parse({ ...draft, state: code });
        const output = mod.calculate(parsed, federal, math);
        if (output.state.status !== "calculated") continue;
        if (output.ostcEligibleTaxCents !== undefined) {
          expect(output.ostcEligibleTaxCents, `${code} ostcEligibleTaxCents should be non-negative`).toBeGreaterThanOrEqual(0);
          if (!excludedLocalSurtaxStates.has(code)) {
            expect(output.ostcEligibleTaxCents, `${code} ostcEligibleTaxCents >= totalTaxCents`).toBeGreaterThanOrEqual(
              output.state.totalTaxCents,
            );
          }
        }
        if ((output.state.refundableCreditsCents ?? 0) > 0) {
          expect(Number.isSafeInteger(output.ostcEligibleTaxCents), `${code} OSTC base must be integer cents`).toBe(true);
          if (!excludedLocalSurtaxStates.has(code)) {
            expect(output.ostcEligibleTaxCents, `${code} with refundable credits must not be below totalTaxCents`).toBeGreaterThanOrEqual(
              output.state.totalTaxCents,
            );
          }
        }
        if (output.apportionment) {
          const partYear = output.apportionment.calculate(
            {
              state: code,
              residency: "part_year",
              startDate: "2025-01-01",
              endDate: "2025-06-30",
              residentDays: 181,
              stateSourceIncomeCents: Math.round(federal.agiCents / 2),
            },
            { num: 1n, den: 2n },
          );
          if (partYear.ostcEligibleTaxCents !== undefined && !excludedLocalSurtaxStates.has(code)) {
            expect(partYear.ostcEligibleTaxCents, `${code} part-year ostcEligibleTaxCents >= totalTaxCents`).toBeGreaterThanOrEqual(
              partYear.totalTaxCents,
            );
          }
        }
      }
    }
  });

  it("property: NJ commuter OSTC + recovered CTC improves net balance by exact pre-refundable NJ tax across incomes", () => {
    runProperty({
      name: "NJ commuter preserves full refundable CTC across eligible incomes",
      runs: 20,
      baseSeed: 0x4e4a_2025,
      generate: (rng) => ({ wagesCents: rng.int(35, 78) * 100_000 }),
      check: ({ wagesCents }) => {
        const baseDraft: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "wholeDollar",
          state: "NJ",
          w2s: [w2("w1", "NY", wagesCents, wagesCents, 0)],
          federalDependentCredits: { dependents: [{ age: 3, qualifyingChildUnder17: true }] },
        };
        const single = calculateReturn(baseDraft);
        const multi = calculateReturn({
          ...baseDraft,
          partYearStates: [
            { state: "NJ", residency: "full_year" },
            {
              state: "NY",
              residency: "nonresident",
              stateSourceIncomeCents: wagesCents,
              doubleTaxedIncomeCents: wagesCents,
              actualOtherStateTaxPaidCents: d(15_000),
            },
          ],
        });
        const nj = findStateReturn(multi, "NJ");
        expect(nj.totalTaxCents).toBe(0);
        expect(nj.otherStateTaxCreditCents).toBeGreaterThan(nj.apportionedTaxBeforeCreditsCents);
        const singleNet = single.state.totalTaxCents - (single.state.refundableCreditsCents ?? 0);
        const multiNet = nj.totalTaxCents - (nj.refundableCreditsCents ?? 0);
        expect(singleNet - multiNet).toBe(nj.otherStateTaxCreditCents);
      },
    });
  });
});
