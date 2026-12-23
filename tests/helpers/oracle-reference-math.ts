import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { REFERENCE_ORDINARY_PERCENTS, type RefStatus } from "./oracle-reference-params.js";

export interface Band {
  top: number;
  percent: number;
}

export const POSITIVE_INFINITY = Number.POSITIVE_INFINITY;

export function sumOf(values: readonly (number | undefined)[]): number {
  return values.reduce<number>((acc, value) => acc + (value ?? 0), 0);
}

export function roundDiv(numerator: bigint, denominator: bigint): number {
  const negative = numerator < 0n;
  const magnitude = negative ? -numerator : numerator;
  const quotient = (2n * magnitude + denominator) / (2n * denominator);
  return Number(negative ? -quotient : quotient);
}

export function mulRate(cents: number, num: number, den: number): number {
  return roundDiv(BigInt(cents) * BigInt(num), BigInt(den));
}

export function mulBigRate(cents: number, num: bigint, den: bigint): number {
  return roundDiv(BigInt(cents) * num, den);
}

export function bandNumerator(from: number, to: number, bands: readonly Band[]): bigint {
  let total = 0n;
  let lower = 0;
  for (const band of bands) {
    const overlap = Math.min(to, band.top) - Math.max(from, lower);
    if (overlap > 0) total += BigInt(overlap) * BigInt(band.percent);
    lower = band.top;
  }
  return total;
}

export function ordinaryBands(tops: readonly number[]): Band[] {
  return REFERENCE_ORDINARY_PERCENTS.map((percent, index) => ({ top: tops[index] ?? POSITIVE_INFINITY, percent }));
}

export function ltcgBands([zeroTop, fifteenTop]: readonly [number, number]): Band[] {
  return [
    { top: zeroTop, percent: 0 },
    { top: fifteenTop, percent: 15 },
    { top: POSITIVE_INFINITY, percent: 20 },
  ];
}

export function steppedPhaseout(
  maxCents: number,
  incomeCents: number,
  startCents: number,
  stepCents: number,
  dropPerStepCents: number,
  mode: "floor" | "ceil",
): number {
  if (maxCents <= 0) return 0;
  if (incomeCents <= startCents) return maxCents;
  const excess = BigInt(incomeCents - startCents);
  const step = BigInt(stepCents);
  const steps = mode === "ceil" ? (excess + step - 1n) / step : excess / step;
  const reduction = Number(steps * BigInt(dropPerStepCents));
  return Math.max(0, maxCents - reduction);
}

export function linearPhaseout(
  maxCents: number,
  floorCents: number,
  incomeCents: number,
  startCents: number,
  rateNum: number,
  rateDen: number,
): number {
  if (incomeCents <= startCents) return maxCents;
  const reduction = mulRate(incomeCents - startCents, rateNum, rateDen);
  return Math.max(floorCents, maxCents - reduction);
}

export function isPrimaryAgeAtLeast(draft: TaxReturnInputDraft, minAge: number): boolean {
  if (draft.primaryAge !== undefined) return draft.primaryAge >= minAge;
  if (minAge === 65) return draft.obbbDeductions?.primaryAge65OrOlder === true;
  if (minAge === 55) return draft.hsa?.age55OrOlder === true || draft.obbbDeductions?.primaryAge65OrOlder === true;
  return false;
}

export function isSpouseAgeAtLeast(draft: TaxReturnInputDraft, minAge: number): boolean {
  if (draft.spouseAge !== undefined) return draft.spouseAge >= minAge;
  if (minAge === 65) return draft.obbbDeductions?.spouseAge65OrOlder === true;
  if (minAge === 55) return draft.hsa?.spouseAge55OrOlder === true || draft.obbbDeductions?.spouseAge65OrOlder === true;
  return false;
}

export function countAged(draft: TaxReturnInputDraft, minAge: number, status: RefStatus): number {
  const joint = status === "mfj";
  return (isPrimaryAgeAtLeast(draft, minAge) ? 1 : 0) + (joint && isSpouseAgeAtLeast(draft, minAge) ? 1 : 0);
}

export function w2Box12Sum(draft: TaxReturnInputDraft, owner: "primary" | "spouse", code: string): number {
  let total = 0;
  for (const w2 of draft.w2s ?? []) {
    if ((w2.owner ?? "primary") !== owner) continue;
    for (const item of w2.box12 ?? []) {
      if (item.code === code) total += item.amountCents;
    }
  }
  return total;
}
