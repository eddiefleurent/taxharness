import { describe, expect, it } from "vitest";
import { mapToPolicyEngineRich } from "../../scripts/oracles/mapper.js";
import { mapOr40Fields } from "../../src/export/states/or-field-map.js";
import { mapOr40NFields, mapOr40PFields } from "../../src/export/states/pynr-or-field-maps.js";
import { calculateReturn } from "../../src/tax/engine.js";

const base = { state: "OR", filingStatus: "single", taxYear: 2025 } as const;

describe("Oregon 2025 kicker", () => {
  it.each([
    [620000, 612],
    [750000, 740],
    [180000, 178],
    [5000000, 4932],
    [4999900, 4931],
    [0, 0],
  ])("refunds worksheet liability %i", (or2024TaxLiabilityCents, dollars) => {
    const input = { ...base, or2024TaxLiabilityCents };
    const r = calculateReturn(input);
    expect(r.invariants).toEqual([]);
    expect(r.state.refundCents).toBe(dollars * 100);
    const fields = mapOr40Fields(input, r.state, r).text;
    expect(fields["or-40-p5-1"]).toBe(String(dollars));
    expect(fields["or-40-p5-8"]).toBe("0");
    expect(fields["or-40-p5-9"]).toBe(String(dollars));
  });
  it.each([2022, 2023, 2024, 2026] as const)("ignores the 2024 base in %i", (taxYear) => {
    expect(calculateReturn({ ...base, taxYear, or2024TaxLiabilityCents: 620000 }).state).toEqual(
      calculateReturn({ ...base, taxYear }).state,
    );
  });
  it.each(["part_year", "nonresident"] as const)("does not scale the prior year for %s", (residency) => {
    const entry = { state: "OR", residency, apportionmentRatio: 0.5 } as const;
    const input = { ...base, or2024TaxLiabilityCents: 620000, partYearStates: [entry] };
    const r = calculateReturn(input);
    const s = r.stateReturns?.[0] ?? r.state;
    expect(s.refundCents).toBe(61200);
    const part = residency === "part_year";
    const fields = (part ? mapOr40PFields : mapOr40NFields)(input, s, r, entry).text;
    expect(fields[part ? "or-40-p9-3" : "or-40-n-p8-2"]).toBe("612");
  });
  it("overrides the PolicyEngine current-year proxy", () => {
    for (const [input, amount] of [
      [base, 0],
      [{ ...base, or2024TaxLiabilityCents: 620000 }, 6200],
    ] as const) {
      expect(mapToPolicyEngineRich(input, 1)).toMatchObject({
        input: { situation: { tax_units: { filer: { or_tax_before_credits_in_prior_year: { 2025: amount } } } } },
      });
    }
  });
});
