import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { getMcpPrompt } from "../../src/mcp/core/prompts.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";

interface Receipt {
  id: string;
  line: string;
  label: string;
  amountCents: number;
  citation: string;
  evidenceTier: string;
  steps?: unknown[];
  inputs?: unknown[];
}

interface Payload {
  receipts: Receipt[];
  totals: Record<string, number>;
  omittedCount: number;
  availableLines: string[];
  hint: string;
}

function call(args: Record<string, unknown>) {
  const result = dispatchToolCall("taxharness_receipts", args);
  const text = result.content[0]?.text ?? "";
  if (result.isError) throw new Error(text);
  return { payload: JSON.parse(text) as Payload, bytes: Buffer.byteLength(text) };
}

const returns = fc
  .record({
    taxYear: fc.constantFrom(2024, 2025, 2026),
    filingStatus: fc.constantFrom("single", "mfj", "hoh"),
    state: fc.constantFrom("CA", "NC", "NY", "TX", "PA"),
    wages: fc.integer({ min: 0, max: 40_000_000 }),
    withheld: fc.integer({ min: 0, max: 8_000_000 }),
    businessProfit: fc.constantFrom(0, 2_500_000),
  })
  .map(({ taxYear, filingStatus, state, wages, withheld, businessProfit }) => ({
    taxYear,
    filingStatus,
    state,
    scheduleCNetProfitCents: businessProfit,
    w2s: [{ id: "w2-1", owner: "primary", employer: "Synthetic Employer", box1WagesCents: wages, box2FedWithheldCents: withheld }],
  }));

describe("taxharness_receipts compact default", () => {
  it("shrinks the default payload while preserving headline totals and listing every omitted receipt", async () => {
    await fc.assert(
      fc.property(returns, (input) => {
        const compact = call({ input });
        const full = call({ input, includeAll: true });
        const calculated = dispatchToolCall("taxharness_calculate", { input }).structuredContent as {
          federal: Record<string, number>;
          states: { code: string; totalTaxCents: number }[];
        };
        expect(compact.bytes).toBeLessThanOrEqual(full.bytes * 0.4);
        for (const key of Object.keys(compact.payload.totals)) expect(compact.payload.totals[key]).toBe(calculated.federal[key]);
        expect(Object.keys(compact.payload.totals)).toHaveLength(7);
        for (const state of calculated.states.filter((entry) => entry.totalTaxCents !== 0)) {
          expect(compact.payload.receipts.find((receipt) => receipt.id === `state.${state.code}`)?.amountCents).toBe(state.totalTaxCents);
        }
        const incomeTaxCents = calculated.federal.incomeTaxCents ?? 0;
        expect(compact.payload.receipts.find((receipt) => receipt.id === "f1040.16")?.amountCents).toBe(
          incomeTaxCents === 0 ? undefined : incomeTaxCents,
        );
        expect(compact.payload.receipts.filter((receipt) => receipt.amountCents === 0)).toEqual([]);
        const listed = [...compact.payload.receipts.map((receipt) => receipt.id), ...compact.payload.availableLines];
        expect(listed.sort()).toEqual(full.payload.receipts.map((receipt) => receipt.id).sort());
        expect(compact.payload.omittedCount).toBe(compact.payload.availableLines.length);
        expect(compact.payload.hint).toContain("includeAll: true");
      }),
      { numRuns: 20 },
    );
  });

  it("selects the state receipt by state code or receipt id", () => {
    const input = {
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Synthetic Employer", box1WagesCents: 9_000_000, box2FedWithheldCents: 0 }],
    };
    for (const selector of ["CA", "state.CA"]) {
      expect(call({ input, lines: [selector] }).payload.receipts.map((receipt) => receipt.id)).toEqual(["state.CA"]);
    }
  });

  it("tells cross-check prompts how to retrieve receipts omitted from the default", () => {
    for (const name of ["cross_check_1040", "second_opinion_reconcile"]) {
      const result = getMcpPrompt(name, {});
      if (!result.ok) throw new Error(result.error);
      const text = result.prompt.messages.map((entry) => entry.content.text).join("\n");
      expect(text).toContain("lines: [...]");
      expect(text).toContain("includeAll: true");
    }
  });

  it("returns the full receipt for any listed line", async () => {
    await fc.assert(
      fc.property(returns, (input) => {
        const compact = call({ input }).payload;
        const full = call({ input, includeAll: true }).payload;
        for (const id of [...compact.availableLines, ...compact.receipts.map((receipt) => receipt.id)]) {
          const compactLine = call({ input, lines: [id] }).payload;
          expect(compactLine.receipts).toEqual(
            full.receipts
              .filter((receipt) => receipt.id === id)
              .map(({ id, line, label, amountCents, citation, evidenceTier }) => ({
                id,
                line,
                label,
                amountCents,
                citation,
                evidenceTier,
              })),
          );
          expect(call({ input, lines: [id], detail: "full" }).payload.receipts).toEqual(
            full.receipts.filter((receipt) => receipt.id === id),
          );
        }
      }),
      { numRuns: 8 },
    );
  });

  it("returns the complete unsummarized bundle for includeAll and keeps false equal to the default", async () => {
    await fc.assert(
      fc.property(returns, (input) => {
        const full = call({ input, includeAll: true }).payload;
        expect(Object.keys(full).sort()).toEqual(["filingStatus", "receipts", "roundingMode", "schemaVersion", "taxYear"]);
        for (const receipt of full.receipts) {
          expect(Array.isArray(receipt.steps)).toBe(true);
          expect(Array.isArray(receipt.inputs)).toBe(true);
        }
        expect(call({ input, includeAll: false }).payload).toEqual(call({ input }).payload);
      }),
      { numRuns: 8 },
    );
  });

  it("rejects a non-boolean includeAll", async () => {
    const input = { taxYear: 2025, filingStatus: "single", w2s: [] };
    for (const includeAll of ["true", 1, null, {}]) {
      const result = dispatchToolCall("taxharness_receipts", { input, includeAll });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("includeAll must be a boolean");
    }
  });
});
