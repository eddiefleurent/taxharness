import { describe, expect, it } from "vitest";
import type { TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];

function mfs8396(ownershipSharePercent?: number, taxYear: TaxYear = 2025) {
  return calculateReturn({
    taxYear,
    filingStatus: "mfs",
    roundingMode: "cents",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
    form8396: {
      mortgageInterestPaidCents: 1_000_000,
      certificateCreditRatePercent: 25,
      ...(ownershipSharePercent !== undefined ? { ownershipSharePercent } : {}),
    },
  });
}

describe("property: Form 8396 MFS high-rate $2,000 cap allocated by ownership share", () => {
  it("defaults MFS sole owners to $2,000 across all supported years and allocates by ownership share at 100%, 75%, and 50%", () => {
    for (const year of YEARS) {
      const def = mfs8396(undefined, year);
      expect(def.invariants).toEqual([]);
      expect(def.federal.individualBreaks!.form8396!.currentYearCreditCents).toBe(200_000);
    }
    const cases: Array<[number, number]> = [
      [100, 200_000],
      [75, 150_000],
      [50, 100_000],
    ];
    for (const [share, expected] of cases) {
      const result = mfs8396(share);
      expect(result.invariants).toEqual([]);
      const f8396 = result.federal.individualBreaks?.form8396;
      expect(f8396 === undefined).toBe(false);
      expect(f8396!.highRateCapCents).toBe(expected);
      expect(f8396!.currentYearCreditCents).toBe(expected);
    }
  });

  it("never exceeds the ownership-share allocation of the $2,000 cap for any share and high rate", () => {
    runProperty({
      name: "form-8396-mfs-high-rate-cap",
      runs: 60,
      baseSeed: 0x8396_0007,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        interestCents: rng.int(5_000, 30_000) * 100,
        ratePercent: rng.int(21, 50),
        ownershipSharePercent: rng.int(1, 100),
      }),
      check: (c) => {
        const result = calculateReturn({
          taxYear: c.taxYear,
          filingStatus: "mfs",
          roundingMode: "cents",
          state: "none",
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 15_000_000, box2FedWithheldCents: 0 }],
          form8396: {
            mortgageInterestPaidCents: c.interestCents,
            certificateCreditRatePercent: c.ratePercent,
            ownershipSharePercent: c.ownershipSharePercent,
          },
        });
        expect(result.invariants).toEqual([]);
        const f8396 = result.federal.individualBreaks!.form8396!;
        expect(f8396.highRateCapCents).toBeLessThanOrEqual(200_000);
        expect(f8396.currentYearCreditCents).toBeLessThanOrEqual(200_000);
        expect(f8396.currentYearCreditCents).toBeLessThanOrEqual(f8396.highRateCapCents);
      },
    });
  });
});
