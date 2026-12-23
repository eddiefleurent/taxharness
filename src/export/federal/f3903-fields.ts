import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;

export const FORM_3903_FIELDS = {
  militaryCertification: p1("c1_1[0]"),
  line1TransportStorage: p1("f1_3[0]"),
  line2TravelLodging: p1("f1_4[0]"),
  line3TotalExpenses: p1("f1_5[0]"),
  line4Reimbursements: p1("f1_6[0]"),
  line5NoCheckbox: p1("c1_2[0]"),
  line5YesCheckbox: p1("c1_2[1]"),
  line5Deduction: p1("f1_7[0]"),
} as const;

export function form3903Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const f = result.federal.form3903;
  return f?.eligible === true && f.line5DeductionCents > 0;
}

export function mapForm3903Fields(_input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const f = federal.form3903;
  if (!f?.eligible || f.line5DeductionCents <= 0) return out.done();

  const F = FORM_3903_FIELDS;
  out.check(F.militaryCertification, true);
  out.nonZero(F.line1TransportStorage, f.line1HouseholdGoodsCents);
  out.nonZero(F.line2TravelLodging, f.line2TravelLodgingCents);
  out.amount(F.line3TotalExpenses, f.line3TotalExpensesCents);
  out.nonZero(F.line4Reimbursements, f.line4ReimbursementsCents);
  out.check(F.line5YesCheckbox, true);
  out.amount(F.line5Deduction, f.line5DeductionCents);
  return out.done();
}
