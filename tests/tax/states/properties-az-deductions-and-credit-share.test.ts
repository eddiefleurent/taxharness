import { describe, expect, it } from "vitest";
import { azDeductionDetails } from "../../../src/export/states/az-pynr-field-maps.js";
import { AZ_140_FIELDS, mapAz140Fields } from "../../../src/export/states/co-az-md-in-field-maps.js";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { runProperty } from "../../helpers/property-harness.js";

type Extra = Partial<TaxReturnInputDraft>;

const YEARS = [2022, 2023, 2024, 2025, 2026] as const;
const STANDARD: Record<"single" | "mfj" | "hoh", Record<TaxYear, number>> = {
  single: { 2022: 12_950, 2023: 13_850, 2024: 14_600, 2025: 15_750, 2026: 16_100 },
  mfj: { 2022: 25_900, 2023: 27_700, 2024: 29_200, 2025: 31_500, 2026: 32_200 },
  hoh: { 2022: 19_400, 2023: 20_800, 2024: 21_900, 2025: 23_625, 2026: 24_150 },
};
const CHARITY_PERCENT = { 2022: 27, 2023: 31, 2024: 33, 2025: 34 } as const;
const cents = (dollars: number) => Math.round(dollars * 100);
const halfUp = (value: number) => Math.floor(value + 0.5 + 1e-9);

function draft(taxYear: TaxYear, filingStatus: FilingStatus, wagesDollars: number, extra: Extra = {}): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    state: "AZ",
    roundingMode: "wholeDollar",
    w2s: [{ id: "w", owner: "primary", employer: "Synthetic Employer", box1WagesCents: cents(wagesDollars), box2FedWithheldCents: 0 }],
    ...extra,
  };
}

const taxable = (input: TaxReturnInputDraft) => calculateReturn(input).state.taxableIncomeCents / 100;

describe("Form 140: the standard deduction grows by a share of charitable gifts", () => {
  it("adds 27%, 31%, 33% and 34% of $4,000 for 2022 through 2025", () => {
    for (const [taxYear, added] of [
      [2022, 1_080],
      [2023, 1_240],
      [2024, 1_320],
      [2025, 1_360],
    ] as const) {
      const gifts = draft(taxYear, "single", 60_000, { scheduleA: { charitableCashCents: cents(4_000) } });
      expect(taxable(gifts)).toBe(60_000 - STANDARD.single[taxYear] - added);
    }
  });

  it("applies the printed percentage to cash and property gifts, and the PDF map agrees", () => {
    runProperty({
      name: "AZ_CHARITY_STANDARD_DEDUCTION",
      runs: 40,
      baseSeed: 0x140_0044,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025] as const),
        status: rng.pick(["single", "mfj", "hoh"] as const),
        wages: rng.int(60_000, 150_000),
        cash: rng.int(0, 5_000),
        property: rng.int(0, 2_000),
      }),
      check: ({ taxYear, status, wages, cash, property }) => {
        const input = draft(taxYear, status, wages, {
          scheduleA: { charitableCashCents: cents(cash), charitableNonCashCents: cents(property) },
        });
        const added = halfUp(((cash + property) * CHARITY_PERCENT[taxYear]) / 100);
        const result = calculateReturn(input);
        expect(result.state.taxableIncomeCents / 100).toBe(wages - STANDARD[status][taxYear] - added);
        const details = azDeductionDetails(input, result);
        expect(details.usingItemized).toBe(false);
        expect(details.charitablePotential).toBe(cents(added));
      },
    });
  });
});

describe("Arizona Schedule A starts from the federal total, so capped state and local taxes count", () => {
  it("uses $10,000 of $18,000 in taxes for 2024 and all $18,000 for 2025", () => {
    const scheduleA = { stateAndLocalTaxesCents: cents(8_000), realEstateTaxesCents: cents(10_000), mortgageInterestCents: cents(12_000) };
    expect(taxable(draft(2024, "single", 200_000, { scheduleA }))).toBe(200_000 - 22_000);
    expect(taxable(draft(2025, "single", 200_000, { scheduleA }))).toBe(200_000 - 30_000);
    expect(taxable(draft(2026, "single", 200_000, { scheduleA }))).toBe(200_000 - 22_000);
  });

  it("caps income or sales tax plus property tax, never mortgage interest or medical costs", () => {
    runProperty({
      name: "AZ_ITEMIZED_SALT",
      runs: 50,
      baseSeed: 0x140_0043,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        wages: rng.int(80_000, 300_000),
        incomeTax: rng.int(0, 15_000),
        salesTax: rng.int(0, 5_000),
        home: rng.int(0, 15_000),
        car: rng.int(0, 1_000),
        interest: rng.int(18_000, 30_000),
        medical: rng.int(0, 5_000),
      }),
      check: ({ taxYear, wages, incomeTax, salesTax, home, car, interest, medical }) => {
        const input = draft(taxYear, "single", wages, {
          scheduleA: {
            stateAndLocalTaxesCents: cents(incomeTax),
            stateAndLocalGeneralSalesTaxCents: cents(salesTax),
            realEstateTaxesCents: cents(home),
            personalPropertyTaxesCents: cents(car),
            mortgageInterestCents: cents(interest),
            medicalExpensesCents: cents(medical),
          },
        });
        const paid = Math.max(incomeTax, salesTax) + home + car;
        const limit = taxYear === 2025 ? 40_000 : 10_000;
        const itemized = interest + medical + Math.min(paid, limit);
        const result = calculateReturn(input);
        expect(result.state.taxableIncomeCents / 100).toBe(wages - itemized);
        expect(azDeductionDetails(input, result).azItemized).toBe(cents(itemized));
      },
    });
  });
});

describe("A.R.S. 43-1022(23): long-term care premiums are subtracted when the filer does not itemize", () => {
  const premiums = (dollars: number): Extra => ({
    primaryAge: 58,
    scheduleA: { longTermCarePremiums: [{ owner: "primary", premiumsPaidCents: cents(dollars), insuredAge: 58 }] },
  });

  it("subtracts a $3,000 premium from Arizona income", () => {
    expect(taxable(draft(2025, "single", 70_000, premiums(3_000)))).toBe(70_000 - 15_750 - 3_000);
    expect(taxable(draft(2022, "mfj", 70_000, premiums(3_000)))).toBe(70_000 - 25_900 - 3_000);
  });

  it("keeps the premium out of the U.S. obligations line of the Form 140 PDF and names line 36", () => {
    runProperty({
      name: "AZ_FORM_140_LINES_29_AND_36",
      runs: 40,
      baseSeed: 0x140_0036,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025] as const),
        premium: rng.int(1, 4_000),
        treasury: rng.int(0, 5_000),
      }),
      check: ({ taxYear, premium, treasury }) => {
        const input = draft(taxYear, "single", 70_000, {
          ...premiums(premium),
          form1099Ints: [
            { id: "i", payer: "Synthetic Bank", owner: "primary", box1InterestCents: 0, box3UsTreasuryInterestCents: cents(treasury) },
          ],
        });
        const result = calculateReturn(input);
        const mapped = mapAz140Fields(input, result.state, result);
        expect(Number(mapped.text[AZ_140_FIELDS.usObligations])).toBe(treasury);
        expect(Number(mapped.text[AZ_140_FIELDS.afterSubtractions])).toBe(70_000);
        expect(Number(mapped.text[AZ_140_FIELDS.beforeExemptions])).toBe(70_000 - premium);
        expect(mapped.warnings.filter((warning) => warning.includes(`other subtractions of $${premium} `))).toHaveLength(1);
      },
    });
  });

  it("gives the premium once: as a subtraction, or inside itemized medical costs", () => {
    const itemizer = draft(2025, "single", 200_000, {
      ...premiums(3_000),
      scheduleA: { ...premiums(3_000).scheduleA, mortgageInterestCents: cents(40_000) },
    });
    const without = draft(2025, "single", 200_000, { scheduleA: { mortgageInterestCents: cents(40_000) } });
    const saved = taxable(without) - taxable(itemizer);
    expect(saved).toBeGreaterThan(0);
    expect(saved).toBeLessThanOrEqual(3_000);
  });
});

describe("Form 309: the credit share is income taxed by both states over Arizona income before exemptions", () => {
  it("divides by Arizona income after subtractions and rounds to four places", () => {
    runProperty({
      name: "AZ_FORM_309_SHARE",
      runs: 40,
      baseSeed: 0x309_0009,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        wages: rng.int(60_000, 150_000),
        benefits: rng.int(0, 30_000),
        treasury: rng.int(0, 15_000),
        room: rng.next(),
      }),
      check: ({ taxYear, wages, benefits, treasury, room }) => {
        const both = Math.floor(wages * (0.1 + 0.8 * room));
        const result = calculateReturn(
          draft(taxYear, "single", wages, {
            primaryAge: 68,
            ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: cents(benefits) }],
            form1099Ints: [{ id: "i", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: cents(treasury) }],
            partYearStates: [
              {
                state: "AZ",
                residency: "full_year",
                otherStateCredits: [{ otherState: "UT", doubleTaxedIncomeCents: cents(both), actualOtherStateTaxPaidCents: cents(50_000) }],
              },
              { state: "UT", residency: "nonresident", stateSourceIncomeCents: cents(both) },
            ],
          }),
        );
        const seniorDeduction = result.federal.obbbDeductions?.seniorDeductionCents ?? 0;
        const arizonaIncome = wages - seniorDeduction / 100;
        const row = result.stateReturns?.find((state) => state.code === "AZ");
        const credit = (row?.otherStateTaxCreditCents ?? 0) / 100;
        const tax = (row?.totalTaxCents ?? 0) / 100 + credit;
        const share = Math.floor((both * 20_000 + arizonaIncome) / (2 * arizonaIncome));
        expect(credit).toBe(Math.floor((tax * Math.min(share, 10_000) * 2 + 10_000) / 20_000));
      },
    });
  });
});
