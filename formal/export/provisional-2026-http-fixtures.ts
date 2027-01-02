import type { Provisional2026WarningCode } from "../../src/tax/states/provisional-params.js";

const childAge2 = { age: 2, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true };

const childCare = {
  federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [childAge2] },
  dependentCareExpensesCents: 600_000,
  dependentCareQualifyingPersons: 1,
};

function make2026Body(
  state: "AR" | "CA" | "DC" | "ID" | "MD" | "MI" | "NY" | "OR",
  wagesCents: number,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    taxYear: 2026,
    filingStatus: "single",
    state,
    roundingMode: "wholeDollar",
    w2s: [{ id: "w1", owner: "primary", employer: "Example Co", state, box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    ...extra,
  };
}

export const PROVISIONAL_2026_HTTP_FIXTURES: Record<Provisional2026WarningCode, Record<string, unknown>> = {
  AR_ADDITIONAL_CREDIT_2026_ESTIMATE: make2026Body("AR", 3_000_000, {
    w2s: [{ id: "w1", owner: "primary", employer: "Example Co", state: "AR", box1WagesCents: 3_000_000, box2FedWithheldCents: 500_000 }],
  }),
  AR_LOW_INCOME_TABLE_2026_ESTIMATE: make2026Body("AR", 1_500_000, {
    earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: false },
  }),
  AR_TAX_TABLES_2026_ESTIMATE: make2026Body("AR", 7_000_000, {
    w2s: [{ id: "w1", owner: "primary", employer: "Example Co", state: "AR", box1WagesCents: 7_000_000, box2FedWithheldCents: 1_200_000 }],
  }),
  CA_CALEITC_YCTC_2026_ESTIMATE: make2026Body("CA", 1_500_000, {
    earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: false },
  }),
  DC_CHILDLESS_EITC_2026_ESTIMATE: make2026Body("DC", 2_000_000, {
    primaryAge: 35,
    earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: true },
  }),
  DC_STANDARD_DEDUCTION_2026_ESTIMATE: make2026Body("DC", 7_000_000, {
    w2s: [{ id: "w1", owner: "primary", employer: "Example Co", state: "DC", box1WagesCents: 7_000_000, box2FedWithheldCents: 1_200_000 }],
  }),
  ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE: make2026Body("ID", 7_000_000),
  MD_CDCC_AGI_CAP_2026_ESTIMATE: make2026Body("MD", 11_500_000, {
    form2210: { letIrsCalculatePenalty: true },
    mdCounty: "Montgomery",
    ...childCare,
    dependentCareExpensesCents: 300_000,
  }),
  MI_SENIOR_INVESTMENT_CAP_2026_ESTIMATE: make2026Body("MI", 5_000_000, {
    w2s: [{ id: "w1", owner: "primary", employer: "Example Co", state: "MI", box1WagesCents: 5_000_000, box2FedWithheldCents: 1_200_000 }],
    primaryAge: 83,
    form1099Ints: [{ id: "i1", payer: "Example Bank", box1InterestCents: 1_000_000 }],
  }),
  NY_IT214_2026_ESTIMATE: make2026Body("NY", 900_000, {
    earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: false },
    nyRealPropertyTaxCredit: {
      tenure: "renter",
      rentPaidCents: 480_000,
      monthsRentPaid: 12,
      occupiedSixMonthsOrMore: true,
      ownedRealPropertyOver85k: false,
      residenceExemptFromRealPropertyTax: false,
      householdMember65OrOlder: false,
    },
  }),
  OR_KIDS_CREDIT_2026_ESTIMATE: make2026Body("OR", 2_500_000, {
    ...childCare,
    w2s: [{ id: "w1", owner: "primary", employer: "Example Co", state: "OR", box1WagesCents: 2_500_000, box2FedWithheldCents: 300_000 }],
    earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: false },
  }),
  OR_MULTNOMAH_PFA_2026_RATE_REVIEW: make2026Body("OR", 30_000_000, {
    w2s: [{ id: "w1", owner: "primary", employer: "Example Co", state: "OR", box1WagesCents: 30_000_000, box2FedWithheldCents: 8_000_000 }],
    orLocalResidency: { metroShsResident: false, multnomahPfaResident: true },
  }),
  OR_TAX_TABLES_2026_ESTIMATE: make2026Body("OR", 7_000_000, {
    w2s: [{ id: "w1", owner: "primary", employer: "Example Co", state: "OR", box1WagesCents: 7_000_000, box2FedWithheldCents: 1_200_000 }],
  }),
  OR_WFHDC_2026_ESTIMATE: make2026Body("OR", 2_500_000, {
    ...childCare,
    w2s: [{ id: "w1", owner: "primary", employer: "Example Co", state: "OR", box1WagesCents: 2_500_000, box2FedWithheldCents: 300_000 }],
    earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: false },
  }),
};
