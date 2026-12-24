import { EIC_YEAR_PARAMS } from "./core/eic-params.js";
import { makeLineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import { taxParamsFor } from "./core/params.js";
import type { FederalDependent, Form1099R, TaxReturnInputDraft } from "./core/schemas.js";
import { hasPositiveW2Box12Code } from "./core/w2-box12-evidence.js";
import { disabilityPensionEarnedIncomeCents } from "./disability-retirement.js";
import type { TaxCalculationResult } from "./results.js";

function isPossibleEicChild(dependent: FederalDependent, taxYear: number): boolean {
  if (dependent.tin !== undefined && dependent.tin !== "work_ssn") return false;
  if (dependent.eicDetails?.qualifyingForEic === false) return false;
  if (dependent.eicDetails?.monthsInUs !== undefined && dependent.eicDetails.monthsInUs <= 6) return false;
  const age = dependent.age ?? (dependent.eicDetails?.birthYear !== undefined ? taxYear - dependent.eicDetails.birthYear : undefined);
  const explicitlyNotDisabled = dependent.isDisabled === false && dependent.eicDetails?.disabled !== true;
  if (age !== undefined && explicitlyNotDisabled && (age >= 24 || (age >= 19 && dependent.eicDetails?.studentUnder24 === false))) {
    return false;
  }
  return true;
}

function possibleEicChildrenCount(input: TaxReturnInputDraft | undefined, taxYear: number): number {
  const dependents = input?.federalDependentCredits?.dependents;
  if (dependents === undefined) return 3;
  return dependents.filter((dependent) => isPossibleEicChild(dependent, taxYear)).length;
}

function ageOutsideChildlessEicRange(age: number | undefined): boolean {
  return age !== undefined && (age < 25 || age >= 65);
}

export function needsEarnedIncomeCreditReview(input: TaxReturnInputDraft | undefined, result: TaxCalculationResult): boolean {
  if (input?.earnedIncomeCredit !== undefined) return false;
  const { federal, filingStatus } = result;
  const table = EIC_YEAR_PARAMS[federal.taxYear];
  if (!table) return false;
  if (
    (federal.form2555?.foreignEarnedIncomeExclusionCents ?? 0) > 0 ||
    (federal.form2555?.housingExclusionCents ?? 0) > 0 ||
    (federal.form2555?.housingDeductionCents ?? 0) > 0 ||
    (input?.form2555?.foreignEarnedIncomeExclusionCents ?? 0) > 0 ||
    (input?.form2555?.foreignHousingExclusionCents ?? 0) > 0 ||
    (input?.form2555?.foreignHousingDeductionCents ?? 0) > 0
  ) {
    return false;
  }
  const facts = input?.federalDependentCredits;
  const joint = filingStatus === "mfj" && input?.qualifyingSurvivingSpouse !== true;
  if (facts?.primaryTin !== undefined && facts.primaryTin !== "work_ssn") return false;
  if (joint && facts?.spouseTin !== undefined && facts.spouseTin !== "work_ssn") return false;
  const possibleChildren = possibleEicChildrenCount(input, federal.taxYear);
  if (possibleChildren === 0) {
    if (filingStatus === "mfs") return false;
    if (input?.primaryClaimable === true || (joint && input?.spouseClaimable === true)) return false;
    if (!joint && ageOutsideChildlessEicRange(input?.primaryAge)) return false;
    if (joint && ageOutsideChildlessEicRange(input?.primaryAge) && ageOutsideChildlessEicRange(input?.spouseAge)) return false;
  }
  const limits = joint ? table.completedPhaseoutJointCents : table.completedPhaseoutOtherCents;
  const incomeLimitCents = limits[Math.min(possibleChildren, 3)] ?? 0;
  const knownInvestmentCents = sumSafeCents([
    federal.taxableInterestCents,
    federal.taxExemptInterestCents,
    federal.ordinaryDividendsCents,
    Math.max(
      0,
      sumSafeCents([federal.scheduleD.allowableCapitalGainLossCents, -Math.max(0, federal.scheduleD.form4797Section1231GainLossCents)]),
    ),
    Math.max(0, federal.eicScheduleEInvestmentIncomeCents ?? 0),
  ]);
  if (federal.agiCents >= incomeLimitCents || knownInvestmentCents > table.investmentIncomeLimitCents) return false;

  const scheduleCNetProfitCents = !joint && input?.scheduleCOwner === "spouse" ? 0 : federal.scheduleCNetProfitCents;
  const disabilityCents = input?.form1099Rs?.some((form) => form.disabilityBeforeMinimumRetirementAge)
    ? disabilityPensionEarnedIncomeCents(
        {
          form1099Rs: (input.form1099Rs ?? []).filter(
            (form): form is Form1099R & { box7DistributionCode: string; box1GrossDistributionCents: number } =>
              typeof form.box7DistributionCode === "string" && typeof form.box1GrossDistributionCents === "number",
          ),
        },
        taxParamsFor(federal.taxYear, filingStatus, input?.qualifyingSurvivingSpouse === true),
        makeLineMath(federal.roundingMode),
      )
    : 0;
  const scheduleFNetProfitCents = federal.scheduleF?.line34NetFarmProfitCents ?? 0;
  const earnedIncomeCents = sumSafeCents([
    federal.wagesCents,
    scheduleCNetProfitCents,
    scheduleFNetProfitCents,
    disabilityCents,
    -federal.deductibleHalfSeTaxCents,
  ]);
  if (earnedIncomeCents >= incomeLimitCents) return false;
  return (
    earnedIncomeCents > 0 ||
    hasPositiveW2Box12Code(input?.w2s, filingStatus, "Q", input?.qualifyingSurvivingSpouse === true) ||
    hasPositiveW2Box12Code(input?.w2s, filingStatus, "II", input?.qualifyingSurvivingSpouse === true)
  );
}

export function earnedIncomeCreditReviewMessage(input: TaxReturnInputDraft | undefined, result: TaxCalculationResult): string {
  const mfsField = result.filingStatus === "mfs" ? ", mfsSeparatedSpouseException" : "";
  const markedCount = (input?.federalDependentCredits?.dependents ?? []).filter((d) => d.eicDetails?.qualifyingForEic === true).length;
  const fields = `{ qualifyingChildrenCount, meetsAgeAndResidencyRules, allRequiredSsnsValidForEmployment, canBeClaimedAsDependent, isQualifyingChildOfAnother${mfsField} }`;
  if (markedCount > 0) {
    return `Check eligibility for the Earned Income Credit (Form 1040, line 27a). Dependent eicDetails.qualifyingForEic alone does not compute EIC because return-level tests are unconfirmed. Set earnedIncomeCredit (for example with qualifyingChildrenCount: ${markedCount}, plus ${fields}) to claim or rule out the credit; the provisional federal balance excludes it.`;
  }
  const possibleChildren = possibleEicChildrenCount(input, result.federal.taxYear);
  const ageHint =
    possibleChildren === 0 && input?.primaryAge === undefined ? " (or enter primaryAge if outside 25-64 without qualifying children)" : "";
  return `Check eligibility for the Earned Income Credit (Form 1040, line 27a). Set earnedIncomeCredit (${fields}) to compute or explicitly rule out EIC${ageHint}; the provisional federal balance excludes this credit.`;
}
