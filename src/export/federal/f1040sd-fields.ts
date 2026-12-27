import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { scheduleDRateGainReviewNeeded } from "../../tax/index.js";
import { type FormFieldValues, formatAdjustment, formatIrsDollarString } from "../field-format.js";
import { parseExportInput } from "../parse-export-input.js";
import { printedScheduleD, type ScheduleDPrintLine } from "./capital-form-amounts.js";
import { form4952Triggered } from "./f4952-fields.js";

export const SCHEDULE_D_FIELDS = {
  line1bProceeds: "topmostSubform[0].Page1[0].Table_PartI[0].Row1b[0].f1_7[0]",
  line1bBasis: "topmostSubform[0].Page1[0].Table_PartI[0].Row1b[0].f1_8[0]",
  line1bAdjustments: "topmostSubform[0].Page1[0].Table_PartI[0].Row1b[0].f1_9[0]",
  line1bGainLoss: "topmostSubform[0].Page1[0].Table_PartI[0].Row1b[0].f1_10[0]",
  line2Proceeds: "topmostSubform[0].Page1[0].Table_PartI[0].Row2[0].f1_11[0]",
  line2Basis: "topmostSubform[0].Page1[0].Table_PartI[0].Row2[0].f1_12[0]",
  line2Adjustments: "topmostSubform[0].Page1[0].Table_PartI[0].Row2[0].f1_13[0]",
  line2GainLoss: "topmostSubform[0].Page1[0].Table_PartI[0].Row2[0].f1_14[0]",
  line3Proceeds: "topmostSubform[0].Page1[0].Table_PartI[0].Row3[0].f1_15[0]",
  line3Basis: "topmostSubform[0].Page1[0].Table_PartI[0].Row3[0].f1_16[0]",
  line3Adjustments: "topmostSubform[0].Page1[0].Table_PartI[0].Row3[0].f1_17[0]",
  line3GainLoss: "topmostSubform[0].Page1[0].Table_PartI[0].Row3[0].f1_18[0]",
  line4Form6252And8824ShortTerm: "topmostSubform[0].Page1[0].f1_19[0]",
  line5K1ShortTerm: "topmostSubform[0].Page1[0].f1_20[0]",
  line6ShortTermCarryover: "topmostSubform[0].Page1[0].f1_21[0]",
  line7NetShortTerm: "topmostSubform[0].Page1[0].f1_22[0]",
  line8bProceeds: "topmostSubform[0].Page1[0].Table_PartII[0].Row8b[0].f1_27[0]",
  line8bBasis: "topmostSubform[0].Page1[0].Table_PartII[0].Row8b[0].f1_28[0]",
  line8bAdjustments: "topmostSubform[0].Page1[0].Table_PartII[0].Row8b[0].f1_29[0]",
  line8bGainLoss: "topmostSubform[0].Page1[0].Table_PartII[0].Row8b[0].f1_30[0]",
  line9Proceeds: "topmostSubform[0].Page1[0].Table_PartII[0].Row9[0].f1_31[0]",
  line9Basis: "topmostSubform[0].Page1[0].Table_PartII[0].Row9[0].f1_32[0]",
  line9Adjustments: "topmostSubform[0].Page1[0].Table_PartII[0].Row9[0].f1_33[0]",
  line9GainLoss: "topmostSubform[0].Page1[0].Table_PartII[0].Row9[0].f1_34[0]",
  line10Proceeds: "topmostSubform[0].Page1[0].Table_PartII[0].Row10[0].f1_35[0]",
  line10Basis: "topmostSubform[0].Page1[0].Table_PartII[0].Row10[0].f1_36[0]",
  line10Adjustments: "topmostSubform[0].Page1[0].Table_PartII[0].Row10[0].f1_37[0]",
  line10GainLoss: "topmostSubform[0].Page1[0].Table_PartII[0].Row10[0].f1_38[0]",
  line11Form4797: "topmostSubform[0].Page1[0].f1_39[0]",
  line12K1LongTerm: "topmostSubform[0].Page1[0].f1_40[0]",
  line13CapGainDistributions: "topmostSubform[0].Page1[0].f1_41[0]",
  line14LongTermCarryover: "topmostSubform[0].Page1[0].f1_42[0]",
  line15NetLongTerm: "topmostSubform[0].Page1[0].f1_43[0]",
  line16CombinedGainLoss: "topmostSubform[0].Page2[0].f2_1[0]",
  line17BothGainsYes: "topmostSubform[0].Page2[0].c2_1[0]",
  line17BothGainsNo: "topmostSubform[0].Page2[0].c2_1[1]",
  line18Rate28Gain: "topmostSubform[0].Page2[0].f2_2[0]",
  line19Unrecaptured1250Gain: "topmostSubform[0].Page2[0].f2_3[0]",
  line20ZeroCollectiblesYes: "topmostSubform[0].Page2[0].c2_2[0]",
  line20ZeroCollectiblesNo: "topmostSubform[0].Page2[0].c2_2[1]",
  line21AllowableLoss: "topmostSubform[0].Page2[0].f2_4[0]",
  line22QualDivYes: "topmostSubform[0].Page2[0].c2_3[0]",
  line22QualDivNo: "topmostSubform[0].Page2[0].c2_3[1]",
} as const;

export function mapScheduleDFields(rawInput: TaxReturnInputDraft, result: TaxCalculationResult): FormFieldValues {
  const input = parseExportInput(rawInput);
  const { federal } = result;
  const mode = federal.roundingMode;
  const statement = printedScheduleD(input, federal);
  const fmt = (cents: number) => formatIrsDollarString(cents, mode);
  const fmtMag = (cents: number) => formatIrsDollarString(cents, mode, { unsignedMagnitude: true });

  const text: Record<string, string> = {};
  const checkboxes: Record<string, boolean> = {};

  const writeGroupRow = (line: ScheduleDPrintLine, fields: { proceeds: string; basis: string; adjustments: string; gainLoss: string }) => {
    if (line.count === 0) return;
    text[fields.proceeds] = fmt(line.totals.proceedsCents);
    text[fields.basis] = fmt(line.totals.basisCents);
    text[fields.adjustments] = formatAdjustment(line.totals.adjustmentCents, mode);
    text[fields.gainLoss] = fmt(line.totals.gainLossCents);
  };

  writeGroupRow(statement.line1b, {
    proceeds: SCHEDULE_D_FIELDS.line1bProceeds,
    basis: SCHEDULE_D_FIELDS.line1bBasis,
    adjustments: SCHEDULE_D_FIELDS.line1bAdjustments,
    gainLoss: SCHEDULE_D_FIELDS.line1bGainLoss,
  });
  writeGroupRow(statement.line2, {
    proceeds: SCHEDULE_D_FIELDS.line2Proceeds,
    basis: SCHEDULE_D_FIELDS.line2Basis,
    adjustments: SCHEDULE_D_FIELDS.line2Adjustments,
    gainLoss: SCHEDULE_D_FIELDS.line2GainLoss,
  });
  writeGroupRow(statement.line3, {
    proceeds: SCHEDULE_D_FIELDS.line3Proceeds,
    basis: SCHEDULE_D_FIELDS.line3Basis,
    adjustments: SCHEDULE_D_FIELDS.line3Adjustments,
    gainLoss: SCHEDULE_D_FIELDS.line3GainLoss,
  });
  writeGroupRow(statement.line8b, {
    proceeds: SCHEDULE_D_FIELDS.line8bProceeds,
    basis: SCHEDULE_D_FIELDS.line8bBasis,
    adjustments: SCHEDULE_D_FIELDS.line8bAdjustments,
    gainLoss: SCHEDULE_D_FIELDS.line8bGainLoss,
  });
  writeGroupRow(statement.line9, {
    proceeds: SCHEDULE_D_FIELDS.line9Proceeds,
    basis: SCHEDULE_D_FIELDS.line9Basis,
    adjustments: SCHEDULE_D_FIELDS.line9Adjustments,
    gainLoss: SCHEDULE_D_FIELDS.line9GainLoss,
  });
  writeGroupRow(statement.line10, {
    proceeds: SCHEDULE_D_FIELDS.line10Proceeds,
    basis: SCHEDULE_D_FIELDS.line10Basis,
    adjustments: SCHEDULE_D_FIELDS.line10Adjustments,
    gainLoss: SCHEDULE_D_FIELDS.line10GainLoss,
  });

  if (statement.line4Cents !== 0) {
    text[SCHEDULE_D_FIELDS.line4Form6252And8824ShortTerm] = fmt(statement.line4Cents);
  }
  if (statement.line5Cents !== 0) {
    text[SCHEDULE_D_FIELDS.line5K1ShortTerm] = fmt(statement.line5Cents);
  }
  if (statement.line6Cents > 0) {
    text[SCHEDULE_D_FIELDS.line6ShortTermCarryover] = fmtMag(statement.line6Cents);
  }
  text[SCHEDULE_D_FIELDS.line7NetShortTerm] = fmt(statement.line7Cents);

  if (statement.line11Cents !== 0) {
    text[SCHEDULE_D_FIELDS.line11Form4797] = fmt(statement.line11Cents);
  }
  if (statement.line12Cents !== 0) {
    text[SCHEDULE_D_FIELDS.line12K1LongTerm] = fmt(statement.line12Cents);
  }
  if (statement.line13Cents > 0) {
    text[SCHEDULE_D_FIELDS.line13CapGainDistributions] = fmt(statement.line13Cents);
  }
  if (statement.line14Cents > 0) {
    text[SCHEDULE_D_FIELDS.line14LongTermCarryover] = fmtMag(statement.line14Cents);
  }
  text[SCHEDULE_D_FIELDS.line15NetLongTerm] = fmt(statement.line15Cents);
  text[SCHEDULE_D_FIELDS.line16CombinedGainLoss] = fmt(statement.line16Cents);

  const bothGains = statement.line15Cents > 0 && statement.line16Cents > 0;
  checkboxes[SCHEDULE_D_FIELDS.line17BothGainsYes] = bothGains;
  checkboxes[SCHEDULE_D_FIELDS.line17BothGainsNo] = !bothGains;

  const warnings: string[] = [];
  if (bothGains) {
    const rate28 = federal.scheduleD.rate28GainCents ?? 0;
    const gain1250 = federal.scheduleD.unrecapturedSection1250GainCents ?? 0;
    if (rate28 > 0) text[SCHEDULE_D_FIELDS.line18Rate28Gain] = fmt(rate28);
    if (gain1250 > 0) text[SCHEDULE_D_FIELDS.line19Unrecaptured1250Gain] = fmt(gain1250);
    const rateGainReview = scheduleDRateGainReviewNeeded(federal, input);
    const hasForm4952 = form4952Triggered(input, result);
    const homeSale = federal.individualBreaks?.homeSale;
    const hasActualRateGain =
      rate28 > 0 ||
      gain1250 > 0 ||
      Boolean(homeSale && !homeSale.isShortTerm && homeSale.taxableSection1250GainCents > 0) ||
      (federal.form6252?.recognizedUnrecaptured1250GainCents ?? 0) > 0 ||
      (federal.form8824?.recognizedUnrecaptured1250GainCents ?? 0) > 0;
    checkboxes[SCHEDULE_D_FIELDS.line20ZeroCollectiblesYes] = !rateGainReview && !hasForm4952;
    if (hasForm4952 || hasActualRateGain) {
      checkboxes[SCHEDULE_D_FIELDS.line20ZeroCollectiblesNo] = true;
    }
    if (rateGainReview) {
      warnings.push(
        "Schedule D line 20 was left blank: confirm 28% rate gain (line 18) and unrecaptured section 1250 gain (line 19) against all source forms, including Form 1099-DIV.",
      );
    }
  } else {
    if (statement.line16Cents < 0) {
      text[SCHEDULE_D_FIELDS.line21AllowableLoss] = fmtMag(statement.allowableCents);
    }
    const hasQualDiv = federal.qualifiedDividendsCents > 0;
    checkboxes[SCHEDULE_D_FIELDS.line22QualDivYes] = hasQualDiv;
    checkboxes[SCHEDULE_D_FIELDS.line22QualDivNo] = !hasQualDiv;
  }

  return { text, checkboxes, warnings };
}
