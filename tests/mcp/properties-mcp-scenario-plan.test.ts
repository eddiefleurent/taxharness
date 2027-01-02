import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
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
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import {
  applyScenarioToInput,
  planTaxScenarios,
  type ScenarioCliffEvaluation,
  type ScenarioPlanResult,
} from "../../src/tax/scenario-plan.js";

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

    for (const planningQuery of [
      "roth conversion cliff",
      "married filing jointly vs separately",
      "harvest capital gains",
      "hsa contribution tax savings",
      "what if tax scenario",
    ]) {
      const result = searchTools(registered, { query: planningQuery });
      expect(result.isError).not.toBe(true);
      const payload = parseToolPayload<{ matches: Array<{ name: string }> }>(result);
      expect(payload.matches[0]?.name, planningQuery).toBe("taxharness_scenario_plan");
    }

    const diffQuery = searchTools(registered, { query: "compare what-if scenarios" });
    expect(parseToolPayload<{ matches: Array<{ name: string }> }>(diffQuery).matches[0]?.name).toBe("taxharness_diff_returns");
  });

  it("matches planTaxScenarios identically across direct MCP dispatch, local workspace dispatch, and code-mode sandbox", async () => {
    const input = baseReturn();
    const scenarios = [
      { id: "roth-25k", kind: "roth_conversion" as const, amountCents: 2_500_000 },
      { id: "hsa-4k", kind: "hsa_contribution" as const, amountCents: 400_000 },
      { id: "k401-10k", kind: "traditional_401k_or_ira" as const, amountCents: 1_000_000, accountType: "401k" as const },
    ];
    const fullOracle = planTaxScenarios(input, scenarios, { includeAllCliffs: true });
    const defaultOracle = planTaxScenarios(input, scenarios);
    const isRelevantCliff = (cliff: ScenarioCliffEvaluation) =>
      cliff.triggeredByScenario === true ||
      cliff.resolvedByScenario === true ||
      (!cliff.active &&
        (cliff.additionalIncomeToTriggerCents !== null
          ? cliff.additionalIncomeToTriggerCents > 0 && cliff.additionalIncomeToTriggerCents <= 1_000_000
          : cliff.distanceCents >= 0 && cliff.distanceCents <= 1_000_000));
    const expectedCompacted: ScenarioPlanResult = {
      ...defaultOracle,
      scenarios: defaultOracle.scenarios.map((scenario) => ({ ...scenario, cliffs: scenario.cliffs.filter(isRelevantCliff) })),
    };

    const fullDirectRes = dispatchToolCall("taxharness_scenario_plan", { input, scenarios, includeAllCliffs: true });
    expect(fullDirectRes.isError).not.toBe(true);
    expect(parseToolPayload<ScenarioPlanResult>(fullDirectRes)).toEqual(fullOracle);

    const directRes = dispatchToolCall("taxharness_scenario_plan", { input, scenarios });
    expect(directRes.isError).not.toBe(true);
    const directPayload = parseToolPayload<ScenarioPlanResult>(directRes);
    expect(directPayload).toEqual(expectedCompacted);
    expect(directPayload.scenarios[0]?.cliffsTriggered).toContain("niit_threshold");

    const root = makeTempDir();
    const workspace = "scenario-plan-ws";
    const opened = await dispatchWorkspaceTool("taxharness_workspace_open", { workspace, input }, { root });
    expect(opened.isError).not.toBe(true);

    const wsRes = await dispatchLocalReasoningTool("taxharness_scenario_plan", { workspace, scenarios }, root);
    expect(wsRes.isError).not.toBe(true);
    const wsPayload = parseToolPayload<ScenarioPlanResult>(wsRes);
    expect(wsPayload).toEqual(expectedCompacted);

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
      expect(callPayload).toEqual(expectedCompacted);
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

  it("rejects unknown top-level and nested custom_patch keys with validKeys hints instead of silent $0 deltas", () => {
    const input = baseReturn();
    const unknownKeyArb = fc.stringMatching(/^typo[A-Z][a-zA-Z0-9]{2,12}Cents$/);

    fc.assert(
      fc.property(unknownKeyArb, (badKey) => {
        const topRes = dispatchToolCall("taxharness_scenario_plan", {
          input,
          scenarios: [{ kind: "custom_patch", patch: { [badKey]: 500_000 } }],
        });
        expect(topRes.isError).toBe(true);
        const topPayload = parseToolPayload<{
          error: string;
          issues: Array<{ path: string; message: string }>;
          unknownKeys: Array<{ key: string }>;
          validKeys: Record<string, string[]>;
          hint: string;
        }>(topRes);
        expect(topPayload.error).toContain("Invalid custom_patch");
        expect(topPayload.unknownKeys.some((entry) => entry.key === badKey)).toBe(true);
        expect(topPayload.validKeys.patch).toContain("additionalIncomeCents");
        expect(topPayload.hint).toContain("taxharness_template");

        const nestedRes = dispatchToolCall("taxharness_scenario_plan", {
          input,
          scenarios: [{ kind: "custom_patch", patch: { scheduleA: { [badKey]: 500_000 } } }],
        });
        expect(nestedRes.isError).toBe(true);
        const nestedPayload = parseToolPayload<{
          error: string;
          issues: Array<{ path: string; message: string }>;
          unknownKeys: Array<{ path: string; key: string }>;
          validKeys: Record<string, string[]>;
          hint: string;
        }>(nestedRes);
        expect(nestedPayload.error).toContain("Invalid custom_patch");
        expect(nestedPayload.unknownKeys).toEqual(expect.arrayContaining([expect.objectContaining({ path: "scheduleA", key: badKey })]));
        expect(nestedPayload.validKeys.scheduleA).toContain("charitableCashCents");
        expect(nestedPayload.hint).toContain("scheduleA");
      }),
      { numRuns: 20 },
    );

    const protoPatch = JSON.parse('{"__proto__":{"polluted":1}}') as Record<string, unknown>;
    const protoRes = dispatchToolCall("taxharness_scenario_plan", { input, scenarios: [{ kind: "custom_patch", patch: protoPatch }] });
    expect(protoRes.isError).toBe(true);

    const labelLeakRes = dispatchToolCall("taxharness_scenario_plan", {
      input,
      scenarios: [
        {
          kind: "custom_patch",
          patch: { w2s: [{ id: "w2-patch", owner: "primary", employer: "Top Secret Patch Corp", box1WageTypo: 100_000 }] },
        },
      ],
    });
    expect(labelLeakRes.isError).toBe(true);
    expect(JSON.stringify(labelLeakRes)).not.toContain("Top Secret Patch Corp");

    const validPatchRes = dispatchToolCall("taxharness_scenario_plan", {
      input,
      scenarios: [{ kind: "custom_patch", patch: { additionalIncomeCents: 1_000_000 } }],
    });
    expect(validPatchRes.isError).not.toBe(true);
    const validPatchPayload = parseToolPayload<ScenarioPlanResult>(validPatchRes);
    expect(validPatchPayload.scenarios[0]?.agiDeltaCents).toBe(1_000_000);
  });

  it("replaces form8958 state allocation union variants instead of deep-merging stale ownershipItems", () => {
    const mfsBaseWithOwnership: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfs",
      state: "CA",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w2-ca",
          owner: "primary",
          employer: "CA Employer",
          state: "CA",
          box1WagesCents: 15_000_000,
          box2FedWithheldCents: 2_500_000,
          box16StateWagesCents: 15_000_000,
          box17StateWithheldCents: 900_000,
        },
      ],
      form8958: {
        stateWithholding: { CA: { ownershipItems: [{ ownership: "community", amountCents: 900_000 }] } },
        stateEstimatedPayments: { CA: { ownershipItems: [{ ownership: "community", amountCents: 200_000 }] } },
      },
    };

    const explicitPatch = {
      form8958: {
        stateWithholding: { CA: { totalCents: 900_000, taxpayerCents: 600_000, spouseCents: 300_000 } },
        stateEstimatedPayments: { CA: { totalCents: 200_000, taxpayerCents: 150_000, spouseCents: 50_000 } },
      },
    };
    const replaceWithExplicit = dispatchToolCall("taxharness_scenario_plan", {
      input: mfsBaseWithOwnership,
      scenarios: [{ kind: "custom_patch", patch: explicitPatch }],
    });
    expect(replaceWithExplicit.isError).not.toBe(true);
    const appliedExplicit = applyScenarioToInput(
      TaxReturnInputSchema.parse(mfsBaseWithOwnership),
      { kind: "custom_patch", patch: explicitPatch },
      0,
    );
    expect(appliedExplicit.input.form8958?.stateWithholding?.CA).toEqual({
      totalCents: 900_000,
      taxpayerCents: 600_000,
      spouseCents: 300_000,
    });
    expect(appliedExplicit.input.form8958?.stateEstimatedPayments?.CA).toEqual({
      totalCents: 200_000,
      taxpayerCents: 150_000,
      spouseCents: 50_000,
    });

    const mfsBaseWithExplicit: TaxReturnInputDraft = {
      ...mfsBaseWithOwnership,
      form8958: { stateWithholding: { CA: { totalCents: 900_000, taxpayerCents: 600_000, spouseCents: 300_000 } } },
    };
    const ownershipPatch = {
      form8958: { stateWithholding: { CA: { ownershipItems: [{ ownership: "community", amountCents: 900_000 }] } } },
    };
    const replaceWithOwnership = dispatchToolCall("taxharness_scenario_plan", {
      input: mfsBaseWithExplicit,
      scenarios: [{ kind: "custom_patch", patch: ownershipPatch }],
    });
    expect(replaceWithOwnership.isError).not.toBe(true);
    const appliedOwnership = applyScenarioToInput(
      TaxReturnInputSchema.parse(mfsBaseWithExplicit),
      { kind: "custom_patch", patch: ownershipPatch },
      0,
    );
    expect(appliedOwnership.input.form8958?.stateWithholding?.CA).toEqual({
      ownershipItems: [{ ownership: "community", amountCents: 900_000 }],
    });

    const typoPatch = dispatchToolCall("taxharness_scenario_plan", {
      input: mfsBaseWithOwnership,
      scenarios: [
        {
          kind: "custom_patch",
          patch: {
            form8958: {
              stateWithholding: { CA: { totalCents: 900_000, taxpayerCents: 600_000, spouseCents: 300_000, typoExtraCents: 1 } },
            },
          },
        },
      ],
    });
    expect(typoPatch.isError).toBe(true);
    const typoPayload = parseToolPayload<{ unknownKeys: Array<{ key: string }> }>(typoPatch);
    expect(typoPayload.unknownKeys.some((entry) => entry.key === "typoExtraCents")).toBe(true);
  });

  it("compacts 20-scenario cliff arrays by default (~65-70% reduction) while keeping full base cliffs and includeAllCliffs opt-in", () => {
    const mfjInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "CA",
      roundingMode: "wholeDollar",
      federalDependentCredits: {
        dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn", age: 8 }],
      },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Co",
          state: "CA",
          box1WagesCents: 22_000_000,
          box2FedWithheldCents: 4_000_000,
          box16StateWagesCents: 22_000_000,
          box17StateWithheldCents: 1_500_000,
        },
      ],
      form1099Divs: [{ id: "d1", payer: "B", box1aOrdinaryDividendsCents: 500_000, box1bQualifiedDividendsCents: 500_000 }],
    };
    const scenarios = [
      ...Array.from({ length: 5 }, (_, i) => ({ id: `roth-${i + 1}`, kind: "roth_conversion" as const, amountCents: (i + 1) * 500_000 })),
      ...Array.from({ length: 5 }, (_, i) => ({
        id: `cg-${i + 1}`,
        kind: "capital_gain_harvest" as const,
        amountCents: (i + 1) * 500_000,
      })),
      ...Array.from({ length: 5 }, (_, i) => ({
        id: `k401-${i + 1}`,
        kind: "traditional_401k_or_ira" as const,
        amountCents: (i + 1) * 300_000,
      })),
      ...Array.from({ length: 5 }, (_, i) => ({ id: `char-${i + 1}`, kind: "charitable_gift" as const, amountCents: (i + 1) * 200_000 })),
    ];

    const compactRes = dispatchToolCall("taxharness_scenario_plan", { input: mfjInput, scenarios });
    const fullRes = dispatchToolCall("taxharness_scenario_plan", { input: mfjInput, scenarios, includeAllCliffs: true });
    expect(compactRes.isError).not.toBe(true);
    expect(fullRes.isError).not.toBe(true);

    const compactPayload = parseToolPayload<ScenarioPlanResult>(compactRes);
    const fullPayload = parseToolPayload<ScenarioPlanResult>(fullRes);
    const baseOracle = planTaxScenarios(mfjInput, scenarios);
    expect(compactPayload.base.cliffs).toEqual(baseOracle.base.cliffs);
    expect(fullPayload).toEqual(planTaxScenarios(mfjInput, scenarios, { includeAllCliffs: true }));

    const compactBytes = Buffer.byteLength(compactRes.content[0]?.text ?? "");
    const uncompactedBaseBytes = Buffer.byteLength(JSON.stringify(baseOracle));
    const reductionPct = ((uncompactedBaseBytes - compactBytes) / uncompactedBaseBytes) * 100;
    expect(reductionPct).toBeGreaterThanOrEqual(60);
    for (const scenario of compactPayload.scenarios) {
      for (const cliff of scenario.cliffs) {
        const near =
          !cliff.active &&
          (cliff.additionalIncomeToTriggerCents !== null
            ? cliff.additionalIncomeToTriggerCents > 0 && cliff.additionalIncomeToTriggerCents <= 1_000_000
            : cliff.distanceCents >= 0 && cliff.distanceCents <= 1_000_000);
        expect(cliff.triggeredByScenario === true || cliff.resolvedByScenario === true || near, cliff.id).toBe(true);
      }
    }
  });
});
