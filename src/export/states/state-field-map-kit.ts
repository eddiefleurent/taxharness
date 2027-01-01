import { roundToWholeDollarsCents, sumSafeCents } from "../../tax/core/money.js";
import { taxParamsFor } from "../../tax/core/params.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";

export interface StateAmendmentFieldInput {
  isAmended: true;
  priorPaidCents: number;
  priorOverpaymentCents: number;
  explanation?: string;
}

export const wholeDollarDigits = (cents: number): string => String(Math.round(roundToWholeDollarsCents(cents) / 100));
export function wholeDollarPairs(pairs: ReadonlyArray<readonly [string, number]>): Record<string, string> {
  const text: Record<string, string> = {};
  for (const [field, cents] of pairs) text[field] = wholeDollarDigits(cents);
  return text;
}
export const formatRatio4 = (ratio: number, aboveOne = false): string => Math.max(0, aboveOne ? ratio : Math.min(1, ratio)).toFixed(4);
export const productMatchesRatio4 = (baseCents: number, ratioText: string, productCents: number): boolean =>
  Math.abs(baseCents * Number(ratioText) - productCents) <= Math.abs(baseCents) * 0.0001 + 200;
export const splitRatio4 = (ratio: number): [string, string] => {
  const [whole, frac] = formatRatio4(ratio).split(".");
  return [whole ?? "0", frac ?? "0000"];
};
export const isoDateToMmDdYy = (iso?: string): string | undefined => {
  const match = iso ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso) : null;
  if (!match) return undefined;
  const [, year, month, day] = match;
  return year && month && day ? `${month}-${day}-${year.slice(2)}` : undefined;
};
export const isoDateToMmDdYyyy = (iso?: string): string | undefined => {
  const match = iso ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso) : null;
  if (!match) return undefined;
  const [, year, month, day] = match;
  return year && month && day ? `${month}/${day}/${year}` : undefined;
};
export const isoDateToMmDdDigits = (iso?: string): readonly [string, string, string, string] | undefined => {
  const match = iso ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso) : null;
  if (!match) return undefined;
  const [, , month, day] = match;
  if (!month || !day) return undefined;
  const [m0, m1] = month;
  const [d0, d1] = day;
  return m0 && m1 && d0 && d1 ? [m0, m1, d0, d1] : undefined;
};
export const statePaymentsTotal = (s: StateReturnResult): number =>
  sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0, s.estimatedPaymentsCents, s.refundableCreditsCents ?? 0]);
export const stateLineCents = (s: StateReturnResult, line: string): number | undefined =>
  s.lines.find((row) => row.line === line)?.amountCents;
export const apportionmentRatioOf = (s: StateReturnResult, r?: StateResidency): number =>
  ("apportionmentRatio" in s && typeof s.apportionmentRatio === "number" ? s.apportionmentRatio : undefined) ?? r?.apportionmentRatio ?? 1;
export const otherStateCreditCentsOf = (s: StateReturnResult): number =>
  Math.max(
    "otherStateTaxCreditCents" in s && typeof s.otherStateTaxCreditCents === "number" ? s.otherStateTaxCreditCents : 0,
    stateLineCents(s, "Credit") ?? 0,
  );
export const treasuryObligationCentsOf = (input: TaxReturnInputDraft): number => {
  const includesSpouse = taxParamsFor(
    input.taxYear,
    input.filingStatus ?? "mfj",
    input.qualifyingSurvivingSpouse === true,
  ).includesSpouseWages;
  const ints = input.form1099Ints ?? [];
  const divs = input.form1099Divs ?? [];
  const includedInts = includesSpouse ? ints : ints.filter((f) => f.owner !== "spouse");
  const includedDivs = includesSpouse ? divs : divs.filter((f) => f.owner !== "spouse");
  return sumSafeCents([
    ...includedInts.map((f) => f.box3UsTreasuryInterestCents ?? 0),
    ...includedDivs.map((f) => f.usTreasuryDividendCents ?? 0),
  ]);
};
export const apportionedCentsByUncappedRatio = (cents: number, ratio: number): number => {
  const millionths = BigInt(Math.round(Math.max(0, ratio) * 1_000_000));
  return Number((BigInt(Math.max(0, cents)) * millionths + 500_000n) / 1_000_000n);
};
export const apportionedCentsByRatio = (cents: number, ratio: number): number => apportionedCentsByUncappedRatio(cents, Math.min(1, ratio));

export const ptetAddbackCentsOf = (s: StateReturnResult): number =>
  s.ptetAddbackCents ?? sumSafeCents([stateLineCents(s, "PTET-ADD") ?? 0, stateLineCents(s, "PTET-OOS-ADD") ?? 0]);
export const muniAddbackCentsOf = (s: StateReturnResult): number => stateLineCents(s, "MUNI-ADD") ?? 0;
export const stateAdditionsCentsOf = (s: StateReturnResult): number =>
  sumSafeCents([ptetAddbackCentsOf(s), muniAddbackCentsOf(s), stateLineCents(s, "WD-ADD") ?? 0]);
export const ptetExclusionCentsOf = (s: StateReturnResult): number => s.ptetExclusionCents ?? stateLineCents(s, "PTET-EXCL") ?? 0;
export const ptetCreditAppliedCentsOf = (s: StateReturnResult): number => s.ptetCreditAppliedCents ?? 0;
export const ptetCreditRefundableCentsOf = (s: StateReturnResult): number => s.ptetCreditRefundableCents ?? 0;
export const ptetCreditTotalCentsOf = (s: StateReturnResult): number => {
  const split = sumSafeCents([s.ptetCreditAppliedCents ?? 0, s.ptetCreditRefundableCents ?? 0]);
  return split > 0 ? split : (stateLineCents(s, "PTET-CR") ?? 0);
};
export const ptetCreditCarryforwardCentsOf = (s: StateReturnResult): number =>
  s.ptetCreditCarryforwardCents ?? stateLineCents(s, "PTET-CF") ?? 0;

export function ca540ExportAmounts(s: StateReturnResult): {
  grossTaxCents: number;
  totalPaymentsCents: number;
  calEitcCents?: number;
  yctcCents?: number;
} {
  const ostcCents = "otherStateTaxCreditCents" in s && typeof s.otherStateTaxCreditCents === "number" ? s.otherStateTaxCreditCents : 0;
  const ptetAppliedCents = ptetCreditAppliedCentsOf(s);
  const calEitcCents = stateLineCents(s, "75");
  const yctcCents = stateLineCents(s, "76");
  const refundableCents =
    calEitcCents === undefined && yctcCents === undefined
      ? (s.refundableCreditsCents ?? 0)
      : sumSafeCents([calEitcCents ?? 0, yctcCents ?? 0]);
  const line64Cents = stateLineCents(s, "64");
  return {
    grossTaxCents: line64Cents === undefined ? s.totalTaxCents : Math.max(0, sumSafeCents([line64Cents, -ostcCents, -ptetAppliedCents])),
    totalPaymentsCents: sumSafeCents([statePaymentsTotal(s), -(s.refundableCreditsCents ?? 0), refundableCents]),
    ...(calEitcCents !== undefined && calEitcCents > 0 ? { calEitcCents } : {}),
    ...(yctcCents !== undefined && yctcCents > 0 ? { yctcCents } : {}),
  };
}

interface Ca540SettlementFields {
  useTax: string;
  totalTax: string;
  totalPayments: string;
  paymentsBalance: string;
  useTaxBalance: string;
  paymentsAfterIsr: string;
  isrPenalty: string;
  isrBalance: string;
  overpayment: string;
  taxDue: string;
  amountOwed: string;
  refund: string;
  calEitc: string;
  yctc: string;
}

export function ca540SettlementPairs(
  s: StateReturnResult,
  amounts: ReturnType<typeof ca540ExportAmounts>,
  F: Ca540SettlementFields,
): Array<readonly [string, string]> {
  const useTaxCents =
    stateLineCents(s, "91") ?? (s.paymentsAdjustmentCents !== undefined && s.paymentsAdjustmentCents < 0 ? -s.paymentsAdjustmentCents : 0);
  const isrPenaltyCents = stateLineCents(s, "92") ?? 0;
  const paymentsBalanceCents = Math.max(0, sumSafeCents([amounts.totalPaymentsCents, -useTaxCents]));
  const useTaxBalanceCents = Math.max(0, sumSafeCents([useTaxCents, -amounts.totalPaymentsCents]));
  const paymentsAfterIsrCents = Math.max(0, sumSafeCents([paymentsBalanceCents, -isrPenaltyCents]));
  const isrBalanceCents = Math.max(0, sumSafeCents([isrPenaltyCents, -paymentsBalanceCents]));
  const overpaidTaxCents = Math.max(0, sumSafeCents([paymentsAfterIsrCents, -amounts.grossTaxCents]));
  const taxDueCents = Math.max(0, sumSafeCents([amounts.grossTaxCents, -paymentsAfterIsrCents]));
  const amountYouOweCents = sumSafeCents([useTaxBalanceCents, isrBalanceCents, taxDueCents]);
  return [
    [F.useTax, wholeDollarDigits(useTaxCents)],
    [F.totalTax, wholeDollarDigits(amounts.grossTaxCents)],
    [F.totalPayments, wholeDollarDigits(amounts.totalPaymentsCents)],
    [F.paymentsBalance, wholeDollarDigits(paymentsBalanceCents)],
    [F.useTaxBalance, wholeDollarDigits(useTaxBalanceCents)],
    [F.paymentsAfterIsr, wholeDollarDigits(paymentsAfterIsrCents)],
    ...(isrPenaltyCents !== 0
      ? [[F.isrPenalty, wholeDollarDigits(isrPenaltyCents)] as const, [F.isrBalance, wholeDollarDigits(isrBalanceCents)] as const]
      : []),
    [F.overpayment, wholeDollarDigits(overpaidTaxCents)],
    [F.taxDue, wholeDollarDigits(taxDueCents)],
    [F.amountOwed, wholeDollarDigits(amountYouOweCents)],
    [F.refund, wholeDollarDigits(overpaidTaxCents)],
    ...(amounts.calEitcCents !== undefined ? [[F.calEitc, wholeDollarDigits(amounts.calEitcCents)] as const] : []),
    ...(amounts.yctcCents !== undefined ? [[F.yctc, wholeDollarDigits(amounts.yctcCents)] as const] : []),
  ];
}

export function ca540NrPdfBalance(s: StateReturnResult): { useTaxCents: number; refundCents: number; amountOwedCents: number } {
  const useTaxCents =
    stateLineCents(s, "NR USE") ??
    (s.paymentsAdjustmentCents !== undefined && s.paymentsAdjustmentCents < 0 ? -s.paymentsAdjustmentCents : 0);
  const balanceCents = sumSafeCents([statePaymentsTotal(s), -s.totalTaxCents]);
  return { useTaxCents, refundCents: Math.max(0, balanceCents), amountOwedCents: Math.max(0, -balanceCents) };
}

export function ca540NrUseTaxAdjustment(
  s: StateReturnResult,
  fields: { overpayment: string; refund: string; taxDue: string; amountOwed: string },
): { pairs: Array<readonly [string, string]>; warning?: string } {
  const pdfBalance = ca540NrPdfBalance(s);
  if (pdfBalance.useTaxCents <= 0) return { pairs: [] };
  return {
    pairs: [
      [fields.overpayment, wholeDollarDigits(pdfBalance.refundCents)],
      [fields.refund, wholeDollarDigits(pdfBalance.refundCents)],
      [fields.taxDue, wholeDollarDigits(pdfBalance.amountOwedCents)],
      [fields.amountOwed, wholeDollarDigits(pdfBalance.amountOwedCents)],
    ],
    warning: `CA_540NR_USE_TAX_NOT_ON_FORM: California use tax of $${wholeDollarDigits(pdfBalance.useTaxCents)} is not included on the Form 540NR PDF (the 2025 Form 540NR has no use-tax line; line 91 is the Individual Shared Responsibility Penalty), so the refund or amount owed printed on the PDF excludes use tax; add and pay the use tax separately before filing.`,
  };
}

type CommonKey = "agi" | "taxable" | "tax" | "withholding" | "estimated" | "totalPayments" | "refund" | "owed";

export function mapStandard(
  s: StateReturnResult,
  r: TaxCalculationResult,
  spec: Partial<Record<CommonKey, string | readonly string[]>>,
  extra: ReadonlyArray<readonly [string, string]> = [],
): FormFieldValues {
  const vals: Record<CommonKey, number> = {
    agi: r.federal.agiCents,
    taxable: s.taxableIncomeCents,
    tax: s.totalTaxCents,
    withholding: s.withholdingCents,
    estimated: s.estimatedPaymentsCents,
    totalPayments: statePaymentsTotal(s),
    refund: s.refundCents,
    owed: s.amountOwedCents,
  };
  const text: Record<string, string> = {};
  const keys: readonly CommonKey[] = ["agi", "taxable", "tax", "withholding", "estimated", "totalPayments", "refund", "owed"];
  for (const k of keys) {
    const target = spec[k];
    if (target === undefined) continue;
    const formatted = wholeDollarDigits(vals[k]);
    for (const field of typeof target === "string" ? [target] : target) text[field] = formatted;
  }
  for (const [field, val] of extra) text[field] = val;
  return { text, checkboxes: {}, warnings: [] };
}

export function md502TaxSummary(s: StateReturnResult) {
  const line = (n: string): number => stateLineCents(s, n) ?? 0;
  const bracket = line("21");
  const surtax = line("21b");
  const eitcNonref = line("22");
  const grossLocal = stateLineCents(s, "28") ?? s.localTaxCents ?? 0;
  const localEitc = line("29");
  const localPoverty = line("30");
  const hasSplitLines =
    stateLineCents(s, "24") !== undefined || stateLineCents(s, "31") !== undefined || stateLineCents(s, "34") !== undefined;
  const ostcCents = otherStateCreditCentsOf(s);
  const localBeforeOstc = stateLineCents(s, "33") ?? s.localTaxCents ?? Math.max(0, sumSafeCents([grossLocal, -localEitc, -localPoverty]));
  const stateBeforeOstc = stateLineCents(s, "27") ?? Math.max(0, sumSafeCents([s.totalTaxCents, ostcCents, -localBeforeOstc]));
  const fallbackStateOstc = Math.min(stateBeforeOstc, ostcCents);
  const localOstc = hasSplitLines ? line("31") : Math.min(localBeforeOstc, Math.max(0, sumSafeCents([ostcCents, -fallbackStateOstc])));
  const stateAfter = hasSplitLines ? line("27") : Math.max(0, sumSafeCents([stateBeforeOstc, -fallbackStateOstc]));
  const totalLocalCredits = sumSafeCents([localEitc, localPoverty, localOstc]);
  const localAfter = hasSplitLines
    ? (stateLineCents(s, "33") ?? s.localTaxCents ?? Math.max(0, sumSafeCents([grossLocal, -totalLocalCredits])))
    : Math.max(0, sumSafeCents([localBeforeOstc, -localOstc]));
  const statePoverty = line("23");
  const totalCredits26 = Math.max(0, sumSafeCents([bracket, surtax, -stateAfter]), sumSafeCents([eitcNonref, statePoverty]));
  const otherCredits24 = Math.max(0, sumSafeCents([totalCredits26, -eitcNonref, -statePoverty]));
  const totalTax34 = sumSafeCents([stateAfter, localAfter]);
  return {
    bracket,
    surtax,
    eitcNonref,
    statePoverty,
    grossLocal,
    localEitc,
    localPoverty,
    localOstc,
    totalLocalCredits,
    stateAfter,
    localAfter,
    totalCredits26,
    otherCredits24,
    totalTax34,
  };
}
