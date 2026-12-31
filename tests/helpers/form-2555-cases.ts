import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";

const form2555Case = {
  w2s: [{ id: "f2555-job", owner: "primary" as const, employer: "Abroad Co", box1WagesCents: 90_000_00, box2FedWithheldCents: 0 }],
  scheduleCNetProfitCents: 90_000_00,
  foreignEarnedIncome: [
    {
      qualifyingTest: "bona_fide_residence" as const,
      qualifyingDays: 365,
      foreignEarnedWagesCents: 90_000_00,
      foreignSelfEmploymentIncomeCents: 90_000_00,
      housingExpensesCents: 35_000_00,
      deductionsAllocableToExcludedIncomeCents: 2_000_00,
      priorHousingDeductionCarryforwardCents: 1_000_00,
    },
  ],
} satisfies Omit<TaxReturnInputDraft, "taxYear">;

const form2555UnclaimedHousingCase = {
  w2s: form2555Case.w2s,
  foreignEarnedIncome: [{ qualifyingTest: "bona_fide_residence" as const, qualifyingDays: 365, foreignEarnedWagesCents: 90_000_00 }],
} satisfies Omit<TaxReturnInputDraft, "taxYear">;

export const form2555Cases = {
  "form 2555 exclusions and housing deduction": form2555Case,
  "form 2555 without a housing claim": form2555UnclaimedHousingCase,
} satisfies Record<string, Omit<TaxReturnInputDraft, "taxYear">>;
