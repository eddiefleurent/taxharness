import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchCrossCheck } from "../../src/mcp/core/cross-check-tool.js";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { parseFiled1040LinesFromText } from "../../src/tax/index.js";

const dollars = (amount: number): number => amount * 100;
const money = (cents: number): string => (cents / 100).toFixed(2);

function ok<T>(result: McpToolCallResult): T {
  expect(result.isError, result.content[0]?.text).toBeUndefined();
  return JSON.parse(result.content[0]?.text ?? "{}") as T;
}

function oracle12fCents(filingStatus: FilingStatus, agiDollars: number, cashCents: number): number {
  const capCents = filingStatus === "mfj" ? 200_000 : 100_000;
  const agiLimitCents = agiDollars * 60;
  return Math.min(cashCents, capCents, agiLimitCents);
}

function base2026Return(filingStatus: FilingStatus, wagesDollars: number, extra?: Partial<TaxReturnInputDraft>): TaxReturnInputDraft {
  return {
    taxYear: 2026,
    filingStatus,
    state: "none",
    roundingMode: "cents",
    w2s: [{ id: "w2-1", owner: "primary", employer: "Synthetic Co", box1WagesCents: dollars(wagesDollars), box2FedWithheldCents: 0 }],
    ...extra,
  };
}

interface SecondOpinionPayload {
  compared: number;
  differences: number;
  rows: Array<{
    form: string;
    line: string | null;
    status: string;
    filedCents: number;
    workspaceCents: number | null;
    replayCents: number | null;
    deltaCents: number | null;
  }>;
}

interface CrossCheckPayload {
  rows: Array<{ line: string; taxHarnessCents: number; filedCents: number | null; diffCents: number | null; status: string }>;
  missingLines: string[];
  summary: { matchedCount: number; mismatchCount: number; missingCount: number };
}

interface ExplainLinePayload {
  line: { form: string; line: string; amountCents: number; given: Array<{ source: string; amountCents?: number }> };
}

describe("TY2026 line 12f second opinion, cross-check, and explain_line provenance", () => {
  it("compares TY2026 Form 1040 line 12f in taxharness_second_opinion across match, computation disagreement, and input mismatch", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("single" as const, "mfj" as const, "hoh" as const, "mfs" as const),
        fc.integer({ min: 500, max: 60_000 }),
        fc.integer({ min: 100, max: 3_000 }),
        fc.integer({ min: 1, max: 50_000 }),
        fc.boolean(),
        (filingStatus, wagesDollars, cashDollars, deltaCents, viaScheduleA) => {
          const cashCents = dollars(cashDollars);
          const expected = oracle12fCents(filingStatus, wagesDollars, cashCents);
          const input = base2026Return(
            filingStatus,
            wagesDollars,
            viaScheduleA
              ? { scheduleA: { charitableCashCents: cashCents } }
              : { obbbDeductions: { nonItemizerCharitableCashCents: cashCents } },
          );

          const matched = ok<SecondOpinionPayload>(
            dispatchReasoningTool("taxharness_second_opinion", {
              input,
              packet: { taxYear: 2026, input, inputsConfirmed: true, lines: [{ form: "Form 1040", line: "12f", amountCents: expected }] },
            }),
          );
          expect(matched.compared).toBe(1);
          expect(matched.differences).toBe(0);
          expect(matched.rows).toEqual([
            expect.objectContaining({
              form: "Form 1040",
              line: "12f",
              status: "match",
              filedCents: expected,
              workspaceCents: expected,
              replayCents: expected,
              deltaCents: 0,
            }),
          ]);

          const disagreed = ok<SecondOpinionPayload>(
            dispatchReasoningTool("taxharness_second_opinion", {
              input,
              packet: {
                taxYear: 2026,
                input,
                inputsConfirmed: true,
                lines: [{ form: "Form 1040", line: "12f", amountCents: expected + deltaCents }],
              },
            }),
          );
          expect(disagreed.compared).toBe(1);
          expect(disagreed.differences).toBe(1);
          expect(disagreed.rows).toEqual([
            expect.objectContaining({
              form: "Form 1040",
              line: "12f",
              status: "computation_disagreement",
              filedCents: expected + deltaCents,
              workspaceCents: expected,
              replayCents: expected,
              deltaCents: -deltaCents,
            }),
          ]);

          const zeroInput = base2026Return(filingStatus, wagesDollars);
          const inputMismatch = ok<SecondOpinionPayload>(
            dispatchReasoningTool("taxharness_second_opinion", {
              input,
              packet: {
                taxYear: 2026,
                input: zeroInput,
                inputsConfirmed: true,
                lines: [{ form: "Form 1040", line: "12f", amountCents: 0 }],
              },
            }),
          );
          expect(inputMismatch.compared).toBe(1);
          expect(inputMismatch.rows[0]).toMatchObject({
            form: "Form 1040",
            line: "12f",
            status: expected === 0 ? "match" : "input_mismatch",
            filedCents: 0,
            workspaceCents: expected,
            replayCents: 0,
            deltaCents: expected,
          });
        },
      ),
      { numRuns: 30, seed: 20261201 },
    );
  });

  it("keeps line 12f non-comparable in taxharness_second_opinion for pre-2026 tax years", () => {
    fc.assert(
      fc.property(fc.constantFrom(2024 as const, 2025 as const), fc.integer({ min: 100, max: 100_000 }), (taxYear, amountCents) => {
        const input = { ...base2026Return("single", 50_000), taxYear };
        const payload = ok<SecondOpinionPayload>(
          dispatchReasoningTool("taxharness_second_opinion", {
            input,
            packet: { taxYear, lines: [{ form: "Form 1040", line: "12f", amountCents }] },
          }),
        );
        expect(payload.compared).toBe(0);
        expect(payload.rows[0]).toMatchObject({ line: null, status: "not_compared", workspaceCents: null });
      }),
      { numRuns: 10, seed: 20251201 },
    );
  });

  it("includes line 12f in TY2026 cross_check missingLines, structured filedLines, and filedText parsing", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("single" as const, "mfj" as const, "hoh" as const, "mfs" as const),
        fc.integer({ min: 500, max: 60_000 }),
        fc.integer({ min: 100, max: 3_000 }),
        fc.integer({ min: 101, max: 50_000 }),
        (filingStatus, wagesDollars, cashDollars, mismatchDelta) => {
          const cashCents = dollars(cashDollars);
          const expected = oracle12fCents(filingStatus, wagesDollars, cashCents);
          const input = base2026Return(filingStatus, wagesDollars, { obbbDeductions: { nonItemizerCharitableCashCents: cashCents } });

          const missing = ok<CrossCheckPayload>(dispatchCrossCheck({ input, filedLines: {} }));
          expect(missing.missingLines).toContain("12f");

          const full = ok<CrossCheckPayload>(dispatchCrossCheck({ input, filedLines: {}, includeAll: true }));
          expect(full.rows.find((row) => row.line === "12f")).toMatchObject({
            line: "12f",
            taxHarnessCents: expected,
            filedCents: null,
            status: "missing",
          });

          const matched = ok<CrossCheckPayload>(dispatchCrossCheck({ input, filedLines: { "12f": expected } }));
          expect(matched.rows).toEqual([
            expect.objectContaining({ line: "12f", taxHarnessCents: expected, filedCents: expected, diffCents: 0, status: "match" }),
          ]);
          expect(matched.missingLines).not.toContain("12f");

          const mismatched = ok<CrossCheckPayload>(
            dispatchCrossCheck({ input, filedLines: { line12fNonItemizerCharitableCents: expected + mismatchDelta } }),
          );
          expect(mismatched.rows).toEqual([
            expect.objectContaining({
              line: "12f",
              taxHarnessCents: expected,
              filedCents: expected + mismatchDelta,
              diffCents: -mismatchDelta,
              status: "mismatch",
            }),
          ]);

          const filedText = `Form 1040 2026\n12f Charitable contributions deduction for non-itemizers . . . 12f  ${money(expected)}`;
          expect(parseFiled1040LinesFromText(filedText).line12fNonItemizerCharitableCents).toBe(expected);
          const fromText = ok<CrossCheckPayload>(dispatchCrossCheck({ input, filedText }));
          expect(fromText.rows).toEqual([
            expect.objectContaining({ line: "12f", taxHarnessCents: expected, filedCents: expected, diffCents: 0, status: "match" }),
          ]);

          const pre2026Missing = ok<CrossCheckPayload>(dispatchCrossCheck({ input: { ...input, taxYear: 2025 }, filedLines: {} }));
          expect(pre2026Missing.missingLines).not.toContain("12f");
        },
      ),
      { numRuns: 30, seed: 20261202 },
    );
  });

  it("attributes TY2026 line 12f provenance to the actual charitable cash input source in taxharness_explain_line", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("single" as const, "mfj" as const, "hoh" as const, "mfs" as const),
        fc.integer({ min: 1_000, max: 60_000 }),
        fc.integer({ min: 100, max: 3_000 }),
        (filingStatus, wagesDollars, cashDollars) => {
          const cashCents = dollars(cashDollars);
          const expected = oracle12fCents(filingStatus, wagesDollars, cashCents);

          const obbbInput = base2026Return(filingStatus, wagesDollars, { obbbDeductions: { nonItemizerCharitableCashCents: cashCents } });
          const obbbExplain = ok<ExplainLinePayload>(dispatchReasoningTool("taxharness_explain_line", { input: obbbInput, line: "12f" }));
          expect(obbbExplain.line).toMatchObject({ form: "Form 1040", line: "12f", amountCents: expected });
          expect(obbbExplain.line.given.map((fact) => fact.source)).toEqual(["input.obbbDeductions"]);

          const schedAOnlyInput = base2026Return(filingStatus, wagesDollars, { scheduleA: { charitableCashCents: cashCents } });
          const schedAExplain = ok<ExplainLinePayload>(
            dispatchReasoningTool("taxharness_explain_line", { input: schedAOnlyInput, line: "12f" }),
          );
          expect(schedAExplain.line).toMatchObject({ form: "Form 1040", line: "12f", amountCents: expected });
          expect(schedAExplain.line.given.map((fact) => fact.source)).toEqual(["input.scheduleA.charitableCashCents"]);

          const schedAWithOtherObbbInput = base2026Return(filingStatus, wagesDollars, {
            obbbDeductions: { qualifiedTipsCents: dollars(500) },
            scheduleA: { charitableCashCents: cashCents },
          });
          const schedAWithObbbExplain = ok<ExplainLinePayload>(
            dispatchReasoningTool("taxharness_explain_line", { input: schedAWithOtherObbbInput, line: "12f" }),
          );
          expect(schedAWithObbbExplain.line).toMatchObject({ form: "Form 1040", line: "12f", amountCents: expected });
          expect(schedAWithObbbExplain.line.given.map((fact) => fact.source)).toEqual(["input.scheduleA.charitableCashCents"]);

          const k1Input = base2026Return(filingStatus, wagesDollars, {
            scheduleK1s: [
              {
                id: "k1-1",
                form: "1065",
                entityName: "Synthetic LP",
                owner: "primary",
                materialParticipation: true,
                ordinaryBusinessCents: 0,
                charitableCashCents: cashCents,
              },
            ],
          });
          const k1Explain = ok<ExplainLinePayload>(dispatchReasoningTool("taxharness_explain_line", { input: k1Input, line: "12f" }));
          expect(k1Explain.line).toMatchObject({ form: "Form 1040", line: "12f", amountCents: expected });
          expect(k1Explain.line.given.map((fact) => fact.source)).toEqual(["input.scheduleK1s"]);
        },
      ),
      { numRuns: 30, seed: 20261203 },
    );
  });
});
