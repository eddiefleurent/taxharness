import { computeSafeHarbor, type SafeHarborSummary } from "../../parsers/carryforward.js";
import { mulRateHalfUp, sumSafeCents } from "../../tax/core/money.js";
import type { FilingStatus } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { individualBreakAmounts } from "../../tax/index.js";
import { type FormFieldValues, lineRound } from "../field-format.js";
import type { PaymentVoucherFiler } from "./f1040v-fields.js";
import { supportingFieldWriter } from "./supporting-kit.js";

export const FORM_1040ES_MINIMUM_TOTAL_CENTS = 100_000;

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

export interface QuarterlyEstimatedTaxOptions {
  projectedTaxCents?: number;
  priorYearFederalTaxCents?: number;
  priorYearAgiCents?: number;
  filingStatus?: FilingStatus;
  expectedWithholdingCents?: number;
  taxYear?: number;
}

export interface QuarterlyEstimatedTax {
  taxYear: number;
  estimatedTaxYear: number;
  currentYearTaxCents: number;
  ninetyPercentCents: number;
  priorYearRequiredAnnualPaymentCents: number;
  requiredAnnualPaymentCents: number;
  expectedWithholdingCents: number;
  totalEstimatedTaxCents: number;
  quarterlyAmountsCents: readonly [number, number, number, number];
  dueDates: readonly [string, string, string, string];
  thresholdMet: boolean;
  safeHarbor: SafeHarborSummary;
}

export function splitQuarterlyCents(totalEstimatedTaxCents: number): readonly [number, number, number, number] {
  const total = Math.max(0, totalEstimatedTaxCents);
  const base = Number(BigInt(total) / 4n);
  const remainder = sumSafeCents([total, -4 * base]);
  const quarters: readonly [number, number, number, number] = [sumSafeCents([base, remainder]), base, base, base];
  if (sumSafeCents([...quarters]) !== total) throw new RangeError("Quarterly estimated tax split does not sum to total");
  return quarters;
}

function splitQuarterlyWholeDollarsCents(totalEstimatedTaxCents: number): readonly [number, number, number, number] {
  const total = Math.max(0, totalEstimatedTaxCents);
  if (total % 100 !== 0) throw new RangeError("Whole-dollar quarterly estimated tax total must be a multiple of 100 cents");
  const baseDollars = Math.floor(total / 400);
  const remainderDollars = total / 100 - 4 * baseDollars;
  const baseCents = baseDollars * 100;
  const quarters: readonly [number, number, number, number] = [
    sumSafeCents([baseCents, remainderDollars * 100]),
    baseCents,
    baseCents,
    baseCents,
  ];
  if (sumSafeCents([...quarters]) !== total) throw new RangeError("Quarterly estimated tax split does not sum to total");
  return quarters;
}

export function computeQuarterlyEstimatedTax(
  result: TaxCalculationResult,
  options: QuarterlyEstimatedTaxOptions = {},
): QuarterlyEstimatedTax {
  const federal = result.federal;
  const taxYear = options.taxYear ?? federal.taxYear;
  const filingStatus = options.filingStatus ?? result.filingStatus;
  const refundableCreditsCents = sumSafeCents([
    federal.additionalChildTaxCreditCents,
    federal.earnedIncomeCreditCents,
    federal.educationRefundableCreditCents,
    federal.netPremiumTaxCreditCents,
    individualBreakAmounts(federal.individualBreaks).adoptionRefundableCreditCents,
  ]);
  const netReturnTaxCents = Math.max(0, sumSafeCents([federal.totalTaxCents, -refundableCreditsCents]));
  const currentYearTaxCents = Math.max(0, options.projectedTaxCents ?? netReturnTaxCents);
  const ninetyPercentCents = mulRateHalfUp(currentYearTaxCents, 90, 100);
  const hasPriorTax = options.priorYearFederalTaxCents !== undefined;
  const hasPriorAgi = options.priorYearAgiCents !== undefined;
  if (hasPriorTax !== hasPriorAgi) {
    throw new RangeError("Provide both priorYearFederalTaxCents and priorYearAgiCents, or omit both.");
  }
  const priorYearFederalTaxCents = options.priorYearFederalTaxCents ?? netReturnTaxCents;
  const priorYearAgiCents = options.priorYearAgiCents ?? federal.agiCents;
  const safeHarbor = computeSafeHarbor(Math.max(0, priorYearFederalTaxCents), priorYearAgiCents, filingStatus);
  const priorYearRequiredAnnualPaymentCents = safeHarbor.requiredAnnualPaymentCents;
  const requiredAnnualPaymentCents = Math.min(ninetyPercentCents, priorYearRequiredAnnualPaymentCents);
  const expectedWithholdingCents = Math.max(0, options.expectedWithholdingCents ?? federal.totalWithheldCents);
  const rawTotalEstimatedTaxCents = Math.max(0, sumSafeCents([requiredAnnualPaymentCents, -expectedWithholdingCents]));
  const wholeDollar = result.federal.roundingMode === "wholeDollar";
  const totalEstimatedTaxCents = wholeDollar
    ? lineRound(rawTotalEstimatedTaxCents, result.federal.roundingMode)
    : rawTotalEstimatedTaxCents;
  const line14bCents = Math.max(0, sumSafeCents([currentYearTaxCents, -expectedWithholdingCents]));
  const thresholdMet = totalEstimatedTaxCents > 0 && line14bCents >= FORM_1040ES_MINIMUM_TOTAL_CENTS;
  const quarterlyAmountsCents = thresholdMet
    ? wholeDollar
      ? splitQuarterlyWholeDollarsCents(totalEstimatedTaxCents)
      : splitQuarterlyCents(totalEstimatedTaxCents)
    : ([0, 0, 0, 0] as const);
  const estimatedTaxYear = taxYear + 1;
  const dueDates: readonly [string, string, string, string] = [
    `${estimatedTaxYear}-04-15`,
    `${estimatedTaxYear}-06-15`,
    `${estimatedTaxYear}-09-15`,
    `${estimatedTaxYear + 1}-01-15`,
  ];
  return {
    taxYear,
    estimatedTaxYear,
    currentYearTaxCents,
    ninetyPercentCents,
    priorYearRequiredAnnualPaymentCents,
    requiredAnnualPaymentCents,
    expectedWithholdingCents,
    totalEstimatedTaxCents,
    quarterlyAmountsCents,
    dueDates,
    thresholdMet,
    safeHarbor,
  };
}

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
