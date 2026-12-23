import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/index.js";
import type { StateResidency, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";
import { makeDependent } from "../helpers/state-wage-return.js";

const REVIEW_CODE = "GA_ITEMIZER_CREDIT_RESIDENCY_REVIEW";

function wages(dollars: number) {
  return { id: "w", employer: "Employer", owner: "primary" as const, box1WagesCents: d(dollars), box2FedWithheldCents: 0 };
}

describe("State round 3 review gaps", () => {
  it("property: Georgia itemizer credit resolves move dates, day counts, and month counts", () => {
    runProperty({
      name: "GA_ITEMIZER_CREDIT_RESIDENCY_FACTS",
      runs: 6,
      baseSeed: 0x4741_5256,
      generate: (rng: SeededRng) => ({ taxYear: rng.pick([2024, 2025, 2026] as const), wageDollars: rng.int(120_000, 180_000) }),
      check: ({ taxYear, wageDollars }) => {
        const base: TaxReturnInputDraft = {
          taxYear,
          state: "GA",
          filingStatus: "single",
          roundingMode: "cents",
          w2s: [wages(wageDollars)],
          scheduleA: { mortgageInterestCents: d(22_000), realEstateTaxesCents: d(9_000), charitableCashCents: d(6_000) },
        };
        const fullTax = calculateReturn(base).state.totalTaxCents;
        const cases: [Partial<StateResidency>, boolean, boolean][] = [
          [{ startDate: `${taxYear}-10-01`, endDate: `${taxYear}-12-31`, residentDays: 92 }, true, false],
          [{ startDate: `${taxYear}-01-01`, endDate: `${taxYear}-03-31` }, false, false],
          [{ startDate: `${taxYear}-02-01`, endDate: `${taxYear}-08-02` }, true, false],
          [{ startDate: `${taxYear}-03-01`, endDate: `${taxYear}-08-29` }, false, false],
          [{ startDate: `${taxYear}-03-01`, endDate: `${taxYear}-08-30` }, true, false],
          [{ residentMonths: 8 }, true, false],
          [{ residentMonths: 3 }, false, true],
          [{ residentDays: 182 }, false, true],
          [{ residentDays: 183 }, true, false],
          [{}, true, true],
        ];
        for (const [facts, eligible, needsReview] of cases) {
          const result = calculateReturn({
            ...base,
            partYearStates: [{ state: "GA", residency: "part_year", apportionmentRatio: 1, ...facts }],
          });
          expect(result.state.totalTaxCents - fullTax, JSON.stringify(facts)).toBe(eligible ? 0 : d(300));
          expect(JSON.stringify(result).includes(REVIEW_CODE), JSON.stringify(facts)).toBe(needsReview);
        }
      },
    });
  });

  it("property: Pennsylvania Schedule SP eligibility starts before the HSA deduction and adds excluded home-sale gain", () => {
    runProperty({
      name: "PA_SCHEDULE_SP_LINE_9_AND_HOME_SALE",
      runs: 8,
      baseSeed: 0x5041_4c39,
      generate: (rng: SeededRng) => ({ hsaDollars: rng.int(1_500, 3_500), gainDollars: rng.int(10_000, 200_000) }),
      check: ({ hsaDollars, gainDollars }) => {
        const base: TaxReturnInputDraft = {
          taxYear: 2025,
          state: "PA",
          filingStatus: "single",
          roundingMode: "cents",
          w2s: [wages(9_000)],
        };
        const withHsa = calculateReturn({
          ...base,
          hsa: { coverage: "self", eligibleMonths: 12, directContributionsCents: d(hsaDollars) },
        });
        expect(withHsa.state.taxableIncomeCents).toBe(d(9_000 - hsaDollars));
        expect(withHsa.state.totalTaxCents).toBe(Math.round((d(9_000 - hsaDollars) * 307) / 10_000));

        const poor: TaxReturnInputDraft = { ...base, w2s: [wages(6_000)] };
        expect(calculateReturn(poor).state.totalTaxCents).toBe(0);
        const sold = calculateReturn({
          ...poor,
          homeSale: { salePriceCents: d(100_000 + gainDollars), adjustedBasisCents: d(100_000), ownershipMonths: 36, useMonths: 36 },
        });
        expect(sold.state.totalTaxCents).toBe(18_420);
      },
    });
  });

  it("property: South Carolina EITC is limited to full-year residents", () => {
    runProperty({
      name: "SC_EITC_FULL_YEAR_RESIDENT_ONLY",
      runs: 10,
      baseSeed: 0x5343_4659,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick([2024, 2025, 2026] as const),
        residency: rng.pick(["part_year", "nonresident"] as const),
        wageDollars: rng.int(38_000, 45_000),
      }),
      check: ({ taxYear, residency, wageDollars }) => {
        const base: TaxReturnInputDraft = {
          taxYear,
          state: "SC",
          filingStatus: "single",
          roundingMode: "cents",
          w2s: [wages(wageDollars)],
          federalDependentCredits: { primaryTin: "work_ssn", dependents: [{ ...makeDependent(true), age: 5 }] },
        };
        const eitc: TaxReturnInputDraft = {
          ...base,
          earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
        };
        const partYearStates = [{ state: "SC" as const, residency, apportionmentRatio: 0.8 }];
        expect(calculateReturn(eitc).state.totalTaxCents).toBeLessThan(calculateReturn(base).state.totalTaxCents);
        const claimed = calculateReturn({ ...eitc, partYearStates });
        expect(claimed.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
        expect(claimed.state.totalTaxCents).toBe(calculateReturn({ ...base, partYearStates }).state.totalTaxCents);
      },
    });
  });
});
