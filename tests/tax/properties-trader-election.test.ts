import { describe, expect, it } from "vitest";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty } from "../helpers/property-harness.js";

const WAGES_CENTS = 15_000_000;
const UNCONFIRMED = "SECTION_475F_ELECTION_NOT_CONFIRMED";

function traderReturn(gainCents: number, traderMtm: Record<string, unknown>) {
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "cents",
    w2s: [{ id: "w", owner: "primary", employer: "Office", box1WagesCents: WAGES_CENTS, box2FedWithheldCents: 0 }],
    traderMtm: {
      ...traderMtm,
      adjustments: [
        { description: "Year-end mark", proceedsCents: Math.max(gainCents, 0), costBasisCents: gainCents < 0 ? -gainCents : 0 },
      ],
    },
  });
}

describe("IRC 475(f) trader election", () => {
  it("counts year-end marks as ordinary income only when the election is marked", () => {
    runProperty({
      name: "marks need an election",
      runs: 40,
      baseSeed: 0x0475_0001,
      generate: (rng) => ({ gainCents: rng.pick([-1, 1]) * rng.cents(1, 60_000), stated: rng.bool() }),
      check: ({ gainCents, stated }) => {
        const unelected = calculateReturn(traderReturn(gainCents, stated ? { hasSection475Election: false } : {}));
        expect(unelected.federal.agiCents).toBe(WAGES_CENTS);
        expect(unelected.federal.traderMtm).toBeUndefined();
        expect(unelected.warnings.filter(({ code }) => code === UNCONFIRMED)).toHaveLength(1);
        const elected = calculateReturn(traderReturn(gainCents, { hasSection475Election: true }));
        expect(elected.federal.agiCents).toBe(WAGES_CENTS + gainCents);
        expect(elected.warnings.some(({ code }) => code === UNCONFIRMED)).toBe(false);
      },
    });
  });

  it("holds the return for review until the election question is settled", () => {
    const input = traderReturn(-5_000_000, {});
    const readiness = filingReadiness(input, calculateReturn(input));
    expect(JSON.stringify(readiness)).toContain(UNCONFIRMED);
    expect(readiness.status).not.toBe("ready");
  });
});
