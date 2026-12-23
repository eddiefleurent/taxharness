import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { FormFieldValues } from "../field-format.js";
import type { PaymentVoucherFiler } from "./f1040v-fields.js";
import { supportingFieldWriter } from "./supporting-kit.js";

export const FORM_4868_FIELDS = {
  name: "topmostSubform[0].Page1[0].PartI_ReadOrder[0].f1_4[0]",
  address: "topmostSubform[0].Page1[0].PartI_ReadOrder[0].f1_5[0]",
  city: "topmostSubform[0].Page1[0].PartI_ReadOrder[0].f1_6[0]",
  state: "topmostSubform[0].Page1[0].PartI_ReadOrder[0].f1_7[0]",
  zipCode: "topmostSubform[0].Page1[0].PartI_ReadOrder[0].f1_8[0]",
  ssn: "topmostSubform[0].Page1[0].PartI_ReadOrder[0].f1_9[0]",
  spouseSsn: "topmostSubform[0].Page1[0].PartI_ReadOrder[0].f1_10[0]",
  line4EstimateTotalTax: "topmostSubform[0].Page1[0].f1_11[0]",
  line5TotalPayments: "topmostSubform[0].Page1[0].f1_12[0]",
  line6BalanceDue: "topmostSubform[0].Page1[0].f1_13[0]",
  line7AmountPaying: "topmostSubform[0].Page1[0].f1_14[0]",
} as const;

export interface Form4868Amounts {
  line4Cents: number;
  line5Cents: number;
  line6Cents: number;
  line7Cents: number;
}

export interface Form4868Options {
  amountPayingCents?: number;
}

export function form4868Amounts(result: TaxCalculationResult, options: Form4868Options = {}): Form4868Amounts {
  const line4Cents = Math.max(0, result.federal.totalTaxCents);
  const line5Cents = Math.max(0, result.federal.totalPaymentsCents);
  const line6Cents = Math.max(0, sumSafeCents([line4Cents, -line5Cents]));
  const override = options.amountPayingCents;
  if (override !== undefined && (!Number.isSafeInteger(override) || override < 0)) {
    throw new RangeError("amountPayingCents must be a non-negative integer.");
  }
  const line7Cents = override === undefined ? line6Cents : override;
  return { line4Cents, line5Cents, line6Cents, line7Cents };
}

function fullName(first: string | undefined, middle: string | undefined, last: string | undefined): string {
  return [first?.trim(), middle?.trim(), last?.trim()].filter(Boolean).join(" ");
}

export function mapForm4868Fields(
  result: TaxCalculationResult,
  filer?: PaymentVoucherFiler,
  options: Form4868Options = {},
): FormFieldValues {
  const out = supportingFieldWriter(result.federal.roundingMode);
  const F = FORM_4868_FIELDS;
  const amounts = form4868Amounts(result, options);
  out.amount(F.line4EstimateTotalTax, amounts.line4Cents);
  out.amount(F.line5TotalPayments, amounts.line5Cents);
  out.amount(F.line6BalanceDue, amounts.line6Cents);
  out.amount(F.line7AmountPaying, amounts.line7Cents);
  if (filer) {
    const isJoint = result.filingStatus === "mfj";
    const name = [
      fullName(filer.firstName, filer.middleInitial, filer.lastName),
      isJoint ? fullName(filer.spouseFirstName, filer.spouseMiddleInitial, filer.spouseLastName) : "",
    ]
      .filter(Boolean)
      .join("  ");
    const streetAddress = [filer.address?.trim(), filer.apartment?.trim()].filter(Boolean).join(" ");
    if (name) out.note(F.name, name);
    if (streetAddress) out.note(F.address, streetAddress);
    if (filer.city?.trim()) out.note(F.city, filer.city.trim());
    if (filer.state?.trim()) out.note(F.state, filer.state.trim());
    if (filer.zipCode?.trim()) out.note(F.zipCode, filer.zipCode.trim());
    if (filer.ssn?.trim()) out.note(F.ssn, filer.ssn.trim());
    if (isJoint && filer.spouseSsn?.trim()) out.note(F.spouseSsn, filer.spouseSsn.trim());
  }
  return out.done();
}
