import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchToolCall, MCP_TOOLS } from "../../src/mcp/core/tools.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";

function responseText(result: ReturnType<typeof dispatchToolCall>): string {
  const text = result.content[0]?.text;
  if (typeof text !== "string") throw new Error("Missing tool response text");
  return text;
}

function responseJson<T>(result: ReturnType<typeof dispatchToolCall>): T {
  return JSON.parse(responseText(result)) as T;
}

function realisticInput(variant: number): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "NC",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w2-primary",
        owner: "primary",
        employer: "Regional Employer Inc",
        state: "NC",
        box1WagesCents: 9_500_000 + variant * 10_000,
        box2FedWithheldCents: 1_800_000 + variant * 2_000,
        box16StateWagesCents: 9_500_000 + variant * 10_000,
        box17StateWithheldCents: 450_000 + variant * 500,
      },
      {
        id: "w2-second",
        owner: "primary",
        employer: "Community Clinic",
        state: "NC",
        box1WagesCents: 1_250_000,
        box2FedWithheldCents: 110_000,
        box16StateWagesCents: 1_250_000,
        box17StateWithheldCents: 55_000,
      },
    ],
    form1099Ints: [
      { id: "int-1", payer: "Local Credit Union", box1InterestCents: 250_000 + variant * 100, box3UsTreasuryInterestCents: 100_000 },
    ],
    form1099Divs: [
      {
        id: "div-1",
        payer: "Index Fund Broker",
        box1aOrdinaryDividendsCents: 180_000 + variant * 50,
        box1bQualifiedDividendsCents: 140_000,
      },
    ],
    capitalLots: [
      {
        id: "lot-1",
        source: "1099-b",
        broker: "Index Fund Broker",
        description: "TOTAL MARKET ETF",
        term: "long",
        covered: true,
        dateAcquired: "2023-04-10",
        dateSold: "2025-06-15",
        proceedsCents: 820_000,
        costBasisCents: 600_000,
      },
    ],
  };
}

describe("MCP compact payloads and line-filtered receipts", () => {
  it("minifies JSON text responses without changing parsed content or structured content", () => {
    const result = dispatchToolCall("taxharness_template", { state: "NC", includeExamples: false });
    const text = responseText(result);
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const pretty = JSON.stringify(parsed, null, 2);
    expect(parsed).toEqual(JSON.parse(pretty));
    expect(result.structuredContent).toEqual(parsed);
    expect(Buffer.byteLength(text)).toBeLessThan(Buffer.byteLength(pretty));
    expect(text).not.toContain('\n  "');
  });

  it("keeps every filing plan compact projection under 6,144 bytes with all blockers, warnings and totals intact", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 9 }), (variant) => {
        for (const roundingMode of ["wholeDollar", "cents"] as const) {
          const input = { ...realisticInput(variant), roundingMode };
          const full = responseJson<Record<string, unknown>>(dispatchToolCall("taxharness_filing_plan", { input }));
          const compactResult = dispatchToolCall("taxharness_filing_plan", { input, compact: true });
          const compactText = responseText(compactResult);
          const compact = JSON.parse(compactText) as Record<string, unknown>;
          expect(Buffer.byteLength(compactText)).toBeLessThanOrEqual(6_144);
          expect(Buffer.byteLength(compactText)).toBeLessThan(
            Buffer.byteLength(responseText(dispatchToolCall("taxharness_filing_plan", { input }))),
          );
          expect(compact.readinessStatus).toBe(full.readinessStatus);
          expect(compact.readyToFile).toBe(full.readyToFile);
          expect(compact.blockingReasons).toEqual(full.blockingReasons);
          expect(compact.manualSteps).toEqual(full.manualSteps);
          expect(compact.warnings).toEqual(full.warnings);
          expect(compact.expectedTotals).toEqual(full.expectedTotals);
          expect(compact.taxYear).toBe(full.taxYear);
          expect(compact.filingStatus).toBe(full.filingStatus);
          expect(compact.compact).toBe(true);
          expect(Array.isArray(compact.options) && compact.options.length > 0).toBe(true);
          expect(Array.isArray(compact.sections) && compact.sections.length > 0).toBe(true);
          expect(compactResult.structuredContent).toEqual(compact);
        }
      }),
      { numRuns: 8 },
    );
  });

  it("advertises string line selectors and exact reconciliation", () => {
    expect(MCP_TOOLS.find((tool) => tool.name === "taxharness_receipts")?.inputSchema).toMatchObject({
      properties: { lines: { type: "array", items: { type: "string" } } },
    });
    expect(MCP_TOOLS.find((tool) => tool.name === "taxharness_reconcile_external")?.description).toContain("0 for exact");
    expect(dispatchToolCall("taxharness_receipts", { input: realisticInput(0), lines: [11, 15] }).isError).toBe(true);
  });

  it.each(["34", "37", "34 / 37", "f1040.34", "f1040.37", "f1040.34_or_37"])("returns the zero balance for %s", (line) => {
    const input = { taxYear: 2025, filingStatus: "single", state: "none" };
    const result = dispatchToolCall("taxharness_receipts", { input, lines: [line] });
    expect(result.structuredContent).toMatchObject({ receipts: [{ id: "f1040.34_or_37", line: "34 / 37", amountCents: 0 }] });
  });

  it.each([
    ["NC", "CA"],
    ["CA", "NC"],
  ])("keeps provisional rules and filing order for %s and %s", (first, second) => {
    const input = {
      taxYear: 2026,
      filingStatus: "single",
      partYearStates: [first, second].map((state) => ({
        state,
        residency: "part_year",
        residentDays: 180,
        stateSourceIncomeCents: 100_000,
      })),
    };
    const full = dispatchToolCall("taxharness_filing_plan", { input }).structuredContent;
    const result = dispatchToolCall("taxharness_filing_plan", { input, compact: true });
    expect(Buffer.byteLength(responseText(result))).toBeLessThanOrEqual(6_144);
    expect(full?.exportReadiness2026).toMatchObject({
      provisionalStateParams: expect.arrayContaining([expect.objectContaining({ state: "CA" })]),
    });
    expect(result.structuredContent?.exportReadiness2026).toEqual(full?.exportReadiness2026);
    expect(result.structuredContent?.sections).toContainEqual(
      expect.objectContaining({ id: "states", notes: [expect.stringContaining("before your resident")] }),
    );
  });

  it("filters receipts by line and receipt id while preserving exact citations and formulas", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 7 }), (variant) => {
        const input = realisticInput(variant);
        const fullResult = dispatchToolCall("taxharness_receipts", { input });
        const fullText = responseText(fullResult);
        const full = JSON.parse(fullText) as {
          schemaVersion: string;
          taxYear: number;
          receipts: Array<{ id: string; line: string; citation: string; steps: unknown[] }>;
        };
        const line1z = full.receipts.find((receipt) => receipt.line === "1z");
        if (!line1z) throw new Error("Missing line 1z receipt");
        const filteredResult = dispatchToolCall("taxharness_receipts", { input, lines: ["1z"] });
        const filteredText = responseText(filteredResult);
        const filtered = JSON.parse(filteredText) as typeof full;
        expect(filtered.schemaVersion).toBe(full.schemaVersion);
        expect(filtered.taxYear).toBe(full.taxYear);
        expect(filtered.receipts).toHaveLength(1);
        expect(filtered.receipts[0]).toEqual(line1z);
        expect(filtered.receipts[0]?.citation).toBe(line1z.citation);
        expect(filtered.receipts[0]?.steps).toEqual(line1z.steps);
        expect(1 - Buffer.byteLength(filteredText) / Buffer.byteLength(fullText)).toBeGreaterThanOrEqual(0.7);

        const byId = responseJson<typeof full>(dispatchToolCall("taxharness_receipts", { input, lines: ["f1040.1z"] }));
        expect(byId.receipts).toEqual([line1z]);

        const multi = responseJson<typeof full>(
          dispatchToolCall("taxharness_receipts", { input: { ...input, roundingMode: "cents" }, lines: ["1z", "9", "11"] }),
        );
        const fullCents = responseJson<typeof full>(
          dispatchToolCall("taxharness_receipts", { input: { ...input, roundingMode: "cents" } }),
        );
        expect(multi.receipts).toEqual(fullCents.receipts.filter((receipt) => ["1z", "9", "11"].includes(receipt.line)));
        expect(full.receipts.length).toBeGreaterThan(1);
      }),
      { numRuns: 6 },
    );
  });
});
