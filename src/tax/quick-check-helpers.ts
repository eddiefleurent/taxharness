import type { ReturnTaxParams } from "./core/params.js";
import { d } from "./core/params-years.js";
import { normalizeBox12Code, type StateCode, type TaxReturnInputDraft, US_STATE_CODES } from "./core/schemas.js";
import type { TaxCalculationResult } from "./results.js";

export const EQUITY_COMP_WAGE_THRESHOLD_CENTS = d(200_000);
export const ESTIMATED_PAYMENT_DUE_THRESHOLD_CENTS = d(1_000);
export const CTC_PHASEOUT_BUFFER_CENTS = d(100_000);
export function normalizeStateCode(raw: string | undefined): StateCode | null {
  const code = raw?.trim().toUpperCase() ?? "";
  return US_STATE_CODES.find((state) => state === code) ?? null;
}

export function normalizePayerName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function findMarginalOrdinaryRate(result: TaxCalculationResult | null, params: ReturnTaxParams): number {
  if (!result) return 0.24;
  const taxable = result.federal.taxableIncomeCents;
  for (const bracket of params.federal.ordinaryBrackets) if (taxable <= bracket.upToCents) return bracket.rate;
  return params.federal.ordinaryBrackets[params.federal.ordinaryBrackets.length - 1]?.rate ?? 0.24;
}

export function hasW2Box12Code(input: TaxReturnInputDraft, code: string): boolean {
  const target = normalizeBox12Code(code);
  return (input.w2s ?? []).some((w2) =>
    (w2.box12 ?? []).some((entry) => normalizeBox12Code(entry.code) === target && entry.amountCents > 0),
  );
}
