import { type Rational, rateToRational } from "../core/money.js";
import type { StateResidency } from "../core/schemas.js";
import type { StateFederalContext, StateModuleOutput } from "./types.js";

export const ZERO: Rational = { num: 0n, den: 1n };
export const ONE: Rational = { num: 1n, den: 1n };

function gcdBigInt(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0n ? 1n : x;
}

function reduce(num: bigint, den: bigint): Rational {
  if (den <= 0n) throw new RangeError("Denominator must be positive");
  if (num === 0n) return ZERO;
  const g = gcdBigInt(num, den);
  return { num: num / g, den: den / g };
}

export const addR = (a: Rational, b: Rational): Rational => reduce(a.num * b.den + b.num * a.den, a.den * b.den);
export const subR = (a: Rational, b: Rational): Rational => reduce(a.num * b.den - b.num * a.den, a.den * b.den);
export const mulR = (a: Rational, b: Rational): Rational => reduce(a.num * b.num, a.den * b.den);
export const divR = (a: Rational, b: Rational): Rational => reduce(a.num * b.den, a.den * b.num);
export const cmpR = (a: Rational, b: Rational): number => {
  const lhs = a.num * b.den;
  const rhs = b.num * a.den;
  return lhs < rhs ? -1 : lhs > rhs ? 1 : 0;
};
export const minR = (a: Rational, b: Rational): Rational => (cmpR(a, b) <= 0 ? a : b);
export const maxR = (a: Rational, b: Rational): Rational => (cmpR(a, b) >= 0 ? a : b);
export const clampUnit = (r: Rational): Rational => (r.num <= 0n ? ZERO : r.num >= r.den ? ONE : reduce(r.num, r.den));

export function roundRatioToFourDecimals(ratio: Rational): Rational {
  return roundStateRatio(clampUnit(ratio), 10_000n);
}

export function roundStateRatio(ratio: Rational, scale: bigint): Rational {
  return { num: (2n * ratio.num * scale + ratio.den) / (2n * ratio.den), den: scale };
}

export function truncateStateRatio(ratio: Rational, scale: bigint): Rational {
  return { num: (ratio.num * scale) / ratio.den, den: scale };
}

export function resolveRatio(
  entry: StateResidency,
  federal: StateFederalContext,
  base: StateModuleOutput | undefined,
): Rational | undefined {
  if (entry.residency === "full_year") return ONE;
  const app = base?.apportionment;
  const denominator = app?.worldwideIncomeCents(entry) ?? federal.agiCents;
  const source =
    app?.sourcedIncomeCents?.(entry) ??
    (entry.state === "VA" && entry.residency === "part_year"
      ? (entry.stateSourceFederalAgiCents ?? entry.stateSourceIncomeCents)
      : entry.stateSourceIncomeCents);
  const scale = app?.ratioScale;
  let raw: Rational;
  if (entry.apportionmentRatio !== undefined) raw = rateToRational(entry.apportionmentRatio);
  else {
    if (source === undefined) return undefined;
    if (denominator <= 0 && source > 0) return entry.state === "NY" ? ZERO : roundStateRatio(ONE, scale ?? 1_000n);
    raw = source <= 0 ? ZERO : { num: BigInt(source), den: BigInt(denominator) };
  }
  const ratio = app?.allowsAboveOne ? raw : clampUnit(raw);
  return scale ? roundStateRatio(ratio, scale) : ratio;
}
