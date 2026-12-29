import { expect, it } from "vitest";
import type { CapitalLot, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

it("conserves both holding periods across 5,000 lots on a multi-state recalculation", () => {
  const totals = { short: { proceeds: 0n, basis: 0n, gain: 0n }, long: { proceeds: 0n, basis: 0n, gain: 0n } };
  const capitalLots = Array.from({ length: 5000 }, (_, i): CapitalLot => {
    const term = i % 3 === 0 ? "long" : "short";
    const basis = 10001 + ((i * 37) % 25000);
    const gain = ((i * 71) % 9001) - 3500;
    const proceeds = basis + gain;
    totals[term].basis += BigInt(basis);
    totals[term].gain += BigInt(gain);
    totals[term].proceeds += BigInt(proceeds);
    return {
      id: `lot-${i}`,
      source: "1099-b",
      broker: "Synthetic",
      description: `Stock ${i}`,
      term,
      covered: i % 2 === 0,
      proceedsCents: proceeds,
      costBasisCents: basis,
      washSaleDisallowedCents: 0,
    };
  });
  const draft: TaxReturnInputDraft = {
    taxYear: 2025,
    filingStatus: "mfj",
    primaryAge: 41,
    spouseAge: 42,
    roundingMode: "cents",
    state: "VA",
    w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: "VA", box1WagesCents: 12000000, box2FedWithheldCents: 1500000 }],
    partYearStates: [
      { state: "VA", residency: "full_year" },
      { state: "NY", residency: "nonresident", stateSourceIncomeCents: 3000000 },
    ],
    capitalLots,
  };
  const first = calculateReturn(draft);
  expect(first.invariants).toEqual([]);
  const start = performance.now();
  const result = calculateReturn({ ...draft, primaryAge: 43 });
  expect(performance.now() - start).toBeLessThan(5000);
  expect(result.invariants).toEqual([]);
  expect(result.stateReturns?.map((row) => row.code).sort()).toEqual(["NY", "VA"]);
  expect(result.federal.scheduleD).toMatchObject({
    shortTermProceedsCents: Number(totals.short.proceeds),
    shortTermBasisCents: Number(totals.short.basis),
    netShortTermGainLossCents: Number(totals.short.gain),
    longTermProceedsCents: Number(totals.long.proceeds),
    longTermBasisCents: Number(totals.long.basis),
    netLongTermGainLossCents: Number(totals.long.gain),
    allowableCapitalGainLossCents: Number(totals.long.gain + totals.short.gain),
  });
}, 20000);
