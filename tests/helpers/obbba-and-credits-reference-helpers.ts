import { expect } from "vitest";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn, type TaxCalculationResult } from "../../src/tax/engine.js";

export const usd = (dollars: number): number => Math.round(dollars * 100);

export type Extra = Partial<TaxReturnInputDraft>;
export type ObbbClaim = NonNullable<TaxReturnInputDraft["obbbDeductions"]>;

export function wageReturn(year: TaxYear, status: FilingStatus, wages: number, extra: Extra = {}): TaxReturnInputDraft {
  return {
    taxYear: year,
    filingStatus: status,
    state: "none",
    roundingMode: "cents",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme Corp", box1WagesCents: usd(wages), box2FedWithheldCents: 0 }],
    ...extra,
  };
}

export function coupleReturn(year: TaxYear, primary: number, spouse: number, extra: Extra = {}): TaxReturnInputDraft {
  return wageReturn(year, "mfj", primary, {
    w2s: [
      { id: "w1", owner: "primary", employer: "Acme Corp", box1WagesCents: usd(primary), box2FedWithheldCents: 0 },
      { id: "w2", owner: "spouse", employer: "Beta LLC", box1WagesCents: usd(spouse), box2FedWithheldCents: 0 },
    ],
    ...extra,
  });
}

export function run(input: TaxReturnInputDraft): TaxCalculationResult {
  const result = calculateReturn(input);
  expect(result.invariants).toEqual([]);
  return result;
}

export function obbbOf(year: TaxYear, status: FilingStatus, agi: number, claim: Partial<ObbbClaim>) {
  const out = run(wageReturn(year, status, agi, { obbbDeductions: claim })).federal.obbbDeductions;
  if (!out) throw new Error("obbb deductions missing from result");
  return out;
}

export const warningCodes = (result: TaxCalculationResult): string[] => result.warnings.map((w) => w.code);

export type StepRow = readonly [year: TaxYear, status: FilingStatus, agi: number, claimed: number, expected: number];

export const tipsRows: StepRow[] = [
  [2025, "single", 60_000, 10_000, 10_000],
  [2025, "single", 150_000, 25_000, 25_000],
  [2025, "single", 150_999, 25_000, 25_000],
  [2025, "single", 151_000, 25_000, 24_900],
  [2025, "single", 152_000, 25_000, 24_800],
  [2025, "single", 399_999, 25_000, 100],
  [2025, "single", 400_000, 25_000, 0],
  [2025, "single", 60_000, 30_000, 25_000],
  [2025, "mfj", 300_999, 25_000, 25_000],
  [2025, "mfj", 301_000, 25_000, 24_900],
  [2025, "mfj", 549_999, 25_000, 100],
  [2025, "mfj", 550_000, 25_000, 0],
  [2025, "hoh", 151_000, 25_000, 24_900],
  [2026, "single", 151_000, 25_000, 24_900],
  [2026, "hoh", 210_000, 25_000, 19_000],
];

export const overtimeRows: StepRow[] = [
  [2025, "single", 60_000, 5_000, 5_000],
  [2025, "single", 150_999, 12_500, 12_500],
  [2025, "single", 151_000, 12_500, 12_400],
  [2025, "single", 274_999, 12_500, 100],
  [2025, "single", 275_000, 12_500, 0],
  [2025, "single", 151_000, 25_000, 12_400],
  [2025, "mfj", 80_000, 17_500, 17_500],
  [2025, "mfj", 80_000, 30_000, 25_000],
  [2025, "mfj", 301_000, 25_000, 24_900],
  [2025, "mfj", 549_999, 25_000, 100],
  [2025, "mfj", 550_000, 25_000, 0],
  [2025, "hoh", 151_000, 12_500, 12_400],
  [2026, "single", 152_000, 12_500, 12_300],
  [2026, "mfj", 303_000, 25_000, 24_700],
];

export const autoLoanRows: StepRow[] = [
  [2025, "single", 100_000, 5_000, 5_000],
  [2025, "single", 100_001, 5_000, 4_800],
  [2025, "single", 101_000, 5_000, 4_800],
  [2025, "single", 101_001, 5_000, 4_600],
  [2025, "single", 124_200, 7_000, 2_000],
  [2025, "single", 100_000, 11_000, 10_000],
  [2025, "single", 148_000, 12_000, 400],
  [2025, "single", 150_000, 12_000, 0],
  [2025, "hoh", 100_001, 5_000, 4_800],
  [2025, "mfs", 100_000, 5_000, 5_000],
  [2025, "mfs", 100_001, 5_000, 4_800],
  [2025, "mfj", 200_000, 5_000, 5_000],
  [2025, "mfj", 200_001, 11_000, 9_800],
  [2025, "mfj", 250_000, 10_000, 0],
  [2026, "single", 100_001, 5_000, 4_800],
  [2026, "mfj", 201_001, 5_000, 4_600],
];
