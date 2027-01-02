import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import type { FilingStateCode } from "../../src/tax/states/registry.js";

export const STATE_RICH_PROFILES = [
  "standard_w2",
  "itemized",
  "senior_ss",
  "retiree_1099r",
  "investor_ltcg",
  "self_employed",
  "low_income_family",
  "high_income",
  "young_child_credit",
  "retiree_pension_ss",
  "millionaire_surtax",
  "business_owner_homeowner",
] as const;

export type StateRichProfile = (typeof STATE_RICH_PROFILES)[number];

function w2(id: string, owner: "primary" | "spouse", box1WagesCents: number) {
  return { id, owner, employer: "Synthetic Corp", box1WagesCents, box2FedWithheldCents: 0 };
}

function hohDependent(age = 10) {
  return {
    federalDependentCredits: {
      dependents: [{ age, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const }],
      primaryTin: "work_ssn" as const,
      specialSituations: false,
    },
    earnedIncomeCredit: {
      qualifyingChildrenCount: 1,
      meetsAgeAndResidencyRules: true,
      allRequiredSsnsValidForEmployment: true,
      mfsSeparatedSpouseException: false,
    },
  };
}

export function buildProfileDraft(
  state: FilingStateCode,
  taxYear: TaxReturnInputDraft["taxYear"],
  filingStatus: FilingStatus | "qss",
  profile: StateRichProfile,
): TaxReturnInputDraft {
  const joint = filingStatus === "mfj";
  const schemaStatus: FilingStatus = filingStatus === "qss" ? "mfj" : filingStatus;
  const qssExtra = filingStatus === "qss" ? { qualifyingSurvivingSpouse: true, ...hohDependent() } : {};
  const base: TaxReturnInputDraft = { taxYear, state, filingStatus: schemaStatus, ...(filingStatus === "hoh" ? hohDependent() : qssExtra) };

  switch (profile) {
    case "standard_w2":
      return { ...base, w2s: [w2("w2-p", "primary", 6_500_000), ...(joint ? [w2("w2-s", "spouse", 4_500_000)] : [])] };

    case "itemized":
      return {
        ...base,
        w2s: [w2("w2-p", "primary", 14_000_000), ...(joint ? [w2("w2-s", "spouse", 8_000_000)] : [])],
        scheduleA: {
          stateAndLocalTaxesCents: 0,
          mortgageInterestCents: 2_200_000,
          realEstateTaxesCents: 900_000,
          charitableCashCents: 600_000,
        },
      };

    case "senior_ss":
      return {
        ...base,
        primaryAge: 67,
        ...(joint ? { spouseAge: 67 } : {}),
        w2s: [w2("w2-p", "primary", 3_000_000), ...(joint ? [w2("w2-s", "spouse", 1_500_000)] : [])],
        ssa1099s: [
          { box5NetBenefitsCents: 2_800_000, recipient: "primary" },
          ...(joint ? [{ box5NetBenefitsCents: 1_800_000, recipient: "spouse" as const }] : []),
        ],
      };

    case "retiree_1099r":
      return {
        ...base,
        primaryAge: 67,
        ...(joint ? { spouseAge: 67 } : {}),
        form1099Ints: [{ id: "int-1", payer: "Synthetic Bank", box1InterestCents: 200_000, owner: "primary" }],
        form1099Rs: [
          {
            id: "r-pension",
            payer: "Synthetic Pension Trust",
            box1GrossDistributionCents: 4_500_000,
            box2aTaxableAmountCents: 4_500_000,
            box7DistributionCode: "7",
            iraSepSimple: false,
            owner: "primary",
          },
          {
            id: "r-ira",
            payer: "Synthetic IRA Custodian",
            box1GrossDistributionCents: 1_500_000,
            box2aTaxableAmountCents: 1_500_000,
            box7DistributionCode: "7",
            iraSepSimple: true,
            owner: joint ? "spouse" : "primary",
          },
        ],
      };

    case "investor_ltcg":
      return {
        ...base,
        w2s: [w2("w2-p", "primary", 8_500_000), ...(joint ? [w2("w2-s", "spouse", 4_000_000)] : [])],
        form1099Ints: [{ id: "int-1", payer: "Synthetic Bank", box1InterestCents: 300_000 }],
        form1099Divs: [
          { id: "div-1", payer: "Synthetic Index Fund", box1aOrdinaryDividendsCents: 1_200_000, box1bQualifiedDividendsCents: 1_000_000 },
        ],
        capitalLots: [
          {
            id: "lot-1",
            source: "1099-b",
            broker: "Synthetic Broker",
            description: "Index ETF",
            term: "long",
            proceedsCents: 12_000_000,
            costBasisCents: 7_000_000,
          },
        ],
      };

    case "self_employed":
      return {
        ...base,
        scheduleCNetProfitCents: 9_500_000,
        scheduleCOwner: "primary",
        ...(joint ? { w2s: [w2("w2-s", "spouse", 2_500_000)] } : {}),
      };

    case "low_income_family":
      return {
        ...base,
        w2s: [w2("w2-p", "primary", 2_800_000), ...(joint ? [w2("w2-s", "spouse", 1_200_000)] : [])],
        federalDependentCredits: {
          dependents: [
            { age: 6, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
            { age: 10, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
          ],
          primaryTin: "work_ssn",
          ...(joint ? { spouseTin: "work_ssn" as const } : {}),
          specialSituations: false,
        },
        dependentCareExpensesCents: 400_000,
        dependentCareQualifyingPersons: 2,
        earnedIncomeCredit: {
          qualifyingChildrenCount: 2,
          meetsAgeAndResidencyRules: true,
          allRequiredSsnsValidForEmployment: true,
          mfsSeparatedSpouseException: false,
        },
      };

    case "high_income":
      return {
        ...base,
        w2s: [w2("w2-p", "primary", 65_000_000), ...(joint ? [w2("w2-s", "spouse", 35_000_000)] : [])],
        form1099Divs: [
          { id: "div-hi", payer: "Synthetic Equity Fund", box1aOrdinaryDividendsCents: 4_000_000, box1bQualifiedDividendsCents: 4_000_000 },
        ],
        capitalLots: [
          {
            id: "lot-hi",
            source: "1099-b",
            broker: "Synthetic Broker",
            description: "Growth Equity",
            term: "long",
            proceedsCents: 30_000_000,
            costBasisCents: 10_000_000,
          },
        ],
      };

    case "young_child_credit": {
      const childFacts = hohDependent(3);
      return {
        ...base,
        ...childFacts,
        w2s: [w2("w2-p", "primary", 1_800_000), ...(joint ? [w2("w2-s", "spouse", 600_000)] : [])],
        federalDependentCredits: { ...childFacts.federalDependentCredits, ...(joint ? { spouseTin: "work_ssn" as const } : {}) },
        dependentCareExpensesCents: 200_000,
        dependentCareQualifyingPersons: 1,
      };
    }

    case "retiree_pension_ss":
      return {
        ...base,
        primaryAge: 68,
        ...(joint ? { spouseAge: 68 } : {}),
        form1099Rs: [
          {
            id: "r-pension",
            payer: "Synthetic Pension Trust",
            box1GrossDistributionCents: 3_500_000,
            box2aTaxableAmountCents: 3_500_000,
            box7DistributionCode: "7",
            iraSepSimple: false,
            owner: "primary",
          },
          {
            id: "r-ira",
            payer: "Synthetic IRA Custodian",
            box1GrossDistributionCents: 1_200_000,
            box2aTaxableAmountCents: 1_200_000,
            box7DistributionCode: "7",
            iraSepSimple: true,
            owner: joint ? "spouse" : "primary",
          },
        ],
        ssa1099s: [
          { box5NetBenefitsCents: 2_400_000, recipient: "primary" },
          ...(joint ? [{ box5NetBenefitsCents: 1_400_000, recipient: "spouse" as const }] : []),
        ],
        scheduleA: { stateAndLocalTaxesCents: 0, realEstateTaxesCents: 500_000 },
      };

    case "millionaire_surtax":
      return {
        ...base,
        w2s: [w2("w2-p", "primary", 125_000_000), ...(joint ? [w2("w2-s", "spouse", 25_000_000)] : [])],
        capitalLots: [
          {
            id: "lot-hi",
            source: "1099-b",
            broker: "Synthetic Broker",
            description: "Growth Equity",
            term: "long",
            proceedsCents: 25_000_000,
            costBasisCents: 10_000_000,
          },
        ],
      };

    case "business_owner_homeowner":
      return {
        ...base,
        scheduleCNetProfitCents: 18_000_000,
        scheduleCOwner: "primary",
        ...(joint ? { w2s: [w2("w2-s", "spouse", 3_500_000)] } : {}),
        scheduleA: { stateAndLocalTaxesCents: 0, mortgageInterestCents: 1_800_000, realEstateTaxesCents: 850_000 },
      };
  }
}
