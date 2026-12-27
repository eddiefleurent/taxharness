import { d } from "../../core/index.js";

type ByChildren<T> = readonly [T, T, T, T];

export interface CalEitcTableYear {
  earnedIncomeAmounts: ByChildren<number>;
  phaseoutEndCents: ByChildren<number>;
}

const CREDIT_RATE_MILLIONTHS: ByChildren<bigint> = [65_025n, 289_000n, 340_000n, 382_500n];
const FINAL_PHASEOUT_RATE_MILLIONTHS: ByChildren<bigint> = [9_180n, 30_090n, 41_990n, 42_585n];
const MILLION = 1_000_000n;
const BAND_CENTS = 5_000;

function wholeDollarCents(cents: number): number {
  return Math.floor((cents + 50) / 100) * 100;
}

function tableCreditCents(incomeCents: number, tier: 0 | 1 | 2 | 3, table: CalEitcTableYear, maxIncomeCents: number): number {
  if (incomeCents <= 0 || incomeCents > maxIncomeCents) return 0;
  const midpoint = BigInt((Math.ceil(incomeCents / BAND_CENTS) - 1) * BAND_CENTS + 2_550);
  const earnedIncomeAmount = BigInt(d(table.earnedIncomeAmounts[tier]));
  const pastPeak = midpoint > earnedIncomeAmount;
  const firstStage = (pastPeak ? 2n * earnedIncomeAmount - midpoint : midpoint) * CREDIT_RATE_MILLIONTHS[tier];
  const finalStage = (BigInt(table.phaseoutEndCents[tier]) - midpoint) * FINAL_PHASEOUT_RATE_MILLIONTHS[tier];
  const scaled = pastPeak && finalStage > firstStage ? finalStage : firstStage;
  const dollars = scaled <= 0n ? 0n : (2n * scaled + 100n * MILLION) / (200n * MILLION);
  return Math.max(100, Number(dollars) * 100);
}

export function calEitcFromBookletTableCents(
  earnedIncomeCents: number,
  agiCents: number,
  tier: 0 | 1 | 2 | 3,
  table: CalEitcTableYear,
  maxIncomeCents: number,
): number {
  const earned = wholeDollarCents(earnedIncomeCents);
  const agi = wholeDollarCents(agiCents);
  const earnedCredit = tableCreditCents(earned, tier, table, maxIncomeCents);
  if (earnedCredit <= 0 || agi === earned || agi < d(table.earnedIncomeAmounts[tier])) return earnedCredit;
  return Math.min(earnedCredit, tableCreditCents(agi, tier, table, maxIncomeCents));
}
