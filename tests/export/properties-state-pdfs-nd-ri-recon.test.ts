import { describe, expect, it } from "vitest";
import { mapRiRi1040Fields, RI_RI1040_FIELDS } from "../../src/export/states/nd-ri-field-maps.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const F = RI_RI1040_FIELDS;

function makeInput(extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "RI",
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: 11_000_000,
        box2FedWithheldCents: 1_800_000,
        state: "RI",
        box16StateWagesCents: 11_000_000,
        box17StateWithheldCents: 450_000,
      },
    ],
    stateEstimatedPaymentsCents: { RI: 50_000 },
    ...extra,
  };
}

function stateRow(result: ReturnType<typeof calculateReturn>) {
  return result.stateReturns?.find((s) => s.code === "RI") ?? result.state;
}

function ostcOf(s: ReturnType<typeof stateRow>): number {
  return "otherStateTaxCreditCents" in s && typeof s.otherStateTaxCreditCents === "number" ? s.otherStateTaxCreditCents : 0;
}

const lineOf = (s: ReturnType<typeof stateRow>, n: string): number => s.lines.find((l) => l.line === n)?.amountCents ?? 0;

function moneyPair(m: ReturnType<typeof mapRiRi1040Fields>, field: string): number {
  return Number(m.text[field]) * 100 + Number(m.text[field.replace(/\[0\]$/, "-00[0]")] ?? 0);
}

function expectSch2Reconciled(result: ReturnType<typeof calculateReturn>, m: ReturnType<typeof mapRiRi1040Fields>, code: string): void {
  const s = stateRow(result);
  const ostc = ostcOf(s);
  expect(ostc, "engine ostc").toBeGreaterThan(0);
  expect(moneyPair(m, F.otherStateCredit9b)).toBe(ostc);
  expect(moneyPair(m, F.sch2MaxCredit29)).toBe(ostc);
  expect(moneyPair(m, F.sch2MaxCredit29)).toBe(moneyPair(m, F.otherStateCredit9b));
  for (const field of [F.sch2OtherStateIncome24, F.sch2Ratio26, F.sch2TentativeCredit27]) {
    expect(m.text[field], field).toBeUndefined();
  }
  expect(m.warnings.some((w) => w.includes(code))).toBe(true);
  expect(result.invariants).toEqual([]);
}

const ostcCo: Partial<TaxReturnInputDraft> = {
  partYearStates: [
    {
      state: "RI",
      residency: "full_year",
      otherStateCredits: [{ otherState: "CO", doubleTaxedIncomeCents: 4_000_000, actualOtherStateTaxPaidCents: 200_000 }],
    },
    { state: "CO", residency: "nonresident", stateSourceIncomeCents: 4_000_000 },
  ],
};

describe("RI-1040 line 13b cents and Schedule II reconciliation", () => {
  it("fills the real Page2 RIIncomeTax-00 cents widget so 13b equals 13a in both rounding modes", () => {
    expect(F.totalTax13bCents).toBe("topmostSubform[0].Page2[0].RIIncomeTax-00[0]");
    expect(F.totalTax13b).toBe("topmostSubform[0].Page2[0].TotalRITax[0]");
    for (const mode of ["wholeDollar", "cents"] as const) {
      const input = TaxReturnInputSchema.parse(
        makeInput({
          roundingMode: mode,
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Synthetic Employer",
              box1WagesCents: 20_000_123,
              box2FedWithheldCents: 1_800_000,
              state: "RI",
              box16StateWagesCents: 20_000_123,
              box17StateWithheldCents: 450_037,
            },
          ],
        }),
      );
      const result = calculateReturn(input);
      expect(result.invariants).toEqual([]);
      const s = stateRow(result);
      const m = mapRiRi1040Fields(input, s, result);
      const total13bCents = Number(m.text[F.totalTax13b]) * 100 + Number(m.text[F.totalTax13bCents]);
      expect(moneyPair(m, F.totalTax13a)).toBe(s.totalTaxCents);
      expect(total13bCents).toBe(s.totalTaxCents);
      expect(total13bCents).toBe(moneyPair(m, F.totalTax13a));
      if (mode === "cents") {
        expect(s.totalTaxCents).toBe(797_021);
        expect(m.text[F.totalTax13bCents]).toBe("21");
        expect(m.text[F.totalTax13b]).toBe("7970");
      }
    }
  });

  it("reconciles Schedule II lines 24-29 with line 9b when RI modifications change RI AGI", () => {
    const input = TaxReturnInputSchema.parse(
      makeInput({
        form1099Ints: [{ id: "i", payer: "Treasury", box1InterestCents: 2_000_000, box3UsTreasuryInterestCents: 2_000_000 }],
        ...ostcCo,
      }),
    );
    const result = calculateReturn(input);
    const s = stateRow(result);
    const ostc = ostcOf(s);
    const riAgi = lineOf(s, "1");
    expect(lineOf(s, "1t")).toBeGreaterThan(0);
    expect(riAgi).not.toBe(result.federal.agiCents);
    expect(ostc).toBeGreaterThan(0);
    const m = mapRiRi1040Fields(input, s, result);
    const taxLess23 = moneyPair(m, F.sch2TaxLess23);
    const expectedTentative = Math.round((taxLess23 * 4_000_000) / riAgi / 100) * 100;
    expect(moneyPair(m, F.sch2OtherStateIncome24)).toBe(4_000_000);
    expect(moneyPair(m, F.sch2ModifiedAgi25)).toBe(riAgi);
    expect(m.text[F.sch2Ratio26]).toBe((4_000_000 / riAgi).toFixed(4));
    expect(moneyPair(m, F.sch2TentativeCredit27)).toBe(expectedTentative);
    expect(moneyPair(m, F.sch2TaxPaid28)).toBe(200_000);
    expect(moneyPair(m, F.sch2MaxCredit29)).toBe(ostc);
    expect(moneyPair(m, F.otherStateCredit9b)).toBe(ostc);
    expect(ostc).toBe(Math.min(taxLess23, expectedTentative, 200_000));
    expect(m.warnings.some((w) => w.includes("RI_SCHEDULE_II_SUMMARY_ONLY"))).toBe(false);
    expect(result.invariants).toEqual([]);
  });

  it("fills Schedule II before applying refundable RI EITC and reconciles line 29 with line 9b", () => {
    const input = TaxReturnInputSchema.parse(
      makeInput({
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Synthetic Employer",
            box1WagesCents: 4_500_000,
            box2FedWithheldCents: 500_000,
            state: "RI",
            box16StateWagesCents: 4_500_000,
            box17StateWithheldCents: 200_000,
          },
        ],
        earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
        federalDependentCredits: {
          primaryTin: "work_ssn",
          specialSituations: false,
          dependents: [{ age: 5, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
        },
        partYearStates: [
          {
            state: "RI",
            residency: "full_year",
            otherStateCredits: [{ otherState: "CO", doubleTaxedIncomeCents: 2_500_000, actualOtherStateTaxPaidCents: 150_000 }],
          },
          { state: "CO", residency: "nonresident", stateSourceIncomeCents: 2_500_000 },
        ],
      }),
    );
    const result = calculateReturn(input);
    const s = stateRow(result);
    expect(lineOf(s, "14b")).toBeGreaterThan(0);
    const m = mapRiRi1040Fields(input, s, result);
    const eitcApplied = Math.max(0, sumSafeCents([lineOf(s, "14b"), -(s.refundableCreditsCents ?? 0)]));
    expect(eitcApplied).toBeGreaterThan(0);
    expect(moneyPair(m, F.otherCredits9c)).toBe(eitcApplied);
    expect(m.warnings.some((w) => w.includes("RI_EITC_BUNDLED"))).toBe(true);
    const taxBeforeEitc = moneyPair(m, F.sch2TaxLess23);
    const expectedCredit = Math.round((taxBeforeEitc * 5) / 9 / 100) * 100;
    expect(moneyPair(m, F.sch2OtherStateIncome24)).toBe(2_500_000);
    expect(moneyPair(m, F.sch2ModifiedAgi25)).toBe(4_500_000);
    expect(m.text[F.sch2Ratio26]).toBe("0.5556");
    expect(moneyPair(m, F.sch2TentativeCredit27)).toBe(expectedCredit);
    expect(moneyPair(m, F.sch2TaxPaid28)).toBe(150_000);
    expect(moneyPair(m, F.sch2MaxCredit29)).toBe(expectedCredit);
    expect(moneyPair(m, F.otherStateCredit9b)).toBe(expectedCredit);
    expect(ostcOf(s)).toBe(expectedCredit);
    expect(s.totalTaxCents).toBe(taxBeforeEitc - expectedCredit - eitcApplied);
    expect(m.warnings.some((w) => w.includes("RI_SCHEDULE_II_SUMMARY_ONLY"))).toBe(false);
    expect(result.invariants).toEqual([]);
  });

  it("summarizes multi-state OSTC on line 29 with only the first abbreviation and the multi-state advisory", () => {
    const input = TaxReturnInputSchema.parse(
      makeInput({
        partYearStates: [
          {
            state: "RI",
            residency: "full_year",
            otherStateCredits: [
              { otherState: "CO", doubleTaxedIncomeCents: 4_000_000, actualOtherStateTaxPaidCents: 200_000 },
              { otherState: "MA", doubleTaxedIncomeCents: 3_000_000, actualOtherStateTaxPaidCents: 150_000 },
            ],
          },
          { state: "CO", residency: "nonresident", stateSourceIncomeCents: 4_000_000 },
          { state: "MA", residency: "nonresident", stateSourceIncomeCents: 3_000_000 },
        ],
      }),
    );
    const result = calculateReturn(input);
    const s = stateRow(result);
    const items =
      (s as { otherStateTaxCredits?: ReadonlyArray<{ otherState: string; actualOtherStateTaxPaidCents?: number }> }).otherStateTaxCredits ??
      [];
    expect(items.length).toBeGreaterThan(1);
    const m = mapRiRi1040Fields(input, s, result);
    expectSch2Reconciled(result, m, "RI_SCHEDULE_II_MULTI_STATE_SUMMARY");
    expect(m.text[F.sch2StateAbbrev28]).toBe(items[0]!.otherState);
    expect(m.text[F.sch2StateAbbrev28]).toHaveLength(2);
    expect(m.text[F.sch2StateAbbrev28]).not.toContain(",");
    expect(moneyPair(m, F.sch2TaxPaid28)).toBe(sumSafeCents(items.map((item) => item.actualOtherStateTaxPaidCents ?? 0)));
  });
});
