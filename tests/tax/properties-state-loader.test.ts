import { describe, expect, it } from "vitest";
import { US_STATE_CODES } from "../../src/tax/core/schemas.js";
import { calculateReturnWithState } from "../../src/tax/core-engine.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { CALCULATED_STATES } from "../../src/tax/states/index.js";
import { getLoadedStateModule, loadStateModule } from "../../src/tax/states/loader.js";
import { makeRandomReturn, runProperty } from "../helpers/property-harness.js";

describe("Async state module loader parity", () => {
  it("loads every calculated state module and matches synchronous calculateReturn", async () => {
    for (const code of [...CALCULATED_STATES, "NH", "WA"] as const) {
      const mod = await loadStateModule(code);
      expect(mod).toEqual(expect.objectContaining({ code }));
      expect(getLoadedStateModule(code)).toBe(mod);
    }

    expect(await loadStateModule("none")).toBeUndefined();
    expect(getLoadedStateModule("none")).toBeUndefined();

    runProperty({
      name: "SL-1 Async Loader Matches Sync Engine",
      runs: 120,
      baseSeed: 0x51_0001,
      generate: (rng) => ({ ...makeRandomReturn(rng), state: rng.pick(US_STATE_CODES) }),
      check: (input) => {
        const sync = calculateReturn(input);
        const asyncLoaded = calculateReturnWithState(input, getLoadedStateModule);
        expect(asyncLoaded).toEqual(sync);
      },
    });
  });

  it("preserves WA and NH special-rule warnings when included as part-year states with a different primary state", async () => {
    await Promise.all([loadStateModule("CA"), loadStateModule("WA"), loadStateModule("NH")]);
    const waPartYear = {
      taxYear: 2024 as const,
      filingStatus: "single" as const,
      state: "CA" as const,
      partYearStates: [
        { state: "CA" as const, residency: "part_year" as const, apportionmentRatio: 0.5 },
        { state: "WA" as const, residency: "part_year" as const, apportionmentRatio: 0.5 },
      ],
      capitalLots: [
        {
          id: "lot-1",
          source: "1099-b" as const,
          broker: "Fidelity",
          description: "Index ETF",
          dateAcquired: "2020-01-01",
          dateSold: "2024-06-01",
          proceedsCents: 60_000_000,
          costBasisCents: 10_000_000,
          term: "long" as const,
        },
      ],
    };
    const waSync = calculateReturn(waPartYear);
    const waAsync = calculateReturnWithState(waPartYear, getLoadedStateModule);
    expect(waAsync).toEqual(waSync);
    expect(waSync.stateReturns?.find((r) => r.code === "WA")?.warnings.some((w) => w.code === "WA_CAPITAL_GAINS_EXCISE_TAX")).toBe(true);

    const nhPartYear = {
      taxYear: 2024 as const,
      filingStatus: "single" as const,
      state: "CA" as const,
      partYearStates: [
        { state: "CA" as const, residency: "part_year" as const, apportionmentRatio: 0.5 },
        { state: "NH" as const, residency: "part_year" as const, apportionmentRatio: 0.5 },
      ],
      form1099Ints: [{ id: "int-1", payer: "Muni Fund", box1InterestCents: 500_000, box8TaxExemptInterestCents: 200_000 }],
    };
    const nhSync = calculateReturn(nhPartYear);
    const nhAsync = calculateReturnWithState(nhPartYear, getLoadedStateModule);
    expect(nhAsync).toEqual(nhSync);
    expect(nhSync.stateReturns?.find((r) => r.code === "NH")?.warnings.some((w) => w.code === "NH_INTEREST_DIVIDENDS_TAX")).toBe(true);
  });
});
