import type { RoundingMode } from "../../src/tax/core/schemas.js";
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
