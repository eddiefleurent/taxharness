import type { RoundingMode } from "../../core/schemas.js";
import { computeProgressiveTaxCents } from "../brackets.js";

const VA_BRACKETS = [3_000, 5_000, 17_000];
const VA_RATES = [20_000, 30_000, 50_000, 57_500];
const VA_TABLE_CUTOFF_DOLLARS = 98_356;
const VA_ZONE_D_LAST_BOUNDS: ReadonlyMap<number, number> = new Map([
  [2_338, 98_321],
  [2_339, 98_356],
]);

function roundHalfUpDiv(num: number, den: number): number {
  return Math.floor((2 * num + den) / (2 * den));
}

function vaZoneDBoundDollars(k: number): number {
  const official = VA_ZONE_D_LAST_BOUNDS.get(k);
  if (official !== undefined) return official;
  return 17_000 + roundHalfUpDiv(800 * k, 23);
}

export function vaTaxTableCents(incomeCents: number, roundingMode: RoundingMode): number {
  if (incomeCents <= 0) return 0;
  const dollars = Math.floor(incomeCents / 100);
  if (dollars >= VA_TABLE_CUTOFF_DOLLARS) {
    return computeProgressiveTaxCents(incomeCents, VA_BRACKETS, VA_RATES, roundingMode);
  }
  let taxDollars: number;
  if (dollars < 3_025) {
    taxDollars = dollars < 25 ? 0 : Math.floor((dollars + 25) / 50);
  } else if (dollars < 4_983) {
    taxDollars = 61;
    for (let j = 0; j < 59; j++) {
      const bound = 3_000 + roundHalfUpDiv((2 * j + 3) * 50, 3);
      if (dollars >= bound) taxDollars += 1;
      else break;
    }
  } else if (dollars < 5_017) {
    taxDollars = 120;
  } else if (dollars < 5_040) {
    taxDollars = 121;
  } else if (dollars < 17_000) {
    taxDollars = 121 + 2 * (1 + Math.floor((dollars - 5_040) / 40));
  } else {
    let k = Math.floor(((dollars - 17_000) * 23) / 800);
    while (vaZoneDBoundDollars(k + 1) <= dollars) k += 1;
    while (vaZoneDBoundDollars(k) > dollars) k -= 1;
    taxDollars = 721 + 2 * k;
  }
  return taxDollars * 100;
}
