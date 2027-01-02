import type { TaxCalculationResult } from "../../tax/results.js";
import type { FormFieldValues } from "../field-format.js";
import { computeQuarterlyEstimatedTax, type QuarterlyEstimatedTaxOptions } from "./f1040es-calc.js";
import type { PaymentVoucherFiler } from "./f1040v-fields.js";
import { supportingFieldWriter } from "./supporting-kit.js";

export {
  computeQuarterlyEstimatedTax,
  FORM_1040ES_MINIMUM_TOTAL_CENTS,
  type QuarterlyEstimatedTax,
  type QuarterlyEstimatedTaxOptions,
  splitQuarterlyCents,
} from "./f1040es-calc.js";

const p14 = (n: number) => `topmostSubform[0].Page14[0].f14_${n}[0]`;
const p15 = (n: number) => `topmostSubform[0].Page15[0].f15_${n}[0]`;

function voucherFields(
  amount: string,
  first: string,
  last: string,
  ssn: string,
  spouseFirst: string,
  spouseLast: string,
  spouseSsn: string,
  address: string,
  city: string,
  state: string,
  zipCode: string,
) {
  return {
    amount,
    firstName: first,
    lastName: last,
    ssn,
    spouseFirstName: spouseFirst,
    spouseLastName: spouseLast,
    spouseSsn,
    address,
    city,
    state,
    zipCode,
  } as const;
}

export const FORM_1040ES_VOUCHER_FIELDS = [
  voucherFields(p15(29), p15(30), p15(31), p15(32), p15(33), p15(34), p15(35), p15(36), p15(37), p15(38), p15(39)),
  voucherFields(p15(15), p15(16), p15(17), p15(18), p15(19), p15(20), p15(21), p15(22), p15(23), p15(24), p15(25)),
  voucherFields(p15(1), p15(2), p15(3), p15(4), p15(5), p15(6), p15(7), p15(8), p15(9), p15(10), p15(11)),
  voucherFields(p14(1), p14(2), p14(3), p14(4), p14(5), p14(6), p14(7), p14(8), p14(9), p14(10), p14(11)),
] as const;

export function mapForm1040ESFields(
  result: TaxCalculationResult,
  filer?: PaymentVoucherFiler,
  options: QuarterlyEstimatedTaxOptions = {},
): FormFieldValues | null {
  const estimate = computeQuarterlyEstimatedTax(result, options);
  if (!estimate.thresholdMet) return null;
  const out = supportingFieldWriter(result.federal.roundingMode);
  const isJoint = result.filingStatus === "mfj";
  const first = filer ? [filer.firstName?.trim(), filer.middleInitial?.trim()].filter(Boolean).join(" ") : "";
  const spouseFirst = isJoint && filer ? [filer.spouseFirstName?.trim(), filer.spouseMiddleInitial?.trim()].filter(Boolean).join(" ") : "";
  const streetAddress = filer ? [filer.address?.trim(), filer.apartment?.trim()].filter(Boolean).join(" ") : "";
  for (let i = 0; i < 4; i++) {
    const fields = FORM_1040ES_VOUCHER_FIELDS[i];
    const amountCents = estimate.quarterlyAmountsCents[i];
    if (!fields || amountCents === undefined) continue;
    out.amount(fields.amount, amountCents);
    if (!filer) continue;
    if (first) out.note(fields.firstName, first);
    if (filer.lastName?.trim()) out.note(fields.lastName, filer.lastName.trim());
    if (filer.ssn?.trim()) out.note(fields.ssn, filer.ssn.trim());
    if (isJoint && spouseFirst) out.note(fields.spouseFirstName, spouseFirst);
    if (isJoint && filer.spouseLastName?.trim()) out.note(fields.spouseLastName, filer.spouseLastName.trim());
    if (isJoint && filer.spouseSsn?.trim()) out.note(fields.spouseSsn, filer.spouseSsn.trim());
    if (streetAddress) out.note(fields.address, streetAddress);
    if (filer.city?.trim()) out.note(fields.city, filer.city.trim());
    if (filer.state?.trim()) out.note(fields.state, filer.state.trim());
    if (filer.zipCode?.trim()) out.note(fields.zipCode, filer.zipCode.trim());
  }
  return out.done();
}
