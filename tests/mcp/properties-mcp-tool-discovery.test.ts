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
import { TOOL_SEARCH_ALIASES } from "../../src/mcp/tool-search.js";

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
    expect(Buffer.byteLength(JSON.stringify(compactToolDefinitions(registered)))).toBeLessThanOrEqual(30_000);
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

  it("maps every search alias entry to a registered stdio tool", () => {
    const aliasKeys = Object.keys(TOOL_SEARCH_ALIASES);
    expect(aliasKeys.length).toBeGreaterThan(0);
    for (const key of aliasKeys) {
      expect(names).toContain(key);
      expect(TOOL_SEARCH_ALIASES[key]?.length).toBeGreaterThan(0);
    }
  });

  it("resolves hyphenated and compact IRS form queries and tax-domain aliases with inline schemas", () => {
    for (const query of ["W-2", "w-2", "w2"]) {
      const payload = structured(searchTools(registered, { query }));
      const found = matches(searchTools(registered, { query }));
      const foundNames = found.map((match) => match.name);
      expect(Number(payload.total)).toBeLessThanOrEqual(3);
      expect(foundNames).toContain("taxharness_workspace_confirm");
      expect(foundNames).toContain("taxharness_reconcile_equity_comp");
      expect(found.every((match) => match.inputSchema !== undefined)).toBe(true);
    }

    for (const query of ["1099-DA", "1099-da", "1099da"]) {
      const res = searchTools(registered, { query });
      const found = matches(res);
      const foundNames = found.map((match) => match.name);
      expect(Number(structured(res).total)).toBeLessThanOrEqual(3);
      expect(foundNames[0]).toBe("taxharness_fill_wallet_basis");
      expect(foundNames).not.toContain("taxharness_validate");
      expect(foundNames).not.toContain("taxharness_check_gaps");
      expect(found.every((match) => match.inputSchema !== undefined)).toBe(true);
    }

    for (const query of ["1040-X", "1040-x", "1040x"]) {
      const res = searchTools(registered, { query });
      const found = matches(res);
      const foundNames = found.map((match) => match.name);
      expect(Number(structured(res).total)).toBeLessThanOrEqual(3);
      expect(foundNames[0]).toBe("taxharness_amend_return");
      expect(foundNames).not.toContain("taxharness_cross_check");
      expect(found.every((match) => match.inputSchema !== undefined)).toBe(true);
    }

    for (const query of ["K-1", "k-1", "k1", "crypto", "bitcoin", "turbotax"]) {
      const res = searchTools(registered, { query });
      const found = matches(res);
      expect(found.length).toBeGreaterThanOrEqual(1);
      expect(Number(structured(res).total)).toBeLessThanOrEqual(3);
      expect(found.every((match) => names.includes(String(match.name)) && match.inputSchema !== undefined)).toBe(true);
    }

    const daMatches = matches(searchTools(registered, { query: "da" })).map((match) => match.name);
    expect(daMatches).not.toContain("taxharness_validate");
    expect(daMatches).not.toContain("taxharness_check_gaps");
  });

  it("treats numeric plurals and spaced form spellings as the hyphenated form and finds numeric bases in their area", () => {
    const foundNames = (args: Record<string, unknown>) => matches(searchTools(registered, args)).map((match) => String(match.name));
    for (const [spaced, hyphenated] of [
      ["1099 DA", "1099-DA"],
      ["K 1", "K-1"],
      ["W 2", "W-2"],
      ["1040 X", "1040-X"],
      ["schedule K 1", "schedule k-1"],
    ] as const) {
      expect(foundNames({ query: spaced })).toEqual(foundNames({ query: hyphenated }));
    }
    expect(foundNames({ query: "1099 DA" })[0]).toBe("taxharness_fill_wallet_basis");
    expect(foundNames({ query: "1099s" })).toEqual(foundNames({ query: "1099" }));
    expect(foundNames({ query: "1099s" })).toContain("taxharness_ingest_files");
    expect(foundNames({ query: "1040s" })).toEqual(foundNames({ query: "1040" }));
    expect(foundNames({ query: "1040", category: "amend" })).toContain("taxharness_amend_return");
    expect(foundNames({ query: "1099", category: "investor" })).toContain("taxharness_fill_wallet_basis");
    expect(foundNames({ query: "1099 DA" })).not.toContain("taxharness_validate");
    expect(foundNames({ query: "K 1" })).not.toContain("taxharness_validate");
  });

  it("falls back to the bare numeric base for generic spaced, hyphenated and compact form variants", () => {
    const foundNames = (args: Record<string, unknown>) => matches(searchTools(registered, args)).map((match) => String(match.name));
    const generic1099 = foundNames({ query: "1099" });
    expect(generic1099).toContain("taxharness_ingest_files");
    fc.assert(
      fc.property(fc.constantFrom("INT", "DIV", "NEC", "MISC", "R", "G", "K", "Q", "SA"), (suffix) => {
        for (const query of [`1099 ${suffix}`, `1099-${suffix}`, `1099${suffix}`]) {
          expect(foundNames({ query })).toEqual(generic1099);
        }
      }),
      { numRuns: 36 },
    );
    expect(foundNames({ query: "ssa 1099" })).toEqual(generic1099);
    expect(foundNames({ query: "SSA-1099" })).toEqual(generic1099);
    expect(foundNames({ query: "1099 DA" })).toEqual(foundNames({ query: "1099-DA" }));
    expect(foundNames({ query: "1099 DA" })).not.toEqual(generic1099);
  });

  it("returns zero matches with browse guidance for punctuation-only, 1-char, or prefix-only queries", () => {
    for (const query of ["???", "a", "taxharness"]) {
      const payload = structured(searchTools(registered, { query }));
      expect(payload).toMatchObject({ total: 0, matches: [], next: "No tools matched. Omit query to browse every tool by area." });
    }

    fc.assert(
      fc.property(
        fc.stringMatching(/^[^a-zA-Z0-9]+$/).filter((value) => value.trim().length > 0),
        (punctuationQuery) => {
          const payload = structured(searchTools(registered, { query: punctuationQuery }));
          expect(payload.total).toBe(0);
          expect(payload.matches).toEqual([]);
          expect(typeof payload.next).toBe("string");
        },
      ),
    );
  });

  it("never leaks ui tools through search queries in headless mode", () => {
    const headlessRegistered = resolveStdioTools(true);
    const headlessNames = new Set(headlessRegistered.map((tool) => tool.name));
    for (const query of ["ui", "bridge", "browser", "127.0.0.1", "W-2", "1099-DA", "1040-X", "K-1", "crypto", "turbotax"]) {
      const found = matches(searchTools(headlessRegistered, { query }));
      for (const match of found) {
        expect(headlessNames.has(String(match.name))).toBe(true);
        expect(match.area).not.toBe("ui");
      }
    }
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
