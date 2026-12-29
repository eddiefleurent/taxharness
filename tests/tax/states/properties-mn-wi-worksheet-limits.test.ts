import { describe, expect, it } from "vitest";
import { MN_M1NR_FIELDS, mapMnM1NrFields } from "../../../src/export/states/pynr-wi-mn-ut-field-maps.js";
import { wi1NprCheckboxes, wiForm1Checkboxes } from "../../../src/export/states/state-checkbox-maps.js";
import type { StateResidency, TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";

const d = (dollars: number): number => Math.round(dollars * 100);
const YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];

const wages = (id: string, state: string, dollars: number, extra: Partial<NonNullable<TaxReturnInputDraft["w2s"]>[number]> = {}) => ({
  id,
  owner: "primary" as const,
  employer: "Synthetic Employer",
  state,
  box1WagesCents: d(dollars),
  box2FedWithheldCents: 0,
  box16StateWagesCents: d(dollars),
  ...extra,
});

const lineOf = (rows: readonly { line: string; amountCents: number }[], line: string): number =>
  rows.find((row) => row.line === line)?.amountCents ?? 0;

const printed = (text: Record<string, string>, field: string): number => Number((text[field] ?? "0").replaceAll(",", ""));

function draft(state: "MN" | "WI", taxYear: TaxYear, extra: Omit<TaxReturnInputDraft, "taxYear">): TaxReturnInputDraft {
  return { filingStatus: "single", ...extra, taxYear, state, roundingMode: "wholeDollar" };
}

describe("Schedule M1NR line 20 for student loan interest", () => {
  const minnesota = (taxYear: TaxYear, residency: StateResidency["residency"], treasury = 0) => {
    const entry = { state: "MN" as const, residency, stateSourceIncomeCents: d(30_000) };
    const input = draft("MN", taxYear, {
      w2s: [wages("w", "MN", 60_000 - treasury)],
      form1099Ints: [{ id: "i", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: d(treasury) }],
      studentLoanInterest: { interestPaidCents: d(2_500) },
      partYearStates: [entry],
    });
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.federal.agiCents).toBe(d(57_500));
    const row = result.stateReturns!.find((state) => state.code === "MN")!;
    return { input, result, row, entry };
  };

  it("is zero in both columns for a nonresident, so line 29 holds the whole $60,000", () => {
    for (const taxYear of YEARS) {
      const { row } = minnesota(taxYear, "nonresident");
      expect(lineOf(row.lines, "M1NR 26")).toBe(d(60_000));
      expect(lineOf(row.lines, "M1NR 28")).toBe(d(30_000));
      expect(row.apportionmentRatio).toBe(0.5);
      expect(lineOf(row.lines, "M1NR 32")).toBe(Math.round(lineOf(row.lines, "M1 10") / 200) * 100);
    }
  });

  it("is deducted in both columns for interest a part-year resident paid", () => {
    for (const taxYear of YEARS) expect(lineOf(minnesota(taxYear, "part_year").row.lines, "M1NR 26")).toBe(d(57_500));
  });

  it("foots column A on the printed schedule", () => {
    const { input, result, row, entry } = minnesota(2025, "nonresident", 1_000);
    const { text } = mapMnM1NrFields(input, row, result, entry);
    expect(printed(text, MN_M1NR_FIELDS.totalIncomeA)).toBe(60_000);
    expect(printed(text, MN_M1NR_FIELDS.totalAdjustmentsA)).toBe(1_000);
    expect(printed(text, MN_M1NR_FIELDS.worldwideAgi)).toBe(59_000);
  });
});

describe("Wisconsin 2026 Schedule I dependent care limit", () => {
  const family = (taxYear: TaxYear, primaryWages: number, benefits: number, filingStatus: "mfj" | "mfs" = "mfj") => {
    const result = calculateReturn(
      draft("WI", taxYear, {
        filingStatus,
        w2s: [
          wages("p", "WI", primaryWages, { box10DependentCareBenefitsCents: d(benefits) }),
          ...(filingStatus === "mfj" ? [wages("s", "WI", 50_000, { owner: "spouse" })] : []),
        ],
        dependentCareExpensesCents: d(10_000),
        dependentCareQualifyingPersons: 1,
        federalDependentCredits: { dependents: [{ age: 5, qualifyingChildUnder17: true }] },
      }),
    );
    expect(result.invariants).toEqual([]);
    return result.state;
  };

  it("adds back benefits above $5,000 and takes the credit on expenses above $5,000", () => {
    const state = family(2026, 80_000, 7_500);
    expect(lineOf(state.lines, "SCH-I")).toBe(d(2_500));
    expect(lineOf(state.lines, "14")).toBe(d(5_000 * 0.35));
    expect(state.totalTaxCents).toBe(family(2026, 82_500, 5_000).totalTaxCents);
  });

  it("uses $2,500 for married filing separately", () => {
    const state = family(2026, 80_000, 3_750, "mfs");
    expect(lineOf(state.lines, "SCH-I")).toBe(d(1_250));
    expect(state.totalTaxCents).toBe(family(2026, 81_250, 2_500, "mfs").totalTaxCents);
  });

  it("changes nothing at or below $5,000 or before 2026", () => {
    expect(lineOf(family(2026, 80_000, 5_000).lines, "SCH-I")).toBe(0);
    expect(lineOf(family(2025, 80_000, 5_000).lines, "SCH-I")).toBe(0);
  });

  it("carries the addition into Form 1NPR income", () => {
    const base = draft("WI", 2026, {
      filingStatus: "mfj",
      w2s: [wages("p", "WI", 80_000, { box10DependentCareBenefitsCents: d(7_500) }), wages("s", "WI", 50_000, { owner: "spouse" })],
      dependentCareExpensesCents: d(10_000),
      dependentCareQualifyingPersons: 1,
      partYearStates: [{ state: "WI", residency: "part_year", apportionmentRatio: 0.5 }],
    });
    const row = calculateReturn(base).stateReturns!.find((state) => state.code === "WI")!;
    expect(lineOf(row.lines, "33")).toBe(d(132_500));
  });
});

describe("Wisconsin 2026 disaster losses in the itemized deduction credit", () => {
  const credit = (taxYear: TaxYear, extra: Omit<TaxReturnInputDraft, "taxYear">): number => {
    const result = calculateReturn(draft("WI", taxYear, { w2s: [wages("w", "WI", 100_000)], ...extra }));
    expect(result.invariants).toEqual([]);
    return lineOf(result.state.lines, "13");
  };
  const event = (federallyDeclaredDisaster: boolean, insured = 0): Omit<TaxReturnInputDraft, "taxYear"> => ({
    form4684: {
      sectionAEvents: [
        ...(insured > 0
          ? [
              {
                properties: [
                  {
                    costOrAdjustedBasisCents: d(1_000),
                    insuranceOrReimbursementCents: d(1_000 + insured),
                    fmvBeforeCents: d(20_000),
                    fmvAfterCents: 0,
                  },
                ],
              },
            ]
          : []),
        {
          federallyDeclaredDisaster,
          stateDeclaredDisaster: !federallyDeclaredDisaster,
          isQualifiedDisasterLoss: federallyDeclaredDisaster,
          properties: [{ costOrAdjustedBasisCents: d(40_000), fmvBeforeCents: d(90_000), fmvAfterCents: d(50_000) }],
        },
      ],
    },
  });
  const fivePercent = (loss: number, deduction: number) => d(Math.round((loss - deduction) * 0.05));

  it("allows only the loss above $100 and 10% of income", () => {
    expect(credit(2026, event(true))).toBe(fivePercent(40_000 - 100 - 10_000, 4_344));
  });

  it("allows nothing for a disaster only a state declared", () => {
    expect(credit(2026, event(false))).toBe(0);
    expect(credit(2026, event(false, 6_000))).toBe(0);
  });

  it("offsets insurance gains before the 10% limit", () => {
    expect(credit(2026, event(true, 6_000))).toBe(fivePercent(40_000 - 100 - 6_000 - 10_000, 4_344));
  });

  it("restores the federal $500 floor on an entered net qualified loss", () => {
    expect(credit(2026, { qualifiedDisasterLossCents: d(39_500) })).toBe(credit(2026, event(true)));
    expect(credit(2026, { qualifiedDisasterLossCents: d(9_000) })).toBe(0);
  });

  it("leaves the federal amount alone before 2026", () => {
    expect(credit(2025, event(true))).toBe(credit(2025, { qualifiedDisasterLossCents: d(39_500) }));
    expect(credit(2025, event(true))).toBeGreaterThan(credit(2026, event(true)));
  });
});

describe("Wisconsin head of household who is married", () => {
  const household = (taxYear: TaxYear, realEstate: number, wiMarriedHeadOfHousehold?: boolean): TaxReturnInputDraft =>
    draft("WI", taxYear, {
      filingStatus: "hoh",
      w2s: [wages("w", "WI", 60_000)],
      scheduleA: { stateAndLocalTaxesCents: 0, realEstateTaxesCents: d(realEstate), mortgageInterestCents: 0, charitableCashCents: 0 },
      ...(wiMarriedHeadOfHousehold !== undefined && { wiMarriedHeadOfHousehold }),
    });

  it("limits the school property tax credit to $150 instead of $300", () => {
    for (const taxYear of YEARS) {
      const credit = (realEstate: number, married?: boolean) =>
        lineOf(calculateReturn(household(taxYear, realEstate, married)).state.lines, "16b");
      expect(credit(5_000)).toBe(d(300));
      expect(credit(5_000, false)).toBe(d(300));
      expect(credit(5_000, true)).toBe(d(150));
      expect(credit(1_000, true)).toBe(d(120));
    }
  });

  it("checks the married box on Form 1 and Form 1NPR", () => {
    expect(wiForm1Checkboxes(household(2025, 0, true)).status).toBe("Head#20Household#20Married");
    expect(wiForm1Checkboxes(household(2025, 0, false)).status).toBe("Head#20Household#20NOT#20Married");
    expect(wi1NprCheckboxes(household(2025, 0, true)).status).toBe("Yes");
    expect(wi1NprCheckboxes(household(2025, 0)).status).toBe("hoh");
  });
});
