import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import { inIt40Checkboxes } from "./state-checkbox-maps.js";
import {
  otherStateCreditCentsOf,
  ptetAddbackCentsOf,
  ptetCreditAppliedCentsOf,
  ptetCreditRefundableCentsOf,
  ptetCreditTotalCentsOf,
  stateLineCents,
  wholeDollarDigits,
} from "./state-field-map-kit.js";

export const IN_IT40_FIELDS = {
  federalAgi: "Line 1",
  additions: "Line 2",
  totalIncome: "Line 3",
  deductions: "Line 4",
  afterDeductions: "Line 5",
  exemptions: "Line 6",
  taxableIncome: "Line 7",
  stateTax: "Line 8",
  countyTax: "Line 9",
  totalTaxes: "Line 11",
  credits: "Line 12",
  offsetCredits: "Line 13",
  totalCredits: "Line 14",
  taxesCarried: "Line 15",
  excessCredits: "Line 16",
  overpayment: "Line 18",
  refund: "Line 21",
  amountDueBeforePenalties: "Line 23",
  amountOwed: "Line 26",
} as const;

function pairsToText(pairs: ReadonlyArray<readonly [string, number]>): Record<string, string> {
  const text: Record<string, string> = {};
  for (const [field, cents] of pairs) text[field] = wholeDollarDigits(cents);
  return text;
}

export function mapInIt40Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult) {
  const F = IN_IT40_FIELDS;
  const line = (n: string): number => stateLineCents(s, n) ?? 0;
  const eitc10 = Math.round((r.federal.earnedIncomeCreditCents ?? 0) / 10);
  const nonPtetRefundable = Math.max(0, sumSafeCents([s.refundableCreditsCents ?? 0, -ptetCreditRefundableCentsOf(s)]));
  const ptetAddback = ptetAddbackCentsOf(s);
  const totalIncome = sumSafeCents([r.federal.agiCents, ptetAddback]);
  const county = s.localTaxCents ?? line("9");
  const ostcCents = otherStateCreditCentsOf(s);
  const stateGross =
    county > 0 || line("9") > 0
      ? line("4")
      : Math.max(0, sumSafeCents([s.totalTaxCents, ptetCreditAppliedCentsOf(s), -nonPtetRefundable, eitc10, ostcCents]));
  const totalTaxes = sumSafeCents([stateGross, county]);
  const credits12 = sumSafeCents([
    s.withholdingCents,
    s.localWithholdingCents ?? 0,
    s.estimatedPaymentsCents,
    eitc10,
    ptetCreditTotalCentsOf(s),
  ]);
  const totalCredits14 = sumSafeCents([credits12, ostcCents]);
  const schedule2Deductions = sumSafeCents([line("Sch 2 1"), line("REFUND-SUB")]);
  const afterDeductions = Math.max(0, sumSafeCents([totalIncome, -schedule2Deductions]));
  const exemptions6 = Math.max(0, sumSafeCents([line("2"), -schedule2Deductions]));
  return {
    text: pairsToText([
      [F.federalAgi, r.federal.agiCents],
      [F.additions, ptetAddback],
      [F.totalIncome, totalIncome],
      ...(schedule2Deductions > 0 ? ([[F.deductions, schedule2Deductions]] as const) : []),
      [F.afterDeductions, afterDeductions],
      [F.exemptions, exemptions6],
      [F.taxableIncome, s.taxableIncomeCents],
      [F.stateTax, stateGross],
      [F.countyTax, county],
      [F.totalTaxes, totalTaxes],
      [F.credits, credits12],
      ...(ostcCents > 0 ? ([[F.offsetCredits, ostcCents]] as const) : []),
      [F.totalCredits, totalCredits14],
      [F.taxesCarried, totalTaxes],
      [F.excessCredits, Math.max(0, sumSafeCents([totalCredits14, -totalTaxes]))],
      [F.overpayment, Math.max(0, sumSafeCents([totalCredits14, -totalTaxes]))],
      [F.refund, s.refundCents],
      [F.amountDueBeforePenalties, s.amountOwedCents],
      [F.amountOwed, s.amountOwedCents],
    ]),
    checkboxes: inIt40Checkboxes(input),
    warnings: [],
  };
}
