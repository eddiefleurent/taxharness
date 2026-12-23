import { describe, expect, it } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const wages = (cents: number) => ({ id: "w2", employer: "Synthetic", owner: "primary", box1WagesCents: cents, box2FedWithheldCents: 0 });

const run = (extra: Record<string, unknown>) =>
  calculateReturn({ taxYear: 2025, roundingMode: "cents", state: "none", filingStatus: "single", ...extra } as Parameters<
    typeof calculateReturn
  >[0]).federal;

describe("Schedule 1 additional income and adjustments", () => {
  it("adds additional income and subtracts adjustments one-for-one in AGI", () => {
    runProperty({
      name: "AGI moves by exactly the additional income minus the adjustments",
      runs: 150,
      baseSeed: 0x51_0001,
      generate: (rng) => ({ wage: rng.cents(10_000, 150_000), extra: rng.cents(0, 20_000), adjustment: rng.cents(0, 5_000) }),
      check: ({ wage, extra, adjustment }) => {
        const federal = run({ w2s: [wages(wage)], additionalIncomeCents: extra, adjustmentsToIncomeCents: adjustment });
        expect(federal.agiCents).toBe(wage + extra - adjustment);
      },
    });
  });
});

describe("Form 8960 additional modifications", () => {
  it("reduces net investment income tax by 3.8% of the modification until it exhausts the income", () => {
    runProperty({
      name: "NIIT falls by the rate times the modification",
      runs: 150,
      baseSeed: 0x51_0002,
      generate: (rng) => ({ interestThousands: rng.int(5, 80), modificationThousands: rng.int(0, 120) }),
      check: ({ interestThousands, modificationThousands }) => {
        const base = {
          w2s: [wages(30_000_000)],
          form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: interestThousands * 100_000 }],
        };
        const withMod = run({ ...base, niitAdditionalModificationsCents: modificationThousands * 100_000 });
        const netThousands = Math.max(0, interestThousands - modificationThousands);
        expect(withMod.niitCents).toBe(netThousands * 3_800);
      },
    });
  });

  it("is ignored below the NIIT income threshold", () => {
    expect(run({ w2s: [wages(8_000_000)], niitAdditionalModificationsCents: 500_000 }).niitCents).toBe(0);
  });
});
