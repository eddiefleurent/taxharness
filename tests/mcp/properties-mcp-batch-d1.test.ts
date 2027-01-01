import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { readMcpResource, WORKSPACE_GUIDE_URI } from "../../src/mcp/core/resources.js";
import { dispatchTemplateCall } from "../../src/mcp/core/template-tool.js";
import { compactToolDefinitions } from "../../src/mcp/core/tool-list.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { DISCOVERY_TOOLS, searchTools, TOOL_CATEGORIES } from "../../src/mcp/tool-discovery.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";

const NOW = () => "2026-04-01T12:00:00.000Z";
const registered = resolveStdioTools(false);
const originals = new Map(registered.map((tool) => [tool.name, tool]));
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(asRecord) : [];
}

const bytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value));

function search(args: Record<string, unknown>) {
  const result = searchTools(registered, args);
  expect(result.isError).not.toBe(true);
  const payload = asRecord(result.structuredContent);
  return { payload, matches: records(payload.matches), size: bytes(result) };
}

async function openAndRead(args: Record<string, unknown>) {
  const root = mkdtempSync(join(tmpdir(), "taxharness-batch-d1-"));
  roots.push(root);
  const opened = await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "d1", ...args }, { root, now: NOW });
  expect(opened.isError, opened.content[0]?.text).not.toBe(true);
  const status = await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "d1", includeInput: true }, { root, now: NOW });
  const payload = asRecord(status.structuredContent);
  return {
    roundingMode: asRecord(payload.input).roundingMode,
    opened: JSON.stringify(opened.structuredContent),
    status: JSON.stringify(payload),
  };
}

describe("MCP batch D1 tool listings", () => {
  it("advertises read and verify batching within both tools/list byte budgets", () => {
    const compact = compactToolDefinitions(DISCOVERY_TOOLS);
    expect(bytes({ tools: compact })).toBeLessThanOrEqual(2_200);
    expect(bytes({ tools: compactToolDefinitions(registered), ttlMs: 3_600_000 })).toBeLessThanOrEqual(30_000);
    const description = compact.find((tool) => tool.name === "taxharness_code_execute")?.description ?? "";
    expect(description).toMatch(/2\+ read\/verify calls/);
    expect(description).toMatch(/batch.*1 round trip.*only needed fields/);
    for (const name of ["calculate", "receipts", "check_gaps", "cross_check", "filing_plan"]) {
      expect(description).toContain(name);
      expect(originals.has(`taxharness_${name}`)).toBe(true);
    }
  });

  it("lists the allowed part-year residency values on workspace_open", () => {
    const open = compactToolDefinitions(registered).find((tool) => tool.name === "taxharness_workspace_open");
    const items = asRecord(asRecord(asRecord(open?.inputSchema.properties).partYearStates).items);
    expect(asRecord(asRecord(items.properties).residency).enum).toEqual(["full_year", "part_year", "nonresident"]);
    expect(items.required).toEqual(["state", "residency"]);
  });
});

describe("MCP batch D1 lean tool search", () => {
  it("keeps names, descriptions, required args and every argument key without JSON Schemas", () => {
    fc.assert(
      fc.property(fc.subarray([...originals.keys()], { minLength: 1, maxLength: 20 }), (names) => {
        const lean = search({ names });
        const full = search({ names, detail: "full" });
        expect(lean.size).toBeLessThan(full.size);
        expect(lean.matches.map((match) => match.name)).toEqual(names);
        expect(String(lean.payload.next)).toContain('detail: "full"');
        for (const match of lean.matches) {
          const tool = originals.get(String(match.name));
          expect(match.description).toBe(tool?.description);
          expect(Object.keys(asRecord(match.argKeys))).toEqual(Object.keys(asRecord(tool?.inputSchema.properties)));
          expect(match.required).toEqual(tool?.inputSchema.required ?? []);
          expect(match).not.toHaveProperty("inputSchema");
          expect(match).not.toHaveProperty("outputSchema");
        }
        for (const match of full.matches) expect(match.inputSchema).toEqual(originals.get(String(match.name))?.inputSchema);
      }),
      { numRuns: 30 },
    );
  });

  it("at least halves search bytes across typical queries and never exceeds full for any category", () => {
    const queries = ["tax return", "import 1099", "filing", "calculate", "open workspace", "W-2", "hsa", "filing packet"];
    const total = (extra: Record<string, unknown>) => queries.reduce((sum, query) => sum + search({ query, ...extra }).size, 0);
    expect(total({})).toBeLessThan(total({ detail: "full" }) / 2);
    for (const category of TOOL_CATEGORIES) {
      expect(search({ category }).size, category).toBeLessThan(search({ category, detail: "full" }).size);
    }
  });

  it("summarizes enums and one level of nested keys, and honors an explicit includeSchema", () => {
    const [patch, template] = search({ names: ["workspace_patch", "template"] }).matches;
    expect(asRecord(patch?.argKeys).operations).toMatch(/^\{op,.*field\?.*\}\[\]$/);
    expect(asRecord(template?.argKeys).detail).toBe("compact|full");
    const explicit = search({ names: ["workspace_patch"], includeSchema: true }).matches[0];
    expect(asRecord(explicit?.inputSchema).type).toBe("object");
    const bare = search({ names: ["workspace_patch"], includeSchema: false }).matches[0];
    expect(bare).not.toHaveProperty("argKeys");
    expect(bare).not.toHaveProperty("inputSchema");
  });
});

describe("MCP batch D1 template and workspace defaults", () => {
  it("advertises dotted and indexed template paths that resolve in compact mode", () => {
    const hint = String(asRecord(dispatchTemplateCall({ fields: ["*"] }).structuredContent).hint);
    expect(hint).toMatch(/dotted\/indexed paths/i);
    expect(hint).toContain('detail: "compact"');
    const paths = ["form8863.students", "scheduleCBusinesses[0].otherExpenses"];
    for (const path of paths) expect(hint).toContain(path);
    const compact = asRecord(dispatchTemplateCall({ fields: paths }).structuredContent);
    expect(compact.unknownFieldCount).toBeUndefined();
    expect(Object.keys(asRecord(compact.fieldSchemas))).toHaveLength(paths.length);
    expect(bytes(compact)).toBeLessThan(bytes(dispatchTemplateCall({ fields: paths, detail: "full" }).structuredContent));
  });

  it("opens blank returns in whole dollars unless a rounding mode is given", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(2024, 2025),
        fc.constantFrom("single", "mfj", "hoh", "mfs"),
        fc.constantFrom("none", "TX", "NC", "CA"),
        fc.constantFrom(undefined, "cents", "wholeDollar"),
        async (taxYear, filingStatus, state, roundingMode) => {
          const result = await openAndRead({ taxYear, filingStatus, state, ...(roundingMode && { roundingMode }) });
          expect(result.roundingMode).toBe(roundingMode ?? "wholeDollar");
          expect(result.opened.includes("CENTS_ESTIMATE")).toBe(roundingMode === "cents");
          expect(result.status.includes("CENTS_ESTIMATE")).toBe(roundingMode === "cents");
        },
      ),
      { numRuns: 20 },
    );
  });

  it("honors the rounding mode inside a supplied input", async () => {
    for (const roundingMode of ["cents", "wholeDollar"]) {
      const result = await openAndRead({ input: { taxYear: 2025, filingStatus: "single", state: "none", roundingMode } });
      expect(result.roundingMode).toBe(roundingMode);
    }
  });

  it("documents wholeDollar blank drafts and full-schema lookup in the workspace guide", () => {
    const guide = readMcpResource(WORKSPACE_GUIDE_URI, true, false, true);
    expect(guide.ok).toBe(true);
    if (!guide.ok) return;
    const text = guide.content.text;
    expect(text).toMatch(/blank draft opens in `wholeDollar` by default/);
    expect(text).toContain('roundingMode: "cents"');
    expect(text).toContain("CENTS_ESTIMATE");
    expect(text).toContain("compact `argKeys` summaries");
    expect(text).toContain('detail: "full"');
    expect(text).toContain("includeSchema: true");
  });
});
