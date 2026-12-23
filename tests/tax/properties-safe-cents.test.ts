import { describe, expect, it } from "vitest";
import type { RoundingMode } from "../../src/tax/core/schemas.js";
import { calculateReturn, roundToWholeDollarsCents, sumSafeCents } from "../../src/tax/engine.js";
import { ROUNDING_MODES, runProperty } from "../helpers/property-harness.js";

describe("Formal counterexample closures", () => {
  it("roundToWholeDollarsCents rejects non-integer cents and matches BigInt rational rounding", () => {
    const expectedWholeDollarCents = (cents: number): number => {
      const n = BigInt(cents);
      const absN = n < 0n ? -n : n;
      const rounded = ((absN + 50n) / 100n) * 100n;
      return n < 0n && rounded > 0n ? -Number(rounded) : Number(rounded);
    };

    for (const bad of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
      Number.MIN_SAFE_INTEGER - 1,
      Number.MAX_SAFE_INTEGER,
      Number.MIN_SAFE_INTEGER,
      0.5,
      -0.5,
      32_149.9,
      -32_149.9,
      1e-7,
    ]) {
      expect(() => roundToWholeDollarsCents(bad)).toThrow(RangeError);
    }

    for (const boundary of [
      0,
      -0,
      1,
      -1,
      49,
      -49,
      50,
      -50,
      51,
      -51,
      99,
      -99,
      100,
      -100,
      Number.MAX_SAFE_INTEGER - 42,
      Number.MIN_SAFE_INTEGER + 42,
    ]) {
      expect(roundToWholeDollarsCents(boundary)).toBe(expectedWholeDollarCents(boundary));
    }

    runProperty<{ validCents: number; invalidCents: number }>({
      name: "roundToWholeDollarsCents safe-integer domain and BigInt rational rounding",
      runs: 500,
      baseSeed: 0x1040_0043,
      generate: (rng) => {
        const sign = rng.bool(0.5) ? 1 : -1;
        const mag = rng.pick([
          rng.int(0, 200),
          rng.int(0, 100_000) * 100 + rng.pick([0, 1, 49, 50, 51, 99, rng.int(0, 99)]),
          Math.floor(Number.MAX_SAFE_INTEGER / 1024) - rng.int(0, 500),
        ]);
        const validCents = sign * mag;
        const frac = rng.pick([0.001, 0.1, 0.25, 0.49, 0.5, 0.51, 0.9, 0.999]);
        const invalidCents = rng.bool(0.1)
          ? rng.pick([
              Number.NaN,
              Number.POSITIVE_INFINITY,
              Number.NEGATIVE_INFINITY,
              Number.MAX_SAFE_INTEGER + rng.int(1, 1000),
              Number.MIN_SAFE_INTEGER - rng.int(1, 1000),
            ])
          : sign * (rng.int(0, 1_000_000) + frac);
        return { validCents, invalidCents };
      },
      check: ({ validCents, invalidCents }) => {
        expect(Number.isSafeInteger(validCents)).toBe(true);
        const rounded = roundToWholeDollarsCents(validCents);
        const expected = expectedWholeDollarCents(validCents);
        expect(rounded).toBe(expected);
        expect(Math.abs(rounded % 100)).toBe(0);
        expect(Math.abs(rounded - validCents)).toBeLessThanOrEqual(50);
        expect(roundToWholeDollarsCents(-validCents)).toBe(rounded === 0 ? 0 : -rounded);
        if (Number.isSafeInteger(rounded)) {
          expect(roundToWholeDollarsCents(rounded)).toBe(rounded);
        }

        expect(Number.isSafeInteger(invalidCents)).toBe(false);
        expect(() => roundToWholeDollarsCents(invalidCents)).toThrow(RangeError);
      },
    });
  });

  it("sumSafeCents and engine rounding fail closed with RangeError outside the safe integer range", () => {
    runProperty<{ values: number[] }>({
      name: "sumSafeCents matches BigInt sum or throws",
      runs: 400,
      baseSeed: 0x5afe_0001,
      generate: (rng) => {
        const n = rng.int(0, 6);
        const magnitude = rng.pick([1_000_000, 2 ** 40, 2 ** 51, Number.MAX_SAFE_INTEGER]);
        return {
          values: Array.from({ length: n }, () => {
            const v = rng.pick([magnitude, Math.floor(magnitude / 3), rng.int(0, 1_000_000), 1]);
            return rng.bool(0.3) ? -v : v;
          }),
        };
      },
      check: ({ values }) => {
        let exact = 0n;
        let overflowed = false;
        for (const v of values) {
          exact += BigInt(v);
          if (exact > BigInt(Number.MAX_SAFE_INTEGER) || exact < -BigInt(Number.MAX_SAFE_INTEGER)) overflowed = true;
        }
        if (overflowed) {
          expect(() => sumSafeCents(values)).toThrow(RangeError);
        } else {
          expect(BigInt(sumSafeCents(values))).toBe(exact);
        }
      },
    });
    expect(() => sumSafeCents([Number.MAX_SAFE_INTEGER, 1])).toThrow(RangeError);
    expect(() => sumSafeCents([0.5])).toThrow(RangeError);

    runProperty<{ cents: number }>({
      name: "roundToWholeDollarsCents rejects results past MAX_SAFE_INTEGER",
      runs: 300,
      baseSeed: 0x5afe_0002,
      generate: (rng) => {
        const offset = rng.int(0, 200);
        const cents = Number.MAX_SAFE_INTEGER - offset;
        return { cents: rng.bool(0.5) ? -cents : cents };
      },
      check: ({ cents }) => {
        const abs = BigInt(Math.abs(cents));
        const rounded = ((abs + 50n) / 100n) * 100n;
        if (rounded > BigInt(Number.MAX_SAFE_INTEGER)) {
          expect(() => roundToWholeDollarsCents(cents)).toThrow(RangeError);
        } else {
          expect(Math.abs(roundToWholeDollarsCents(cents))).toBe(Number(rounded));
        }
      },
    });
    expect(() => roundToWholeDollarsCents(Number.MAX_SAFE_INTEGER)).toThrow(RangeError);

    const w2 = (id: string, cents: number) => ({
      id,
      owner: "primary" as const,
      employer: "E",
      box1WagesCents: cents,
      box2FedWithheldCents: 0,
    });
    for (const roundingMode of ROUNDING_MODES) {
      expect(() => calculateReturn({ taxYear: 2025, roundingMode, w2s: [w2("a", Number.MAX_SAFE_INTEGER), w2("b", 1)] })).toThrow(
        RangeError,
      );
    }

    runProperty<{ wages: number; ubia: number; roundingMode: RoundingMode }>({
      name: "Form 8995-A wage/UBIA limit stays exact at safe-integer extremes",
      runs: 100,
      baseSeed: 0x5afe_0003,
      generate: (rng) => ({
        wages: Number.MAX_SAFE_INTEGER - rng.int(0, 10_000) * 100,
        ubia: Number.MAX_SAFE_INTEGER - rng.int(0, 10_000) * 100,
        roundingMode: rng.pick(ROUNDING_MODES),
      }),
      check: ({ wages, ubia, roundingMode }) => {
        const wholeDollar = roundingMode === "wholeDollar";
        const entered = (v: number): number => (wholeDollar ? roundToWholeDollarsCents(v) : v);
        const huge = (qbiW2WagesCents: number, qbiUbiaCents: number) =>
          calculateReturn({
            taxYear: 2025,
            roundingMode,
            w2s: [w2("w", 80_000_000)],
            scheduleCNetProfitCents: 10_000_000,
            qbiW2WagesCents,
            qbiUbiaCents,
          }).federal;
        const f = huge(entered(wages), entered(ubia));
        const unlimited = huge(900_000_000_000, 0);
        expect(f.qbiDeductionCents).toBe(unlimited.qbiDeductionCents);
        expect(Number.isSafeInteger(f.qbiDeductionCents)).toBe(true);
      },
    });
  });
});
