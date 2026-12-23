import type { TaxCalculationResult } from "../../tax/engine.js";
import { computeQuarterlyEstimatedTax, FORM_1040ES_VOUCHER_FIELDS, type QuarterlyEstimatedTaxOptions } from "../federal/f1040es-fields.js";
import { FORM_1040V_FIELDS, form1040VBalanceDueCents } from "../federal/f1040v-fields.js";
import { FORM_4868_FIELDS, type Form4868Options, form4868Amounts } from "../federal/f4868-fields.js";
import type { FormFieldValues } from "../field-format.js";
import {
  checkEqual,
  ExportReconciliationError,
  type ExportReconciliationIssue,
  readFieldCents,
  roundCents,
} from "./runtime-reconcile-shared.js";

export type PaymentVoucherReconcileKey = "f1040v" | "f4868" | "f1040es";

export type PaymentVoucherReconcileOptions = Form4868Options & QuarterlyEstimatedTaxOptions & { letIrsCalculatePenalty?: boolean };

export function reconcilePaymentVoucherFields(
  key: PaymentVoucherReconcileKey,
  result: TaxCalculationResult,
  readback: FormFieldValues,
  options: PaymentVoucherReconcileOptions = {},
): void {
  const issues: ExportReconciliationIssue[] = [];
  const exact = (cents: number) => roundCents(BigInt(cents), result.federal.roundingMode === "wholeDollar");
  const check = (field: string, expectedCents: number) =>
    checkEqual(issues, "voucher", "line_mismatch", readFieldCents(issues, "voucher", readback.text, field), exact(expectedCents), field);

  if (key === "f1040v") {
    check(FORM_1040V_FIELDS.amount, form1040VBalanceDueCents(result, options.letIrsCalculatePenalty));
  } else if (key === "f4868") {
    const amounts = form4868Amounts(result, { amountPayingCents: options.amountPayingCents });
    check(FORM_4868_FIELDS.line4EstimateTotalTax, amounts.line4Cents);
    check(FORM_4868_FIELDS.line5TotalPayments, amounts.line5Cents);
    check(FORM_4868_FIELDS.line6BalanceDue, amounts.line6Cents);
    check(FORM_4868_FIELDS.line7AmountPaying, amounts.line7Cents);
  } else {
    const estimate = computeQuarterlyEstimatedTax(result, options);
    for (let i = 0; i < FORM_1040ES_VOUCHER_FIELDS.length; i++) {
      const fields = FORM_1040ES_VOUCHER_FIELDS[i];
      const expected = estimate.quarterlyAmountsCents[i];
      if (!fields || expected === undefined) continue;
      check(fields.amount, expected);
    }
  }

  if (issues.length > 0) throw new ExportReconciliationError(issues);
}
