import { describe, expect, it } from "vitest";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { d } from "../../src/tax/core/index.js";
import { type CapitalLot, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

function makeLot(
  id: string,
  source: "1099-b" | "crypto",
  term: "short" | "long",
  covered: boolean,
  reportedOn1099B: boolean,
  taxYear: number,
  proceedsCents: number,
  costBasisCents: number,
): CapitalLot {
  return {
    id,
    source,
    broker: source === "crypto" ? "Exchange" : "Broker",
    description: source === "crypto" ? "ETH" : "ACME",
    term,
    covered,
    reportedOn1099B,
    dateAcquired: term === "long" ? `${taxYear - 2}-01-15` : `${taxYear}-01-15`,
    dateSold: `${taxYear}-06-15`,
    proceedsCents,
    costBasisCents,
    washSaleDisallowedCents: 0,
  };
}

describe("filing-plan capital gains pluralization and 1099-DA Boxes G–L notes", () => {
  it("pluralizes lot counts cleanly ('1 lot' vs 'N lots') across Boxes A–L", () => {
    runProperty({
      name: "filing-plan-lot-pluralization",
      runs: 36,
      baseSeed: 0x1099_da01,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        source: rng.pick(["1099-b", "crypto"] as const),
        term: rng.pick(["short", "long"] as const),
        covered: rng.bool(0.5),
        reported: rng.bool(0.7),
        count: rng.int(1, 4),
      }),
      check: (c) => {
        const lots = Array.from({ length: c.count }, (_, idx) =>
          makeLot(`lot-${idx}`, c.source, c.term, c.covered, c.reported, c.taxYear, d(2_000 + idx * 100), d(1_500)),
        );
        const draft: TaxReturnInputDraft = {
          taxYear: c.taxYear,
          filingStatus: "single",
          state: "none",
          w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(60_000), box2FedWithheldCents: d(8_000) }],
          capitalLots: lots,
        };
        const input = TaxReturnInputSchema.parse(draft);
        const plan = buildFilingPlan(draft, calculateReturn(input));
        const cap = plan.sections.find((s) => s.id === "capital_gains");
        expect(cap?.present).toBe(true);
        const proceedsItems = (cap?.items ?? []).filter((item) => item.label.endsWith("Proceeds"));
        expect(proceedsItems.length).toBe(1);
        const expectedNoun = c.count === 1 ? "lot" : "lots";
        expect(proceedsItems[0]!.label).toMatch(new RegExp(`^Box [A-L] \\(${c.count} ${expectedNoun}\\) Proceeds$`));
        expect(proceedsItems[0]!.label).not.toContain("(1 lots)");
      },
    });
  });

  it("surfaces 1099-DA and Boxes G–L in title and notes when digital-asset lots are present, and keeps securities-only returns focused on 1099-B", () => {
    runProperty({
      name: "filing-plan-1099da-boxes-g-l-notes",
      runs: 24,
      baseSeed: 0x1099_da02,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        mode: rng.pick(["securities_only", "crypto_only", "mixed"] as const),
        cryptoTerm: rng.pick(["short", "long"] as const),
        cryptoCovered: rng.bool(0.5),
        cryptoReported: rng.bool(0.7),
      }),
      check: (c) => {
        const capitalLots: CapitalLot[] = [];
        if (c.mode === "securities_only" || c.mode === "mixed") {
          capitalLots.push(makeLot("sec-1", "1099-b", "long", true, true, c.taxYear, d(5_000), d(4_000)));
        }
        if (c.mode === "crypto_only" || c.mode === "mixed") {
          capitalLots.push(makeLot("da-1", "crypto", c.cryptoTerm, c.cryptoCovered, c.cryptoReported, c.taxYear, d(3_000), d(2_000)));
        }
        const draft: TaxReturnInputDraft = {
          taxYear: c.taxYear,
          filingStatus: "single",
          state: "none",
          w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(70_000), box2FedWithheldCents: d(9_000) }],
          capitalLots,
        };
        const input = TaxReturnInputSchema.parse(draft);
        const plan = buildFilingPlan(draft, calculateReturn(input));
        const cap = plan.sections.find((s) => s.id === "capital_gains");
        expect(cap?.present).toBe(true);
        const notesText = (cap?.notes ?? []).join("\n");

        if (c.mode === "securities_only") {
          expect(cap?.title).toBe("Capital Gains & Losses (1099-B / Form 8949)");
          expect(notesText).toContain("Box A/D");
          expect(notesText).not.toContain("1099-DA");
          expect(notesText).not.toContain("Boxes G");
        } else {
          expect(cap?.title).toBe("Capital Gains & Losses (1099-B / 1099-DA / Form 8949)");
          expect(notesText).toContain("1099-DA");
          expect(notesText).toContain("Boxes G–L");
          if (c.mode === "crypto_only") {
            expect(notesText).not.toContain("Box A/D");
          } else {
            expect(notesText).toContain("Box A/D");
          }
        }
      },
    });
  });
});
