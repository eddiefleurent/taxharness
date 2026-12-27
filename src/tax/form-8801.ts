import type { EngineWarning } from "./core/engine-warning.js";
import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { RoundingMode, TaxReturnInput } from "./core/schemas.js";
import { calculateTentativeForm6251, type Form6251Inputs, type Form6251Result } from "./form-6251.js";

export interface Form8801Result {
  priorCreditAvailableCents: number;
  creditLimitCents: number;
  creditAllowedCents: number;
  carryforwardCents: number;
  exclusionTentativeMinimumTaxCents: number;
  netMinimumTaxOnExclusionItemsCents: number;
  creditGeneratedCents: number;
  nextYearCreditAvailableCents: number;
}

export function deferralPreferencesCents(
  input: Pick<TaxReturnInput, "amtPreferences">,
  { line }: Pick<LineMath, "line">,
  oilGasIdcAmtPreferenceCents = 0,
): number {
  const prefs = input.amtPreferences;
  const manual = prefs
    ? sumSafeCents([
        line(prefs.depreciationAdjustmentCents),
        line(prefs.passiveActivitiesAdjustmentCents),
        line(prefs.lossLimitationsAdjustmentCents),
        line(prefs.intangibleDrillingCostsCents),
        line(prefs.otherAdjustmentsCents),
      ])
    : 0;
  return sumSafeCents([manual, line(oilGasIdcAmtPreferenceCents)]);
}

export function exclusionItemInputs(amtInputs: Form6251Inputs, deferralCents: number): Form6251Inputs {
  return {
    ...amtInputs,
    isoBargainElementCents: 0,
    otherAmtPreferencesCents: sumSafeCents([amtInputs.otherAmtPreferencesCents ?? 0, -deferralCents]),
    independentProducerExcessIdcCents: undefined,
    priorYearAmtCreditCents: 0,
  };
}

export function evaluateAmtWithExclusionItems(
  returnFacts: Form6251Inputs,
  input: Pick<TaxReturnInput, "amtPreferences">,
  params: ReturnTaxParams,
  roundingMode: RoundingMode,
  math: LineMath,
  oilGasIdcAmtPreferenceCents = 0,
): { tentativeAmt: Form6251Result | undefined; exclusionTentativeMinimumTaxCents: number } {
  const enteredRefundCents = input.amtPreferences?.taxRefundAdjustmentCents ?? 0;
  const amtInputs = { ...returnFacts, taxRefundCents: Math.max(enteredRefundCents, returnFacts.taxRefundCents ?? 0) };
  const tentativeAmt = calculateTentativeForm6251(amtInputs, params, roundingMode, math);
  const exclusion =
    tentativeAmt &&
    calculateTentativeForm6251(
      exclusionItemInputs(amtInputs, deferralPreferencesCents(input, math, oilGasIdcAmtPreferenceCents)),
      params,
      roundingMode,
      math,
    );
  return { tentativeAmt, exclusionTentativeMinimumTaxCents: exclusion?.tentativeMinimumTaxCents ?? 0 };
}

export function calculateForm8801(
  form: Form6251Result,
  exclusionTentativeMinimumTaxCents: number,
  regularTaxForAmtCents: number,
): Form8801Result {
  const netMinimumTaxOnExclusionItemsCents = Math.max(0, sumSafeCents([exclusionTentativeMinimumTaxCents, -regularTaxForAmtCents]));
  const creditGeneratedCents = Math.max(0, sumSafeCents([form.amtCents, -netMinimumTaxOnExclusionItemsCents]));
  const carryforwardCents = sumSafeCents([form.priorYearAmtCreditAvailableCents, -form.priorYearAmtCreditUsedCents]);
  return {
    priorCreditAvailableCents: form.priorYearAmtCreditAvailableCents,
    creditLimitCents: Math.max(0, sumSafeCents([form.form8801NetRegularTaxCents ?? 0, -form.tentativeMinimumTaxCents])),
    creditAllowedCents: form.priorYearAmtCreditUsedCents,
    carryforwardCents,
    exclusionTentativeMinimumTaxCents,
    netMinimumTaxOnExclusionItemsCents,
    creditGeneratedCents,
    nextYearCreditAvailableCents: sumSafeCents([carryforwardCents, creditGeneratedCents]),
  };
}

export function form8801Fields(
  form: Form6251Result | undefined,
  exclusionTentativeMinimumTaxCents: number,
  regularTaxForAmtCents: number,
): { form8801?: Form8801Result } {
  if (!form) return {};
  const form8801 = calculateForm8801(form, exclusionTentativeMinimumTaxCents, regularTaxForAmtCents);
  return form8801.priorCreditAvailableCents > 0 || form8801.creditGeneratedCents > 0 ? { form8801 } : {};
}

function yearOf(date: string | undefined): number {
  return Number((date ?? "x").slice(0, 4));
}

export function isoDispositionWarnings(input: Pick<TaxReturnInput, "equityCompFacts" | "capitalLots">): EngineWarning[] {
  const laterYear = (input.equityCompFacts ?? []).some((fact) => {
    const lot = input.capitalLots.find((l) => l.id === fact.lotId);
    return fact.plan === "iso" && yearOf(lot?.dateSold) > yearOf(fact.acquiredDate ?? lot?.dateAcquired);
  });
  if (!laterYear) return [];
  return [
    {
      code: "FORM_8801_ISO_DISPOSITION_ADJUSTMENT",
      message:
        "ISO shares exercised in an earlier year were sold. Enter the negative Form 6251 line 2k adjustment (regular basis minus AMT basis) under other AMT adjustments so the minimum tax credit can be used.",
    },
  ];
}
