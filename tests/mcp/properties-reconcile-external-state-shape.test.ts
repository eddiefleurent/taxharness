import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchFilingToolCall } from "../../src/mcp/core/filing-tools.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const input: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  state: "NC",
  roundingMode: "wholeDollar",
  federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
  w2s: [
    {
      id: "w",
      owner: "primary",
      employer: "Synthetic Co",
      box1WagesCents: 7_200_000,
      box2FedWithheldCents: 900_000,
      state: "NC",
      box16StateWagesCents: 7_200_000,
      box17StateWithheldCents: 300_000,
    },
  ],
};

function reconcile(stateBalance: Record<string, number>) {
  const { federal, state } = calculateReturn(input);
  const result = dispatchFilingToolCall("taxharness_reconcile_external", {
    input,
    external: {
      federal: {
        agiCents: federal.agiCents,
        taxableIncomeCents: federal.taxableIncomeCents,
        totalTaxCents: federal.totalTaxCents,
        refundOrOwedCents: federal.refundOrOwedCents,
      },
      states: [{ code: "NC", totalTaxCents: state.totalTaxCents, ...stateBalance }],
    },
  });
  const text = result?.content[0]?.text ?? "{}";
  return { isError: result?.isError, error: (JSON.parse(text) as { error?: string }).error };
}

const positive = fc.integer({ min: 1, max: 500_000 });
const signed = fc.integer({ min: -500_000, max: 500_000 });
const half = fc.tuple(fc.constantFrom("refundCents", "amountOwedCents"), fc.integer({ min: 0, max: 500_000 }));

describe("reconcile_external state balance shape", () => {
  it("rejects half of the refund/owed pair alongside a signed balance", async () => {
    await fc.assert(
      fc.property(half, signed, ([field, cents], refundOrOwedCents) => {
        const result = reconcile({ refundOrOwedCents, [field]: cents });
        expect(result.isError).toBe(true);
        expect(result.error).toContain("external.states.0 must provide refundCents and amountOwedCents together");
      }),
      { numRuns: 30, seed: 11 },
    );
  });

  it("rejects half of the refund/owed pair on its own", async () => {
    await fc.assert(
      fc.property(half, ([field, cents]) => {
        const result = reconcile({ [field]: cents });
        expect(result.isError).toBe(true);
        expect(result.error).toContain("external.states.0 must provide refundCents and amountOwedCents together");
      }),
      { numRuns: 30, seed: 12 },
    );
  });

  it("rejects a state that is both refunded and owing, even when the net agrees", async () => {
    await fc.assert(
      fc.property(positive, positive, fc.boolean(), (refundCents, amountOwedCents, includeNet) => {
        const result = reconcile({
          refundCents,
          amountOwedCents,
          ...(includeNet ? { refundOrOwedCents: refundCents - amountOwedCents } : {}),
        });
        expect(result.isError).toBe(true);
        expect(result.error).toContain("external.states.0 cannot have both positive refundCents and positive amountOwedCents");
      }),
      { numRuns: 30, seed: 13 },
    );
  });
});
