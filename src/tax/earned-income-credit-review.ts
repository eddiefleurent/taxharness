import { EIC_YEAR_PARAMS } from "./core/eic-params.js";
import { makeLineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import { taxParamsFor } from "./core/params.js";
import type { Form1099R, TaxReturnInputDraft } from "./core/schemas.js";
import { hasPositiveW2Box12Code } from "./core/w2-box12-evidence.js";
import { disabilityPensionEarnedIncomeCents } from "./disability-retirement.js";
import type { TaxCalculationResult } from "./results.js";

export function needsEarnedIncomeCreditReview(input: TaxReturnInputDraft | undefined, result: TaxCalculationResult): boolean {
  if (input?.earnedIncomeCredit !== undefined) return false;
  const { federal, filingStatus } = result;
  const table = EIC_YEAR_PARAMS[federal.taxYear];
  if (!table) return false;
  const facts = input?.federalDependentCredits;
  const joint = filingStatus === "mfj" && input?.qualifyingSurvivingSpouse !== true;
  if (facts?.primaryTin === "none" || (joint && facts?.spouseTin === "none")) return false;
  const possibleChildren = facts?.dependents?.filter((dependent) => dependent.tin !== "none").length ?? 3;
  if (filingStatus === "mfs" && possibleChildren === 0) return false;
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
