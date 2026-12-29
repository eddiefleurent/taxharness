import { individualBreaksParamsFor } from "./core/individual-breaks-params.js";
import { makeLineMath } from "./core/line-math.js";
import { formatUsd } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import { normalizeBox12Code, type TaxReturnInput } from "./core/schemas.js";
import type { EngineWarning } from "./guards.js";
import type { IndividualBreaksResult } from "./individual-breaks.js";
import { calculateScheduleH } from "./schedule-h.js";

const ELECTIVE_DEFERRAL_BOX12_CODES: ReadonlySet<string> = new Set(["D", "E", "F", "G", "H", "S", "AA", "BB", "EE"]);
const SCHOOL_EMPLOYER_PATTERN = /\b(?:school|schools|isd|usd|academy|board of education|charter)\b/i;

interface IndividualBreakWarningContext {
  agiCents: number;
  magiBeforeStudentLoanCents: number;
  breaks: IndividualBreaksResult | undefined;
}

function hasRetirementContributionSignal(input: TaxReturnInput): boolean {
  const deferred = input.w2s.some((w2) =>
    (w2.box12 ?? []).some((entry) => ELECTIVE_DEFERRAL_BOX12_CODES.has(normalizeBox12Code(entry.code)) && entry.amountCents > 0),
  );
  const iraContribution =
    (input.form8606?.nondeductibleBasisCents ?? 0) > 0 ||
    (input.spouseForm8606?.nondeductibleBasisCents ?? 0) > 0 ||
    (input.iraDeduction?.primary?.traditionalContributionCents ?? 0) > 0 ||
    (input.iraDeduction?.primary?.rothContributionCents ?? 0) > 0 ||
    (input.iraDeduction?.spouse?.traditionalContributionCents ?? 0) > 0 ||
    (input.iraDeduction?.spouse?.rothContributionCents ?? 0) > 0;
  return deferred || iraContribution;
}

export function individualBreakWarnings(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  ctx: IndividualBreakWarningContext,
): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  const yearParams = individualBreaksParamsFor(params.taxYear);
  const { breaks } = ctx;

  if (breaks?.studentLoanInterest?.disallowedReason === "married_filing_separately") {
    warnings.push({
      code: "STUDENT_LOAN_INTEREST_MFS_DISALLOWED",
      message: "The student loan interest deduction is not allowed for married filing separately returns, so no deduction was taken.",
    });
  }
  const adoption = breaks?.adoptionCredit;
  const hasExcludedMfsCarryforward = (adoption?.carryforwardInCents ?? 0) > (adoption?.eligibleCarryforwardCents ?? 0);
  if (adoption?.disallowedReason === "married_filing_separately" || hasExcludedMfsCarryforward) {
    warnings.push({
      code: "ADOPTION_CREDIT_MFS_NOT_COMPUTED",
      message:
        "Current-year adoption expenses and non-joint adoption credit carryforwards were not applied for a married filing separately return. Only carryforwards from a prior joint return were applied. If you meet the Form 8839 lived-apart exception (IRC 23(f)(1)), set adoptionCredit.mfsLivedApartException to true.",
    });
  }
  const homeOfficeCarryoverCents = breaks?.form8829?.totalCarryoverOutCents ?? 0;
  if (homeOfficeCarryoverCents > 0) {
    warnings.push({
      code: "FORM_8829_CARRYOVER",
      message: `Carry forward ${formatUsd(homeOfficeCarryoverCents)} of home office expenses that exceed the Form 8829 business income limit.`,
      target: { section: "review-section-business-rentals" },
    });
  }
  const carryforwardOutCents = breaks?.adoptionCredit?.carryforwardOutCents ?? 0;
  if (carryforwardOutCents > 0) {
    warnings.push({
      code: "ADOPTION_CREDIT_CARRYFORWARD",
      message: `Carry forward ${formatUsd(carryforwardOutCents)} of unused nonrefundable adoption credit from Form 8839.`,
    });
  }
  const expiredCents = (breaks?.adoptionCredit?.expiredCarryforwardCents ?? 0) + (breaks?.adoptionCredit?.lapsedCarryforwardCents ?? 0);
  if (expiredCents > 0) {
    warnings.push({
      code: "ADOPTION_CARRYFORWARD_EXPIRED",
      message: `${formatUsd(expiredCents)} of adoption credit carryforward is past the five-year limit in IRC section 23(c) and cannot be used or carried forward.`,
    });
  }
  if ((breaks?.adoptionCredit?.invalidCarryforwardCents ?? 0) > 0) {
    warnings.push({
      code: "ADOPTION_CARRYFORWARD_INVALID_ORIGIN_YEAR",
      message:
        "An adoption credit carryforward has an origin year that is not before the return year, so it was ignored. Check the Form 8839 carryforward worksheet.",
    });
  }
  if (params.taxYear === 2025 && (breaks?.adoptionCredit?.carryforwardInCents ?? 0) > 0) {
    warnings.push({
      code: "ADOPTION_CARRYFORWARD_2025_REFUNDABLE_REVIEW",
      message:
        "For tax year 2025 only, IRS guidance may let carryforwards from 2020 through 2024 increase the refundable adoption credit. This calculation treats the carryforward as nonrefundable only.",
    });
  }

  const saversLimits = yearParams.saversCredit[params.isQualifyingSurvivingSpouse ? "single" : params.filingStatus];
  if (!input.saversCredit && ctx.agiCents <= saversLimits.tenPercentCents && hasRetirementContributionSignal(input)) {
    warnings.push({
      code: "SAVERS_CREDIT_POSSIBLE",
      message:
        "Retirement plan or IRA contributions appear on this return and AGI is within the Retirement Savings Contributions Credit range for the filing status. If each contributor was 18 or older, not a full-time student, and not claimed as a dependent, Form 8880 may apply. Enter the eligible contributions in saversCredit to compute it, even if they already appear on a W-2.",
    });
  }

  const loanPhaseout = yearParams.studentLoanPhaseout[params.isQualifyingSurvivingSpouse ? "single" : params.filingStatus];
  const loanInterestEntered =
    (input.studentLoanInterest?.interestPaidCents ?? 0) > 0 ||
    (input.studentLoanInterest?.spouseInterestPaidCents ?? 0) > 0 ||
    input.form1098Es.some((form) => form.box1StudentLoanInterestCents > 0);
  const loanSignal = input.studentLoanInterest?.form1098EReceived === true || input.form8863 !== undefined;
  if (loanPhaseout && !loanInterestEntered && loanSignal && ctx.magiBeforeStudentLoanCents < loanPhaseout.endCents) {
    warnings.push({
      code: "STUDENT_LOAN_INTEREST_POSSIBLE",
      message:
        "A Form 1098-E or education return signal is present and income is below the student loan interest deduction phaseout end. Enter the interest paid on qualified student loans to see whether Schedule 1, line 21 applies.",
    });
  }

  if (!input.educatorExpenses && input.w2s.some((w2) => w2.box1WagesCents > 0 && SCHOOL_EMPLOYER_PATTERN.test(w2.employer))) {
    warnings.push({
      code: "EDUCATOR_EXPENSES_POSSIBLE",
      message:
        "A W-2 employer looks like a school. Eligible K-12 educators who worked at least 900 hours may deduct a limited amount of unreimbursed classroom expenses on Schedule 1, line 11. Enter the expenses to compute it.",
    });
  }

  const ptcCoordination = breaks?.seHealthInsurance?.ptcCoordination;
  if (ptcCoordination) {
    warnings.push(seHealthPtcWarning(ptcCoordination.status));
  }
  if (input.scheduleH && calculateScheduleH(input.scheduleH, params, makeLineMath(input.roundingMode)).futaQuarterlyAssumed) {
    warnings.push({
      code: "SCHEDULE_H_FUTA_ANNUAL_TOTALS_ONLY",
      message:
        "Schedule H FUTA tax was assumed from annual wages between $1,000 and $3,999.99 without quarterly wage maxima. Enter maxQuarterlyFutaWagesCents or futaApplies: false if total household cash wages stayed below $1,000 in every calendar quarter of the current and prior year.",
    });
  }
  return warnings;
}

const SE_HEALTH_PTC_REVIEW_MESSAGES = {
  not_converged:
    "The self-employed health insurance deduction and Premium Tax Credit (Form 8962) did not settle within $1 under the iterative method in IRS Rev. Proc. 2014-41. Compute both amounts with the alternative calculation in Rev. Proc. 2014-41 section 5.02 or Pub. 974 before filing.",
  below_poverty_line:
    "Taking the full self-employed health insurance deduction lowers household income below 100% of the federal poverty line, which removes a Premium Tax Credit that a smaller deduction would keep. Compare both results with IRS Rev. Proc. 2014-41 and Pub. 974 before filing.",
  unresolved:
    "The self-employed health insurance premiums could not be matched to the Form 8962 enrollment premiums, so the iterative method in IRS Rev. Proc. 2014-41 was not applied. Enter the full Form 1095-A premiums for the plan, or compute both amounts with Pub. 974 before filing.",
} as const;

function seHealthPtcWarning(status: "converged" | keyof typeof SE_HEALTH_PTC_REVIEW_MESSAGES): EngineWarning {
  const target = { section: "review-section-breaks-seHealthInsurance" };
  if (status !== "converged") {
    return { code: "SE_HEALTH_INSURANCE_PTC_CIRCULAR_REVIEW", message: SE_HEALTH_PTC_REVIEW_MESSAGES[status], target };
  }
  return {
    code: "SE_HEALTH_INSURANCE_PTC_ITERATION_APPLIED",
    message:
      "The self-employed health insurance deduction and Premium Tax Credit were computed together with the iterative method in IRS Rev. Proc. 2014-41. Keep the Pub. 974 worksheets with your records, and use Form 7206 only for premiums outside the Marketplace plan.",
    target,
  };
}
