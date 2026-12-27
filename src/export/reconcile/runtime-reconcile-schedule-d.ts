import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { scheduleDRateGainReviewNeeded } from "../../tax/index.js";
import { printedScheduleD } from "../federal/capital-form-amounts.js";
import { SCHEDULE_D_FIELDS } from "../federal/f1040sd-fields.js";
import { form4952Triggered } from "../federal/f4952-fields.js";
import type { FormFieldValues } from "../field-format.js";
import { checkEqual, type ExportReconciliationIssue, readFieldCents, roundCents } from "./runtime-reconcile-shared.js";

export function reconcileScheduleDFields(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  scheduleD: FormFieldValues,
  issues: ExportReconciliationIssue[],
): void {
  const federal = result.federal;
  const wholeDollar = federal.roundingMode === "wholeDollar";
  const exact = (cents: number) => roundCents(BigInt(cents), wholeDollar);
  const F = SCHEDULE_D_FIELDS;
  const statement = printedScheduleD(input, federal);
  const checkAmount = (field: string, cents: number): void => {
    checkEqual(issues, "f1040sd", "line_mismatch", readFieldCents(issues, "f1040sd", scheduleD.text, field), exact(cents), field);
  };
  const rowChecks: Array<
    [
      { totals: { proceedsCents: number; basisCents: number; adjustmentCents: number; gainLossCents: number } },
      { proceeds: string; basis: string; adjustments: string; gainLoss: string },
    ]
  > = [
    [statement.line1b, { proceeds: F.line1bProceeds, basis: F.line1bBasis, adjustments: F.line1bAdjustments, gainLoss: F.line1bGainLoss }],
    [statement.line2, { proceeds: F.line2Proceeds, basis: F.line2Basis, adjustments: F.line2Adjustments, gainLoss: F.line2GainLoss }],
    [statement.line3, { proceeds: F.line3Proceeds, basis: F.line3Basis, adjustments: F.line3Adjustments, gainLoss: F.line3GainLoss }],
    [statement.line8b, { proceeds: F.line8bProceeds, basis: F.line8bBasis, adjustments: F.line8bAdjustments, gainLoss: F.line8bGainLoss }],
    [statement.line9, { proceeds: F.line9Proceeds, basis: F.line9Basis, adjustments: F.line9Adjustments, gainLoss: F.line9GainLoss }],
    [statement.line10, { proceeds: F.line10Proceeds, basis: F.line10Basis, adjustments: F.line10Adjustments, gainLoss: F.line10GainLoss }],
  ];
  for (const [line, fields] of rowChecks) {
    checkAmount(fields.proceeds, line.totals.proceedsCents);
    checkAmount(fields.basis, line.totals.basisCents);
    checkAmount(fields.adjustments, line.totals.adjustmentCents);
    checkAmount(fields.gainLoss, line.totals.gainLossCents);
  }
  checkAmount(F.line4Form6252And8824ShortTerm, statement.line4Cents);
  checkAmount(F.line5K1ShortTerm, statement.line5Cents);
  checkAmount(F.line6ShortTermCarryover, Math.max(statement.line6Cents, 0));
  checkAmount(F.line7NetShortTerm, federal.scheduleD.netShortTermGainLossCents);
  checkAmount(F.line11Form4797, statement.line11Cents);
  checkAmount(F.line12K1LongTerm, statement.line12Cents);
  checkAmount(F.line13CapGainDistributions, Math.max(statement.line13Cents, 0));
  checkAmount(F.line14LongTermCarryover, Math.max(statement.line14Cents, 0));
  checkAmount(F.line15NetLongTerm, federal.scheduleD.netLongTermGainLossCents);
  checkAmount(F.line16CombinedGainLoss, federal.scheduleD.combinedCapitalGainLossCents);
  checkAmount(
    F.line21AllowableLoss,
    federal.scheduleD.combinedCapitalGainLossCents < 0 ? -federal.scheduleD.allowableCapitalGainLossCents : 0,
  );
  const bothGains = statement.line15Cents > 0 && statement.line16Cents > 0;
  const rate28 = federal.scheduleD.rate28GainCents ?? 0;
  const gain1250 = federal.scheduleD.unrecapturedSection1250GainCents ?? 0;
  checkAmount(F.line18Rate28Gain, bothGains && rate28 > 0 ? rate28 : 0);
  checkAmount(F.line19Unrecaptured1250Gain, bothGains && gain1250 > 0 ? gain1250 : 0);
  const rateGainReview = scheduleDRateGainReviewNeeded(federal, input);
  const hasForm4952 = form4952Triggered(input, result);
  const homeSale = federal.individualBreaks?.homeSale;
  const hasActualRateGain =
    rate28 > 0 ||
    gain1250 > 0 ||
    Boolean(homeSale && !homeSale.isShortTerm && homeSale.taxableSection1250GainCents > 0) ||
    (federal.form6252?.recognizedUnrecaptured1250GainCents ?? 0) > 0 ||
    (federal.form8824?.recognizedUnrecaptured1250GainCents ?? 0) > 0;
  const hasQualDiv = federal.qualifiedDividendsCents > 0;
  const checkboxExpectations: Array<[string, boolean]> = [
    [F.line17BothGainsYes, bothGains],
    [F.line17BothGainsNo, !bothGains],
    [F.line20ZeroCollectiblesYes, bothGains && !rateGainReview && !hasForm4952],
    [F.line20ZeroCollectiblesNo, bothGains && (hasForm4952 || hasActualRateGain)],
    [F.line22QualDivYes, !bothGains && hasQualDiv],
    [F.line22QualDivNo, !bothGains && !hasQualDiv],
  ];
  for (const [field, expected] of checkboxExpectations) {
    if ((scheduleD.checkboxes[field] === true) !== expected) {
      issues.push({ scope: "f1040sd", code: "checkbox_mismatch", field });
    }
  }
}
