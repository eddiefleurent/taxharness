import { sumSafeCents } from "./core/money.js";
import type { Federal1040Result } from "./results.js";
import { form7206DeductionCents } from "./se-benefits.js";

const FORM_8283_THRESHOLD_CENTS = 50_000;

export interface SupportingFormDefinition {
  readonly formCode: string;
  readonly formName: string;
  readonly hasPdfFieldMap: boolean;
  readonly isRequired: (result: Federal1040Result) => boolean;
}

export const SUPPORTING_FORMS: readonly SupportingFormDefinition[] = [
  {
    formCode: "4562",
    formName: "Form 4562 (Depreciation and Amortization)",
    hasPdfFieldMap: true,
    isRequired: (federal) => {
      const form = federal.form4562;
      if (!form) return false;
      return (
        form.section179AllowedCents > 0 ||
        form.section179TentativeCents > 0 ||
        form.section179PriorCarryforwardInCents > 0 ||
        form.section179CarryforwardOutCents > 0 ||
        form.bonusDepreciationCents > 0 ||
        form.assets.some((asset) => asset.placedInServiceYear >= federal.taxYear && asset.totalDepreciationCents > 0)
      );
    },
  },
  {
    formCode: "461",
    formName: "Form 461 (Limitation on Business Losses)",
    hasPdfFieldMap: true,
    isRequired: (federal) => (federal.form461 ?? federal.excessBusinessLoss)?.required ?? false,
  },
  {
    formCode: "4684",
    formName: "Form 4684 (Casualties and Thefts)",
    hasPdfFieldMap: true,
    isRequired: (federal) =>
      Boolean(federal.form4684 && (federal.form4684.sectionAEvents.length > 0 || federal.form4684.sectionBEvents.length > 0)),
  },
  {
    formCode: "4952",
    formName: "Form 4952 (Investment Interest Expense Deduction)",
    hasPdfFieldMap: true,
    isRequired: (federal) =>
      (federal.form4952?.totalInvestmentInterestCents ?? 0) > 0 || (federal.form4952?.electedQualifiedDividendsAndLtcgCents ?? 0) > 0,
  },
  {
    formCode: "6252",
    formName: "Form 6252 (Installment Sale Income)",
    hasPdfFieldMap: true,
    isRequired: (federal) =>
      (federal.form6252?.sellingPriceCents ?? 0) > 0 ||
      (federal.form6252?.currentYearTotalPaymentsCents ?? 0) > 0 ||
      (federal.form6252?.totalRecognizedGainCents ?? 0) > 0 ||
      (federal.form6252?.remainingDeferredGainCents ?? 0) > 0,
  },
  {
    formCode: "8815",
    formName: "Form 8815 (Series EE and Series I Savings Bond Interest Exclusion)",
    hasPdfFieldMap: true,
    isRequired: (federal) => (federal.form8815?.appliedExclusionCents ?? 0) > 0,
  },
  {
    formCode: "8824",
    formName: "Form 8824 (Like-Kind Exchanges)",
    hasPdfFieldMap: true,
    isRequired: (federal) =>
      (federal.form8824?.relinquishedBasisCents ?? 0) > 0 ||
      (federal.form8824?.likeKindFmvReceivedCents ?? 0) > 0 ||
      (federal.form8824?.cashBootReceivedCents ?? 0) > 0 ||
      (federal.form8824?.recognizedGainCents ?? 0) > 0 ||
      (federal.form8824?.deferredGainCents ?? 0) > 0 ||
      (federal.form8824?.deferredLossCents ?? 0) > 0,
  },
  {
    formCode: "8829",
    formName: "Form 8829 (Home Office)",
    hasPdfFieldMap: true,
    isRequired: (federal) => {
      const form8829 = federal.individualBreaks?.form8829;
      if (form8829?.method !== "regular") return false;
      return form8829.deductionCents > 0 || (form8829.totalCarryoverOutCents ?? 0) > 0;
    },
  },
  {
    formCode: "5695",
    formName: "Form 5695 (Residential Energy Credits)",
    hasPdfFieldMap: true,
    isRequired: (federal) =>
      (federal.individualBreaks?.form5695?.totalCreditCents ?? 0) > 0 ||
      (federal.individualBreaks?.form5695?.carryforwardToNextYearCents ?? 0) > 0,
  },
  {
    formCode: "8396",
    formName: "Form 8396 (Mortgage Interest Credit)",
    hasPdfFieldMap: true,
    isRequired: (federal) =>
      (federal.individualBreaks?.form8396?.creditCents ?? 0) > 0 || (federal.individualBreaks?.form8396?.carryforwardOutCents ?? 0) > 0,
  },
  {
    formCode: "8880",
    formName: "Form 8880 (Saver's Credit)",
    hasPdfFieldMap: true,
    isRequired: (federal) => (federal.individualBreaks?.saversCredit?.creditCents ?? 0) > 0,
  },
  {
    formCode: "8839",
    formName: "Form 8839 (Qualified Adoption Expenses)",
    hasPdfFieldMap: true,
    isRequired: (federal) =>
      (federal.individualBreaks?.adoptionCredit?.nonrefundableCreditCents ?? 0) > 0 ||
      (federal.individualBreaks?.adoptionCredit?.refundableCreditCents ?? 0) > 0 ||
      (federal.individualBreaks?.adoptionCredit?.carryforwardOutCents ?? 0) > 0,
  },
  {
    formCode: "7206",
    formName: "Form 7206 (Self-Employed Health Insurance Deduction)",
    hasPdfFieldMap: true,
    isRequired: (federal) => form7206DeductionCents(federal.individualBreaks?.seHealthInsurance) > 0,
  },
  {
    formCode: "C",
    formName: "Schedule C (Profit or Loss From Business)",
    hasPdfFieldMap: true,
    isRequired: (federal) => federal.scheduleCNetProfitCents !== 0 || federal.hasScheduleCActivity === true,
  },
  { formCode: "SE", formName: "Schedule SE (Self-Employment Tax)", hasPdfFieldMap: true, isRequired: (federal) => federal.seTaxCents > 0 },
  {
    formCode: "E",
    formName: "Schedule E (Supplemental Income and Loss)",
    hasPdfFieldMap: true,
    isRequired: (federal) => federal.scheduleEOrdinaryIncomeCents !== 0 || federal.passiveLossDisallowedCents > 0,
  },
  {
    formCode: "8995",
    formName: "Form 8995 (Qualified Business Income Deduction)",
    hasPdfFieldMap: true,
    isRequired: (federal) => (federal.qbiDeductionCents > 0 || federal.qbiLossCarryforwardOutCents > 0) && !federal.qbiAboveThreshold,
  },
  {
    formCode: "8995-A",
    formName: "Form 8995-A (Qualified Business Income Deduction)",
    hasPdfFieldMap: true,
    isRequired: (federal) =>
      (federal.qbiDeductionCents > 0 || federal.qbiLossCarryforwardOutCents > 0) && Boolean(federal.qbiAboveThreshold),
  },
  {
    formCode: "8958",
    formName: "Form 8958 (Allocation of Tax Amounts Between Certain Individuals in Community Property States)",
    hasPdfFieldMap: true,
    isRequired: (federal) => federal.form8958?.isComplete === true,
  },
  {
    formCode: "J",
    formName: "Schedule J (Income Averaging for Farmers and Fishermen)",
    hasPdfFieldMap: true,
    isRequired: (federal) => federal.scheduleJ?.applied === true,
  },
  {
    formCode: "1202",
    formName: "Form 8949 code Q (Section 1202 QSBS exclusion)",
    hasPdfFieldMap: true,
    isRequired: (federal) => (federal.qsbs?.totalExcludedGainCents ?? 0) > 0,
  },
  {
    formCode: "8915-F",
    formName: "Form 8915-F (Qualified Disaster Retirement Plan Distributions and Repayments)",
    hasPdfFieldMap: true,
    isRequired: (federal) =>
      (federal.form5329?.totalDisasterDeferredIncomeCents ?? 0) > 0 || (federal.form5329?.totalDisasterDistributionCents ?? 0) > 0,
  },
  {
    formCode: "8853-C",
    formName: "Form 8853 Section C (Long-Term Care Insurance Contracts)",
    hasPdfFieldMap: true,
    isRequired: (federal) => {
      const adb = federal.individualBreaks?.acceleratedDeathBenefits;
      return adb?.illnessStatus === "chronically_ill" && adb.grossBenefitsReceivedCents > 0;
    },
  },
  {
    formCode: "8283",
    formName: "Form 8283 (Noncash Charitable Contributions)",
    hasPdfFieldMap: true,
    isRequired: (federal) => {
      const scheduleA = federal.scheduleA;
      if (federal.deductionUsed !== "itemized" || !scheduleA) return false;
      const totalNonCashCents = sumSafeCents([
        scheduleA.charitableNonCashDeductibleCents,
        scheduleA.charitableNonCashCarryoverOutCents,
        scheduleA.charitableConservationDeductibleCents,
        scheduleA.charitableConservationCarryoverOutCents,
      ]);
      return totalNonCashCents > FORM_8283_THRESHOLD_CENTS;
    },
  },
];

export function unmappedRequiredSupportingForms(
  federal: Federal1040Result,
  registry: readonly SupportingFormDefinition[] = SUPPORTING_FORMS,
): SupportingFormDefinition[] {
  return registry.filter((form) => !form.hasPdfFieldMap && form.isRequired(federal));
}
