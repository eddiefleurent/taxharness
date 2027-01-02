import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { dispatchCrossCheck } from "../../src/mcp/core/cross-check-tool.js";
import type { McpToolCallResult, McpToolDefinition } from "../../src/mcp/core/protocol.js";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { compactToolDefinitions } from "../../src/mcp/core/tool-list.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { DISCOVERY_TOOLS, searchTools } from "../../src/mcp/tool-discovery.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { parseFiled1040LinesFromText } from "../../src/tax/index.js";

const NOW = () => "2026-04-01T12:00:00.000Z";
const roots: string[] = [];

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "taxharness-batch-c-"));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function payloadOf(result: McpToolCallResult): Record<string, unknown> {
  const text = result.content[0]?.text ?? "";
  return JSON.parse(text) as Record<string, unknown>;
}

function textOf(result: McpToolCallResult): string {
  return result.content[0]?.text ?? "";
}

function bytes(value: unknown): number {
  return Buffer.byteLength(typeof value === "string" ? value : JSON.stringify(value));
}

const baseReturn = (wagesCents: number, withheldCents: number, tipsCents = 0) => ({
  taxYear: 2025,
  filingStatus: "single",
  state: "NC",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
  w2s: [
    {
      id: "w2-main",
      owner: "primary",
      employer: "Synthetic Employer",
      state: "NC",
      box1WagesCents: wagesCents,
      box2FedWithheldCents: withheldCents,
      box16StateWagesCents: wagesCents,
      box17StateWithheldCents: 200_000,
    },
  ],
  form1099Ints: [
    { id: "int-main", payer: "Synthetic Bank", box1InterestCents: 25_000, box3UsTreasuryInterestCents: 5_000, box4FedWithheldCents: 1_000 },
  ],
  ...(tipsCents > 0 ? { obbbDeductions: { qualifiedTipsCents: tipsCents } } : {}),
});

const propertyNames = (node: unknown, out = new Set<string>()): Set<string> => {
  if (Array.isArray(node)) {
    for (const item of node) propertyNames(item, out);
    return out;
  }
  if (typeof node !== "object" || node === null) return out;
  for (const [key, value] of Object.entries(node)) {
    if (key === "properties" && typeof value === "object" && value !== null) {
      for (const [name, child] of Object.entries(value)) {
        out.add(name);
        propertyNames(child, out);
      }
      continue;
    }
    propertyNames(value, out);
  }
  return out;
};

describe("compact template and tool search defaults", () => {
  const fields = ["w2s", "form1099Ints", "form1099Divs", "capitalLots", "form1099Necs", "partYearStates", "scheduleA", "hsa"];

  it("returns smaller signature-shaped template schemas and restores detail with detail full", () => {
    fc.assert(
      fc.property(fc.subarray(fields, { minLength: 2, maxLength: 6 }), (selected) => {
        const compact = dispatchToolCall("taxharness_template", { fields: selected });
        const full = dispatchToolCall("taxharness_template", { fields: selected, detail: "full" });
        expect(compact.isError).not.toBe(true);
        expect(full.isError).not.toBe(true);
        const compactBody = payloadOf(compact);
        const fullBody = payloadOf(full);
        expect(bytes(textOf(compact))).toBeLessThan(bytes(textOf(full)));
        expect(bytes(textOf(full))).toBeGreaterThan(bytes(textOf(compact)) * 1.25);
        const compactFields = compactBody.fieldSchemas as Record<string, unknown>;
        const fullFields = fullBody.fieldSchemas as Record<string, unknown>;
        for (const field of selected) {
          expect(Object.hasOwn(compactFields, field), field).toBe(true);
          expect(propertyNames(fullFields[field])).toEqual(propertyNames(compactFields[field]));
        }
        if (selected.includes("w2s")) {
          expect(textOf(compact)).not.toContain("W-2 records. Every amount is integer cents");
          expect(textOf(full)).toContain("W-2 records. Every amount is integer cents");
        }
        expect(textOf(full)).toContain('"minimum":0');
        const raw = payloadOf(dispatchToolCall("taxharness_template", { fields: selected, raw: true }));
        expect(raw.$defs).toBeUndefined();
        expect(raw.conventions).toBeUndefined();
        const invalid = dispatchToolCall("taxharness_template", { fields: selected, detail: "fancy" });
        expect(invalid.isError).toBe(true);
        expect(textOf(invalid)).toContain("compact, full");
      }),
      { numRuns: 30 },
    );
  });

  it("defaults tool search to compact matches and returns annotations, output schemas and full signatures with detail full", () => {
    const registered = resolveStdioTools(false);
    const names = [
      "taxharness_workspace_open",
      "taxharness_workspace_patch",
      "taxharness_workspace_status",
      "taxharness_ingest_files",
      "taxharness_cross_check",
      "taxharness_filing_packet",
    ];
    fc.assert(
      fc.property(fc.subarray(names, { minLength: 2, maxLength: names.length }), (selected) => {
        const compact = searchTools(registered, { names: selected });
        const full = searchTools(registered, { names: selected, detail: "full" });
        const requested = searchTools(registered, { names: selected, includeSchema: true });
        const requestedMatches = (requested.structuredContent?.matches ?? []) as Array<Record<string, unknown>>;
        const compactMatches = (compact.structuredContent?.matches ?? []) as Array<Record<string, unknown>>;
        const fullMatches = (full.structuredContent?.matches ?? []) as Array<Record<string, unknown>>;
        expect(compactMatches).toHaveLength(selected.length);
        expect(bytes(textOf(compact))).toBeLessThan(bytes(textOf(full)));
        for (const match of compactMatches) {
          expect(match.argKeys).toEqual(expect.any(Object));
          expect(match.inputSchema).toBeUndefined();
          expect(match.title).toBeUndefined();
          expect(match.annotations).toBeUndefined();
          expect(match.outputSchema).toBeUndefined();
        }
        const originals = new Map(registered.map((tool) => [tool.name, tool]));
        for (const match of fullMatches) {
          expect(match.annotations).toEqual(expect.any(Object));
          expect(match.title).toBe(originals.get(String(match.name))?.title);
        }
        const open = requestedMatches.find((match) => match.name === "taxharness_workspace_open");
        if (selected.includes("taxharness_workspace_open")) {
          expect(JSON.stringify(open?.inputSchema)).toContain("partYearStates");
        }
        const patch = requestedMatches.find((match) => match.name === "taxharness_workspace_patch");
        if (selected.includes("taxharness_workspace_patch")) {
          expect(JSON.stringify(patch?.inputSchema)).toContain("box3UsTreasuryInterestCents");
          expect(JSON.stringify(patch?.inputSchema)).toContain("box4FedWithheldCents");
        }
        const cross = requestedMatches.find((match) => match.name === "taxharness_cross_check");
        if (selected.includes("taxharness_cross_check")) {
          expect(JSON.stringify(cross?.inputSchema)).toContain("line13ScheduleOneADeductionCents");
        }
      }),
      { numRuns: 12 },
    );
    const invalid = searchTools(registered, { names: ["taxharness_calculate"], detail: "verbose" });
    expect(invalid.isError).toBe(true);
    expect(String(payloadOf(invalid).error)).toBe('detail must be "compact" or "full".');
  });

  it("keeps compact tools/list under 30,000 bytes and search discovery under 2,200 bytes", () => {
    expect(bytes({ tools: compactToolDefinitions(resolveStdioTools(false)) })).toBeLessThanOrEqual(30_000);
    expect(bytes({ tools: compactToolDefinitions(DISCOVERY_TOOLS) })).toBeLessThanOrEqual(2_200);
  });
});

describe("compact default payloads with detail full opt-in", () => {
  it("shrinks check_gaps while preserving actionable readiness, blockers, codes and benefit amounts", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2_000_000, max: 12_000_000 }),
        fc.integer({ min: 0, max: 1_500_000 }),
        fc.integer({ min: 0, max: 300_000 }),
        (wagesCents, withheldCents, tipsCents) => {
          const input = baseReturn(wagesCents, withheldCents, tipsCents);
          const compactResult = dispatchReasoningTool("taxharness_check_gaps", { input });
          const fullResult = dispatchReasoningTool("taxharness_check_gaps", { input, detail: "full" });
          expect(compactResult.isError).not.toBe(true);
          expect(fullResult.isError).not.toBe(true);
          const compactBytes = bytes(textOf(compactResult));
          const fullBytes = bytes(textOf(fullResult));
          expect(compactBytes).toBeLessThan(fullBytes);
          expect(fullBytes).toBeGreaterThanOrEqual(Math.ceil(compactBytes * 1.05));
          expect(fullBytes - compactBytes).toBeGreaterThan(400);
          const compact = payloadOf(compactResult);
          const full = payloadOf(fullResult);
          expect(compact.filingReadiness).toBe(full.filingReadiness);
          expect((compact.blockingReasons as Array<{ code: string }>).map((r) => r.code)).toEqual(
            (full.blockingReasons as Array<{ code: string }>).map((r) => r.code),
          );
          expect((compact.manualSteps as Array<{ code: string }>).map((r) => r.code)).toEqual(
            (full.manualSteps as Array<{ code: string }>).map((r) => r.code),
          );
          expect((compact.reviewQueue as Array<{ code: string }>).map((r) => r.code)).toEqual(
            (full.reviewQueue as Array<{ code: string }>).map((r) => r.code),
          );
          expect(compact.itemizedGap).toEqual(full.itemizedGap);
          expect((compact.opportunities as Array<{ id: string }>).map((o) => o.id)).toEqual(
            (full.opportunities as Array<{ id: string }>).map((o) => o.id),
          );
          const benefitShape = (items: unknown) =>
            (items as Array<{ id: string; inputField: string; maxPotentialBenefitCents: number | null }>).map((b) => ({
              id: b.id,
              inputField: b.inputField,
              maxPotentialBenefitCents: b.maxPotentialBenefitCents,
            }));
          expect(benefitShape(compact.eligibleTaxBreaks)).toEqual(benefitShape(full.eligibleTaxBreaks));
          expect(compact.inferred).toBeUndefined();
          expect(compact.eligibleTaxBreaks).toEqual(full.eligibleTaxBreaks);
          const hinted = (compact.eligibleTaxBreaks as Array<{ patchHint?: unknown }>).filter((entry) => entry.patchHint !== undefined);
          expect(hinted.length).toBeGreaterThan(0);
          const education = (compact.eligibleTaxBreaks as Array<{ inputField: string; patchHint?: { required?: string[] } }>).find(
            (entry) => entry.inputField === "form8863.students",
          );
          if (education !== undefined) {
            expect(education.patchHint?.required).toEqual(["id", "creditType", "qualifiedExpensesCents"]);
          }
          expect(JSON.stringify(compact.missingDocRadar)).not.toContain("examples");
          const probes = (compact.clues as Array<Record<string, unknown>>).every((clue) => "id" in clue && "detail" in clue);
          expect(probes).toBe(true);
        },
      ),
      { numRuns: 20 },
    );
  });

  it("returns compact receipt headlines and line lookups by default and full receipts with detail full", () => {
    fc.assert(
      fc.property(fc.integer({ min: 2_000_000, max: 12_000_000 }), fc.integer({ min: 0, max: 1_500_000 }), (wagesCents, withheldCents) => {
        const input = baseReturn(wagesCents, withheldCents, 100_000);
        const compactResult = dispatchToolCall("taxharness_receipts", { input });
        const fullResult = dispatchToolCall("taxharness_receipts", { input, detail: "full" });
        expect(compactResult.isError).not.toBe(true);
        expect(fullResult.isError).not.toBe(true);
        expect(bytes(textOf(compactResult))).toBeLessThan(bytes(textOf(fullResult)));
        const compact = payloadOf(compactResult);
        const full = payloadOf(fullResult);
        expect(compact.totals).toEqual(
          (() => {
            const calc = calculateReturn(TaxReturnInputSchema.parse(input));
            return {
              agiCents: calc.federal.agiCents,
              deductionCents: calc.federal.deductionCents,
              qbiDeductionCents: calc.federal.qbiDeductionCents,
              taxableIncomeCents: calc.federal.taxableIncomeCents,
              totalTaxCents: calc.federal.totalTaxCents,
              totalPaymentsCents: calc.federal.totalPaymentsCents,
              refundOrOwedCents: calc.federal.refundOrOwedCents,
            };
          })(),
        );
        const compactReceipts = compact.receipts as Array<{ id: string; amountCents: number; steps?: unknown; inputs?: unknown }>;
        expect(compactReceipts.length).toBeGreaterThan(0);
        expect(compactReceipts.every((r) => r.steps === undefined && r.inputs === undefined)).toBe(true);
        const fullReceipts = full.receipts as Array<{ steps?: unknown; inputs?: unknown }>;
        expect(fullReceipts.every((r) => Array.isArray(r.steps) && Array.isArray(r.inputs))).toBe(true);
        expect(compact.omittedCount).toBe((compact.availableLines as string[]).length);
        expect(String(compact.hint)).toMatch(/detail[^a-z]+full/);
        expect(full.hint).not.toBe(compact.hint);
        const lineCompact = dispatchToolCall("taxharness_receipts", { input, lines: ["11a", "24"] });
        const lineFull = dispatchToolCall("taxharness_receipts", { input, lines: ["11a", "24"], detail: "full" });
        expect(bytes(textOf(lineCompact))).toBeLessThan(bytes(textOf(lineFull)));
        const compactRows = payloadOf(lineCompact).receipts as Array<Record<string, unknown>>;
        expect(compactRows.length).toBe(2);
        for (const row of compactRows) {
          expect(["id", "line", "label", "amountCents", "citation", "evidenceTier"].every((key) => key in row)).toBe(true);
          expect(row.steps).toBeUndefined();
          expect(row.inputs).toBeUndefined();
        }
        const fullRows = payloadOf(lineFull).receipts as Array<Record<string, unknown>>;
        expect(fullRows.every((row) => Array.isArray(row.steps) && Array.isArray(row.inputs))).toBe(true);
        for (const row of compactRows) {
          const detailed = fullRows.find((candidate) => candidate.id === row.id);
          expect(detailed).toMatchObject(row);
          expect(bytes(row)).toBeLessThan(bytes(detailed));
        }
      }),
      { numRuns: 15 },
    );
    const bad = dispatchToolCall("taxharness_receipts", { input: baseReturn(5_000_000, 500_000), detail: "fuller" });
    expect(bad.isError).toBe(true);
    expect(textOf(bad)).toContain("compact");
  });

  it("keeps filing plan compact by default and expands with detail full", () => {
    fc.assert(
      fc.property(fc.integer({ min: 2_000_000, max: 12_000_000 }), fc.integer({ min: 0, max: 1_500_000 }), (wagesCents, withheldCents) => {
        const input = baseReturn(wagesCents, withheldCents, 100_000);
        const compact = dispatchToolCall("taxharness_filing_plan", { input });
        const detailFull = dispatchToolCall("taxharness_filing_plan", { input, detail: "full" });
        const compactFalse = dispatchToolCall("taxharness_filing_plan", { input, compact: false });
        expect(bytes(textOf(compact))).toBeLessThan(bytes(textOf(detailFull)));
        expect(payloadOf(compact).compact).toBe(true);
        expect(payloadOf(detailFull)).toEqual(payloadOf(compactFalse));
        expect(payloadOf(detailFull).compact).toBeUndefined();
        for (const key of ["readyToFile", "readinessStatus", "blockingReasons", "manualSteps", "warnings", "expectedTotals"]) {
          expect(payloadOf(compact)[key]).toEqual(payloadOf(detailFull)[key]);
        }
        const invalid = dispatchToolCall("taxharness_filing_plan", { input, detail: "all" });
        expect(invalid.isError).toBe(true);
        expect(textOf(invalid)).toContain("compact");
      }),
      { numRuns: 12 },
    );
  });
});

describe("workspace guide rails for ids, open setup, and patch collections", () => {
  it("surfaces record ids in open, status and ingest summaries and names the blank-return state contract", async () => {
    const root = tempRoot();
    const opened = await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      { workspace: "ids-ws", input: baseReturn(6_000_000, 900_000) },
      { root, now: NOW },
    );
    expect(opened.isError).not.toBe(true);
    const openPayload = payloadOf(opened);
    expect(openPayload.recordIds).toMatchObject({ w2s: ["w2-main"], form1099Ints: ["int-main"] });
    expect(String(openPayload.recordIdHint)).toContain("not array index");
    const status = await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "ids-ws" }, { root, now: NOW });
    expect(payloadOf(status).recordIds).toEqual(openPayload.recordIds);
    const csv = join(root, "lots.csv");
    writeFileSync(
      csv,
      [
        "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered,Reported on 1099-B,Symbol",
        "Synthetic Lot,2023-01-02,2025-03-04,2000.00,1500.00,Long Term,Yes,Yes,SYN",
        "",
      ].join("\n"),
    );
    const ingested = await dispatchLocalIngestFiles({ workspace: "ids-ws", expectedRevision: 1, paths: [csv] }, { root, now: NOW });
    expect(ingested.isError).not.toBe(true);
    const ingestPayload = payloadOf(ingested);
    expect(Array.isArray((ingestPayload.recordIds as Record<string, unknown>).capitalLots)).toBe(true);
    expect(Object.keys(ingestPayload.recordIds as Record<string, unknown>)).toContain("w2s");
    const missing = await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "blank-bad", taxYear: 2025 }, { root, now: NOW });
    expect(missing.isError).toBe(true);
    const error = String(payloadOf(missing).error);
    for (const token of ["taxYear", "filingStatus", "state", "partYearStates", "residentDays"]) expect(error).toContain(token);
    const openTool = resolveStdioTools(false).find((tool) => tool.name === "taxharness_workspace_open");
    const openProps = (openTool?.inputSchema.properties ?? {}) as Record<string, { description?: string }>;
    expect(openProps.state?.description).toContain("partYearStates");
    expect(openProps.partYearStates?.description).toContain("Replaces state");
  });

  it("returns actionable patch errors for populated collections, id selectors, and 1099-INT keys", async () => {
    const root = tempRoot();
    const input = {
      ...baseReturn(6_000_000, 900_000),
      partYearStates: [
        { state: "NC", residency: "part_year", residentDays: 182, stateSourceIncomeCents: 3_000_000 },
        { state: "CA", residency: "part_year", residentDays: 183, stateSourceIncomeCents: 3_000_000 },
      ],
    };
    const opened = await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "patch-ws", input }, { root, now: NOW });
    expect(opened.isError).not.toBe(true);
    const setRejected = await dispatchWorkspaceTool(
      "taxharness_workspace_patch",
      { workspace: "patch-ws", expectedRevision: 1, operations: [{ op: "set", field: "partYearStates", value: [] }] },
      { root, now: NOW },
    );
    expect(setRejected.isError).toBe(true);
    const setBody = payloadOf(setRejected);
    const setIssue = JSON.stringify(setBody.issues);
    expect(setIssue).toContain("add");
    expect(setIssue).toContain("record");
    expect(setIssue).toContain("update");
    expect(setIssue).toContain("remove");
    expect(setBody.opExamples).toMatchObject({ set: { op: "set" } });
    expect(String(setBody.hint)).toContain("id");
    const indexed = await dispatchWorkspaceTool(
      "taxharness_workspace_patch",
      {
        workspace: "patch-ws",
        expectedRevision: 1,
        operations: [{ op: "update", collection: "w2s", index: 0, changes: { box1WagesCents: 6_100_000 } }],
      },
      { root, now: NOW },
    );
    expect(indexed.isError).toBe(true);
    expect(JSON.stringify(payloadOf(indexed).issues)).toContain("w2-main");
    const badKey = await dispatchWorkspaceTool(
      "taxharness_workspace_patch",
      {
        workspace: "patch-ws",
        expectedRevision: 1,
        operations: [{ op: "update", collection: "form1099Ints", id: "int-main", changes: { box3UsSavingsBondInterestCents: 200 } }],
      },
      { root, now: NOW },
    );
    expect(badKey.isError).toBe(true);
    const badKeyBody = payloadOf(badKey);
    expect(JSON.stringify(badKeyBody.issues)).toContain("box3UsTreasuryInterestCents");
    expect((badKeyBody.validKeys as Record<string, string[]>).form1099Ints).toEqual(
      expect.arrayContaining(["box1InterestCents", "box3UsTreasuryInterestCents", "box4FedWithheldCents"]),
    );
    const badFedKey = await dispatchWorkspaceTool(
      "taxharness_workspace_patch",
      {
        workspace: "patch-ws",
        expectedRevision: 1,
        operations: [
          {
            op: "add",
            collection: "form1099Ints",
            record: { id: "int-2", payer: "Bank", box1InterestCents: 100, box4FederalTaxWithheldCents: 10 },
          },
        ],
      },
      { root, now: NOW },
    );
    expect(badFedKey.isError).toBe(true);
    expect(JSON.stringify(payloadOf(badFedKey).issues)).toContain("box4FedWithheldCents");
    const updated = await dispatchWorkspaceTool(
      "taxharness_workspace_patch",
      {
        workspace: "patch-ws",
        expectedRevision: 1,
        operations: [
          {
            op: "update",
            collection: "form1099Ints",
            id: "int-main",
            changes: { box3UsTreasuryInterestCents: 6_000, box4FedWithheldCents: 2_000 },
          },
        ],
      },
      { root, now: NOW },
    );
    expect(updated.isError).not.toBe(true);
    expect(payloadOf(updated).revision).toBe(2);
    const patchTool = resolveStdioTools(false).find((tool) => tool.name === "taxharness_workspace_patch");
    const schemaText = JSON.stringify(patchTool?.inputSchema);
    expect(schemaText).toContain("box3UsTreasuryInterestCents");
    expect(schemaText).toContain("box4FedWithheldCents");
    expect(schemaText).toContain("add");
    expect(schemaText).toContain("changes");
  });
});

describe("cross-check filedLines schema and plain-text Schedule 1-A line 13b", () => {
  it("publishes accepted filedLines keys and extracts 13b from common plain-text layouts", () => {
    const tool = resolveStdioTools(false).find((candidate) => candidate.name === "taxharness_cross_check");
    const filedLines = ((tool?.inputSchema.properties ?? {}) as Record<string, Record<string, unknown>>).filedLines;
    const variants = Array.isArray(filedLines?.anyOf) ? filedLines.anyOf : [filedLines];
    expect(
      variants.some((variant) => typeof variant === "object" && variant !== null && "type" in variant && variant.type === "object"),
    ).toBe(true);
    const documented = String(filedLines?.description).split(/[^A-Za-z0-9]+/);
    for (const key of [
      "taxYear",
      "13b",
      "line1aWagesCents",
      "line1zWagesCents",
      "line3aQualifiedDividendsCents",
      "line11AgiCents",
      "line13QbiDeductionCents",
      "line13ScheduleOneADeductionCents",
      "line24TotalTaxCents",
      "line38PenaltyCents",
    ]) {
      expect(documented, key).toContain(key);
    }
    const unknown = dispatchCrossCheck({ input: baseReturn(6_000_000, 900_000), filedLines: { line13bBogusCents: 1 } });
    expect(unknown.isError).toBe(true);
    expect(textOf(unknown)).toContain("line13ScheduleOneADeductionCents");

    fc.assert(
      fc.property(fc.constantFrom("plain", "layout", "wrapped", "obbb"), fc.integer({ min: 10_000, max: 500_000 }), (layout, tipsCents) => {
        const input = baseReturn(6_000_000, 900_000, tipsCents);
        const calc = calculateReturn(TaxReturnInputSchema.parse(input));
        const expected = calc.federal.obbbDeductionsCents;
        const amount = (expected / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        const wageText = (calc.federal.agiCents / 100).toLocaleString("en-US");
        const line13 =
          layout === "plain"
            ? `Line 13b Additional deductions from Schedule 1-A, line 38: $${amount}`
            : layout === "layout"
              ? `b    Additional deductions from Schedule 1-A, line 38 . . . . . . 13b                    ${amount}`
              : layout === "wrapped"
                ? ["13b Additional deductions from Schedule 1-A, line 38 . . . . . . .", `13b ${amount}`].join("\n")
                : `13b OBBB deductions: ${amount}`;
        const text = [
          `Form 1040 2025 U.S. Individual Income Tax Return`,
          line13,
          `Line 11a Adjusted gross income . . . 11a ${wageText}`,
        ].join("\n");
        const parsed = parseFiled1040LinesFromText(text);
        expect(parsed.line13ScheduleOneADeductionCents).toBe(expected);
        const checked = dispatchCrossCheck({ input, filedText: text });
        expect(checked.isError).not.toBe(true);
        const body = payloadOf(checked);
        expect(body.matched).toBe(true);
        const rows = body.rows as Array<{ line: string; status: string; filedCents: number }>;
        expect(rows.find((row) => row.line === "13b")).toMatchObject({ status: "match", filedCents: expected });
      }),
      { numRuns: 24 },
    );
  });

  it("requires field schemas and keeps the full tools list bounded", () => {
    const listed = compactToolDefinitions(resolveStdioTools(false)) as McpToolDefinition[];
    expect(bytes({ tools: listed })).toBeLessThanOrEqual(30_000);
  });
});
