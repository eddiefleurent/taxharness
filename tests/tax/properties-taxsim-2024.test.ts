import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compareTaxsim, parseTaxsimOutput, taxHarnessExpectation } from "../../scripts/taxsim/compare.js";
import { formatTaxsimCsv, mapToTaxsim } from "../../scripts/taxsim/mapper.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const fixture = (name: string): string => readFileSync(new URL(`../fixtures/taxsim/2024-${name}.txt`, import.meta.url), "utf8");

const drafts: TaxReturnInputDraft[] = [
  {
    taxYear: 2024,
    filingStatus: "single",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Synthetic", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
  },
  {
    taxYear: 2024,
    filingStatus: "mfj",
    state: "PA",
    w2s: [{ id: "w1", owner: "primary", employer: "Synthetic", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
  },
];

describe("TAXSIM 2024 beta cached differential", () => {
  it("maps the cached inputs and agrees on federal and Pennsylvania tax", () => {
    const rows = drafts.map((draft, i) => {
      const mapping = mapToTaxsim(draft, i + 1);
      if (!mapping.eligible) throw new Error(mapping.reason);
      return mapping.row;
    });
    expect(formatTaxsimCsv(rows)).toBe(fixture("input"));
    const output = parseTaxsimOutput(fixture("output"));
    expect(output.errors).toEqual([]);
    const comparison = compareTaxsim(
      output.rows,
      drafts.map((draft, i) => taxHarnessExpectation(i + 1, calculateReturn(draft))),
    );
    expect(comparison.compared).toBe(2);
    expect(comparison.missing).toEqual([]);
    expect(comparison.unexpected).toEqual([]);
    expect(comparison.divergences).toEqual([]);
  });
});
