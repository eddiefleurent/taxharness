import type { CapitalLot, RoundingMode, TaxYear } from "../../src/tax/core/schemas.js";
import { roundToWholeDollarsCents } from "../../src/tax/engine.js";

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class SeededRng {
  private readonly rand: () => number;

  constructor(public readonly seed: number) {
    this.rand = mulberry32(seed);
  }

  next(): number {
    return this.rand();
  }

  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  bool(probability = 0.5): boolean {
    return this.next() < probability;
  }

  pick<T>(items: readonly T[]): T {
    return items[this.int(0, items.length - 1)]!;
  }

  digits(length: number): string {
    let s = "";
    for (let i = 0; i < length; i++) s += String(this.int(0, 9));
    return s;
  }
}

export function runProperty<T>(opts: {
  name: string;
  runs: number;
  baseSeed: number;
  generate: (rng: SeededRng) => T;
  check: (input: T) => void;
}): void {
  for (let trial = 0; trial < opts.runs; trial++) {
    const seed = (opts.baseSeed + trial) >>> 0;
    const input = opts.generate(new SeededRng(seed));
    try {
      opts.check(input);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Property "${opts.name}" failed at trial ${trial} (seed=${seed}): ${msg}\nInput:\n${JSON.stringify(input, null, 2)}`);
    }
  }
}

export const TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];

export const ROUNDING_MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

export function exactBigIntHalfUpCents(base: number, num: bigint, den: bigint): number {
  const prod = BigInt(base) * num;
  const absProd = prod < 0n ? -prod : prod;
  const q = (2n * absProd + den) / (2n * den);
  return prod < 0n && q > 0n ? -Number(q) : Number(q);
}

export function exactBigIntWholeDollarCents(base: number, num: bigint, den: bigint): number {
  const prod = BigInt(base) * num;
  const absProd = prod < 0n ? -prod : prod;
  const c = ((absProd + 50n * den) / (100n * den)) * 100n;
  return prod < 0n && c > 0n ? -Number(c) : Number(c);
}

export function rateFor(roundingMode: RoundingMode, base: number, num: bigint, den: bigint): number {
  return roundingMode === "wholeDollar" ? exactBigIntWholeDollarCents(base, num, den) : exactBigIntHalfUpCents(base, num, den);
}

export function lineFor(roundingMode: RoundingMode): (c: number) => number {
  return roundingMode === "wholeDollar" ? roundToWholeDollarsCents : (c: number) => c;
}

export function lot(id: string, term: "short" | "long", gainCents: number): CapitalLot {
  return {
    id,
    source: "1099-b",
    broker: "Broker",
    description: id,
    term,
    covered: true,
    proceedsCents: Math.max(gainCents, 0),
    costBasisCents: gainCents >= 0 ? 0 : -gainCents,
    washSaleDisallowedCents: 0,
  };
}

export function hex8(rng: SeededRng): string {
  let s = "";
  for (let i = 0; i < 8; i++) s += "0123456789abcdef"[rng.int(0, 15)];
  return s;
}
