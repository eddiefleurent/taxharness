import { COMMUNITY_PROPERTY_STATES, isCommunityPropertyDomiciled, makeLineMath, resolveForm2555MagiContext } from "./core/index.js";
import { sumSafeCents } from "./core/money.js";
import { type TaxReturnInputDraft, W2_STATE_POSTAL_CODES } from "./core/schemas.js";
import { form8962ReadinessIssue, isForm8863Complete, isScheduleEicComplete } from "./credit-readiness.js";
import type { TaxCalculationResult } from "./results.js";
import { SUPPORTING_FORMS, type SupportingFormDefinition, unmappedRequiredSupportingForms } from "./supporting-forms.js";

interface ScopeFenceItem {
  code: string;
  message: string;
}

interface ScopeFences {
  reasons: ScopeFenceItem[];
  manualSteps: ScopeFenceItem[];
}

export { COMMUNITY_PROPERTY_STATES };

const FORM_2210_BALANCE_DUE_CENTS = 100_000;
const POSTAL_CODES: readonly string[] = W2_STATE_POSTAL_CODES;

const normalize = (value: string | undefined): string => (value ?? "").trim().toUpperCase();

function distinctW2States(w2s: TaxReturnInputDraft["w2s"]): string[] {
  return [...new Set((w2s ?? []).map((w2) => normalize(w2.state)).filter((code) => POSTAL_CODES.includes(code)))];
}

export function hasCommunityPropertyState(input: TaxReturnInputDraft | undefined, fallbackStateCode?: string): boolean {
  return isCommunityPropertyDomiciled(input, fallbackStateCode);
}

export function isCommunityPropertyMfsReturn(
  input: TaxReturnInputDraft | undefined,
  filingStatus: TaxReturnInputDraft["filingStatus"] | undefined = input?.filingStatus,
  fallbackStateCode?: string,
): boolean {
  return filingStatus === "mfs" && hasCommunityPropertyState(input, fallbackStateCode);
}

export function scopeFences(
  input: TaxReturnInputDraft | undefined,
  result: TaxCalculationResult,
  supportingForms: readonly SupportingFormDefinition[] = SUPPORTING_FORMS,
): ScopeFences {
  const { federal } = result;
  const reasons: ScopeFenceItem[] = [];
  const manualSteps: ScopeFenceItem[] = [];
  if (
    federal.form8863?.filingStatusEligible &&
    (federal.form8863.tentativeAotcCents > 0 || federal.form8863.tentativeLlcCents > 0) &&
    !isForm8863Complete(input)
  ) {
    reasons.push({
      code: "FORM_8863_DETAILS_INCOMPLETE",
      message:
        "Form 8863 is missing required Part III student, school, or eligibility details for one or more claimed students. Complete Form 8863 details before filing.",
    });
  }
  if (federal.form8962) {
    const form8962Issue = form8962ReadinessIssue(input);
    if (form8962Issue === "part_iv_v") {
      reasons.push({
        code: "FORM_8962_PART_IV_V_UNSUPPORTED",
        message:
          "Form 8962 Part IV (shared policy allocation) or Part V (alternative calculation for year of marriage) was flagged without the required allocation percentages or pre-marriage MAGI/family-size inputs. Complete Page 2 of Form 8962 before filing.",
      });
    } else if (form8962Issue === "incomplete") {
      reasons.push({
        code: "FORM_8962_DETAILS_INCOMPLETE",
        message: "Form 8962 is missing required Form 1095-A annual or monthly policy amounts. Complete Form 8962 before filing.",
      });
    }
  }
  if (
    federal.earnedIncomeCredit &&
    federal.earnedIncomeCreditCents > 0 &&
    (input?.earnedIncomeCredit?.qualifyingChildrenCount ?? federal.earnedIncomeCredit.tier) > 0 &&
    !isScheduleEicComplete(input, federal.taxYear, federal.earnedIncomeCredit.tier)
  ) {
    reasons.push({
      code: "SCHEDULE_EIC_CHILD_DETAILS_INCOMPLETE",
      message:
        "Schedule EIC is missing required qualifying child details (name, SSN, birth year, relationship, residency, or age/disability answers). Complete Schedule EIC details before filing.",
    });
  }
  for (const form of unmappedRequiredSupportingForms(federal, supportingForms)) {
    const code = `SUPPORTING_FORM_EXPORT_INCOMPLETE:${form.formCode}`;
    reasons.push({
      code,
      message: `${form.formName} is calculated but has no PDF AcroForm field map. Prepare and attach ${form.formName} before filing.`,
    });
    manualSteps.push({ code, message: `Prepare and attach ${form.formName} before filing; its PDF export is incomplete.` });
  }
  const states = distinctW2States(input?.w2s);
  if (result.filingStatus === "mfs") {
    if (hasCommunityPropertyState(input, result.state.code)) {
      const form8958 = federal.form8958;
      if (!form8958) {
        reasons.push({
          code: "COMMUNITY_PROPERTY_FORM_8958_REQUIRED",
          message:
            "Married filing separately in a community property state requires Form 8958 income and withholding allocation. Enter balanced Form 8958 allocations and confirm spouse allocation before filing.",
        });
      } else if (!form8958.allRowsBalanced) {
        reasons.push({
          code: "COMMUNITY_PROPERTY_FORM_8958_UNBALANCED",
          message: `Form 8958 allocation rows on line(s) ${form8958.unbalancedLines.join(", ")} do not balance (taxpayer plus spouse must equal total in exact cents).`,
        });
      } else if (!form8958.isComplete) {
        reasons.push({
          code: "COMMUNITY_PROPERTY_FORM_8958_REQUIRED",
          message:
            "Form 8958 community property allocation is incomplete. Confirm spouse allocation and cover all reported income and withholding categories before filing.",
        });
      }
    }
    if (federal.deductionUsed === "standard" && input?.spouseItemizes !== false) {
      reasons.push({
        code: "MFS_SPOUSE_ITEMIZING_CHECK",
        message:
          "Married filing separately with the standard deduction requires confirming whether your spouse itemizes deductions (IRC § 63(c)(6)(A)). Confirm in Review & Fix before exporting.",
      });
    }
  }
  const covered = new Set<string>(
    (result.stateReturns ?? [])
      .filter((entry) => entry.status === "calculated" || entry.status === "no_income_tax")
      .map((entry) => entry.code),
  );
  const explicitEntries = input?.partYearStates ?? [];
  const uncoveredStates = states.filter((code) => !covered.has(code));
  const uncoveredEntries = explicitEntries.filter((entry) => !covered.has(entry.state));
  const hasExplicitApportionment = explicitEntries.length > 0;
  if (hasExplicitApportionment ? uncoveredStates.length > 0 || uncoveredEntries.length > 0 : states.length >= 2) {
    const missing = [...new Set([...uncoveredStates, ...uncoveredEntries.map((entry) => entry.state)])];
    reasons.push({
      code: "MULTI_STATE_APPORTIONMENT_UNSUPPORTED",
      message: hasExplicitApportionment
        ? `Complete partYearStates for ${missing.join(", ")}: residency, and stateSourceIncomeCents or apportionmentRatio.`
        : `W-2s report ${states.length} different states (${states.join(", ")}). Add one partYearStates entry per state before filing: residency full_year for your home state, and nonresident or part_year with stateSourceIncomeCents for the others.`,
    });
  }
  const form2210 = federal.form2210;
  if (form2210) {
    if (!form2210.safeHarborMet && form2210.estimatedPenaltyCents === undefined && input?.form2210?.letIrsCalculatePenalty !== true) {
      reasons.push({
        code: "FORM_2210_PENALTY_UNRESOLVED",
        message:
          "Form 2210 safe harbor is not met and the estimated-tax penalty is unresolved. Enter dated payments in form2210.penaltyTiming to compute the penalty, or set form2210.letIrsCalculatePenalty: true to let the IRS bill it.",
      });
    }
  } else if (input?.form2210?.letIrsCalculatePenalty !== true) {
    const balanceDueCents = Math.max(0, -federal.refundOrOwedCents);
    const totalPaidCents = sumSafeCents([federal.totalWithheldCents, federal.estimatedPaymentsCents]);
    if (balanceDueCents >= FORM_2210_BALANCE_DUE_CENTS && totalPaidCents * 10 < federal.totalTaxCents * 9) {
      reasons.push({
        code: "FORM_2210_UNDERPAYMENT_REVIEW",
        message:
          "Balance due is $1,000 or more and withholding plus estimated payments are under 90% of total tax. Enter prior-year tax/AGI, select IRS penalty billing, or enter dated estimated payments in Review & Fix before exporting.",
      });
    }
  }
  const hasPrivateActivityBond =
    (input?.privateActivityBondInterestCents ?? 0) > 0 ||
    (input?.form1099Ints ?? []).some((f) => (f.box9PrivateActivityBondInterestCents ?? 0) > 0) ||
    (input?.form1099Divs ?? []).some((f) => (f.box13SpecifiedPrivateActivityBondInterestCents ?? 0) > 0) ||
    (federal.form6251?.privateActivityBondInterestCents ?? 0) > 0;
  if (hasPrivateActivityBond && input?.privateActivityBondAmtConfirmed !== true) {
    reasons.push({
      code: "FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW",
      message:
        "Specified private activity bond interest (Form 1099-INT box 9 and Form 1099-DIV box 13) is included as an AMT preference on Form 6251, line 2g. Confirm AMT inclusion or enter any IRC § 57(a)(5)(C) exclusion in Review & Fix before exporting.",
    });
  }
  const form2555Magi = resolveForm2555MagiContext(input, makeLineMath(federal.roundingMode), federal.form2555);
  const substitutePaymentsCents = sumSafeCents(
    (input?.form1099Miscs ?? []).filter((form) => !form.subjectToSeTax).map((form) => form.box8SubstitutePaymentsCents ?? 0),
  );
  const investmentIncomeCents = sumSafeCents([
    federal.taxableInterestCents,
    federal.ordinaryDividendsCents,
    federal.scheduleD.allowableCapitalGainLossCents,
    federal.scheduleEOrdinaryIncomeCents,
    federal.traderMtm?.netOrdinaryGainLossCents ?? 0,
    substitutePaymentsCents,
  ]);
  const investmentDeductionsCents = sumSafeCents([
    federal.deductionUsed === "itemized" ? (federal.scheduleA?.investmentInterestCents ?? 0) : 0,
    federal.deductionUsed === "itemized" ? (federal.scheduleA?.niitAllocableStateTaxCents ?? 0) : 0,
    input?.niitAdditionalModificationsCents ?? 0,
  ]);
  const hasNetInvestmentIncome = federal.niitCents > 0 || sumSafeCents([investmentIncomeCents, -investmentDeductionsCents]) > 0;
  const hasAffectedMagiWorksheet =
    hasNetInvestmentIncome ||
    federal.form2555 !== undefined ||
    (federal.socialSecurityGrossCents ?? 0) > 0 ||
    (federal.deductionUsed === "itemized" && (federal.scheduleA?.saltCappedCents ?? 0) > 0) ||
    federal.obbbDeductions !== undefined ||
    federal.individualBreaks?.iraDeduction !== undefined ||
    federal.form8815 !== undefined ||
    federal.individualBreaks?.studentLoanInterest !== undefined ||
    federal.form8962 !== undefined ||
    federal.form8863 !== undefined ||
    federal.individualBreaks?.saversCredit !== undefined ||
    federal.individualBreaks?.adoptionCredit !== undefined ||
    federal.dependentCredits.schedule8812 !== undefined;
  if (form2555Magi.hasConflict && hasAffectedMagiWorksheet) {
    reasons.push({
      code: "FORM_2555_MAGI_CONFLICT",
      message:
        "Conflicting Form 2555 foreign earned income or housing exclusion/deduction amounts appear across schedules. Reconcile Form 2555 amounts before filing so federal MAGI worksheets are accurate.",
    });
  }
  return { reasons, manualSteps };
}
