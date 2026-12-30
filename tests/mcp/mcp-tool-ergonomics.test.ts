import { describe, expect, it } from "vitest";
import { UI_BRIDGE_TOOLS } from "../../src/mcp/bridge/tools.js";
import { handleMcpRequest } from "../../src/mcp/core/server.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { LOCAL_INGEST_TOOL } from "../../src/mcp/ingest/tool.js";
import { LOCAL_REASONING_TOOLS } from "../../src/mcp/reasoning/reasoning.js";
import { LOCAL_SUBMIT_EXTRACTION_TOOL } from "../../src/mcp/submit/extraction.js";
import { WORKSPACE_TOOLS } from "../../src/mcp/workspace/defs.js";

type Payload = ReturnType<typeof JSON.parse>;

function call(name: string, args: Record<string, unknown>): { isError: boolean; payload: Payload } {
  const result = dispatchToolCall(name, args);
  return { isError: result.isError === true, payload: JSON.parse(result.content[0]?.text ?? "{}") as Payload };
}

function readResource(uri: string): string {
  const response = handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri } });
  if (response === null || "error" in response) throw new Error("resource read failed");
  return (response.result as { contents: Array<{ text: string }> }).contents[0]?.text ?? "";
}

const READY_INPUT = call("taxharness_template", { state: "NC", includeExamples: false }).payload;
const DRAFT_INPUT = {
  taxYear: 2025,
  filingStatus: "single",
  state: "NC",
  w2s: [{ id: "w", owner: "primary", employer: "Acme Secret LLC", box1WagesCents: 9_500_000, box2FedWithheldCents: 1_500_000 }],
};

describe("taxharness_filing_plan", () => {
  it("keeps human-readable messages beside codes and lists official channels", () => {
    const { payload } = call("taxharness_filing_plan", { input: DRAFT_INPUT, compact: false });
    expect(payload.readinessStatus).toBe("draft");
    const cents = payload.blockingReasons.find((reason: Payload) => reason.code === "CENTS_ESTIMATE");
    expect(cents.message).toContain("Whole dollars");
    expect(cents.fieldPath).toBe("roundingMode");
    for (const step of payload.manualSteps) expect(step.message.length).toBeGreaterThan(0);
    for (const warning of payload.warnings) expect(warning.message).toBeTypeOf("string");
    expect(JSON.stringify(payload.blockingReasons)).not.toContain("Acme Secret");
    expect(payload.officialChannels.map((channel: Payload) => channel.id)).toEqual(["irs_direct_file", "state_revenue_portal"]);
    expect(payload.officialChannels[0].guidance).toContain("does not assume");
  });

  it("declares readiness fields and the AGI limit in its schemas", () => {
    const response = handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const tools = (response as { result: { tools: Array<Payload> } }).result.tools;
    const plan = tools.find((tool) => tool.name === "taxharness_filing_plan")!;
    expect(Object.keys(plan.outputSchema.properties)).toEqual(
      expect.arrayContaining(["readinessStatus", "blockingReasons", "manualSteps", "warnings"]),
    );
    expect(plan.inputSchema.properties.irsFreeFileAgiLimitCents.default).toBe(5_100_000);
    expect(plan.inputSchema.properties.compact.default).toBe(true);
  });
});

describe("taxharness_reconcile_external", () => {
  const calc = call("taxharness_calculate", { input: READY_INPUT }).payload;

  it("returns a structured error naming each missing checkpoint", () => {
    const { isError, payload } = call("taxharness_reconcile_external", {
      input: READY_INPUT,
      external: { federal: { agiCents: calc.federal.agiCents } },
    });
    expect(isError).toBe(true);
    expect(payload.missingCheckpoints.federal).toEqual(["taxableIncomeCents", "totalTaxCents", "refundOrOwedCents"]);
    expect(payload.required.signConvention).toContain("positive = refund");
  });

  it("reconciles when every required checkpoint is present", () => {
    const f = calc.federal;
    const external = {
      federal: {
        agiCents: f.agiCents,
        taxableIncomeCents: f.taxableIncomeCents,
        totalTaxCents: f.totalTaxCents,
        refundOrOwedCents: f.refundOrOwedCents,
      },
    };
    const state = calc.states[0];
    const withState = {
      ...external,
      states: [{ code: "NC", totalTaxCents: state.totalTaxCents, refundOrOwedCents: state.refundCents - state.amountOwedCents }],
    };
    const { isError, payload } = call("taxharness_reconcile_external", { input: READY_INPUT, external: withState });
    expect(isError).toBe(false);
    expect(payload.matched).toBe(true);
  });
});

describe("taxharness_interview", () => {
  it("returns field-level answer errors", () => {
    const { isError, payload } = call("taxharness_interview", { input: READY_INPUT, answers: { jobs: "banana" } });
    expect(isError).toBe(true);
    expect(payload.issues[0].path).toBe("answers.jobs");
    expect(payload.issues[0].message).toContain("expected one of");
  });

  it("marks answered questions and derives documents without an inventory", () => {
    const input = { ...DRAFT_INPUT, form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 1_000 }] };
    const { payload } = call("taxharness_interview", { input, answers: { jobs: "1" } });
    const jobs = payload.questions.find((question: Payload) => question.id === "jobs");
    expect(jobs.answered).toBe(true);
    expect(payload.questions.some((question: Payload) => question.answered === false)).toBe(true);
    expect(payload.documents).toEqual([
      { index: 0, form: "primaryW2", result: "entered" },
      { index: 1, form: "interest", result: "entered" },
    ]);
    expect(JSON.stringify(payload.documents)).not.toContain("Bank");
  });
});

describe("catalog and schema resources", () => {
  it("lists every tool and marks the stdio-only packet, workspace, reasoning and bridge tools", () => {
    const catalog = JSON.parse(readResource("taxharness://catalog")) as Payload;
    const local = [LOCAL_INGEST_TOOL, LOCAL_SUBMIT_EXTRACTION_TOOL, ...WORKSPACE_TOOLS, ...LOCAL_REASONING_TOOLS, ...UI_BRIDGE_TOOLS].map(
      (tool) => tool.name,
    );
    expect(catalog.httpTools).toHaveLength(11);
    expect(catalog.tools).toHaveLength(12 + local.length);
    expect(catalog.stdioOnlyTools.map((tool: Payload) => tool.name)).toEqual(["taxharness_filing_packet", ...local]);
    expect(catalog.stdioOnlyTools.every((tool: Payload) => tool.stdioOnly === true)).toBe(true);
  });

  it("documents key TaxReturnInput fields", () => {
    const schema = JSON.parse(readResource("taxharness://schema/tax-return-input")) as Payload;
    for (const key of [
      "roundingMode",
      "state",
      "partYearStates",
      "scheduleCNetProfitCents",
      "form1099Necs",
      "federalDependentCredits",
      "hsa",
      "homeOffice",
      "seRetirement",
      "w2s",
      "form1099Ints",
      "form1099Divs",
      "capitalLots",
    ]) {
      expect(schema.properties[key].description, key).toBeTypeOf("string");
    }
  });
});
