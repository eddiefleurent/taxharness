import { describe, expect, it } from "vitest";
import { checkCaseResult, evaluateSyntheticCases, formatSummary, parseJsonl } from "../../scripts/eval/eval-synthetic-colab.js";
import { buildSmokeCases } from "../../scripts/eval/synthetic-colab-cases.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { TaxCalculationResult } from "../../src/tax/results.js";

const lawNames = (violations: { law: string }[]): string[] => violations.map((entry) => entry.law);

describe("synthetic Colab taxpayer invariant runner", () => {
  it("passes every deterministic smoke case through schema, both rounding modes, and reconciliation", () => {
    const cases = buildSmokeCases();
    const summary = evaluateSyntheticCases(cases);

    expect(cases.length).toBeGreaterThanOrEqual(10);
    expect(summary.total).toBe(cases.length);
    expect(summary.schemaPassed).toBe(cases.length);
    expect(summary.schemaFailed).toBe(0);
    expect(summary.centsPassed).toBe(cases.length);
    expect(summary.wholeDollarPassed).toBe(cases.length);
    expect(summary.violations).toEqual([]);
    expect(summary.distinctCombinations).toBeGreaterThanOrEqual(10);
    for (const tag of [
      "w2",
      "1099-int",
      "1099-div",
      "1099-b",
      "1099-nec",
      "1099-r",
      "8863",
      "8962",
      "eic",
      "adoption",
      "hsa",
      "8606",
      "obbba",
      "multi-state",
    ]) {
      expect(summary.coverage[tag]).toBeGreaterThanOrEqual(1);
    }
    expect(formatSummary(summary)).toContain("invariant/reconciliation failures: 0");
  });

  it("reports a deliberately injected schema failure without running the engine", () => {
    const summary = evaluateSyntheticCases([
      { id: "valid", taxInput: buildSmokeCases()[0]!.taxInput },
      { id: "invalid-status", taxInput: { taxYear: 2025, filingStatus: "qss", state: "NC" } },
    ]);

    expect(summary.total).toBe(2);
    expect(summary.schemaPassed).toBe(1);
    expect(summary.schemaFailed).toBe(1);
    expect(summary.centsPassed).toBe(1);
    expect(summary.wholeDollarPassed).toBe(1);
    expect(lawNames(summary.violations)).toContain("schema");
    expect(summary.violations.find((entry) => entry.law === "schema")?.caseId).toBe("invalid-status");
  });

  it("catches injected invariant, reconciliation, and whole-dollar failures", () => {
    const input = TaxReturnInputSchema.parse(buildSmokeCases()[0]!.taxInput);
    const cents = calculateReturn(input);
    const corruptedInvariant: TaxCalculationResult = {
      ...cents,
      invariants: [{ code: "INJECTED_INVARIANT", message: "synthetic test failure" }],
    };
    const invariantViolations = checkCaseResult("injected-invariant", corruptedInvariant);
    expect(lawNames(invariantViolations)).toContain("empty-invariants");

    const corruptedRefund: TaxCalculationResult = {
      ...cents,
      federal: { ...cents.federal, refundOrOwedCents: cents.federal.refundOrOwedCents + 100 },
    };
    const reconciliationViolations = checkCaseResult("injected-refund", corruptedRefund);
    expect(lawNames(reconciliationViolations)).toContain("reconcile-refund");

    const whole = calculateReturn({ ...input, roundingMode: "wholeDollar" });
    const corruptedWhole: TaxCalculationResult = {
      ...whole,
      federal: { ...whole.federal, incomeTaxCents: whole.federal.incomeTaxCents + 1 },
    };
    const wholeViolations = checkCaseResult("injected-whole-dollar", corruptedWhole, "wholeDollar");
    expect(lawNames(wholeViolations)).toContain("whole-dollar-integrality [wholeDollar]");
  });

  it("loads JSONL records and surfaces malformed lines as schema failures", () => {
    const valid = buildSmokeCases()[0]!;
    const parsed = parseJsonl(`${JSON.stringify(valid)}\nnot-json\n`);
    expect(parsed).toHaveLength(2);
    const summary = evaluateSyntheticCases(parsed);
    expect(summary.schemaPassed).toBe(1);
    expect(summary.schemaFailed).toBe(1);
    expect(summary.violations[0]?.law).toBe("schema");
  });
});
