import { mkdtempSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as fc from "fast-check";
import { PDFDocument } from "pdf-lib";
import { afterEach, describe, expect, it } from "vitest";
import { syntheticHouseholds } from "../../scripts/dev/replay-parity.js";
import { MAX_SECOND_OPINION_PDF_BYTES } from "../../src/export/acroform-to-filed-packet.js";
import { evaluateExportReadiness } from "../../src/export/index.js";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { exceedsComplexityLimits } from "../../src/mcp/core/sanitize.js";
import { SECOND_OPINION_TOOL } from "../../src/mcp/core/second-opinion-tool.js";
import { dispatchLocalReasoningTool, LOCAL_REASONING_TOOLS } from "../../src/mcp/reasoning/reasoning.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { buildReturnProvenance, calculateReturn } from "../../src/tax/engine.js";
import { analyzeReturnGaps, form1040LineLabels } from "../../src/tax/index.js";
import { appendMinimalXref } from "../helpers/hardening-harness.js";

type Change = { scope?: string; form?: string; line?: string; field?: string; code?: string; deltaCents: number };
type Diff = {
  federal: Change[];
  states: Array<{ code: string; presence: string; changes: Change[] }>;
  lines: Change[];
  refundOrOwedDeltaCents: number;
  effectiveRateBasisPoints: { scope: "federal"; before: number | null; after: number | null; delta: number | null };
  warnings: { added: string[]; resolved: string[] };
};

function payloadOf<T = Record<string, unknown>>(result: McpToolCallResult): T {
  return JSON.parse(result.content[0]?.text ?? "{}") as T;
}

function ok<T = Record<string, unknown>>(result: McpToolCallResult): T {
  expect(result.isError, result.content[0]?.text).toBeUndefined();
  return payloadOf<T>(result);
}

function diff(before: unknown, after: unknown): Diff {
  return ok<Diff>(dispatchReasoningTool("taxharness_diff_returns", { before: { input: before }, after: { input: after } }));
}

const years = fc.constantFrom(2023, 2024, 2025);
const returnInput = fc
  .record({
    taxYear: years,
    filingStatus: fc.constantFrom("single", "mfj", "hoh", "mfs"),
    state: fc.constantFrom("NC", "CA", "NY", "TX", "none"),
    wages: fc.integer({ min: 0, max: 50_000_000 }),
    withheld: fc.integer({ min: 0, max: 8_000_000 }),
    interest: fc.integer({ min: 0, max: 2_000_000 }),
    scheduleC: fc.integer({ min: -3_000_000, max: 9_000_000 }),
  })
  .map((r) => ({
    taxYear: r.taxYear,
    filingStatus: r.filingStatus,
    state: r.state,
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: [
      { id: "w2", owner: "primary", employer: "Employer", box1WagesCents: r.wages, box2FedWithheldCents: Math.min(r.withheld, r.wages) },
    ],
    form1099Ints: r.interest > 0 ? [{ id: "int", payer: "Bank", box1InterestCents: r.interest }] : [],
    scheduleCNetProfitCents: r.scheduleC,
  }));

function keyed(changes: Change[], keyOf: (change: Change) => string): Map<string, number> {
  return new Map(changes.map((change) => [keyOf(change), change.deltaCents]));
}

function negate(map: Map<string, number>): Map<string, number> {
  return new Map([...map].map(([key, value]) => [key, value === 0 ? 0 : -value]));
}

function combinedRefund(input: unknown): number {
  const result = calculateReturn(TaxReturnInputSchema.parse(input));
  const states = result.stateReturns?.length ? result.stateReturns : [result.state];
  return result.federal.refundOrOwedCents + states.reduce((sum, state) => sum + state.refundCents - state.amountOwedCents, 0);
}

describe("taxharness_diff_returns algebra", () => {
  it("orders federal form lines numerically before state lines and labels the effective federal rate", () => {
    const input = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      roundingMode: "wholeDollar",
      w2s: [{ id: "w2", owner: "primary", employer: "Employer", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
    };
    const output = ok<Diff>(
      dispatchReasoningTool("taxharness_diff_returns", { before: { input }, after: { input }, includeUnchanged: true }),
    );
    expect(output.effectiveRateBasisPoints.scope).toBe("federal");
    const index = (line: string) =>
      output.lines.findIndex((item) => item.scope === "federal" && item.form === "Form 1040" && item.line === line);
    const agiLine = form1040LineLabels(2025).agi;
    expect(index("1z")).toBeGreaterThanOrEqual(0);
    expect(index("9")).toBeGreaterThan(index("1z"));
    expect(index(agiLine)).toBeGreaterThan(index("9"));
    expect(output.lines.findIndex((item) => item.scope === "NC")).toBeGreaterThan(index(agiLine));
  });

  it("is antisymmetric: diff(B, A) negates every delta of diff(A, B) and swaps added/resolved warnings", () => {
    fc.assert(
      fc.property(returnInput, returnInput, (a, b) => {
        const forward = diff(a, b);
        const backward = diff(b, a);
        const lineKey = (change: Change) => `${change.scope}|${change.form}|${change.line}`;
        expect(keyed(backward.lines, lineKey)).toEqual(negate(keyed(forward.lines, lineKey)));
        expect(keyed(backward.federal, (change) => change.field!)).toEqual(negate(keyed(forward.federal, (change) => change.field!)));
        const stateDeltas = (d: Diff) =>
          new Map(d.states.flatMap((s) => s.changes.map((c) => [`${s.code}|${c.field}`, c.deltaCents] as const)));
        expect(stateDeltas(backward)).toEqual(negate(stateDeltas(forward)));
        expect(backward.refundOrOwedDeltaCents + forward.refundOrOwedDeltaCents).toBe(0);
        if (forward.effectiveRateBasisPoints.delta !== null) {
          expect(backward.effectiveRateBasisPoints.delta! + forward.effectiveRateBasisPoints.delta).toBe(0);
        }
        expect(backward.warnings).toEqual({ added: forward.warnings.resolved, resolved: forward.warnings.added });
      }),
      { numRuns: 40 },
    );
  });

  it("is zero for identical inputs", () => {
    fc.assert(
      fc.property(returnInput, (a) => {
        const same = diff(a, structuredClone(a));
        expect(same.lines).toEqual([]);
        expect(same.federal).toEqual([]);
        expect(same.states).toEqual([]);
        expect(same.refundOrOwedDeltaCents).toBe(0);
        expect(same.warnings).toEqual({ added: [], resolved: [] });
        expect(same.effectiveRateBasisPoints.delta ?? 0).toBe(0);
      }),
      { numRuns: 30 },
    );
  });

  it("matches an independent engine run for the combined refund delta and the rounded effective rate", () => {
    fc.assert(
      fc.property(returnInput, returnInput, (a, b) => {
        const result = diff(a, b);
        expect(result.refundOrOwedDeltaCents).toBe(combinedRefund(b) - combinedRefund(a));
        const after = calculateReturn(TaxReturnInputSchema.parse(b)).federal;
        const rate = result.effectiveRateBasisPoints.after;
        if (after.agiCents <= 0) expect(rate).toBeNull();
        else {
          const error = Math.abs(rate! * after.agiCents - after.totalTaxCents * 10_000);
          expect(error * 2).toBeLessThanOrEqual(after.agiCents);
        }
      }),
      { numRuns: 40 },
    );
  });

  it("diffs across tax years and reports both years", () => {
    const base = {
      taxYear: 2024,
      filingStatus: "single",
      state: "NC",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 7_000_000, box2FedWithheldCents: 0 }],
    };
    const result = ok<{ taxYears: { before: number; after: number }; lines: Change[] }>(
      dispatchReasoningTool("taxharness_diff_returns", { before: { input: base }, after: { input: { ...base, taxYear: 2025 } } }),
    );
    expect(result.taxYears).toEqual({ before: 2024, after: 2025 });
    expect(result.lines.some((line) => line.scope === "federal")).toBe(true);
  });

  it("reports obbbDeductionsCents deltas in federal diff when OBBB deductions change", () => {
    const base = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
    };
    const withTips = { ...base, obbbDeductions: { qualifiedTipsCents: 500_000 } };
    const forward = diff(base, withTips);
    const obbbChange = forward.federal.find((change) => change.field === "obbbDeductionsCents");
    expect(obbbChange).toEqual({ field: "obbbDeductionsCents", beforeCents: 0, afterCents: 500_000, deltaCents: 500_000 });
    const backward = diff(withTips, base);
    expect(backward.federal.find((change) => change.field === "obbbDeductionsCents")).toEqual({
      field: "obbbDeductionsCents",
      beforeCents: 500_000,
      afterCents: 0,
      deltaCents: -500_000,
    });
  });

  it("omits non-calculated states from multi-state diffs while preserving antisymmetry", () => {
    const moveArb = fc.record({
      taxYear: fc.constantFrom(2024, 2025),
      wages: fc.integer({ min: 2_000_000, max: 25_000_000 }),
      caShareBps: fc.integer({ min: 1_000, max: 9_000 }),
      noTaxState: fc.constantFrom("TX", "FL", "NV", "WA"),
    });
    fc.assert(
      fc.property(moveArb, ({ taxYear, wages, caShareBps, noTaxState }) => {
        const caWages = Math.round((wages * caShareBps) / 10_000);
        const base = {
          taxYear,
          filingStatus: "single",
          roundingMode: "wholeDollar",
          federalDependentCredits: { dependents: [] },
          w2s: [{ id: "w2", owner: "primary", employer: "E", box1WagesCents: wages, box2FedWithheldCents: 0 }],
        };
        const fullYearCa = { ...base, state: "CA" };
        const partYearCaNoTax = {
          ...base,
          state: "CA",
          partYearStates: [
            { state: "CA", residency: "part_year", stateSourceIncomeCents: caWages },
            { state: noTaxState, residency: "part_year", stateSourceIncomeCents: wages - caWages },
          ],
        };
        const forward = diff(fullYearCa, partYearCaNoTax);
        const backward = diff(partYearCaNoTax, fullYearCa);
        for (const d of [forward, backward]) expect(d.states.map((s) => [s.code, s.presence])).toEqual([["CA", "both"]]);
        const stateDeltas = (d: Diff) =>
          new Map(d.states.flatMap((s) => s.changes.map((c) => [`${s.code}|${c.field}`, c.deltaCents] as const)));
        expect(stateDeltas(backward)).toEqual(negate(stateDeltas(forward)));
        expect(forward.refundOrOwedDeltaCents).toBe(combinedRefund(partYearCaNoTax) - combinedRefund(fullYearCa));
        expect(backward.refundOrOwedDeltaCents + forward.refundOrOwedDeltaCents).toBe(0);
      }),
      { numRuns: 15 },
    );
  });

  it("emits no state diffs for part-year moves involving only no-income-tax states", () => {
    const base = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w2", owner: "primary", employer: "E", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
    };
    const fullYearTx = { ...base, state: "TX" };
    const partYearTxFl = {
      ...base,
      state: "CA",
      partYearStates: [
        { state: "TX", residency: "part_year", stateSourceIncomeCents: 5_000_000 },
        { state: "FL", residency: "part_year", stateSourceIncomeCents: 5_000_000 },
      ],
    };
    const fullYearCa = { ...base, state: "CA" };
    for (const d of [diff(fullYearTx, partYearTxFl), diff(partYearTxFl, fullYearTx)]) expect(d.states).toEqual([]);
    const caToNoTax = diff(fullYearCa, partYearTxFl);
    const noTaxToCa = diff(partYearTxFl, fullYearCa);
    expect(caToNoTax.states.map((s) => [s.code, s.presence])).toEqual([["CA", "removed"]]);
    expect(noTaxToCa.states.map((s) => [s.code, s.presence])).toEqual([["CA", "added"]]);
    expect(caToNoTax.refundOrOwedDeltaCents + noTaxToCa.refundOrOwedDeltaCents).toBe(0);
    const txWithheld = { ...partYearTxFl, w2s: [{ ...base.w2s[0], state: "TX", box17StateWithheldCents: 450_000 }] };
    const withWithholding = diff(fullYearCa, txWithheld);
    expect(withWithholding.states.map((s) => s.code)).toEqual(["CA", "TX"]);
    expect(withWithholding.refundOrOwedDeltaCents).toBe(caToNoTax.refundOrOwedDeltaCents + 450_000);
    const txChanges = withWithholding.states.find((s) => s.code === "TX")?.changes;
    expect(txChanges).toContainEqual({ field: "refundOrOwedCents", beforeCents: 0, afterCents: 450_000, deltaCents: 450_000 });
  });
});

describe("UI and MCP parity for explain and gaps", () => {
  it("distinguishes an omitted dependent roster from a confirmed empty roster", () => {
    const input = { taxYear: 2025, filingStatus: "single", state: "NC" };
    const gaps = (taxInput: unknown) =>
      ok<{ opportunities: Array<{ id: string }> }>(dispatchReasoningTool("taxharness_check_gaps", { input: taxInput }));
    expect(gaps(input).opportunities).toContainEqual(expect.objectContaining({ id: "dependents", status: "available" }));
    expect(gaps({ ...input, federalDependentCredits: { dependents: [] } }).opportunities).not.toContainEqual(
      expect.objectContaining({ id: "dependents" }),
    );
  });

  it("links cross-line income and tax inputs to the referenced line's final step", () => {
    fc.assert(
      fc.property(returnInput, (input) => {
        const data = TaxReturnInputSchema.parse(input);
        const { federal } = buildReturnProvenance(data, calculateReturn(data));

        const byLine = new Map(federal.filter((line) => line.form === "Form 1040").map((line) => [line.line, line]));
        const agiLine = form1040LineLabels(data.taxYear).agi;
        expect(byLine.get(agiLine)?.steps.map((step) => step.ruleId)).toContain("1040.9.total");
        expect(byLine.get("16")?.steps.map((step) => step.ruleId)).toContain("1040.15.taxable");

        for (const consumer of federal) {
          for (const use of consumer.steps) {
            const citedLine = /^1040\.(\d+[a-z]?)(?:\.|$)/.exec(use.ruleId)?.[1];
            if (!citedLine || citedLine === consumer.line) continue;
            const source = byLine.get(citedLine)?.steps.at(-1);
            if (!source) continue;
            expect(use.from, `line ${consumer.line} reads line ${citedLine} (${use.ruleId})`).toContain(source.id);
            expect(use.amountCents, `line ${consumer.line} preserves line ${citedLine}'s amount`).toBe(source.amountCents);
          }
        }
      }),
      { numRuns: 40 },
    );
  });

  it("explains every federal and state line exactly as the Web UI provenance inspector computes it", () => {
    for (const household of syntheticHouseholds()) {
      const data = TaxReturnInputSchema.parse(household.input);
      const ui = buildReturnProvenance(data, calculateReturn(data));
      const scopes: Array<[string | undefined, typeof ui.federal]> = [[undefined, ui.federal], ...Object.entries(ui.states)];
      for (const [state, lines] of scopes) {
        const listed = ok<{ lines: Array<{ form: string; line: string; amountCents: number }> }>(
          dispatchReasoningTool("taxharness_explain_line", { input: household.input, ...(state ? { state } : {}) }),
        );
        expect(listed.lines, household.id).toEqual(lines.map(({ form, line, label, amountCents }) => ({ form, line, label, amountCents })));
        for (const line of lines) {
          const result = dispatchReasoningTool("taxharness_explain_line", {
            input: household.input,
            line: line.line,
            form: line.form,
            ...(state ? { state } : {}),
          });
          const explained = ok<{ line: typeof line }>(result).line;
          expect(explained.amountCents, `${household.id} ${line.form} ${line.line}`).toBe(line.amountCents);
          expect(explained.steps.map((step) => [step.ruleId, step.citation, step.amountCents, step.from])).toEqual(
            line.steps.map((step) => [step.ruleId, step.citation, step.amountCents, step.from]),
          );
          expect(explained.given.map((fact) => [fact.id, fact.amountCents])).toEqual(line.given.map((fact) => [fact.id, fact.amountCents]));
        }
      }
    }
  });

  it("returns the same gap radar and readiness blockers the Web UI derives", () => {
    for (const household of syntheticHouseholds()) {
      const data = TaxReturnInputSchema.parse(household.input);
      const result = calculateReturn(data);
      const ui = analyzeReturnGaps(data, result, null);
      const mcp = ok<Record<string, unknown>>(dispatchReasoningTool("taxharness_check_gaps", { input: household.input, detail: "full" }));
      expect(mcp.missingDocRadar, household.id).toEqual(
        ui.missingDocRadar.map((category) => ({ ...category, status: category.status === "missing" ? "not_reported" : category.status })),
      );
      if (data.federalDependentCredits?.dependents?.length === 0) {
        expect(ui.opportunities, household.id).not.toContainEqual(expect.objectContaining({ id: "dependents" }));
      }
      expect(mcp.opportunities, household.id).toEqual(ui.opportunities.map(({ targetAnchor: _anchor, ...item }) => item));
      expect(JSON.stringify(mcp), household.id).not.toContain("targetAnchor");
      expect(mcp.itemizedGap, household.id).toEqual(ui.itemizedGap);
      expect((mcp.clues as Array<{ id: string }>).map((clue) => clue.id)).toEqual(ui.clues.map((clue) => clue.id));
      const blocking = (mcp.blockingReasons as Array<{ code: string }>).map((reason) => reason.code);
      const { readiness } = evaluateExportReadiness(data, result, { parsedInput: data });
      const expected = [...result.invariants.map((item) => item.code), ...readiness.reasons.map((reason) => reason.code)];
      expect(blocking, household.id).toEqual(expected);
      expect(mcp.filingReadiness).toBe(expected.length === 0 ? "ready" : "draft");
      expect(
        (mcp.manualSteps as Array<{ code: string }>).map((step) => step.code),
        household.id,
      ).toEqual(readiness.manualSteps.map((step) => step.code));
    }
  });

  it("rejects unknown and ambiguous lines with the list of explainable lines", () => {
    const input = syntheticHouseholds()[0]!.input;
    const missing = dispatchReasoningTool("taxharness_explain_line", { input, line: "999" });
    expect(missing.isError).toBe(true);
    expect(payloadOf<{ available: unknown[] }>(missing).available.length).toBeGreaterThan(0);
    const badState = dispatchReasoningTool("taxharness_explain_line", { input, line: "1", state: "ZZ" });
    expect(badState.isError).toBe(true);
    const invalid = dispatchReasoningTool("taxharness_diff_returns", { before: { input: { taxYear: 1999 } }, after: { input } });
    expect(payloadOf<{ issues: Array<{ path: string }> }>(invalid).issues[0]!.path.startsWith("before.input")).toBe(true);
  });

  it("fails closed when a bare line collides across a schedule and a Form 1040 sub-line", () => {
    const input = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [{ id: "w", owner: "primary", employer: "A", box1WagesCents: 30_000_000, box2FedWithheldCents: 0 }],
      form1099Ints: [{ id: "i", payer: "B", box1InterestCents: 6_000_000 }],
    };
    type Explained = { line: { form: string; line: string }; note?: string };
    const bare = dispatchReasoningTool("taxharness_explain_line", { input, line: "12" });
    const bareBody = payloadOf<{ error: string; available: Array<{ form: string; line: string }> }>(bare);
    expect([bare.isError, bareBody.error]).toEqual([true, expect.stringContaining("pass form")]);
    expect(bareBody.available.map((e) => `${e.form}:${e.line}`)).toEqual(expect.arrayContaining(["Form 1040:12e", "Schedule 2:12"]));
    const named = ok<Explained>(dispatchReasoningTool("taxharness_explain_line", { input, line: "12", form: "Schedule 2" }));
    const form1040 = ok<Explained>(dispatchReasoningTool("taxharness_explain_line", { input, line: "12e" }));
    expect([named.note, form1040.line.form, form1040.note]).toEqual([undefined, "Form 1040", undefined]);
  });

  it("reads a blank state as federal and holds each diff side to the limits on its own", () => {
    const input = syntheticHouseholds()[0]!.input;
    const blank = ok<{ scope: string }>(dispatchReasoningTool("taxharness_explain_line", { input, state: "  " }));
    expect(blank.scope).toBe("federal");
    let maxNodes = 1;
    while (exceedsComplexityLimits({ input }, { maxNodes })) maxNodes += 1;
    const args = { before: { input }, after: { input } };
    expect(exceedsComplexityLimits(args, { maxNodes })).toBe(true);
    expect(dispatchReasoningTool("taxharness_diff_returns", args, { maxNodes }).isError).toBeUndefined();
    const bigger = { before: { input, extra: [1] }, after: { input } };
    expect(payloadOf<{ error: string }>(dispatchReasoningTool("taxharness_diff_returns", bigger, { maxNodes })).error).toMatch(
      /complexity/,
    );
  });
});

const roots: string[] = [];
afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.length = 0;
});

describe("local reasoning over workspace revisions", () => {
  it("diffs two workspace revisions exactly like the same inputs passed inline", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-reasoning-")));
    roots.push(root);
    const input = syntheticHouseholds()[0]!.input as Record<string, unknown>;
    const opened = await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "r", input }, { root });
    expect(opened.isError).toBeUndefined();
    const patched = await dispatchWorkspaceTool(
      "taxharness_workspace_patch",
      {
        workspace: "r",
        operations: [{ op: "add", collection: "form1099Ints", record: { id: "int-x", payer: "Bank", box1InterestCents: 250_000 } }],
      },
      { root },
    );
    expect(patched.isError).toBeUndefined();
    const status = payloadOf<{ input: unknown }>(
      await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "r", includeInput: true }, { root }),
    );
    const local = ok(
      await dispatchLocalReasoningTool(
        "taxharness_diff_returns",
        { before: { workspace: "r", revision: 1 }, after: { workspace: "r" } },
        root,
      ),
    );
    expect(local).toEqual(diff(input, status.input));
    const explained = ok(await dispatchLocalReasoningTool("taxharness_explain_line", { workspace: "r", line: "2b" }, root));
    expect(explained).toEqual(ok(await dispatchLocalReasoningTool("taxharness_explain_line", { input: status.input, line: "2b" }, root)));
    const bad = await dispatchLocalReasoningTool(
      "taxharness_diff_returns",
      { before: { workspace: "r", revision: 9 }, after: { workspace: "r" } },
      root,
    );
    expect(bad.isError).toBe(true);
    const both = await dispatchLocalReasoningTool(
      "taxharness_diff_returns",
      { before: { workspace: "r", input }, after: { workspace: "r" } },
      root,
    );
    expect(both.isError).toBe(true);
  });

  it("exposes manualSteps in workspace status and obbbDeductionsCents in workspace patch delta", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-obbb-")));
    roots.push(root);
    const input = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w2-1", owner: "primary", employer: "E", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
    };
    const opened = await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "obbb", input }, { root });
    expect(opened.isError).toBeUndefined();
    const patched = ok<{ delta: { federal: Change[] }; manualSteps: Array<{ code: string }> }>(
      await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        { workspace: "obbb", operations: [{ op: "set", field: "obbbDeductions", value: { qualifiedTipsCents: 500_000 } }] },
        { root },
      ),
    );
    expect(patched.delta.federal).toContainEqual({
      field: "obbbDeductionsCents",
      beforeCents: 0,
      afterCents: 500_000,
      deltaCents: 500_000,
    });
    expect(patched.manualSteps.map((step) => step.code)).not.toContain("SCHEDULE_1A_LINE_13B");
    const status = ok<{ manualSteps: Array<{ code: string }> }>(
      await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "obbb" }, { root }),
    );
    expect(status.manualSteps.map((step) => step.code)).not.toContain("SCHEDULE_1A_LINE_13B");
    const autoLoan = ok<{ manualSteps: Array<{ code: string }> }>(
      await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        { workspace: "obbb", operations: [{ op: "set", field: "obbbDeductions", value: { qualifiedAutoLoanInterestCents: 100_000 } }] },
        { root },
      ),
    );
    expect(autoLoan.manualSteps.map((step) => step.code)).toContain("SCHEDULE_1A_VEHICLE_VIN");
  });
});

async function makeTestPdf(fields: Record<string, string>, encrypted = false): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  Object.entries(fields).forEach(([name, value], index) => {
    const field = doc.getForm().createTextField(name);
    field.addToPage(page, { x: 20, y: 700 - index * 20, width: 200, height: 14 });
    field.setText(value);
  });
  if (encrypted) doc.context.trailerInfo.Encrypt = doc.context.obj({ Filter: "Standard", V: 2, R: 3 });
  return doc.save();
}

describe("local taxharness_second_opinion packetPdfPath", () => {
  const baseInput = {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
  };
  const validPacket = { taxYear: 2025, lines: [{ form: "Form 1040", line: "11", amountCents: 0 }] };

  it("advertises packetPdfPath in local stdio schema while keeping SECOND_OPINION_TOOL pure", () => {
    const localTool = LOCAL_REASONING_TOOLS.find((tool) => tool.name === "taxharness_second_opinion");
    expect(localTool?.name).toBe("taxharness_second_opinion");
    expect(localTool?.inputSchema.properties).toHaveProperty("packetPdfPath");
    expect(localTool?.inputSchema.required).not.toContain("packet");
    expect(SECOND_OPINION_TOOL.inputSchema.properties).not.toHaveProperty("packetPdfPath");
    expect(SECOND_OPINION_TOOL.inputSchema.required).toContain("packet");
  });

  it("rejects conflicting or missing packet arguments before reading any file", async () => {
    const both = await dispatchLocalReasoningTool("taxharness_second_opinion", {
      input: baseInput,
      packet: validPacket,
      packetPdfPath: "/nonexistent/should-not-read.pdf",
    });
    expect(both.isError).toBe(true);
    expect(payloadOf<{ error: string }>(both).error).toMatch(/either packet or packetPdfPath/i);
    expect(JSON.stringify(both)).not.toContain("should-not-read.pdf");

    const neither = await dispatchLocalReasoningTool("taxharness_second_opinion", { input: baseInput });
    expect(neither.isError).toBe(true);
    expect(payloadOf<{ error: string }>(neither).error).toMatch(/either packet or packetPdfPath/i);
  });

  it("enforces path, symlink, missing-file, and 25 MB size guards without leaking filenames", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-second-opinion-")));
    roots.push(dir);
    const targetPdf = join(dir, "secret-taxpayer-target.pdf");
    writeFileSync(targetPdf, await makeTestPdf({}));
    const linkPdf = join(dir, "secret-link.pdf");
    symlinkSync(targetPdf, linkPdf);
    const hugePdf = join(dir, "secret-oversized.pdf");
    writeFileSync(hugePdf, new Uint8Array(0));
    truncateSync(hugePdf, MAX_SECOND_OPINION_PDF_BYTES + 1);

    const cases: Array<[string, RegExp]> = [
      ["relative-return.pdf", /absolute path/i],
      [`${dir}/../escape.pdf`, /parent traversal/i],
      [resolve(process.cwd(), "src/mcp/core/second-opinion-tool.ts"), /repository source/i],
      [linkPdf, /symlinks are not allowed/i],
      [join(dir, "missing-return.pdf"), /not found/i],
      [hugePdf, /size limit/i],
    ];
    for (const [packetPdfPath, pattern] of cases) {
      const result = await dispatchLocalReasoningTool("taxharness_second_opinion", { input: baseInput, packetPdfPath });
      expect(result.isError, packetPdfPath).toBe(true);
      const body = payloadOf<{ error: string }>(result);
      expect(body.error, packetPdfPath).toMatch(pattern);
      expect(body.error).not.toContain("secret-");
      expect(body.error).not.toContain("missing-return");
    }
  });

  it("returns typed error codes and packet guidance for flat, unrecognized, and encrypted PDFs without leaking field text", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-second-opinion-pdf-")));
    roots.push(dir);
    const flatPath = join(dir, "jane-doe-flat.pdf");
    writeFileSync(flatPath, await makeTestPdf({}));
    const unrecognizedPath = join(dir, "jane-doe-unrelated.pdf");
    writeFileSync(unrecognizedPath, await makeTestPdf({ taxpayerName: "Jane Doe 123-45-6789", customField: "9,999" }));
    const encryptedPath = join(dir, "jane-doe-encrypted.pdf");
    writeFileSync(encryptedPath, await makeTestPdf({ taxpayerName: "Jane Doe" }, true));
    const corruptPath = join(dir, "jane-doe-corrupt.pdf");
    writeFileSync(corruptPath, appendMinimalXref(["%PDF-1.7\ncorrupt\n"]));

    const cases: Array<[string, string]> = [
      [flatPath, "flat_or_non_acroform"],
      [unrecognizedPath, "no_recognized_fields"],
      [encryptedPath, "invalid_or_encrypted_pdf"],
      [corruptPath, "invalid_or_encrypted_pdf"],
    ];
    for (const [packetPdfPath, expectedCode] of cases) {
      const result = await dispatchLocalReasoningTool("taxharness_second_opinion", { input: baseInput, packetPdfPath });
      expect(result.isError, expectedCode).toBe(true);
      const body = payloadOf<{ code: string; error: string }>(result);
      expect(body.code).toBe(expectedCode);
      expect(body.error).toMatch(/packet/i);
      const raw = JSON.stringify(body);
      expect(raw).not.toContain("Jane Doe");
      expect(raw).not.toContain("123-45-6789");
      expect(raw).not.toContain("jane-doe-");
    }
  });
});
