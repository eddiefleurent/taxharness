import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { InvoluntaryConversionInput, InvoluntaryConversionPropertyType } from "./core/schemas-individual-breaks.js";
import type { Form4684GainOffsets } from "./form-4684.js";
import type { EngineWarning } from "./guards.js";
import type { HomeSaleExclusionResult } from "./home-sale-exclusion.js";

export interface InvoluntaryConversionResult {
  propertyType: InvoluntaryConversionPropertyType;
  isFederallyDeclaredDisaster: boolean;
  conversionYear: number;
  replacementPeriodYears: 2 | 3 | 4;
  replacementDeadlineYear: number;
  grossProceedsCents: number;
  excludedUnscheduledContentsCents: number;
  conversionExpensesCents: number;
  amountRealizedCents: number;
  adjustedBasisCents: number;
  realizedGainCents: number;
  coordinatedSection121ExclusionCents: number;
  gainAfterSection121Cents: number;
  amountRequiredToReinvestCents: number;
  replacementPropertyCostCents: number;
  electDeferral: boolean;
  recognizedGainCents: number;
  recognizedShortTermGainCents: number;
  recognizedLongTermGainCents: number;
  deferredGainCents: number;
  replacementPropertyBasisCents: number;
}

interface InvoluntaryConversionEvaluation {
  result: InvoluntaryConversionResult;
  warnings: EngineWarning[];
}

export function replacementPeriodYearsFor(
  propertyType: InvoluntaryConversionPropertyType,
  isFederallyDeclaredDisaster: boolean,
): 2 | 3 | 4 {
  if (propertyType === "principal_residence" && isFederallyDeclaredDisaster) return 4;
  if (propertyType === "condemned_real_property") return 3;
  return 2;
}

export function calculateInvoluntaryConversion(
  input: InvoluntaryConversionInput | undefined,
  params: ReturnTaxParams,
  math: LineMath,
  homeSale?: HomeSaleExclusionResult,
): InvoluntaryConversionEvaluation | undefined {
  if (!input) return undefined;
  const { line } = math;
  const grossProceedsCents = line(input.insuranceOrCondemnationProceedsCents);
  const rawUnscheduledCents = line(input.unscheduledContentsProceedsCents);
  const adjustedBasisCents = line(input.adjustedBasisCents);
  const conversionExpensesCents = line(input.conversionExpensesCents);
  const replacementPropertyCostCents = line(input.replacementPropertyCostCents);

  if (grossProceedsCents === 0 && rawUnscheduledCents === 0 && adjustedBasisCents === 0 && replacementPropertyCostCents === 0) {
    return undefined;
  }

  const warnings: EngineWarning[] = [];
  const conversionYear = input.conversionYear ?? params.taxYear;
  const replacementPeriodYears = replacementPeriodYearsFor(input.propertyType, input.isFederallyDeclaredDisaster);
  const replacementDeadlineYear = conversionYear + replacementPeriodYears;

  const eligibleForUnscheduledExclusion = input.propertyType === "principal_residence" && input.isFederallyDeclaredDisaster;
  const excludedUnscheduledContentsCents = eligibleForUnscheduledExclusion ? Math.min(grossProceedsCents, rawUnscheduledCents) : 0;
  if (!eligibleForUnscheduledExclusion && rawUnscheduledCents > 0) {
    warnings.push({
      code: "IRC_1033H_UNSCHEDULED_CONTENTS_INELIGIBLE",
      message:
        "Unscheduled personal contents exclusion under IRC section 1033(h)(1)(A)(i) applies only to a principal residence damaged or destroyed in a federally declared disaster.",
    });
  }

  const amountRealizedCents = Math.max(0, sumSafeCents([grossProceedsCents, -excludedUnscheduledContentsCents, -conversionExpensesCents]));
  const realizedGainCents = Math.max(0, sumSafeCents([amountRealizedCents, -adjustedBasisCents]));

  const maxSection121Cents =
    input.propertyType === "principal_residence"
      ? input.irc121ExclusionCents !== undefined
        ? Math.min(line(input.irc121ExclusionCents), params.federal.homeSaleExclusionMaxCents)
        : (homeSale?.excludedGainCents ?? 0)
      : 0;
  const coordinatedSection121ExclusionCents = Math.min(realizedGainCents, maxSection121Cents);
  const gainAfterSection121Cents = Math.max(0, sumSafeCents([realizedGainCents, -coordinatedSection121ExclusionCents]));
  const amountRequiredToReinvestCents = Math.max(0, sumSafeCents([amountRealizedCents, -coordinatedSection121ExclusionCents]));

  const shortfallCents = Math.max(0, sumSafeCents([amountRequiredToReinvestCents, -replacementPropertyCostCents]));
  const recognizedGainCents = input.electDeferral
    ? replacementPropertyCostCents === 0
      ? 0
      : Math.min(gainAfterSection121Cents, shortfallCents)
    : gainAfterSection121Cents;
  const deferredGainCents = Math.max(0, sumSafeCents([gainAfterSection121Cents, -recognizedGainCents]));
  const replacementPropertyBasisCents =
    replacementPropertyCostCents > 0 ? Math.max(0, sumSafeCents([replacementPropertyCostCents, -deferredGainCents])) : 0;

  const recognizedShortTermGainCents = input.term === "short" ? recognizedGainCents : 0;
  const recognizedLongTermGainCents = input.term === "long" ? recognizedGainCents : 0;

  if (deferredGainCents > 0) {
    warnings.push({
      code: "IRC_1033_REPLACEMENT_DEADLINE",
      message: `Deferred involuntary conversion gain of ${formatUsd(deferredGainCents)} under IRC section 1033 requires acquiring qualified replacement property by December 31, ${replacementDeadlineYear} (${replacementPeriodYears}-year replacement period).`,
    });
  }

  return {
    result: {
      propertyType: input.propertyType,
      isFederallyDeclaredDisaster: input.isFederallyDeclaredDisaster,
      conversionYear,
      replacementPeriodYears,
      replacementDeadlineYear,
      grossProceedsCents,
      excludedUnscheduledContentsCents,
      conversionExpensesCents,
      amountRealizedCents,
      adjustedBasisCents,
      realizedGainCents,
      coordinatedSection121ExclusionCents,
      gainAfterSection121Cents,
      amountRequiredToReinvestCents,
      replacementPropertyCostCents,
      electDeferral: input.electDeferral,
      recognizedGainCents,
      recognizedShortTermGainCents,
      recognizedLongTermGainCents,
      deferredGainCents,
      replacementPropertyBasisCents,
    },
    warnings,
  };
}

export function form4684GainOffsetsFor(conversion: InvoluntaryConversionResult | undefined, term: "short" | "long"): Form4684GainOffsets {
  const gainCents = conversion ? Math.max(0, sumSafeCents([conversion.grossProceedsCents, -conversion.adjustedBasisCents])) : 0;
  const personal = conversion?.propertyType === "principal_residence" || conversion?.propertyType === "other_personal";
  const business = conversion?.propertyType === "business_or_investment";
  return {
    sectionACents: personal ? gainCents : 0,
    sectionBShortTermCents: business && term === "short" ? gainCents : 0,
    sectionBLongTermCents: business && term === "long" ? gainCents : 0,
  };
}
