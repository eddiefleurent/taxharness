import type { FilingStatus } from "../../src/tax/core/schemas.js";

const MAINE = {
  single: [27_400, 64_850, 1_589, 4_117, 1_000_000],
  mfs: [27_400, 64_850, 1_589, 4_117, 750_000],
  mfj: [54_850, 129_750, 3_181, 8_237, 1_500_000],
  hoh: [41_100, 97_300, 2_384, 6_178, 1_500_000],
} as const;

export function oracleMeWholeDollarTax2026(taxableCents: number, status: FilingStatus): number {
  const [first, second, firstBase, secondBase, surcharge] = MAINE[status];
  const income = BigInt(taxableCents);
  const [base, floor, rate] = taxableCents < first * 100
    ? [0, 0, 580n]
    : taxableCents < second * 100 ? [firstBase, first, 675n] : [secondBase, second, 715n];
  const excess = BigInt(Math.max(0, taxableCents - surcharge * 100));
  return Number((BigInt(base) * 1_000_000n + (income - BigInt(floor * 100)) * rate + excess * 200n + 500_000n) / 1_000_000n) * 100;
}

const MONTANA = {
  single: [47_500, 451n], mfs: [47_500, 451n], mfj: [95_000, 903n], hoh: [71_250, 677n],
} as const;

export function oracleMtWholeDollarOrdinaryTax2026(taxableCents: number, status: FilingStatus): number {
  const [edge, subtraction] = MONTANA[status];
  const income = BigInt(taxableCents);
  const numerator = taxableCents < edge * 100 ? income * 470n : income * 565n - subtraction * 1_000_000n;
  return Number((numerator + 500_000n) / 1_000_000n) * 100;
}
