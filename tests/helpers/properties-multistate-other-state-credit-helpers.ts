import type { FilingStatus, RoundingMode, TaxYear } from "../../src/tax/core/schemas.js";
import type { FilingStateCode } from "../../src/tax/states/types.js";

export function oracleProportionalTax(taxCents: number, numCents: number, denCents: number, mode: RoundingMode, scale?: bigint): number {
  if (taxCents <= 0 || numCents <= 0 || denCents <= 0) return 0;
  if (numCents >= denCents) return taxCents;
  const tax = BigInt(taxCents);
  const rawNum = BigInt(numCents);
  const rawDen = BigInt(denCents);
  const num = scale !== undefined ? (rawNum * scale + rawDen / 2n) / rawDen : rawNum;
  const den = scale ?? rawDen;
  if (mode === "wholeDollar") return Math.min(taxCents, Number(((tax * num + (den * 100n) / 2n) / (den * 100n)) * 100n));
  return Math.min(taxCents, Number((tax * num + den / 2n) / den));
}

export function roundLineCents(amountCents: number, mode: RoundingMode): number {
  return mode === "wholeDollar" ? Math.round(amountCents / 100) * 100 : amountCents;
}

export const STANDARD_PAIRS: readonly (readonly [FilingStateCode, FilingStateCode])[] = [
  ["NC", "SC"],
  ["NY", "CA"],
  ["MA", "CT"],
  ["CO", "UT"],
  ["GA", "AL"],
  ["MN", "IA"],
  ["CA", "IN"],
  ["IN", "CA"],
];

export const RECIPROCAL_TEST_PAIRS: readonly (readonly [FilingStateCode, FilingStateCode])[] = [
  ["PA", "NJ"],
  ["VA", "MD"],
  ["OH", "MI"],
  ["IL", "WI"],
  ["MD", "DC"],
  ["VA", "DC"],
  ["IN", "OH"],
  ["KY", "OH"],
];

export const REVERSE_CREDIT_TEST_PAIRS: readonly (readonly [FilingStateCode, FilingStateCode])[] = [
  ["CA", "OR"],
  ["OR", "CA"],
  ["CA", "AZ"],
  ["AZ", "CA"],
  ["CA", "VA"],
  ["VA", "CA"],
  ["OR", "AZ"],
  ["AZ", "OR"],
  ["OR", "VA"],
  ["VA", "OR"],
  ["AZ", "VA"],
  ["VA", "AZ"],
  ["AZ", "IN"],
  ["IN", "AZ"],
  ["IN", "OR"],
  ["OR", "IN"],
];

const GEORGIA_FLAT_RATES: Partial<Record<TaxYear, number>> = { 2024: 0.0539, 2025: 0.0519, 2026: 0.0499 };
const GEORGIA_FULL_BRACKET_FLOOR_DOLLARS: Record<FilingStatus, readonly number[]> = {
  single: [0, 750, 2_250, 3_750, 5_250, 7_000],
  mfj: [0, 1_000, 3_000, 5_000, 7_000, 10_000],
  hoh: [0, 1_000, 3_000, 5_000, 7_000, 10_000],
  mfs: [0, 500, 1_500, 2_500, 3_500, 5_000],
};
const GEORGIA_RATE_STEPS = [0.01, 0.01, 0.01, 0.01, 0.01, 0.0075];

export function oracleGeorgiaWorksheetTax(
  incomeCents: number,
  agi: number,
  taxableCents: number,
  filing: { taxYear: TaxYear; filingStatus: FilingStatus; roundingMode: RoundingMode },
): number {
  const { taxYear, filingStatus, roundingMode: mode } = filing;
  if (agi <= 0) return 0;
  const taxed = Math.min(roundLineCents(incomeCents, mode), agi);
  const afterDeductions = Math.max(0, taxed - roundLineCents(Math.round(((agi - taxableCents) * taxed) / agi), mode));
  const flatRate = GEORGIA_FLAT_RATES[taxYear];
  const floors = GEORGIA_FULL_BRACKET_FLOOR_DOLLARS[filingStatus];
  const tax =
    flatRate === undefined
      ? GEORGIA_RATE_STEPS.reduce((sum, step, index) => sum + step * Math.max(0, afterDeductions - (floors[index] ?? 0) * 100), 0)
      : afterDeductions * flatRate;
  return roundLineCents(Math.round(tax), mode);
}
