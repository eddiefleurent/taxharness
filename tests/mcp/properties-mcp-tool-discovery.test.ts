import { spawn } from "node:child_process";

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
import { rankTools, TOOL_SEARCH_ALIASES } from "../../src/mcp/tool-search.js";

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
    expect(Buffer.byteLength(JSON.stringify({ tools: listed }))).toBeLessThanOrEqual(4_500);
    expect(Buffer.byteLength(JSON.stringify({ tools: compactToolDefinitions(registered) }))).toBeLessThanOrEqual(30_000);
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
    const headlessBadCat = searchTools(headlessRegistered, { category: "ui" });
    expect(asRecord(headlessBadCat).isError).toBe(true);
    const headlessBadCatErr = String(asRecord(JSON.parse(headlessBadCat.content[0]?.text ?? "{}")).error);
    expect(headlessBadCatErr).toContain("Allowed:");
    expect(headlessBadCatErr).not.toMatch(/\bui\b/);
    const base = async (): Promise<StdioToolOutcome> => ({ kind: "result", result: { structuredContent: {} } });
    const dispatch = createDiscoveryDispatcher(headlessRegistered, base);
    const outcome = await dispatch("taxharness_tool_search", { category: "ui" });
    expect(outcome.kind === "result" && asRecord(outcome.result).isError).toBe(true);
    const headlessShort = await dispatch("taxharness_tool_call", { name: "ui_bridge_start", arguments: {} });
    expect(headlessShort.kind === "result" && asRecord(headlessShort.result).isError).toBe(true);
    expect(JSON.stringify(headlessShort)).not.toContain("taxharness_ui_bridge_start");
  });

  it("browses every tool by area and returns schemas for small or requested result sets", () => {
    const areas = asRecord(structured(searchTools(registered, {})).areas);
    expect(
      Object.values(areas)
        .flatMap((area) => Object.keys(asRecord(area)))
        .sort(),
    ).toEqual([...names].sort());
    const exact = matches(searchTools(registered, { query: "taxharness_calculate", detail: "full" }));
    expect(exact.map((match) => match.name)).toEqual(["taxharness_calculate"]);
    const original = new Map(registered.map((tool) => [tool.name, tool]));
    const originalCalculate = original.get("taxharness_calculate");
    const originalValidate = original.get("taxharness_validate");
    const originalFilingPlan = original.get("taxharness_filing_plan");
    expect(exact[0]?.inputSchema).toEqual(originalCalculate?.inputSchema);
    expect(exact[0]?.outputSchema).toEqual(originalCalculate?.outputSchema);
    expect(asRecord(exact[0]?.outputSchema).type).toBe("object");
    const workspaceRes = searchTools(registered, { category: "workspace" });
    const workspace = matches(workspaceRes);
    expect(workspace.length).toBeGreaterThan(3);
    expect(
      workspace.every((match) => match.area === "workspace" && match.inputSchema === undefined && match.outputSchema === undefined),
    ).toBe(true);
    expect(structured(workspaceRes).next).toBe('Pass names: [...] for argKeys; add detail: "full" for full JSON Schema.');
    expect(matches(searchTools(registered, { category: "workspace", includeSchema: true })).every((match) => match.inputSchema)).toBe(true);
    const calcAreaWithoutSchema = matches(searchTools(registered, { category: "calculate" }));
    expect(calcAreaWithoutSchema.length).toBeGreaterThan(3);
    expect(calcAreaWithoutSchema.every((match) => match.outputSchema === undefined)).toBe(true);
    const calcAreaWithSchema = matches(searchTools(registered, { category: "calculate", includeSchema: true, detail: "full" }));
    expect(calcAreaWithSchema.find((match) => match.name === "taxharness_calculate")?.outputSchema).toEqual(
      originalCalculate?.outputSchema,
    );
    expect(calcAreaWithSchema.find((match) => match.name === "taxharness_validate")?.outputSchema).toEqual(originalValidate?.outputSchema);
    expect(asRecord(originalValidate?.outputSchema).type).toBe("object");
    expect(calcAreaWithSchema.find((match) => match.name === "taxharness_template")?.outputSchema).toEqual(
      original.get("taxharness_template")?.outputSchema,
    );
    expect(calcAreaWithSchema.find((match) => match.name === "taxharness_receipts")?.outputSchema).toEqual(
      original.get("taxharness_receipts")?.outputSchema,
    );
    const byNames = matches(
      searchTools(registered, { names: ["taxharness_calculate", "taxharness_filing_plan", "taxharness_template"], detail: "full" }),
    );
    expect(byNames.find((match) => match.name === "taxharness_calculate")?.outputSchema).toEqual(originalCalculate?.outputSchema);
    expect(byNames.find((match) => match.name === "taxharness_filing_plan")?.outputSchema).toEqual(originalFilingPlan?.outputSchema);
    expect(asRecord(originalFilingPlan?.outputSchema).type).toBe("object");
    expect(byNames.find((match) => match.name === "taxharness_template")?.outputSchema).toEqual(
      original.get("taxharness_template")?.outputSchema,
    );
    const byNamesNoSchema = matches(searchTools(registered, { names: ["taxharness_calculate"], includeSchema: false }));
    expect(byNamesNoSchema[0]?.inputSchema).toBeUndefined();
    expect(byNamesNoSchema[0]?.outputSchema).toBeUndefined();
    expect(structured(searchTools(registered, { query: "zzzz qqqq" }))).toMatchObject({ total: 0, matches: [] });
    const badCategory = searchTools(registered, { category: "eval" });
    expect(asRecord(badCategory).isError).toBe(true);
    expect(String(asRecord(JSON.parse(badCategory.content[0]?.text ?? "{}")).error)).toContain(`Allowed: ${TOOL_CATEGORIES.join(", ")}.`);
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

  it("resolves hyphenated and compact IRS form queries and tax-domain aliases with inline argument keys", () => {
    for (const query of ["W-2", "w-2", "w2"]) {
      const payload = structured(searchTools(registered, { query }));
      const found = matches(searchTools(registered, { query }));
      const foundNames = found.map((match) => match.name);
      expect(Number(payload.total)).toBeLessThanOrEqual(3);
      expect(foundNames).toContain("taxharness_workspace_confirm");
      expect(foundNames).toContain("taxharness_reconcile_equity_comp");
      expect(found.every((match) => match.argKeys !== undefined)).toBe(true);
    }

    for (const query of ["1099-DA", "1099-da", "1099da"]) {
      const res = searchTools(registered, { query });
      const found = matches(res);
      const foundNames = found.map((match) => match.name);
      expect(Number(structured(res).total)).toBeLessThanOrEqual(3);
      expect(foundNames[0]).toBe("taxharness_fill_wallet_basis");
      expect(foundNames).not.toContain("taxharness_validate");
      expect(foundNames).not.toContain("taxharness_check_gaps");
      expect(found.every((match) => match.argKeys !== undefined)).toBe(true);
    }

    for (const query of ["1040-X", "1040-x", "1040x"]) {
      const res = searchTools(registered, { query });
      const found = matches(res);
      const foundNames = found.map((match) => match.name);
      expect(Number(structured(res).total)).toBeLessThanOrEqual(3);
      expect(foundNames[0]).toBe("taxharness_amend_return");
      expect(foundNames).not.toContain("taxharness_cross_check");
      expect(found.every((match) => match.argKeys !== undefined)).toBe(true);
    }

    for (const query of ["K-1", "k-1", "k1", "crypto", "bitcoin", "turbotax"]) {
      const res = searchTools(registered, { query });
      const found = matches(res);
      expect(found.length).toBeGreaterThanOrEqual(1);
      expect(Number(structured(res).total)).toBeLessThanOrEqual(3);
      expect(found.every((match) => names.includes(String(match.name)) && match.argKeys !== undefined)).toBe(true);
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
      { name: "taxharness_calculate", arguments: null },
      { name: "taxharness_calculate", arguments: [] },
      { name: "taxharness_calculate", extra: true },
    ]) {
      const outcome = await dispatch("taxharness_tool_call", args);
      expect(outcome.kind === "result" && asRecord(outcome.result).isError).toBe(true);
    }
    const nullArgs = await dispatch("taxharness_tool_call", { name: "taxharness_calculate", arguments: null });
    expect(JSON.stringify(nullArgs)).toContain("arguments must be an object.");
    const shortName = await dispatch("taxharness_tool_call", { name: "calculate", arguments: {} });
    expect(shortName.kind === "result" && asRecord(shortName.result).isError).toBe(true);
    expect(JSON.stringify(shortName)).toContain("taxharness_calculate");
    expect(seen).toHaveLength(2);
    expect(await dispatch("taxharness_txf", { input: {} })).toEqual({
      kind: "result",
      result: { structuredContent: { ok: "taxharness_txf" } },
    });
  });

  it("restricts taxharness_code_execute to read-only local tools and rejects file-writing arguments while keeping taxharness_tool_call open", async () => {
    const script = `
      import { resolveStdioTools } from "./src/mcp/server.ts";
      import { createDiscoveryDispatcher } from "./src/mcp/tool-discovery.ts";

      const registered = [
        ...resolveStdioTools(false),
        { name: "taxharness_mock_open_world_read", description: "Read-only open-world mock", inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true, openWorldHint: true } },
        { name: "taxharness_mock_omitted_open_world", description: "Read-only omitted openWorldHint mock", inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true } },
      ];
      const seen = [];
      const dispatch = createDiscoveryDispatcher(registered, async (name, args) => {
        seen.push([name, args]);
        return { kind: "result", result: { structuredContent: { ok: name } } };
      });
      const runCode = async (code) => { const out = await dispatch("taxharness_code_execute", { code }); return out.kind === "result" ? out.result : {}; };
      const allowedCalc = await runCode('return await taxharness.call("taxharness_calculate", { input: { taxYear: 2025 } });');
      const blockedTargets = [
        ["taxharness_ingest_files", { paths: ["/tmp/a.pdf"] }],
        ["taxharness_ui_bridge_start", {}],
        ["taxharness_hub_manage", { action: "delete", workspace: "w" }],
        ["taxharness_txf", { input: {}, outputPath: "/tmp/out.txf" }],
        ["taxharness_filing_packet", { input: {}, outputDir: "/tmp/out" }],
        ["taxharness_mock_open_world_read", {}],
        ["taxharness_mock_omitted_open_world", {}],
        ["taxharness_check_gaps", { workspace: "demo", priorSummary: {} }],
        ["taxharness_check_gaps", { workspace: "demo", prior1040Text: "1040" }],
        ["taxharness_check_gaps", { workspace: "demo", inventory: [] }],
        ["taxharness_interview", { workspace: "demo", answers: {} }],
        ["taxharness_interview", { workspace: "demo", inventory: [] }],
        ["taxharness_interview", { workspace: "demo", expected: [] }],
        ["taxharness_interview", { workspace: "demo", prior: {} }],
        ["taxharness_interview", { workspace: "demo", prior1040Text: "1040" }],
        ["taxharness_reconcile_equity_comp", { workspace: "demo", apply: true }],
        ["taxharness_reconcile_equity_comp", { workspace: "demo", expectedRevision: 1 }],
        ["taxharness_fill_wallet_basis", { workspace: "demo", apply: true }],
        ["taxharness_fill_wallet_basis", { workspace: "demo", expectedRevision: 1 }],
        ["taxharness_tool_call", { name: "taxharness_calculate", arguments: {} }],
        ["taxharness_tool_search", {}],
        ["taxharness_code_execute", { code: "return 1;" }],
      ];
      const dualReadOnlyAllowed = [];
      for (const [name, args] of [
        ["taxharness_check_gaps", { workspace: "demo" }],
        ["taxharness_check_gaps", { input: {}, priorSummary: {} }],
        ["taxharness_interview", { workspace: "demo" }],
        ["taxharness_interview", { input: {}, answers: {} }],
        ["taxharness_reconcile_equity_comp", { workspace: "demo", apply: false }],
        ["taxharness_fill_wallet_basis", { workspace: "demo", apply: false }],
        ["taxharness_txf", { input: {} }],
      ]) {
        const res = await runCode(\`return await taxharness.call(\${JSON.stringify(name)}, \${JSON.stringify(args)});\`);
        dualReadOnlyAllowed.push({ name, isError: Boolean(res.isError) });
      }
      const runBlocked = async (pairs) => {
        const out = [];
        for (const [name, args] of pairs) {
          const res = await runCode(\`try { await taxharness.call(\${JSON.stringify(name)}, \${JSON.stringify(args)}); return { ok: true }; } catch (e) { return { ok: false, message: e.message }; }\`);
          out.push({ name, result: res.structuredContent?.result });
        }
        return out;
      };
      const blockedResults = await runBlocked(blockedTargets);
      const fileArgResults = await runBlocked([
        ["taxharness_transfer_sheet", { input: {}, outputPath: "/tmp/sheet.txt" }],
        ["taxharness_filing_plan", { input: {}, outputDir: "/tmp/plan" }],
        ["taxharness_calculate", { input: {}, outputPath: "/tmp/calc.json" }],
      ]);
      const seenAfterSandbox = [...seen];
      seen.length = 0;
      const allNames = resolveStdioTools(false).map((t) => t.name);
      const matrixRes = await runCode(\`const out = {}; for (const name of \${JSON.stringify(allNames)}) { try { await taxharness.call(name, {}); out[name] = true; } catch { out[name] = false; } } return out;\`);
      const matrixDispatched = [...seen.map(([name]) => name)];
      seen.length = 0;
      const directAllowed = [];
      for (const name of ["taxharness_ingest_files", "taxharness_ui_bridge_start", "taxharness_hub_manage", "taxharness_txf"]) {
        const out = await dispatch("taxharness_tool_call", { name, arguments: {} });
        directAllowed.push({ name, isError: Boolean(out.kind === "result" && out.result?.isError) });
      }
      process.stdout.write(JSON.stringify({ allowedCalc: { isError: Boolean(allowedCalc.isError), result: allowedCalc.structuredContent?.result }, dualReadOnlyAllowed, blockedResults, fileArgResults, seenAfterSandbox, matrix: matrixRes.structuredContent?.result, matrixDispatched, directAllowed, directSeen: seen.map(([name]) => name) }));
    `;
    const stdout = await new Promise<string>((done, fail) => {
      const child = spawn("bun", ["-e", script], { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      let err = "";
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        out += chunk;
      });
      child.stderr.on("data", (chunk: string) => {
        err += chunk;
      });
      child.on("error", fail);
      child.on("close", (code) => {
        if (code !== 0) fail(new Error(`bun sandbox policy test failed (${code}): ${err}`));
        else done(out);
      });
    });
    const report = asRecord(JSON.parse(stdout));
    expect(report.allowedCalc).toEqual({ isError: false, result: { ok: "taxharness_calculate" } });
    const dualAllowed = Array.isArray(report.dualReadOnlyAllowed) ? report.dualReadOnlyAllowed.map(asRecord) : [];
    expect(dualAllowed).toHaveLength(7);
    expect(dualAllowed.every((entry) => entry.isError === false)).toBe(true);
    expect(report.seenAfterSandbox).toEqual([
      ["taxharness_calculate", { input: { taxYear: 2025 } }],
      ["taxharness_check_gaps", { workspace: "demo" }],
      ["taxharness_check_gaps", { input: {}, priorSummary: {} }],
      ["taxharness_interview", { workspace: "demo" }],
      ["taxharness_interview", { input: {}, answers: {} }],
      ["taxharness_reconcile_equity_comp", { workspace: "demo", apply: false }],
      ["taxharness_fill_wallet_basis", { workspace: "demo", apply: false }],
      ["taxharness_txf", { input: {} }],
    ]);

    const blockedResults = Array.isArray(report.blockedResults) ? report.blockedResults.map(asRecord) : [];
    expect(blockedResults).toHaveLength(22);
    for (const entry of blockedResults) {
      const name = String(entry.name);
      const res = asRecord(entry.result);
      expect(res.ok, name).toBe(false);
      if (["taxharness_tool_call", "taxharness_tool_search", "taxharness_code_execute"].includes(name)) {
        expect(String(res.message), name).toMatch(/Unknown TaxHarness tool/);
      } else {
        expect(String(res.message), name).toMatch(/read-only local tools only.*taxharness_tool_call/);
      }
    }

    const fileArgResults = Array.isArray(report.fileArgResults) ? report.fileArgResults.map(asRecord) : [];
    expect(fileArgResults).toHaveLength(3);
    for (const entry of fileArgResults) {
      const res = asRecord(entry.result);
      expect(res.ok, String(entry.name)).toBe(false);
      expect(String(res.message), String(entry.name)).toMatch(/outputPath, outputDir.*taxharness_tool_call/);
    }

    const matrix = asRecord(report.matrix);
    const expectedAllowed = [
      "taxharness_calculate",
      "taxharness_check_gaps",
      "taxharness_cross_check",
      "taxharness_diff_returns",
      "taxharness_explain_line",
      "taxharness_filing_plan",
      "taxharness_fill_wallet_basis",
      "taxharness_hub_lineage",
      "taxharness_hub_list",
      "taxharness_inspect_wash_sales",
      "taxharness_interview",
      "taxharness_receipts",
      "taxharness_reconcile_equity_comp",
      "taxharness_reconcile_external",
      "taxharness_scenario_plan",
      "taxharness_second_opinion",
      "taxharness_template",
      "taxharness_transfer_sheet",
      "taxharness_txf",
      "taxharness_validate",
      "taxharness_workpaper_verify",
      "taxharness_workspace_status",
    ].sort();
    for (const tool of registered) {
      expect(matrix[tool.name], tool.name).toBe(expectedAllowed.includes(tool.name));
    }
    const matrixAllowed = Object.entries(matrix)
      .filter(([, allowed]) => allowed === true)
      .map(([name]) => name)
      .sort();
    expect(matrixAllowed).toEqual(expectedAllowed);
    expect(Array.isArray(report.matrixDispatched) ? [...report.matrixDispatched].sort() : []).toEqual(expectedAllowed);

    expect(report.directAllowed).toEqual([
      { name: "taxharness_ingest_files", isError: false },
      { name: "taxharness_ui_bridge_start", isError: false },
      { name: "taxharness_hub_manage", isError: false },
      { name: "taxharness_txf", isError: false },
    ]);
    expect(report.directSeen).toEqual(["taxharness_ingest_files", "taxharness_ui_bridge_start", "taxharness_hub_manage", "taxharness_txf"]);
  }, 30_000);

  it("enforces the 200-character query bound, rejects unknown limit args, and caps results across discovery paths", async () => {
    const errorText = (result: ReturnType<typeof searchTools>) => String(asRecord(JSON.parse(result.content[0]?.text ?? "{}")).error);
    fc.assert(
      fc.property(fc.string({ minLength: 201, maxLength: 400 }), (query) => {
        const result = searchTools(registered, { query });
        expect(result.isError).toBe(true);
        expect(errorText(result)).toContain("200");
      }),
    );

    for (const query of [" ".repeat(201), `${" ".repeat(195)}w-2${" ".repeat(5)}`, "A".repeat(201)]) {
      const result = searchTools(registered, { query });
      expect(result.isError).toBe(true);
      expect(errorText(result)).toContain("200");
    }

    const paddedValid = searchTools(registered, { query: `${" ".repeat(197)}w-2` });
    expect(paddedValid.isError).not.toBe(true);
    expect(matches(paddedValid).map((match) => match.name)).toContain("taxharness_workspace_confirm");

    const maxValid = searchTools(registered, { query: "a".repeat(200) });
    expect(maxValid.isError).not.toBe(true);

    const excessiveLimitDirect = searchTools(registered, { query: "tax", limit: 999 });
    expect(excessiveLimitDirect.isError).not.toBe(true);
    expect(matches(excessiveLimitDirect).length).toBeLessThanOrEqual(10);

    const tooManyNames = searchTools(registered, { names: Array.from({ length: 21 }, (_, i) => `taxharness_t${i}`) });
    expect(tooManyNames.isError).toBe(true);
    const oversizedNameItem = searchTools(registered, { names: ["a".repeat(101)] });
    expect(oversizedNameItem.isError).toBe(true);

    const base = async (): Promise<StdioToolOutcome> => ({ kind: "result", result: { structuredContent: {} } });
    const dispatch = createDiscoveryDispatcher(registered, base);
    const overLimit = await dispatch("taxharness_tool_search", { query: "x".repeat(201) });
    expect(overLimit.kind === "result" && asRecord(overLimit.result).isError).toBe(true);
    const unknownLimit = await dispatch("taxharness_tool_search", { query: "w-2", limit: 50 });
    expect(unknownLimit.kind === "result" && asRecord(unknownLimit.result).isError).toBe(true);
    const oversizedToolCall = await dispatch("taxharness_tool_call", { name: "x".repeat(101), arguments: {} });
    expect(oversizedToolCall.kind === "result" && asRecord(oversizedToolCall.result).isError).toBe(true);
  });

  it("scores adversarial long queries, token floods, and punctuation storms in linear time while preserving acronym splitting", () => {
    expect(rankTools(registered, "USACrypto", toolCategory).map((tool) => tool.name)).toContain("taxharness_fill_wallet_basis");
    expect(rankTools(registered, "IRSAmend", toolCategory).map((tool) => tool.name)).toContain("taxharness_amend_return");

    const t0 = performance.now();
    expect(rankTools(registered, "A".repeat(40_000), toolCategory)).toEqual([]);
    expect(performance.now() - t0).toBeLessThan(1_000);

    const withinCap = `${Array.from({ length: 31 }, (_, i) => `zword${i}`).join(" ")} bitcoin`;
    expect(rankTools(registered, withinCap, toolCategory).map((tool) => tool.name)).toContain("taxharness_fill_wallet_basis");

    const beyondCap = `${Array.from({ length: 32 }, (_, i) => `zword${i}`).join(" ")} bitcoin`;
    expect(rankTools(registered, beyondCap, toolCategory)).toEqual([]);

    const hyphenWithinCap = `${Array.from({ length: 31 }, (_, i) => `hpart${i}`).join("-")}-bitcoin`;
    expect(rankTools(registered, hyphenWithinCap, toolCategory).map((tool) => tool.name)).toContain("taxharness_fill_wallet_basis");

    const hyphenBeyondCap = `${Array.from({ length: 32 }, (_, i) => `hpart${i}`).join("-")}-bitcoin`;
    expect(rankTools(registered, hyphenBeyondCap, toolCategory)).toEqual([]);

    const t1 = performance.now();
    const manyWords = Array.from({ length: 5_000 }, (_, i) => `tok${i}`).join(" ");
    expect(rankTools(registered, manyWords, toolCategory)).toEqual([]);
    const hyphenFlood = Array.from({ length: 20_000 }, (_, i) => `p${i}`).join("-");
    expect(rankTools(registered, hyphenFlood, toolCategory)).toEqual([]);
    const punctuationStorm = " !@#$%^&*()_+-=---   \t\n".repeat(4_000);
    expect(rankTools(registered, punctuationStorm, toolCategory)).toEqual([]);
    expect(performance.now() - t1).toBeLessThan(1_000);
  });

  it("resolves short tool names in names lookups with schemas and deduplicates canonical matches", () => {
    const original = new Map(registered.map((tool) => [tool.name, tool]));
    const calc = original.get("taxharness_calculate");
    const single = searchTools(registered, { names: ["calculate"], detail: "full" });
    const singleMatches = matches(single);
    expect(structured(single).notFound).toBeUndefined();
    expect(singleMatches).toHaveLength(1);
    expect(singleMatches[0]?.name).toBe("taxharness_calculate");
    expect(singleMatches[0]?.inputSchema).toEqual(calc?.inputSchema);
    expect(singleMatches[0]?.outputSchema).toEqual(calc?.outputSchema);

    const deduped = searchTools(registered, { names: ["calculate", "taxharness_calculate", "CALCULATE"] });
    expect(structured(deduped).total).toBe(1);
    expect(matches(deduped).map((match) => match.name)).toEqual(["taxharness_calculate"]);

    const headless = searchTools(resolveStdioTools(true), { names: ["ui_bridge_start", "calculate"] });
    expect(matches(headless).map((match) => match.name)).toEqual(["taxharness_calculate"]);
    expect(structured(headless).notFound).toEqual(["ui_bridge_start"]);
  });
});
