import type { LineMath } from "./line-math.js";
import { sumSafeCents } from "./money.js";

export type TaperRounding = "halfUp" | "floor" | "ceil" | "wholeDollar";
export type TaperStepMode = "ceil" | "floor";
export type RatioPhaseoutBasis = "reduction" | "remaining";

interface LinearPhaseoutParams {
  maxCents: number;
  floorCents?: number;
  incomeCents: number;
  startCents: number;
  rateNum: bigint;
  rateDen: bigint;
  rounding?: TaperRounding;
}

interface SteppedPhaseoutParams {
  maxCents: number;
  floorCents?: number;
  incomeCents: number;
  startCents: number;
  stepCents: number;
  dropPerStepCents: number;
  stepMode?: TaperStepMode;
}

interface RatioPhaseoutParams {
  maxCents: number;
  floorCents?: number;
  incomeCents: number;
  startCents: number;
  rangeCents: number;
  rounding?: TaperRounding;
  basis?: RatioPhaseoutBasis;
}

export function taperRoundingFor(math: Pick<LineMath, "wholeDollar">): "halfUp" | "wholeDollar" {
  return math.wholeDollar ? "wholeDollar" : "halfUp";
}

function assertSafeInteger(name: string, value: number): void {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`Expected safe integer for ${name}, received ${value}`);
  }
}

function assertBounds(maxCents: number, floorCents: number): bigint {
  assertSafeInteger("maxCents", maxCents);
  assertSafeInteger("floorCents", floorCents);
  if (floorCents > maxCents) {
    throw new RangeError(`floorCents (${floorCents}) must not exceed maxCents (${maxCents})`);
  }
  return BigInt(maxCents) - BigInt(floorCents);
}

function toSafeCents(value: bigint): number {
  const result = Number(value);
  assertSafeInteger("result", result);
  return sumSafeCents([result]);
}

function roundNonNegativeRationalBigInt(num: bigint, den: bigint, rounding: TaperRounding): bigint {
  if (den <= 0n) {
    throw new RangeError(`Denominator must be positive, received ${den}`);
  }
  if (num <= 0n) return 0n;
  switch (rounding) {
    case "halfUp":
      return (2n * num + den) / (2n * den);
    case "floor":
      return num / den;
    case "ceil":
      return (num + den - 1n) / den;
    case "wholeDollar":
      return ((num + 50n * den) / (100n * den)) * 100n;
  }
}

export function linearPhaseoutCents(params: LinearPhaseoutParams): number {
  const { maxCents, floorCents = 0, incomeCents, startCents, rateNum, rateDen, rounding = "halfUp" } = params;
  const span = assertBounds(maxCents, floorCents);
  assertSafeInteger("incomeCents", incomeCents);
  assertSafeInteger("startCents", startCents);
  if (rateNum < 0n) {
    throw new RangeError(`rateNum must be nonnegative, received ${rateNum}`);
  }
  if (rateDen <= 0n) {
    throw new RangeError(`rateDen must be positive, received ${rateDen}`);
  }
  if (incomeCents <= startCents || span === 0n || rateNum === 0n) {
    return maxCents;
  }
  const excess = BigInt(incomeCents) - BigInt(startCents);
  const reduction = roundNonNegativeRationalBigInt(excess * rateNum, rateDen, rounding);
  if (reduction >= span) {
    return floorCents;
  }
  return toSafeCents(BigInt(maxCents) - reduction);
}

export function steppedPhaseoutCents(params: SteppedPhaseoutParams): number {
  const { maxCents, floorCents = 0, incomeCents, startCents, stepCents, dropPerStepCents, stepMode = "ceil" } = params;
  const span = assertBounds(maxCents, floorCents);
  assertSafeInteger("incomeCents", incomeCents);
  assertSafeInteger("startCents", startCents);
  assertSafeInteger("stepCents", stepCents);
  assertSafeInteger("dropPerStepCents", dropPerStepCents);
  if (stepCents <= 0) {
    throw new RangeError(`stepCents must be positive, received ${stepCents}`);
  }
  if (dropPerStepCents < 0) {
    throw new RangeError(`dropPerStepCents must be nonnegative, received ${dropPerStepCents}`);
  }
  if (incomeCents <= startCents || span === 0n || dropPerStepCents === 0) {
    return maxCents;
  }
  const excess = BigInt(incomeCents) - BigInt(startCents);
  const step = BigInt(stepCents);
  const steps = stepMode === "ceil" ? (excess + step - 1n) / step : excess / step;
  const reduction = steps * BigInt(dropPerStepCents);
  if (reduction >= span) {
    return floorCents;
  }
  return toSafeCents(BigInt(maxCents) - reduction);
}

export function ratioPhaseoutCents(params: RatioPhaseoutParams): number {
  const { maxCents, floorCents = 0, incomeCents, startCents, rangeCents, rounding = "halfUp", basis = "reduction" } = params;
  const span = assertBounds(maxCents, floorCents);
  assertSafeInteger("incomeCents", incomeCents);
  assertSafeInteger("startCents", startCents);
  assertSafeInteger("rangeCents", rangeCents);
  if (rangeCents <= 0) {
    throw new RangeError(`rangeCents must be positive, received ${rangeCents}`);
  }
  if (incomeCents <= startCents || span === 0n) {
    return maxCents;
  }
  const excess = BigInt(incomeCents) - BigInt(startCents);
  const range = BigInt(rangeCents);
  if (excess >= range) {
    return floorCents;
  }
  if (basis === "remaining") {
    const remaining = roundNonNegativeRationalBigInt(span * (range - excess), range, rounding);
    if (remaining >= span) {
      return maxCents;
    }
    return toSafeCents(BigInt(floorCents) + remaining);
  }
  const reduction = roundNonNegativeRationalBigInt(span * excess, range, rounding);
  if (reduction >= span) {
    return floorCents;
  }
  return toSafeCents(BigInt(maxCents) - reduction);
}
