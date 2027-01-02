import { computeSafeHarbor, type SafeHarborSummary } from "../../parsers/carryforward.js";
import { mulRateHalfUp, roundToWholeDollarsCents, sumSafeCents } from "../../tax/core/money.js";
import type { FilingStatus } from "../../tax/core/schemas.js";
import { individualBreakAmounts } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";

export const FORM_1040ES_MINIMUM_TOTAL_CENTS = 100_000;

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
  const totalEstimatedTaxCents = wholeDollar ? roundToWholeDollarsCents(rawTotalEstimatedTaxCents) : rawTotalEstimatedTaxCents;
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
