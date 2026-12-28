import { roundToWholeDollarsCents, sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { AmendmentReport } from "../../tax/index.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { type StateAmendmentFieldInput, wholeDollarDigits } from "../states/state-field-map-kit.js";
import { MA_FORM1_FIELDS, mapMaForm1Fields, mapVa760Fields } from "../states/state-field-maps.js";
import { parseWholeDollarsCents } from "./state-amendment-verify.js";

export const MA_FORM1_AMENDED_FIELDS = {
  amendedCheckbox: "Amended return",
  federalAmendmentCheckbox: "federal amendment",
  priorOverpayment: "line 36. Amended Return Only. Overpayment from original return. Not less than 0. See instructions",
  priorPaid: "line 42. Amended Return Only. Payments made with original return. Not less than 0. See instructions",
} as const;

export const VA_760_AMENDED_FIELDS = { amendedCheckbox: "Amended Return", reasonCode: "Reason Code" } as const;

const VA_AMENDED_REASON_FEDERAL = "03";
const VA_AMENDED_REASON_VIRGINIA = "04";

const wholeCents = roundToWholeDollarsCents;
const w = wholeDollarDigits;

function federalRowsChanged(report: AmendmentReport): boolean {
  return report.rows.some((row) => row.changeCents !== 0);
}

export function mapMaForm1AmendedFields(
  input: TaxReturnInputDraft,
  afterState: StateReturnResult,
  after: TaxCalculationResult,
  amendment: StateAmendmentFieldInput,
  report: AmendmentReport,
): FormFieldValues {
  const F = MA_FORM1_FIELDS;
  const A = MA_FORM1_AMENDED_FIELDS;
  const base = mapMaForm1Fields(input, afterState, after);
  const line32 = parseWholeDollarsCents(base.text[F.taxAfterCredits]);
  const line36 = wholeCents(Math.max(0, amendment.priorOverpaymentCents));
  const line42 = wholeCents(Math.max(0, amendment.priorPaidCents));
  const line37 = sumSafeCents([line32, line36]);
  const line51 = sumSafeCents([
    parseWholeDollarsCents(base.text[F.withholding]),
    parseWholeDollarsCents(base.text[F.estimatedPayments]),
    line42,
    parseWholeDollarsCents(base.text[F.totalRefundableCredits]),
  ]);
  const overpayment = Math.max(0, sumSafeCents([line51, -line37]));
  const taxDue = Math.max(0, sumSafeCents([line37, -line51]));
  return {
    ...base,
    text: {
      ...base.text,
      [A.priorOverpayment]: w(line36),
      [F.totalTaxLine37]: w(line37),
      [A.priorPaid]: w(line42),
      [F.totalPayments]: w(line51),
      [F.overpayment]: w(overpayment),
      [F.refund]: w(overpayment),
      [F.taxDue]: w(taxDue),
    },
    checkboxes: { ...base.checkboxes, [A.amendedCheckbox]: true, [A.federalAmendmentCheckbox]: federalRowsChanged(report) },
  };
}

export function mapVa760AmendedFields(
  input: TaxReturnInputDraft,
  afterState: StateReturnResult,
  after: TaxCalculationResult,
  report: AmendmentReport,
): FormFieldValues {
  const A = VA_760_AMENDED_FIELDS;
  const base = mapVa760Fields(input, afterState, after);
  const reasonCode = federalRowsChanged(report) ? VA_AMENDED_REASON_FEDERAL : VA_AMENDED_REASON_VIRGINIA;
  return {
    ...base,
    text: { ...base.text, [A.reasonCode]: reasonCode },
    checkboxes: { ...base.checkboxes, [A.amendedCheckbox]: true },
    warnings: [
      ...base.warnings,
      "VA_760_AMENDED_SETTLEMENT_WORKSHEET: Virginia amended Form 760 reports corrected figures as if it were the original return; use the attached amendment worksheet (Worksheet for Amended Returns) for the refund or additional tax due after prior payments and refunds.",
    ],
  };
}
