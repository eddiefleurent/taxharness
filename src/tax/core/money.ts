export interface Rational {
  num: bigint;
  den: bigint;
}

export function expectDefined<T>(value: T | undefined): T {
  if (value === undefined) throw new RangeError("Expected a value that is missing");
  return value;
}

export function sumSafeCents(values: readonly number[]): number {
  let total = 0;
  for (const v of values) {
    if (!Number.isSafeInteger(v)) {
      throw new RangeError(`Expected safe integer cents, received ${v}`);
    }
    total += v;
    if (!Number.isSafeInteger(total)) {
      throw new RangeError("Cents total exceeds the safe integer range");
    }
  }
  return total;
}

export function rateToRational(rate: number): Rational {
  if (!Number.isFinite(rate)) {
    throw new RangeError(`Tax rate must be finite: ${rate}`);
  }
  const match = /^(-?\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(rate.toString());
  if (!match) {
    throw new RangeError(`Unsupported tax rate format: ${rate}`);
  }
  const intPart = match[1] ?? "";
  const fracPart = match[2] ?? "";
  const exp = match[3] ? Number.parseInt(match[3], 10) : 0;
  const negative = intPart.startsWith("-");
  const digits = (negative ? intPart.slice(1) : intPart) + fracPart;
  const rawNum = BigInt(digits) * (negative ? -1n : 1n);
  const shift = exp - fracPart.length;
  if (shift >= 0) {
    return { num: rawNum * 10n ** BigInt(shift), den: 1n };
  }
  return { num: rawNum, den: 10n ** BigInt(-shift) };
}

const MAX_SAFE_CENTS = BigInt(Number.MAX_SAFE_INTEGER);

function safeCentsFromBigInt(magnitude: bigint, negative: boolean): number {
  if (magnitude > MAX_SAFE_CENTS) {
    throw new RangeError("Rounded cents exceed the safe integer range");
  }
  return negative && magnitude > 0n ? -Number(magnitude) : Number(magnitude);
}

export function roundRationalHalfUpToCents(num: bigint, den: bigint): number {
  if (den <= 0n) throw new RangeError("Denominator must be positive");
  const absNum = num < 0n ? -num : num;
  return safeCentsFromBigInt((2n * absNum + den) / (2n * den), num < 0n);
}

export function roundRationalToWholeDollarsCents(num: bigint, den: bigint): number {
  if (den <= 0n) throw new RangeError("Denominator must be positive");
  const absNum = num < 0n ? -num : num;
  return safeCentsFromBigInt(((absNum + 50n * den) / (100n * den)) * 100n, num < 0n);
}

export function mulRateHalfUp(cents: number, rateNum: number | bigint, rateDen: number | bigint): number {
  return roundRationalHalfUpToCents(BigInt(cents) * BigInt(rateNum), BigInt(rateDen));
}

export function roundToWholeDollarsCents(cents: number): number {
  if (!Number.isSafeInteger(cents)) {
    throw new RangeError(`Expected integer cents, received ${cents}`);
  }
  return roundRationalToWholeDollarsCents(BigInt(cents), 1n);
}

type SharePerWeight<W extends readonly number[]> = { -readonly [K in keyof W]: number };

export function allocateProportionally<const W extends readonly number[]>(
  totalToAllocateCents: number,
  weights: W,
  roundRational: (num: bigint, den: bigint) => number,
): SharePerWeight<W>;
export function allocateProportionally(
  totalToAllocateCents: number,
  weights: readonly number[],
  roundRational: (num: bigint, den: bigint) => number,
): number[] {
  const totalWeight = sumSafeCents(weights);
  if (totalToAllocateCents <= 0 || totalWeight <= 0) {
    return weights.map(() => 0);
  }
  let cumWeight = 0;
  let prevCumAlloc = 0;
  return weights.map((weight) => {
    cumWeight = sumSafeCents([cumWeight, weight]);
    const cumAlloc = Math.min(totalToAllocateCents, roundRational(BigInt(totalToAllocateCents) * BigInt(cumWeight), BigInt(totalWeight)));
    const share = Math.min(weight, Math.max(0, sumSafeCents([cumAlloc, -prevCumAlloc])));
    prevCumAlloc = sumSafeCents([prevCumAlloc, share]);
    return share;
  });
}

const USD_FORMATTER = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function formatUsd(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents) / 100;
  return `${sign}$${USD_FORMATTER.format(abs)}`;
}

export function allocateProportionallyExact<const W extends readonly number[]>(
  totalToAllocateCents: number,
  weights: W,
  roundRational: (num: bigint, den: bigint) => number,
): SharePerWeight<W>;
export function allocateProportionallyExact(
  totalToAllocateCents: number,
  weights: readonly number[],
  roundRational: (num: bigint, den: bigint) => number,
): number[] {
  const shares = allocateProportionally(totalToAllocateCents, weights, roundRational);
  const remainder = sumSafeCents([totalToAllocateCents, -sumSafeCents(shares)]);
  if (remainder === 0) return shares;
  for (let index = weights.length - 1; index >= 0; index--) {
    if (expectDefined(weights[index]) > 0) {
      shares[index] = sumSafeCents([expectDefined(shares[index]), remainder]);
      break;
    }
  }
  return shares;
}

export function allocateWholeDollarsCents(amountsCents: readonly number[], targetTotalCents: number): number[] {
  const count = amountsCents.length;
  if (count === 0) return [];
  const normalizedTarget = roundToWholeDollarsCents(targetTotalCents);
  const floors: number[] = [];
  const remainders: Array<{ index: number; rem: number }> = [];
  let floorSum = 0n;
  for (const [index, value] of amountsCents.entries()) {
    if (!Number.isSafeInteger(value)) {
      throw new RangeError(`Expected safe integer cents, received ${value}`);
    }
    const big = BigInt(value);
    const quotient = big / 100n;
    const mod = big % 100n;
    const floorDollars = mod < 0n ? quotient - 1n : quotient;
    const rem = Number(mod < 0n ? mod + 100n : mod);
    const floorCents = Number(floorDollars * 100n);
    floors.push(floorCents);
    floorSum += floorDollars * 100n;
    remainders.push({ index, rem });
  }

  let steps = Number((BigInt(normalizedTarget) - floorSum) / 100n);
  if (steps === 0) return floors;

  const allocated = [...floors];
  if (steps > 0) {
    remainders.sort((a, b) => b.rem - a.rem || a.index - b.index);
    const nonzero = remainders.filter((entry) => entry.rem > 0);
    const candidates = nonzero.length > 0 ? nonzero : remainders;
    for (let i = 0; i < steps; i++) {
      const target = candidates[i % candidates.length];
      if (target === undefined) break;
      allocated[target.index] = sumSafeCents([expectDefined(allocated[target.index]), 100]);
    }
    return allocated;
  }

  const allNonNegative = amountsCents.every((v) => v >= 0);
  remainders.sort((a, b) => a.rem - b.rem || a.index - b.index);
  while (steps < 0) {
    let progressed = false;
    for (const entry of remainders) {
      if (steps === 0) break;
      const current = expectDefined(allocated[entry.index]);
      if (allNonNegative && current < 100) continue;
      allocated[entry.index] = sumSafeCents([current, -100]);
      steps += 1;
      progressed = true;
    }
    if (!progressed) {
      for (const entry of remainders) {
        if (steps === 0) break;
        allocated[entry.index] = sumSafeCents([expectDefined(allocated[entry.index]), -100]);
        steps += 1;
      }
    }
  }
  return allocated;
}
