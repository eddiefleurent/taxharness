import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";

export function clampCents(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

export function prorateCents(amountCents: number, numeratorCents: number, denominatorCents: number, math?: LineMath): number {
  if (amountCents <= 0 || numeratorCents <= 0 || denominatorCents <= 0) return 0;
  const numerator = Math.min(numeratorCents, denominatorCents);
  if (math) return math.roundRational(BigInt(amountCents) * BigInt(numerator), BigInt(denominatorCents));
  return Number((2n * BigInt(amountCents) * BigInt(numerator) + BigInt(denominatorCents)) / (2n * BigInt(denominatorCents)));
}

export function line5WorksheetPreferential(args: {
  qualifiedDividendsCents: number;
  netCapitalGainCents: number;
  line1Cents: number;
  line2Cents: number;
  line3Cents: number;
  line5Cents: number;
  baseCents: number;
  secondThresholdCents: number;
  directlyConnectedCents: number;
  agiCents: number;
  worksheet3DeductionCents: number;
  math?: LineMath;
}): { qualifiedDividendsCents: number; netCapitalGainCents: number } {
  const qd = Math.max(0, args.qualifiedDividendsCents);
  const ncg = Math.max(0, args.netCapitalGainCents);
  const prefTotal = sumSafeCents([qd, ncg]);
  if (prefTotal <= 0 || args.line5Cents <= 0) return { qualifiedDividendsCents: 0, netCapitalGainCents: 0 };
  const prorate = (amountCents: number, numeratorCents: number, denominatorCents: number): number =>
    prorateCents(amountCents, numeratorCents, denominatorCents, args.math);
  if (args.line5Cents < args.line3Cents) {
    const directQd = prorate(args.directlyConnectedCents, qd, prefTotal);
    const qdAfterDirect = Math.max(0, sumSafeCents([qd, -directQd]));
    const ncgAfterDirect = Math.max(0, sumSafeCents([ncg, -args.directlyConnectedCents, directQd]));
    const agi = Math.max(0, args.agiCents);
    const line15 = agi > 0 ? prorate(args.worksheet3DeductionCents, prefTotal, agi) : 0;
    const qdShare = prorate(line15, qd, prefTotal);
    const qualifiedDividendsInLine5 = clampCents(sumSafeCents([qdAfterDirect, -qdShare]), 0, args.line5Cents);
    const netCapitalGainInLine5 = clampCents(
      sumSafeCents([ncgAfterDirect, -line15, qdShare]),
      0,
      sumSafeCents([args.line5Cents, -qualifiedDividendsInLine5]),
    );
    return { qualifiedDividendsCents: qualifiedDividendsInLine5, netCapitalGainCents: netCapitalGainInLine5 };
  }
  if (args.line2Cents <= args.secondThresholdCents) {
    const qualifiedDividendsInLine5 = clampCents(
      sumSafeCents([qd, -prorate(args.secondThresholdCents, qd, args.line1Cents)]),
      0,
      args.line5Cents,
    );
    const netCapitalGainInLine5 = clampCents(
      sumSafeCents([ncg, -prorate(args.secondThresholdCents, ncg, args.line1Cents)]),
      0,
      sumSafeCents([args.line5Cents, -qualifiedDividendsInLine5]),
    );
    return { qualifiedDividendsCents: qualifiedDividendsInLine5, netCapitalGainCents: netCapitalGainInLine5 };
  }
  const directQd = prorate(args.directlyConnectedCents, qd, prefTotal);
  const qdAfterDirect = Math.max(0, sumSafeCents([qd, -directQd]));
  const ncgAfterDirect = Math.max(0, sumSafeCents([ncg, -args.directlyConnectedCents, directQd]));
  const qualifiedDividendsInLine5 = clampCents(
    sumSafeCents([qdAfterDirect, -prorate(args.baseCents, qd, args.line1Cents)]),
    0,
    args.line5Cents,
  );
  const ncgRatioNumerator = Math.min(ncg, Math.max(0, sumSafeCents([args.line1Cents, -qd])));
  const netCapitalGainInLine5 = clampCents(
    sumSafeCents([ncgAfterDirect, -prorate(args.baseCents, ncgRatioNumerator, args.line1Cents)]),
    0,
    sumSafeCents([args.line5Cents, -qualifiedDividendsInLine5]),
  );
  return { qualifiedDividendsCents: qualifiedDividendsInLine5, netCapitalGainCents: netCapitalGainInLine5 };
}
