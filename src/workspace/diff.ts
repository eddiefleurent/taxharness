import { sumSafeCents } from "../tax/core/money.js";
import { TaxReturnInputSchema } from "../tax/core/schemas.js";
import { calculateReturn } from "../tax/engine.js";
import { form1040BalanceLines } from "../tax/index.js";
import type { TaxCalculationResult } from "../tax/results.js";
import type { StoreResult } from "./fs-safe.js";

type Federal = TaxCalculationResult["federal"];
const DIFF_LINES: readonly { key: string; label: string; pick: (f: Federal) => number }[] = [
  { key: "wages", label: "Wages", pick: (f) => f.wagesCents },
  { key: "taxableInterest", label: "Taxable interest", pick: (f) => f.taxableInterestCents },
  { key: "ordinaryDividends", label: "Ordinary dividends", pick: (f) => f.ordinaryDividendsCents },
  { key: "capitalGainLoss", label: "Capital gain or loss", pick: (f) => f.scheduleD.allowableCapitalGainLossCents },
  { key: "scheduleC", label: "Business income (Schedule C)", pick: (f) => f.scheduleCNetProfitCents },
  { key: "totalIncome", label: "Total income", pick: (f) => f.totalIncomeCents },
  { key: "adjustments", label: "Adjustments to income", pick: (f) => f.adjustmentsCents },
  { key: "agi", label: "Adjusted gross income", pick: (f) => f.agiCents },
  { key: "deduction", label: "Standard or itemized deduction", pick: (f) => f.deductionCents },
  { key: "qbiDeduction", label: "QBI deduction", pick: (f) => f.qbiDeductionCents },
  { key: "taxableIncome", label: "Taxable income", pick: (f) => f.taxableIncomeCents },
  { key: "incomeTax", label: "Income tax", pick: (f) => f.incomeTaxCents },
  { key: "amt", label: "Alternative minimum tax", pick: (f) => f.amtCents },
  { key: "selfEmploymentTax", label: "Self-employment tax", pick: (f) => f.seTaxCents },
  { key: "totalTax", label: "Total tax", pick: (f) => f.totalTaxCents },
  { key: "withheld", label: "Federal income tax withheld", pick: (f) => f.totalWithheldCents },
  { key: "estimatedPayments", label: "Estimated tax payments", pick: (f) => f.estimatedPaymentsCents },
  { key: "totalPayments", label: "Total payments", pick: (f) => f.totalPaymentsCents },
  {
    key: "refundOrOwed",
    label: "Refund (positive) or amount owed (negative)",
    pick: (f) => {
      const balance = form1040BalanceLines(f);
      return sumSafeCents([balance.refundCents, -balance.owedCents]);
    },
  },
];

interface ReturnDiffLine {
  key: string;
  label: string;
  priorCents: number;
  currentCents: number;
  deltaCents: number;
}
interface ReturnDiff {
  priorYear: number;
  currentYear: number;
  lines: ReturnDiffLine[];
  changed: number;
}

function calculate(input: Record<string, unknown>): Federal | null {
  const parsed = TaxReturnInputSchema.safeParse(input);
  if (!parsed.success) return null;
  return calculateReturn(parsed.data).federal;
}

export function diffReturns(priorInput: Record<string, unknown>, currentInput: Record<string, unknown>): StoreResult<ReturnDiff> {
  const prior = calculate(priorInput);
  const current = calculate(currentInput);
  if (!prior || !current) return { ok: false, error: "Both returns must be complete enough to calculate." };
  const lines = DIFF_LINES.map(({ key, label, pick }) => {
    const priorCents = pick(prior);
    const currentCents = pick(current);
    return { key, label, priorCents, currentCents, deltaCents: sumSafeCents([currentCents, -priorCents]) };
  });
  return {
    ok: true,
    value: { priorYear: prior.taxYear, currentYear: current.taxYear, lines, changed: lines.filter((line) => line.deltaCents !== 0).length },
  };
}
