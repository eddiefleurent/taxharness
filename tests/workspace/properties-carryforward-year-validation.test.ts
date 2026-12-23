import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { applyCarryforwardFileTexts, importCarryforwardJson } from "../../src/workspace/carryforward.js";

const TARGET_YEARS: readonly TaxYear[] = [2023, 2024, 2025, 2026];

function baseInput(taxYear: TaxYear): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: "single",
    state: "none",
    roundingMode: "cents",
    w2s: [],
    form1099Ints: [],
    form1099Divs: [],
    capitalLots: [],
  };
}

describe("Round 4 carryforward year validation", () => {
  it("rejects mismatched priorTaxYear JSON and accepts the matching prior year", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TARGET_YEARS),
        fc.integer({ min: 2020, max: 2026 }),
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.boolean(),
        (taxYear, wrongYear, lossCents, useWrongYear) => {
          if (useWrongYear && wrongYear === taxYear - 1) return;
          const priorTaxYear = useWrongYear ? wrongYear : taxYear - 1;
          const payload = JSON.stringify({ schemaVersion: 1, priorTaxYear, shortTermLossCarryforwardCents: lossCents });
          const existing = baseInput(taxYear);
          const imported = importCarryforwardJson(existing, payload);
          if (useWrongYear) {
            const expected = `Expected a ${taxYear - 1} carryforward JSON; got ${priorTaxYear}`;
            expect(imported).toEqual({ ok: false, error: expected });
            const batch = applyCarryforwardFileTexts(existing, existing, [{ name: "carryforward.json", text: payload }]);
            expect(batch.ok).toBe(false);
            if (!batch.ok) expect(batch.message).toContain(expected);
            return;
          }
          expect(imported.ok).toBe(true);
          if (!imported.ok) return;
          expect(imported.nextInput.priorShortTermLossCarryforwardCents).toBe(lossCents);
        },
      ),
      { numRuns: 40 },
    );
  });
});
