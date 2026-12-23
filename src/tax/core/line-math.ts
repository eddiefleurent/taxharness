import { rateToRational, roundRationalHalfUpToCents, roundRationalToWholeDollarsCents, roundToWholeDollarsCents } from "./money.js";
import type { RoundingMode } from "./tax-year.js";

export interface LineMath {
  readonly wholeDollar: boolean;
  line: (cents: number) => number;
  roundRational: (centsNumerator: bigint, denominator: bigint) => number;
  applyRationalRate: (baseCents: number, rateNum: bigint, rateDen: bigint) => number;
  applyRate: (baseCents: number, rate: number) => number;
}

export function makeLineMath(roundingMode: RoundingMode): LineMath {
  const wholeDollar = roundingMode === "wholeDollar";
  const line = wholeDollar ? roundToWholeDollarsCents : (cents: number): number => cents;
  const roundRational = wholeDollar ? roundRationalToWholeDollarsCents : roundRationalHalfUpToCents;
  const applyRationalRate = (baseCents: number, rateNum: bigint, rateDen: bigint): number =>
    roundRational(BigInt(baseCents) * rateNum, rateDen);
  const applyRate = (baseCents: number, rate: number): number => {
    const { num, den } = rateToRational(rate);
    return applyRationalRate(baseCents, num, den);
  };
  return { wholeDollar, line, roundRational, applyRationalRate, applyRate };
}
