import { describe, expect, it } from "vitest";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

function ncReturn(payments: Partial<TaxReturnInputDraft>): TaxReturnInputDraft {
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "NC",
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w2",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: 5_000_000,
        box2FedWithheldCents: 600_000,
        state: "NC",
        box16StateWagesCents: 5_000_000,
        box17StateWithheldCents: 150_000,
      },
    ],
    ...payments,
  });
}

function ncPaymentRows(payments: Partial<TaxReturnInputDraft>) {
  const input = ncReturn(payments);
  const sections = buildFilingPlan(input, calculateReturn(input)).sections;
  const paymentSection = sections.find((section) => section.id === "estimated_payments");
  return (paymentSection?.items ?? []).filter((item) => item.label === "NC estimated tax payments");
}

describe("filing plan NC estimated payments", () => {
  it("lists state-map-only NC estimated payments", () => {
    runProperty({
      name: "state map only NC estimated payments",
      runs: 80,
      baseSeed: 0x62_0001,
      generate: (rng) => ({ paymentCents: rng.int(0, 900_000) }),
      check: ({ paymentCents }) => {
        const rows = ncPaymentRows({ stateEstimatedPaymentsCents: { NC: paymentCents } });
        if (paymentCents > 0) {
          expect(rows).toEqual([{ label: "NC estimated tax payments", amountCents: paymentCents, amountUsd: expect.any(String) }]);
        } else {
          expect(rows).toEqual([]);
        }
      },
    });
  });

  it("prefers the state-map NC payment when the legacy field is also set", () => {
    runProperty({
      name: "state map overrides legacy NC estimated payments",
      runs: 80,
      baseSeed: 0x62_0002,
      generate: (rng) => ({ legacyCents: rng.int(1, 900_000), mapCents: rng.int(1, 900_000) }),
      check: ({ legacyCents, mapCents }) => {
        const rows = ncPaymentRows({ ncEstimatedPaymentsCents: legacyCents, stateEstimatedPaymentsCents: { NC: mapCents } });
        expect(rows).toEqual([{ label: "NC estimated tax payments", amountCents: mapCents, amountUsd: expect.any(String) }]);
      },
    });
  });
});
