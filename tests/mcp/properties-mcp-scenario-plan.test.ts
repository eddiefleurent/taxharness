import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { handleMcpRequestAsync } from "../../src/mcp/core/server.js";
import { compactToolDefinitions } from "../../src/mcp/core/tool-list.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { dispatchLocalReasoningTool } from "../../src/mcp/reasoning/reasoning.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { createStdioToolDispatcher } from "../../src/mcp/stdio-dispatch.js";
import { createDiscoveryDispatcher, DISCOVERY_TOOLS, searchTools, toolCategory } from "../../src/mcp/tool-discovery.js";
import { sandboxCallError } from "../../src/mcp/tool-discovery-sandbox-policy.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { planTaxScenarios, type ScenarioPlanResult } from "../../src/tax/scenario-plan.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "taxharness-mcp-scenario-plan-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function baseReturn(): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "NC",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w2-1",
        owner: "primary",
        employer: "Private Employer LLC",
        state: "NC",
        box1WagesCents: 18_500_000,
        box2FedWithheldCents: 3_400_000,
        box16StateWagesCents: 18_500_000,
        box17StateWithheldCents: 800_000,
      },
    ],
    form1099Divs: [{ id: "div-1", payer: "Secret Brokerage", box1aOrdinaryDividendsCents: 400_000, box1bQualifiedDividendsCents: 400_000 }],
  };
}

function parseToolPayload<T>(result: { content?: Array<{ text?: string }>; structuredContent?: unknown }): T {
  const text = result.content?.[0]?.text;
  if (typeof text !== "string") throw new Error("Missing tool response text");
  const parsed = JSON.parse(text) as T;
  if (result.structuredContent !== undefined) {
    expect(result.structuredContent).toEqual(parsed);
  }
  return parsed;
}

describe("MCP taxharness_scenario_plan contracts, discovery, and wire budgets", () => {
  it("preserves compact <= 2,200 B and full <= 30,000 B tools/list wire budgets", async () => {
    const registered = resolveStdioTools(false);
    const fullListed = compactToolDefinitions(registered);
    const compactListed = compactToolDefinitions(DISCOVERY_TOOLS);
    const fullBytes = Buffer.byteLength(JSON.stringify({ tools: fullListed }));
    const compactBytes = Buffer.byteLength(JSON.stringify({ tools: compactListed }));

    expect(compactBytes).toBeLessThanOrEqual(2_200);
    expect(fullBytes).toBeLessThanOrEqual(30_000);
    expect(fullListed.some((tool) => tool.name === "taxharness_scenario_plan")).toBe(true);
    expect(toolCategory("taxharness_scenario_plan")).toBe("reasoning");

    const wire2026 = await handleMcpRequestAsync(
      { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: { "modelcontextprotocol.io/protocolVersion": "2026-07-28" } } },
      { listedTools: fullListed },
    );
    expect(wire2026 && "result" in wire2026).toBe(true);
    if (wire2026 && "result" in wire2026) {
      expect(Buffer.byteLength(JSON.stringify(wire2026.result))).toBeLessThanOrEqual(30_000);
    }
  });

  it("discovers taxharness_scenario_plan for roth conversion, what if, scenario, marginal rate, and tax cliff", () => {
    const registered = resolveStdioTools(false);
    for (const query of ["roth conversion", "what if", "scenario", "marginal rate", "tax cliff"]) {
      const result = searchTools(registered, { query });
      expect(result.isError).not.toBe(true);
      const payload = parseToolPayload<{ matches: Array<{ name: string }> }>(result);
      expect(
        payload.matches.map((m) => m.name),
        query,
      ).toContain("taxharness_scenario_plan");
    }

    const fullSchema = searchTools(registered, { names: ["taxharness_scenario_plan"], detail: "full" });
    const fullPayload = parseToolPayload<{ matches: Array<{ name: string; inputSchema: Record<string, unknown> }> }>(fullSchema);
    const schemaJson = JSON.stringify(fullPayload.matches[0]?.inputSchema ?? {});
    for (const kind of [
      "roth_conversion",
      "capital_gain_harvest",
      "traditional_401k_or_ira",
      "hsa_contribution",
      "charitable_gift",
      "filing_status_compare",
      "custom_patch",
    ]) {
      expect(schemaJson).toContain(kind);
    }
  });

  it("matches planTaxScenarios identically across direct MCP dispatch, local workspace dispatch, and code-mode sandbox", async () => {
    const input = baseReturn();
    const scenarios = [
      { id: "roth-25k", kind: "roth_conversion" as const, amountCents: 2_500_000 },
      { id: "hsa-4k", kind: "hsa_contribution" as const, amountCents: 400_000 },
      { id: "k401-10k", kind: "traditional_401k_or_ira" as const, amountCents: 1_000_000, accountType: "401k" as const },
    ];
    const oracle = planTaxScenarios(input, scenarios);

    const directRes = dispatchToolCall("taxharness_scenario_plan", { input, scenarios });
    expect(directRes.isError).not.toBe(true);
    const directPayload = parseToolPayload<ScenarioPlanResult>(directRes);
    expect(directPayload).toEqual(oracle);
    expect(directPayload.scenarios[0]?.cliffsTriggered).toContain("niit_threshold");

    const root = makeTempDir();
    const workspace = "scenario-plan-ws";
    const opened = await dispatchWorkspaceTool("taxharness_workspace_open", { workspace, input }, { root });
    expect(opened.isError).not.toBe(true);

    const wsRes = await dispatchLocalReasoningTool("taxharness_scenario_plan", { workspace, scenarios }, root);
    expect(wsRes.isError).not.toBe(true);
    const wsPayload = parseToolPayload<ScenarioPlanResult>(wsRes);
    expect(wsPayload).toEqual(oracle);

    const registered = resolveStdioTools(true);
    const toolDef = registered.find((tool) => tool.name === "taxharness_scenario_plan");
    if (!toolDef) throw new Error("Missing taxharness_scenario_plan definition");
    expect(sandboxCallError(toolDef, "taxharness_scenario_plan", { input, scenarios })).toBeUndefined();

    const baseDispatcher = createStdioToolDispatcher(true, new Map(registered.map((tool) => [tool.name, tool])));
    const discovery = createDiscoveryDispatcher(registered, baseDispatcher);
    const callOutcome = await discovery("taxharness_tool_call", { name: "taxharness_scenario_plan", arguments: { input, scenarios } });
    expect(callOutcome.kind).toBe("result");
    if (callOutcome.kind === "result") {
      const callPayload = parseToolPayload<ScenarioPlanResult>(
        callOutcome.result as { content?: Array<{ text?: string }>; structuredContent?: unknown },
      );
      expect(callPayload).toEqual(oracle);
    }
  });

  it("validates scenarios cleanly and sanitizes private caller labels on errors", () => {
    const input = baseReturn();
    const emptyScenarios = dispatchToolCall("taxharness_scenario_plan", { input, scenarios: [] });
    expect(emptyScenarios.isError).toBe(true);
    expect(parseToolPayload<{ error: string }>(emptyScenarios).error).toContain("roth_conversion");

    const badKind = dispatchToolCall("taxharness_scenario_plan", { input, scenarios: [{ kind: "unknown_kind", amountCents: 100 }] });
    expect(badKind.isError).toBe(true);
    expect(parseToolPayload<{ error: string }>(badKind).error).toContain("Allowed kinds");

    const badFlag = dispatchToolCall("taxharness_scenario_plan", {
      input,
      scenarios: [{ kind: "roth_conversion", amountCents: 100 }],
      includeAllCliffs: "yes",
    });
    expect(badFlag.isError).toBe(true);
    expect(parseToolPayload<{ error: string }>(badFlag).error).toContain("includeAllCliffs must be a boolean");

    const badPatch = dispatchToolCall("taxharness_scenario_plan", {
      input,
      scenarios: [{ kind: "custom_patch", patch: { taxYear: 1999 } }],
    });
    expect(badPatch.isError).toBe(true);
    const patchErrorText = JSON.stringify(badPatch);
    expect(patchErrorText).toContain("Invalid custom_patch");
    expect(patchErrorText).not.toContain("Private Employer LLC");
    expect(patchErrorText).not.toContain("Secret Brokerage");
  });
});
