import { d } from "../../core/index.js";
import { sumSafeCents } from "../../core/money.js";
import type { RoundingMode } from "../../core/schemas.js";
import { computeProgressiveTaxCents } from "../brackets.js";

const DC_RATES = [40_000, 60_000, 65_000, 85_000, 92_500, 97_500, 107_500];
export const DC_BRACKET_TOPS = [10_000, 40_000, 60_000, 250_000, 500_000, 1_000_000];
export const DC_TABLE_BAND_CENTS = d(50);

export function dcTaxCents(taxableCents: number, roundingMode: RoundingMode): number {
  if (taxableCents > d(100_000)) return computeProgressiveTaxCents(taxableCents, DC_BRACKET_TOPS, DC_RATES, roundingMode);
  if (taxableCents < DC_TABLE_BAND_CENTS) return 0;
  const bandStartCents = taxableCents - (taxableCents % DC_TABLE_BAND_CENTS);
  const taxedCents = sumSafeCents([bandStartCents, bandStartCents < d(60_000) ? 2_500 : 1_250]);
  return computeProgressiveTaxCents(taxedCents, DC_BRACKET_TOPS, DC_RATES, "wholeDollar");
}
