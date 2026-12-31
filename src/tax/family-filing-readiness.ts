import type { AttachedIrsForm, AttachedIrsForms } from "./attached-irs-forms.js";
import { form1040LineLabels, sumSafeCents } from "./core/index.js";
import type { TaxReturnInputDraft } from "./core/schemas.js";
import { hasPositiveW2Box12Code } from "./core/w2-box12-evidence.js";
import { areForm1040DependentsPrefilled, missingDependentFactsMessage } from "./credit-readiness.js";
import { earnedIncomeCreditReviewMessage, needsEarnedIncomeCreditReview } from "./earned-income-credit-review.js";
import { individualBreakSteps, publicSafetyOfficerSteps } from "./individual-break-steps.js";
import { individualBreakAmounts } from "./individual-breaks.js";
import { internationalFilingSteps } from "./international-filing-steps.js";
import { scheduleOneADeductionsCents } from "./obbb-deductions.js";
import { passThroughFilingSteps } from "./pass-through-filing-steps.js";
import type { TaxCalculationResult } from "./results.js";

export type FamilyFilingItem = { code: string; message: string };

interface FamilyFilingReadiness {
  reasons: FamilyFilingItem[];
  manualSteps: FamilyFilingItem[];
}

export const SCHEDULE_8812_TEMPLATE_MISSING: FamilyFilingItem = {
  code: "SCHEDULE_8812_TEMPLATE_MISSING",
  message: "Schedule 8812 template unavailable. Use this transfer sheet to complete Form 1040 and attach Schedule 8812.",
};

export type { AttachedIrsForm, AttachedIrsForms } from "./attached-irs-forms.js";

const NO_ATTACHED_FORMS: AttachedIrsForms = new Set<AttachedIrsForm>();
type Federal = TaxCalculationResult["federal"];
export function scheduleOneAdditionalIncomeCents(f: Federal): number {
  return sumSafeCents([
    f.scheduleCNetProfitCents,
    f.form4797OrdinaryLossCents,
    f.scheduleEOrdinaryIncomeCents,
    f.scheduleF?.line34NetFarmProfitCents ?? 0,
    f.otherIncomeCents,
  ]);
}

export function scheduleTwoPartTwoTaxCents(f: Federal): number {
  return sumSafeCents([
    f.seTaxCents,
    f.niitCents,
    f.additionalMedicareTaxCents,
    f.earlyDistributionPenaltyCents,
    f.form5329?.totalPartThreeTaxCents ?? 0,
    f.form5329?.totalPartFourTaxCents ?? 0,
    f.form5329?.totalPartNineTaxCents ?? 0,
    f.hsa?.additionalTaxesCents ?? 0,
    f.scheduleH?.totalTaxCents ?? 0,
    f.form1099Q?.totalAdditionalTaxCents ?? 0,
    f.form4137?.totalTaxCents ?? 0,
    f.form8919?.totalTaxCents ?? 0,
    f.uncollectedFicaTaxCents,
  ]);
}

export function scheduleThreeCreditsCents(f: Federal): number {
  const b = individualBreakAmounts(f.individualBreaks);
  return sumSafeCents([
    f.foreignTaxCreditCents,
    f.childAndDependentCareCreditCents,
    b.saversCreditCents,
    f.priorYearAmtCreditUsedCents,
    f.educationNonrefundableCreditCents,
    b.form5695PartICreditCents,
    b.form5695PartIICreditCents,
    b.adoptionNonrefundableCreditCents,
    b.mortgageInterestCreditCents,
    f.scheduleRCreditCents ?? 0,
  ]);
}

export function scheduleThreePaymentsCents(f: Federal): number {
  return sumSafeCents([f.excessSocialSecurityCreditCents, f.netPremiumTaxCreditCents, f.irc1341?.schedule3Line13zCreditCents ?? 0]);
}

export function form1040Line32OtherPaymentsCents(f: Federal): number {
  const adopt = individualBreakAmounts(f.individualBreaks).adoptionRefundableCreditCents;
  return sumSafeCents([
    scheduleThreePaymentsCents(f),
    f.earnedIncomeCreditCents,
    f.additionalChildTaxCreditCents,
    f.educationRefundableCreditCents,
    adopt,
  ]);
}

export function form1040Line16Box3(f: Federal): { checked: boolean; formLabel: string | undefined } {
  const forms = [
    f.form8615?.applies && !f.form8615.parentInfoMissing ? "8615" : "",
    f.scheduleJ?.applied === true ? "Schedule J" : "",
  ].filter(Boolean);
  return { checked: forms.length > 0, formLabel: forms.length > 0 ? forms.join(", ") : undefined };
}

function otherTaxesStep(f: Federal, attached: AttachedIrsForms): FamilyFilingItem | undefined {
  const hsaExcise = sumSafeCents([f.hsa?.primary.excessContributionExciseCents ?? 0, f.hsa?.spouse?.excessContributionExciseCents ?? 0]);
  const f5329 = f.form5329;
  const has5329Tax =
    f.earlyDistributionPenaltyCents > 0 ||
    (f.form1099Q?.totalAdditionalTaxCents ?? 0) > 0 ||
    (f5329?.totalPartThreeTaxCents ?? 0) > 0 ||
    (f5329?.totalPartFourTaxCents ?? 0) > 0 ||
    (f5329?.totalPartNineTaxCents ?? 0) > 0 ||
    hsaExcise > 0;
  const otherTaxForms = [
    f.seTaxCents > 0 && !attached.has("f1040sse") ? "Schedule SE" : "",
    f.additionalMedicareTaxCents > 0 && !attached.has("f8959") ? "Form 8959" : "",
    f.niitCents > 0 && !attached.has("f8960") ? "Form 8960" : "",
    has5329Tax && !attached.has("f5329") ? "Form 5329" : "",
  ].filter(Boolean);
  const needsScheduleTwo = scheduleTwoPartTwoTaxCents(f) > 0 && !attached.has("f1040s2");
  if (!needsScheduleTwo && otherTaxForms.length === 0) return undefined;
  const forms = [needsScheduleTwo ? "Schedule 2, Part II" : "", otherTaxForms.join(", ")].filter(Boolean).join(" and ");
  return {
    code: "SCHEDULE_2_LINE_23",
    message: `Complete and attach ${forms} for the other taxes already included on Form 1040, line 23.`,
  };
}

function incomeScheduleSteps(federal: TaxCalculationResult["federal"], attached: AttachedIrsForms): FamilyFilingItem[] {
  const steps: FamilyFilingItem[] = [];
  if (federal.scheduleCNetProfitCents !== 0 && !attached.has("f1040sc")) {
    steps.push({
      code: "SCHEDULE_C_REQUIRED",
      message: "Complete and attach Schedule C for the business income or loss already included on Schedule 1, line 3.",
    });
  }
  if ((federal.scheduleEOrdinaryIncomeCents !== 0 || federal.passiveLossDisallowedCents > 0) && !attached.has("f1040se")) {
    steps.push({
      code: "SCHEDULE_E_REQUIRED",
      message:
        "Complete and attach Schedule E for the rental, royalty, and pass-through income or loss already included on Schedule 1, line 5.",
    });
  }
  if (federal.passiveLossDisallowedCents > 0 && !attached.has("f8582")) {
    steps.push({
      code: "FORM_8582_REQUIRED",
      message: "Complete and attach Form 8582 for the passive rental loss limitation and keep the disallowed loss carryforward.",
    });
  }
  if ((federal.qbiDeductionCents > 0 || federal.qbiLossCarryforwardOutCents > 0) && !attached.has("f8995") && !attached.has("f8995a")) {
    steps.push({
      code: "FORM_8995_REQUIRED",
      message: `Complete and attach Form 8995 or Form 8995-A for the qualified business income deduction already included on Form 1040, line ${form1040LineLabels(federal.taxYear).qbi}.`,
    });
  }
  const excessBusinessLoss = federal.form461 ?? federal.excessBusinessLoss;
  if (excessBusinessLoss?.required && !attached.has("f461")) {
    steps.push({
      code: "FORM_461_EXCESS_BUSINESS_LOSS_REVIEW",
      message:
        "Complete and attach Form 461 to report business losses. Carry any excess business loss to Schedule 1, line 8p and forward as an NOL.",
    });
  }
  return steps;
}

export function scheduleDRateGainReviewNeeded(
  federal: TaxCalculationResult["federal"],
  input?: Pick<TaxReturnInputDraft, "scheduleDRateGainConfirmed">,
): boolean {
  const {
    form4797Section1231GainLossCents,
    k1LongTermGainLossCents,
    netLongTermGainLossCents,
    combinedCapitalGainLossCents,
    rate28GainCents,
    unrecapturedSection1250GainCents,
  } = federal.scheduleD;
  const homeSale = federal.individualBreaks?.homeSale;
  const hasHomeSale1250 = Boolean(homeSale && !homeSale.isShortTerm && homeSale.taxableSection1250GainCents > 0);
  const hasInstallmentOrExchange1250 =
    (federal.form6252?.recognizedUnrecaptured1250GainCents ?? 0) > 0 || (federal.form8824?.recognizedUnrecaptured1250GainCents ?? 0) > 0;
  const hasActualRateGain =
    (rate28GainCents ?? 0) > 0 || (unrecapturedSection1250GainCents ?? 0) > 0 || hasHomeSale1250 || hasInstallmentOrExchange1250;
  if (hasActualRateGain) return netLongTermGainLossCents > 0 && combinedCapitalGainLossCents > 0;
  if (input?.scheduleDRateGainConfirmed === true) return false;
  return (
    netLongTermGainLossCents > 0 &&
    combinedCapitalGainLossCents > 0 &&
    (form4797Section1231GainLossCents > 0 || k1LongTermGainLossCents > 0)
  );
}

function creditsStep(federal: TaxCalculationResult["federal"], attached: AttachedIrsForms): FamilyFilingItem | undefined {
  const breaks = individualBreakAmounts(federal.individualBreaks);
  const creditForms = [
    federal.foreignTaxCreditCents > 0 ? "the foreign tax credit" : "",
    federal.childAndDependentCareCreditCents > 0 ? "Form 2441" : "",
    breaks.saversCreditCents > 0 ? "Form 8880" : "",
    federal.priorYearAmtCreditUsedCents > 0 ? "Form 8801" : "",
    federal.educationNonrefundableCreditCents > 0 ? "Form 8863" : "",
    breaks.form5695PartICreditCents > 0 || breaks.form5695PartIICreditCents > 0 ? "Form 5695" : "",
    breaks.adoptionNonrefundableCreditCents > 0 ? "Form 8839" : "",
    breaks.mortgageInterestCreditCents > 0 ? "Form 8396" : "",
    (federal.scheduleRCreditCents ?? 0) > 0 ? "Schedule R" : "",
  ].filter(Boolean);
  if (creditForms.length === 0) return undefined;
  if (!attached.has("f1040s3")) {
    return {
      code: "SCHEDULE_3_LINE_20",
      message: `Complete and attach Schedule 3 for ${creditForms.join(", ")} already included on Form 1040, line 20.`,
    };
  }
  const remaining = [
    federal.childAndDependentCareCreditCents > 0 && !attached.has("f2441") ? "Form 2441" : "",
    breaks.saversCreditCents > 0 && !attached.has("f8880") ? "Form 8880" : "",
    federal.priorYearAmtCreditUsedCents > 0 && !attached.has("f8801") ? "Form 8801" : "",
    federal.educationNonrefundableCreditCents > 0 && !attached.has("f8863") ? "Form 8863" : "",
    (breaks.form5695PartICreditCents > 0 || breaks.form5695PartIICreditCents > 0) && !attached.has("f5695") ? "Form 5695" : "",
    breaks.adoptionNonrefundableCreditCents > 0 && !attached.has("f8839") ? "Form 8839" : "",
    breaks.mortgageInterestCreditCents > 0 && !attached.has("f8396") ? "Form 8396" : "",
    (federal.scheduleRCreditCents ?? 0) > 0 && !attached.has("f1040sr") ? "Schedule R" : "",
  ].filter(Boolean);
  if (remaining.length === 0) return undefined;
  return {
    code: "SCHEDULE_3_LINE_20",
    message: `Complete and attach ${remaining.join(" and ")} for the credits already included on Schedule 3 and Form 1040, line 20.`,
  };
}

export function form1040ManualSteps(
  dependentCount: number,
  federal: TaxCalculationResult["federal"],
  attached: AttachedIrsForms = NO_ATTACHED_FORMS,
  dependentDetailsPrefilled = false,
): FamilyFilingItem[] {
  const steps: FamilyFilingItem[] = [];
  if (dependentCount > 0 && !dependentDetailsPrefilled) {
    steps.push({
      code: "FORM_1040_DEPENDENT_DETAILS",
      message:
        "Form 1040: enter dependent names, SSNs or other taxpayer IDs, relationships, and applicable checkboxes directly on the form.",
    });
  }
  if (dependentCount > 4) {
    steps.push({
      code: "FORM_1040_DEPENDENT_CONTINUATION",
      message: "Form 1040: attach a statement with the required details for dependents 5 and later.",
    });
  }
  if (scheduleOneADeductionsCents(federal) > 0 && !attached.has("f1040s1a")) {
    steps.push({
      code: "SCHEDULE_1A_LINE_13B",
      message: `Complete and attach Schedule 1-A for the additional deductions already included on Form 1040, line ${form1040LineLabels(federal.taxYear).scheduleOneA}.`,
    });
  }
  const amtForms = [attached.has("f6251") ? "" : "Form 6251", attached.has("f1040s2") ? "" : "Schedule 2, Part I"].filter(Boolean);
  const needsRepaymentSchedule = federal.excessAptcRepaymentCents > 0 && !attached.has("f1040s2");
  if ((federal.amtCents > 0 && amtForms.length > 0) || needsRepaymentSchedule) {
    steps.push({
      code: "SCHEDULE_2_LINE_17",
      message: `Complete and attach ${[federal.amtCents > 0 && !attached.has("f6251") ? "Form 6251" : "", !attached.has("f1040s2") ? "Schedule 2, Part I" : ""].filter(Boolean).join(" and ")} for ${[federal.amtCents > 0 ? "alternative minimum tax" : "", needsRepaymentSchedule ? "excess advance premium tax credit repayment" : ""].filter(Boolean).join(" and ")} already included on Form 1040, line 17.`,
    });
  } else if ((federal.form6251?.isoBargainElementCents ?? 0) > 0 && !attached.has("f6251")) {
    steps.push({
      code: "FORM_6251_ISO_REQUIRED",
      message: "Complete and attach Form 6251 to report the incentive stock option (ISO) exercise adjustment.",
    });
  }
  const h = federal.hsa;
  if (
    h &&
    !attached.has("f8889") &&
    (h.deductionCents > 0 ||
      h.primary.employerBox12WCents > 0 ||
      h.primary.directContributionsCents > 0 ||
      h.primary.grossDistributionCents > 0 ||
      (h.spouse?.employerBox12WCents ?? 0) > 0 ||
      (h.spouse?.directContributionsCents ?? 0) > 0 ||
      (h.spouse?.grossDistributionCents ?? 0) > 0 ||
      h.excessContributionCents > 0 ||
      h.part3TotalIncomeCents > 0)
  ) {
    steps.push({
      code: "FORM_8889_HSA_DETAILS",
      message:
        "Complete and attach Form 8889. Report taxable HSA distributions on the dedicated Schedule 1 line and remove them from generic other income. Use the HSA and Form 5329 lines on Schedule 2 for any additional tax.",
    });
  }
  if (h && !attached.has("f5329") && (h.primary.priorYearExcessCents > 0 || (h.spouse?.priorYearExcessCents ?? 0) > 0)) {
    steps.push({
      code: "FORM_5329_PART_VII_HSA",
      message: "Complete and attach Form 5329, Part VII to reconcile the prior-year excess HSA contribution supporting Form 8889, line 13.",
    });
  }
  if ((federal.form2210?.estimatedPenaltyCents ?? 0) > 0 && !attached.has("f2210")) {
    steps.push({
      code: "FORM_2210_DATED_PENALTY",
      message: "Review the estimated underpayment penalty shown on Form 2210 and enter it on Form 1040, line 38 if applicable.",
    });
  }
  steps.push(...incomeScheduleSteps(federal, attached));
  steps.push(...individualBreakSteps(federal, attached), ...passThroughFilingSteps(federal, attached));
  steps.push(...internationalFilingSteps(federal, attached));
  const otherTaxes = otherTaxesStep(federal, attached);
  if (otherTaxes) steps.push(otherTaxes);
  if (federal.additionalMedicareWithheldCents > 0 && federal.additionalMedicareTaxCents === 0 && !attached.has("f8959")) {
    steps.push({
      code: "FORM_8959_LINE_25C",
      message: "Complete and attach Form 8959 to substantiate the Additional Medicare Tax withholding included on Form 1040, line 25c.",
    });
  }
  const credits = creditsStep(federal, attached);
  if (credits) steps.push(credits);
  const form1116Active = (form: typeof federal.form1116) =>
    !!form && (form.foreignTaxPaidCents > 0 || form.priorCarryforwardCents > 0 || form.carryforwardOutCents > 0);
  if (form1116Active(federal.form1116) || form1116Active(federal.form1116General)) {
    if (!attached.has("f1116")) {
      steps.push({
        code: "FORM_1116_ATTACHMENT_REQUIRED",
        message:
          "Complete and attach Form 1116 for each foreign tax credit category limitation and retain any 1-year carryback or 10-year carryforward records.",
      });
    }
    if (federal.taxableInterestCents > 150_000 || federal.ordinaryDividendsCents > 150_000) {
      steps.push({
        code: "SCHEDULE_B_FOREIGN_REVIEW",
        message: "Complete and attach Schedule B (including Part III foreign accounts and trusts questions) with Form 1116.",
      });
    }
  }
  if (
    (federal.form2441?.employerDependentCareBenefitsCents ?? 0) > 0 &&
    federal.childAndDependentCareCreditCents === 0 &&
    !attached.has("f2441")
  ) {
    steps.push({
      code: "FORM_2441_BENEFITS_REQUIRED",
      message: "Complete and attach Form 2441, Part III to substantiate the employer dependent care benefits exclusion.",
    });
  }
  if ((federal.excessSocialSecurityCreditCents > 0 || federal.netPremiumTaxCreditCents > 0) && !attached.has("f1040s3")) {
    steps.push({
      code: "SCHEDULE_3_LINE_31",
      message: `Complete and attach Schedule 3 for ${[federal.excessSocialSecurityCreditCents > 0 ? "excess Social Security tax" : "", federal.netPremiumTaxCreditCents > 0 ? "the net premium tax credit" : ""].filter(Boolean).join(" and ")} already included on Form 1040, line 31.`,
    });
  }
  if (federal.form8958?.isComplete && !attached.has("f8958")) {
    steps.push({
      code: "FORM_8958_ATTACHMENT_REQUIRED",
      message: "Complete and attach Form 8958 to report community property income and withholding allocations.",
    });
  }
  return steps;
}

export const SCHEDULE_8812_IDENTITY: FamilyFilingItem = {
  code: "SCHEDULE_8812_IDENTITY",
  message: "Schedule 8812: enter the name or names and taxpayer identifier from Form 1040 directly on the schedule.",
};

export function familyFilingReadiness(
  input: TaxReturnInputDraft | undefined,
  result: TaxCalculationResult,
  attached?: AttachedIrsForms,
): FamilyFilingReadiness {
  const { federal } = result;
  const reasons: FamilyFilingItem[] = [];
  if (federal.roundingMode === "cents") {
    reasons.push({
      code: "CENTS_ESTIMATE",
      message: "The cents estimate uses tax rates. Select Whole dollars to calculate with the IRS tax table where required.",
    });
  }
  const finding = federal.dependentCredits.finding;
  if (finding) reasons.push({ code: `DEPENDENT_CREDIT_${finding.code.toUpperCase()}`, message: finding.message });
  const dependents = input?.federalDependentCredits?.dependents ?? [];
  const otherFacts = finding?.code === "taxpayer_tin" ? missingDependentFactsMessage(dependents, true) : "";
  if (otherFacts) reasons.push({ code: "DEPENDENT_CREDIT_DEPENDENT_FACTS", message: otherFacts });
  if (
    finding?.code !== "medicaid_waiver" &&
    input?.includeMedicaidWaiverInEarnedIncome === undefined &&
    hasPositiveW2Box12Code(input?.w2s, result.filingStatus, "II", input?.qualifyingSurvivingSpouse === true)
  ) {
    reasons.push({
      code: "MEDICAID_WAIVER_REVIEW",
      message: "W-2 Box 12 code II reports Medicaid waiver payments. Review their treatment before filing.",
    });
  }
  if (scheduleDRateGainReviewNeeded(federal, input)) {
    reasons.push({
      code: "SCHEDULE_D_RATE_GAIN_REVIEW",
      message:
        "Section 1231 or Schedule K-1 long-term gain may include 28% collectibles or 25% unrecaptured section 1250 gain. Set scheduleDRateGainConfirmed: true if lines 18 and 19 are $0.",
    });
  }
  if (needsEarnedIncomeCreditReview(input, result)) {
    reasons.push({ code: "EARNED_INCOME_CREDIT_REVIEW", message: earnedIncomeCreditReviewMessage(input, result) });
  }
  const dependentCount = input?.federalDependentCredits?.dependents?.length ?? federal.dependentCredits.dependentClasses.length;
  const hasF1040 = attached?.has("f1040") === true;
  const manualSteps = form1040ManualSteps(dependentCount, federal, attached, hasF1040 && areForm1040DependentsPrefilled(dependents));
  if (!hasF1040) manualSteps.push(...publicSafetyOfficerSteps(federal));
  if (federal.dependentCredits.schedule8812) manualSteps.push(SCHEDULE_8812_IDENTITY);
  return { reasons, manualSteps };
}
