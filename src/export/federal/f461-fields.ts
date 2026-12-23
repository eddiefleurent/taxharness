import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { divergence, positive, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;

export const FORM_461_FIELDS = {
  name: p1("f1_1[0]"),
  ssn: p1("f1_2[0]"),
  line2ScheduleC: p1("f1_4[0]"),
  line3CapitalGainLoss: p1("f1_5[0]"),
  line4Form4797: p1("f1_6[0]"),
  line5ScheduleE: p1("f1_7[0]"),
  line6ScheduleF: p1("f1_8[0]"),
  line8OtherBusiness: p1("f1_10[0]"),
  line9TotalIncomeLoss: p1("f1_11[0]"),
  line10NonBusinessIncome: p1("f1_12[0]"),
  line11NonBusinessLosses: p1("f1_13[0]"),
  line12NetNonBusiness: p1("f1_14[0]"),
  line13Adjustment: p1("f1_15[0]"),
  line14NetBusinessIncomeLoss: p1("f1_16[0]"),
  line15Threshold: p1("f1_17[0]"),
  line16ExcessBusinessLoss: p1("f1_18[0]"),
} as const;

function resolvedForm461(result: TaxCalculationResult): TaxCalculationResult["federal"]["form461"] {
  return result.federal.form461 ?? result.federal.excessBusinessLoss;
}

export function form461Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return resolvedForm461(result)?.required ?? false;
}

export function mapForm461Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const form = resolvedForm461(result);
  if (!form || !form461Triggered(input, result)) return out.done();

  const F = FORM_461_FIELDS;
  const {
    line2Cents,
    line3Cents,
    line4Cents,
    line5Cents,
    line6Cents,
    line8Cents,
    line9Cents,
    line10Cents,
    line11Cents,
    line12Cents,
    line13Cents,
    line14Cents,
    line15Cents,
    line16Cents,
  } = form.worksheet;
  out.nonZero(F.line2ScheduleC, line2Cents);
  out.nonZero(F.line3CapitalGainLoss, line3Cents);
  out.nonZero(F.line4Form4797, line4Cents);
  out.nonZero(F.line5ScheduleE, line5Cents);
  out.nonZero(F.line6ScheduleF, line6Cents);
  out.nonZero(F.line8OtherBusiness, line8Cents);
  out.amount(F.line9TotalIncomeLoss, line9Cents);
  out.nonZero(F.line10NonBusinessIncome, line10Cents);
  out.nonZero(F.line11NonBusinessLosses, line11Cents);
  out.amount(F.line12NetNonBusiness, line12Cents);
  out.amount(F.line13Adjustment, line13Cents);
  out.amount(F.line14NetBusinessIncomeLoss, line14Cents);
  out.amount(F.line15Threshold, line15Cents);
  out.amount(F.line16ExcessBusinessLoss, line16Cents);

  const mappedExcessBusinessLossCents = positive(-line16Cents);
  if (form.excessBusinessLossCents !== form.schedule1Line8pCents || mappedExcessBusinessLossCents !== form.schedule1Line8pCents) {
    out.diverge(
      divergence("FORM_461_MISMATCH", "Form 461", "line 16 does not match the excess business loss add-back on Schedule 1, line 8p."),
    );
  }
  return out.done();
}
