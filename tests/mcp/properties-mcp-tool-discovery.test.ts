import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { compactToolDefinitions } from "../../src/mcp/core/tool-list.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import type { StdioToolOutcome } from "../../src/mcp/stdio-dispatch.js";
import {
  createDiscoveryDispatcher,
  DISCOVERY_TOOLS,
  discoveryToolsFor,
  resolveToolMode,
  searchTools,
  TOOL_CATEGORIES,
  toolCategory,
} from "../../src/mcp/tool-discovery.js";

const registered = resolveStdioTools(false);
const names = registered.map((tool) => tool.name);
const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};
const structured = (result: unknown) => asRecord(asRecord(result).structuredContent);
const matches = (result: unknown) => {
  const list = structured(result).matches;
  return Array.isArray(list) ? list.map(asRecord) : [];
};

describe("compact tool discovery", () => {
  it("files every registered stdio tool under exactly one advertised area", () => {
    for (const name of names) expect(TOOL_CATEGORIES).toContain(toolCategory(name));
    for (const category of TOOL_CATEGORIES) expect(names.some((name) => toolCategory(name) === category)).toBe(true);
    expect(toolCategory("taxharness_tool_call")).toBeUndefined();
    const listed = compactToolDefinitions(DISCOVERY_TOOLS);
    expect(listed.map((tool) => tool.name)).toEqual(["taxharness_tool_search", "taxharness_tool_call", "taxharness_code_execute"]);
    expect(Buffer.byteLength(JSON.stringify(listed))).toBeLessThanOrEqual(4_500);
    expect(listed[2]?.description).toMatch(/Never do tax math in JS/);
    for (const category of TOOL_CATEGORIES) expect(listed[0]?.description).toContain(category);
  });

  it("defaults to compact, lets the flag beat the environment and rejects unknown modes", () => {
    expect(resolveToolMode({}, [])).toEqual({ ok: true, mode: "compact" });
    expect(resolveToolMode({ TAXHARNESS_MCP_TOOL_MODE: "FULL" }, [])).toEqual({ ok: true, mode: "full" });
    expect(resolveToolMode({ TAXHARNESS_MCP_TOOL_MODE: "full" }, ["--tool-mode=compact"])).toEqual({ ok: true, mode: "compact" });
    expect(resolveToolMode({}, ["--tool-mode=compact", "--tool-mode=full"])).toEqual({ ok: true, mode: "full" });
    expect(resolveToolMode({}, ["--tool-mode", "full"])).toEqual({ ok: true, mode: "full" });
    expect(resolveToolMode({ TAXHARNESS_MCP_TOOL_MODE: "full" }, ["--tool-mode", "compact"])).toEqual({ ok: true, mode: "compact" });
    expect(resolveToolMode({}, ["--tool-mode=full", "--tool-mode", "compact"])).toEqual({ ok: true, mode: "compact" });
    expect(resolveToolMode({}, ["--tool-mode", "compact", "--tool-mode=full"])).toEqual({ ok: true, mode: "full" });
    expect(resolveToolMode({ TAXHARNESS_MCP_TOOL_MODE: "eval" }, []).ok).toBe(false);
    expect(resolveToolMode({}, ["--tool-mode"]).ok).toBe(false);
    expect(resolveToolMode({}, ["--tool-mode", "--no-ui-bridge"]).ok).toBe(false);
    expect(resolveToolMode({}, ["--tool-mode="]).ok).toBe(false);
    expect(resolveToolMode({}, ["--tool-mode", "eval"]).ok).toBe(false);
  });

  it("omits and rejects the ui category in headless tool discovery", async () => {
    const headlessRegistered = resolveStdioTools(true);
    const headlessDiscovery = discoveryToolsFor(headlessRegistered);
    const searchTool = headlessDiscovery[0];
    expect(searchTool?.name).toBe("taxharness_tool_search");
    expect(searchTool?.description).not.toMatch(/\bui\b/);
    const schemaProps = asRecord(asRecord(searchTool?.inputSchema).properties);
    const categoryEnum = asRecord(schemaProps.category).enum;
    expect(Array.isArray(categoryEnum)).toBe(true);
    expect(categoryEnum).not.toContain("ui");
    expect(asRecord(searchTools(headlessRegistered, { category: "ui" })).isError).toBe(true);
    const base = async (): Promise<StdioToolOutcome> => ({ kind: "result", result: { structuredContent: {} } });
    const dispatch = createDiscoveryDispatcher(headlessRegistered, base);
    const outcome = await dispatch("taxharness_tool_search", { category: "ui" });
    expect(outcome.kind === "result" && asRecord(outcome.result).isError).toBe(true);
  });

  it("browses every tool by area and returns schemas for small or requested result sets", () => {
    const areas = asRecord(structured(searchTools(registered, {})).areas);
    expect(
      Object.values(areas)
        .flatMap((area) => Object.keys(asRecord(area)))
        .sort(),
    ).toEqual([...names].sort());
    const exact = matches(searchTools(registered, { query: "taxharness_calculate" }));
    expect(exact.map((match) => match.name)).toEqual(["taxharness_calculate"]);
    const compacted = new Map(compactToolDefinitions(registered).map((tool) => [tool.name, tool]));
    const compactedCalculate = compacted.get("taxharness_calculate");
    const compactedValidate = compacted.get("taxharness_validate");
    const compactedFilingPlan = compacted.get("taxharness_filing_plan");
    expect(exact[0]?.inputSchema).toEqual(compactedCalculate?.inputSchema);
    expect(exact[0]?.outputSchema).toEqual(compactedCalculate?.outputSchema);
    expect(asRecord(exact[0]?.outputSchema).type).toBe("object");
    const workspace = matches(searchTools(registered, { category: "workspace" }));
    expect(workspace.length).toBeGreaterThan(3);
    expect(
      workspace.every((match) => match.area === "workspace" && match.inputSchema === undefined && match.outputSchema === undefined),
    ).toBe(true);
    expect(matches(searchTools(registered, { category: "workspace", includeSchema: true })).every((match) => match.inputSchema)).toBe(true);
    const calcAreaWithoutSchema = matches(searchTools(registered, { category: "calculate" }));
    expect(calcAreaWithoutSchema.length).toBeGreaterThan(3);
    expect(calcAreaWithoutSchema.every((match) => match.outputSchema === undefined)).toBe(true);
    const calcAreaWithSchema = matches(searchTools(registered, { category: "calculate", includeSchema: true }));
    expect(calcAreaWithSchema.find((match) => match.name === "taxharness_calculate")?.outputSchema).toEqual(
      compactedCalculate?.outputSchema,
    );
    expect(calcAreaWithSchema.find((match) => match.name === "taxharness_validate")?.outputSchema).toEqual(compactedValidate?.outputSchema);
    expect(asRecord(compactedValidate?.outputSchema).type).toBe("object");
    expect(calcAreaWithSchema.find((match) => match.name === "taxharness_template")?.outputSchema).toBeUndefined();
    expect(calcAreaWithSchema.find((match) => match.name === "taxharness_receipts")?.outputSchema).toBeUndefined();
    const byNames = matches(searchTools(registered, { names: ["taxharness_calculate", "taxharness_filing_plan", "taxharness_template"] }));
    expect(byNames.find((match) => match.name === "taxharness_calculate")?.outputSchema).toEqual(compactedCalculate?.outputSchema);
    expect(byNames.find((match) => match.name === "taxharness_filing_plan")?.outputSchema).toEqual(compactedFilingPlan?.outputSchema);
    expect(asRecord(compactedFilingPlan?.outputSchema).type).toBe("object");
    expect(byNames.find((match) => match.name === "taxharness_template")?.outputSchema).toBeUndefined();
    const byNamesNoSchema = matches(searchTools(registered, { names: ["taxharness_calculate"], includeSchema: false }));
    expect(byNamesNoSchema[0]?.inputSchema).toBeUndefined();
    expect(byNamesNoSchema[0]?.outputSchema).toBeUndefined();
    expect(structured(searchTools(registered, { query: "zzzz qqqq" }))).toMatchObject({ total: 0, matches: [] });
    expect(asRecord(searchTools(registered, { category: "eval" })).isError).toBe(true);
  });

  it("only ever returns registered tools, at most ten, with a consistent total", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 40 }), fc.option(fc.constantFrom(...TOOL_CATEGORIES), { nil: undefined }), (query, category) => {
        const result = searchTools(registered, { query, ...(category && { category }) });
        const found = matches(result);
        const total = Number(structured(result).total);
        if (query.trim() === "" && category === undefined) return;
        expect(found.length).toBeLessThanOrEqual(10);
        expect(total).toBeGreaterThanOrEqual(found.length);
        for (const match of found) {
          expect(names).toContain(match.name);
          if (category) expect(match.area).toBe(category);
        }
      }),
    );
  });

  it("routes taxharness_tool_call through the shared dispatcher and refuses anything else", async () => {
    const seen: [string, Record<string, unknown>][] = [];
    const base = async (name: string, args: Record<string, unknown>): Promise<StdioToolOutcome> => {
      seen.push([name, args]);
      return name === "taxharness_validate"
        ? { kind: "error", error: { code: -32603, message: "Internal error." } }
        : { kind: "result", result: { structuredContent: { ok: name } } };
    };
    const dispatch = createDiscoveryDispatcher(registered, base);
    expect(await dispatch("taxharness_tool_call", { name: "taxharness_calculate", arguments: { input: { taxYear: 2025 } } })).toEqual({
      kind: "result",
      result: { structuredContent: { ok: "taxharness_calculate" } },
    });
    expect(seen).toEqual([["taxharness_calculate", { input: { taxYear: 2025 } }]]);
    const failed = await dispatch("taxharness_tool_call", { name: "taxharness_validate" });
    expect(failed.kind === "result" && asRecord(failed.result).isError).toBe(true);
    for (const args of [
      { name: "taxharness_tool_call", arguments: {} },
      { name: "taxharness_tool_search" },
      { name: "taxharness_nope" },
      { name: "taxharness_calculate", arguments: [] },
      { name: "taxharness_calculate", extra: true },
    ]) {
      const outcome = await dispatch("taxharness_tool_call", args);
      expect(outcome.kind === "result" && asRecord(outcome.result).isError).toBe(true);
    }
    expect(seen).toHaveLength(2);
    expect(await dispatch("taxharness_txf", { input: {} })).toEqual({
      kind: "result",
      result: { structuredContent: { ok: "taxharness_txf" } },
    });
  });
});
