import { sumSafeCents } from "../../tax/core/index.js";
import type { FilingStatus } from "../../tax/core/schemas.js";
import type { ProbePatch } from "./tax-break-simulator.js";

const d = (dollars: number): number => dollars * 100;

export function eitcProbePatch(tier: 0 | 1 | 2 | 3, mfsLivedApartAllYear: boolean): ProbePatch {
  return (draft) => {
    draft.earnedIncomeCredit = {
      qualifyingChildrenCount: tier,
      meetsAgeAndResidencyRules: true,
      allRequiredSsnsValidForEmployment: true,
      mfsSeparatedSpouseException: mfsLivedApartAllYear,
    };
  };
}

export function saversCreditProbePatch(baseCents: number, joint: boolean, primaryEligible: boolean, spouseEligible: boolean): ProbePatch {
  return (draft) => {
    draft.saversCredit = {
      primary: { contributionsCents: primaryEligible ? baseCents : 0, distributionsCents: 0, ineligible: !primaryEligible },
      ...(joint
        ? { spouse: { contributionsCents: spouseEligible ? baseCents : 0, distributionsCents: 0, ineligible: !spouseEligible } }
        : {}),
    };
  };
}

export function dependentCareProbePatch(limitCents: number): ProbePatch {
  return (draft) => {
    draft.dependentCareExpensesCents = limitCents;
  };
}

export function educationCreditsProbePatch(): ProbePatch {
  return (draft) => {
    draft.form8863 = {
      students: [{ id: "probe-student-1", creditType: "aotc", qualifiedExpensesCents: d(4_000), meetsAotcEligibility: true }],
    };
  };
}

export function traditionalIraProbePatch(primaryCents: number, spouseCents: number): ProbePatch {
  return (draft) => {
    const existing = draft.iraDeduction ?? {};
    draft.iraDeduction = {
      ...existing,
      ...(primaryCents > 0 ? { primary: { ...existing.primary, traditionalContributionCents: primaryCents } } : {}),
      ...(spouseCents > 0 ? { spouse: { ...existing.spouse, traditionalContributionCents: spouseCents } } : {}),
    };
  };
}

export function hsaProbePatch(args: {
  coverage: "self" | "family";
  baseLimitCents: number;
  catchUpCents: number;
  primaryEligible: boolean;
  spouseEligible: boolean;
  primaryAtLeast55: boolean;
  spouseAtLeast55: boolean;
}): ProbePatch {
  return (draft) => {
    const primaryCatchUp = args.primaryEligible && args.primaryAtLeast55 ? args.catchUpCents : 0;
    const spouseCatchUp = args.spouseEligible && args.spouseAtLeast55 ? args.catchUpCents : 0;
    if (args.primaryEligible) {
      const splitFamily = args.coverage === "family" && spouseCatchUp > 0;
      const primaryBaseCents = splitFamily ? Math.floor((args.baseLimitCents + 1) / 2) : args.baseLimitCents;
      const spouseBaseCents = splitFamily ? sumSafeCents([args.baseLimitCents, -primaryBaseCents]) : 0;
      draft.hsa = {
        coverage: args.coverage,
        directContributionsCents: sumSafeCents([primaryBaseCents, primaryCatchUp]),
        age55OrOlder: args.primaryAtLeast55,
        eligibleMonths: 12,
        ...(spouseCatchUp > 0
          ? {
              spouseCoverage: args.coverage,
              spouseDirectContributionsCents: sumSafeCents([spouseBaseCents, spouseCatchUp]),
              spouseAge55OrOlder: true,
              spouseEligibleMonths: 12,
            }
          : {}),
      };
      return;
    }
    if (args.spouseEligible) {
      draft.hsa = {
        coverage: args.coverage,
        directContributionsCents: 0,
        eligibleMonths: 0,
        spouseCoverage: args.coverage,
        spouseDirectContributionsCents: sumSafeCents([args.baseLimitCents, spouseCatchUp]),
        spouseAge55OrOlder: args.spouseAtLeast55,
        spouseEligibleMonths: 12,
      };
    }
  };
}

export function studentLoanProbePatch(maxCents: number): ProbePatch {
  return (draft) => {
    draft.studentLoanInterest = {
      ...draft.studentLoanInterest,
      interestPaidCents: maxCents,
      form1098EReceived: true,
      disqualified: draft.studentLoanInterest?.disqualified === true,
    };
  };
}

export function educatorExpensesProbePatch(capPerEducatorCents: number, primaryEligible: boolean, spouseEligible: boolean): ProbePatch {
  return (draft) => {
    const primaryOk = primaryEligible && draft.educatorExpenses?.primaryEligibleEducator !== false;
    const spouseOk = spouseEligible && draft.educatorExpenses?.spouseEligibleEducator !== false;
    draft.educatorExpenses = {
      ...draft.educatorExpenses,
      primaryExpensesCents: primaryOk ? capPerEducatorCents : (draft.educatorExpenses?.primaryExpensesCents ?? 0),
      spouseExpensesCents: spouseOk ? capPerEducatorCents : (draft.educatorExpenses?.spouseExpensesCents ?? 0),
      primaryEligibleEducator: primaryOk,
      spouseEligibleEducator: spouseOk,
    };
  };
}

export function seRetirementProbePatch(
  owner: "primary" | "spouse",
  employeeDeferralCents: number,
  employerContributionCents: number,
): ProbePatch {
  return (draft) => {
    draft.seRetirement = { planType: "solo_401k", owner, employeeDeferralCents, employerContributionCents };
  };
}

export function seHealthInsuranceProbePatch(owner: "primary" | "spouse", premiumsPaidCents: number): ProbePatch {
  return (draft) => {
    draft.seHealthInsurance = { owner, premiumsPaidCents, employerSubsidizedPlanEligible: false };
  };
}

export function homeOfficeProbePatch(spouseOnlyHomeOffice: boolean): ProbePatch {
  return (draft) => {
    draft.homeOffice = { method: "simplified", squareFeet: 300, ...(spouseOnlyHomeOffice ? { owner: "spouse" as const } : {}) };
  };
}

export function qcdProbePatch(args: {
  primaryCents: number;
  spouseCents: number;
  primaryConfirm70: boolean;
  spouseConfirm70: boolean;
}): ProbePatch {
  return (draft) => {
    draft.qcd = {
      ...(args.primaryCents > 0
        ? { primary: { distributionCents: args.primaryCents, ...(args.primaryConfirm70 ? { age70HalfOrOlder: true } : {}) } }
        : {}),
      ...(args.spouseCents > 0
        ? { spouse: { distributionCents: args.spouseCents, ...(args.spouseConfirm70 ? { age70HalfOrOlder: true } : {}) } }
        : {}),
    };
  };
}

export function form5695ProbePatch(partIActive: boolean, taxLimitCents: number): ProbePatch {
  return (draft) => {
    if (partIActive) {
      draft.form5695 = { solarElectricCostCents: Math.max(d(50_000), taxLimitCents * 4) };
      return;
    }
    draft.form5695 = { insulationAndAirSealingCostCents: d(4_000), heatPumpCostCents: d(10_000) };
  };
}

export function obbbFieldProbePatch(
  field: "qualifiedTipsCents" | "qualifiedOvertimeCents" | "qualifiedAutoLoanInterestCents" | "nonItemizerCharitableCashCents",
  amountCents: number,
): ProbePatch {
  return (draft) => {
    draft.obbbDeductions = { ...draft.obbbDeductions, [field]: amountCents };
  };
}

export function obbbSeniorProbePatch(unknownPrimary: boolean, unknownSpouse: boolean): ProbePatch {
  return (draft) => {
    if (unknownPrimary) draft.primaryAge = 65;
    if (unknownSpouse) draft.spouseAge = 65;
  };
}

export function maRentalProbePatch(rentalCapCents: number): ProbePatch {
  return (draft) => {
    draft.maRentPaidCents = rentalCapCents * 2;
  };
}

export function caRentersProbePatch(): ProbePatch {
  return (draft) => {
    draft.caRentersCredit = {
      fullMonthsRented: 12,
      rentalExemptFromPropertyTax: false,
      homeownersExemption: "none",
      spousesLivedApartAllYear: false,
      livedWithPersonClaimingYou: false,
      claimsBothSpousesShare: false,
    };
  };
}

export function njPropertyTaxProbePatch(): ProbePatch {
  return (draft) => {
    draft.scheduleA = { ...draft.scheduleA, realEstateTaxesCents: d(15_000) };
  };
}

export function mnCharitableProbePatch(): ProbePatch {
  return (draft) => {
    draft.obbbDeductions = { ...draft.obbbDeductions, nonItemizerCharitableCashCents: d(5_000) };
  };
}

export function mnRentersProbePatch(): ProbePatch {
  return (draft) => {
    draft.mnRentPaidCents = d(30_000);
  };
}

export function wiPropertyTaxProbePatch(): ProbePatch {
  return (draft) => {
    draft.scheduleA = { ...draft.scheduleA, realEstateTaxesCents: d(2_500) };
  };
}

export function wiRentersProbePatch(): ProbePatch {
  return (draft) => {
    draft.wiRentPaidCents = d(14_400);
    draft.wiRentHeatIncluded = false;
  };
}

export function inRentersProbePatch(capCents: number): ProbePatch {
  return (draft) => {
    draft.inRentPaidCents = capCents;
  };
}

export function ilEducatorProbePatch(capCents: number, primaryNeeded: boolean, spouseNeeded: boolean): ProbePatch {
  return (draft) => {
    const primaryOk = primaryNeeded && draft.educatorExpenses?.primaryEligibleEducator !== false;
    const spouseOk = spouseNeeded && draft.educatorExpenses?.spouseEligibleEducator !== false;
    draft.ilCredits = {
      ...draft.ilCredits,
      ...(primaryOk ? { primaryEducatorCents: capCents } : {}),
      ...(spouseOk ? { spouseEducatorCents: capCents } : {}),
    };
  };
}

export function ilPropertyTaxProbePatch(): ProbePatch {
  return (draft) => {
    draft.ilCredits = { ...draft.ilCredits, propertyTaxCents: d(10_000) };
  };
}

export function ilEducationExpenseProbePatch(): ProbePatch {
  return (draft) => {
    draft.ilEducationExpensesCents = d(3_250);
  };
}

export function nyRealPropertyTaxProbePatch(): ProbePatch {
  return (draft) => {
    draft.nyRealPropertyTaxCredit = {
      tenure: "homeowner",
      propertyTaxesPaidCents: d(2_000),
      occupiedSixMonthsOrMore: true,
      ownedRealPropertyOver85k: false,
      residenceExemptFromRealPropertyTax: false,
    };
  };
}

export function nyStarCreditProbePatch(): ProbePatch {
  return (draft) => {
    draft.nyStarCreditCents = d(500);
  };
}

export function ga529ProbePatch(filingStatus: FilingStatus, qualifyingSurvivingSpouse: boolean): ProbePatch {
  return (draft) => {
    const capCents = filingStatus === "mfj" && !qualifyingSurvivingSpouse ? d(8_000) : d(4_000);
    draft.ga529ContributionCents = capCents;
  };
}

export function sc529ProbePatch(joint: boolean): ProbePatch {
  return (draft) => {
    draft.scOtherSubtractionsCents = joint ? d(8_000) : d(4_000);
  };
}
