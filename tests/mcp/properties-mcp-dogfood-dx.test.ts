import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { dispatchInvestorTool, RECONCILE_EQUITY_COMP_TOOL } from "../../src/mcp/core/investor-tools.js";
import { dispatchReasoningTool, EXPLAIN_LINE_TOOL } from "../../src/mcp/core/reasoning-tools.js";
import { readMcpResource } from "../../src/mcp/core/resources.js";
import { handleMcpRequest } from "../../src/mcp/core/server.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { LOCAL_REASONING_TOOLS } from "../../src/mcp/reasoning/reasoning.js";
import { WORKSPACE_TOOLS } from "../../src/mcp/workspace/defs.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { FILING_STATUSES, TAX_YEARS, type TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { startHeadless } from "../helpers/mcp-headless-client.js";

const JsonRecord = z.record(z.string(), z.unknown());
const NOW = () => "2026-04-01T12:00:00.000Z";
const roots: string[] = [];

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-dogfood-dx-")));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.length = 0;
});

function parseText(text: string | undefined): Record<string, unknown> {
  return JsonRecord.parse(JSON.parse(text ?? "{}"));
}

function payloadOf(result: { content: Array<{ text?: string }> }): Record<string, unknown> {
  return parseText(result.content[0]?.text);
}

function callTool(name: string, args: Record<string, unknown>): { isError: boolean; payload: Record<string, unknown> } {
  const result = dispatchToolCall(name, args);
  return { isError: result.isError === true, payload: payloadOf(result) };
}

function readResource(uri: string): string {
  const response = handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri } });
  if (response === null || "error" in response) throw new Error("resource read failed");
  const result = z.object({ contents: z.array(z.object({ text: z.string() })) }).parse(response.result);
  return result.contents[0]?.text ?? "";
}

function propertyDescription(schema: Record<string, unknown>, top: string, field: string): string {
  const properties = JsonRecord.parse(schema.properties);
  const topProperty = JsonRecord.parse(properties[top]);
  const container = topProperty.items === undefined ? topProperty : JsonRecord.parse(topProperty.items);
  const fields = JsonRecord.parse(container.properties);
  return z.object({ description: z.string() }).parse(fields[field]).description;
}

const READY_BASE = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
} satisfies TaxReturnInputDraft;

describe("schema annotations surfaced in taxharness://schema/tax-return-input", () => {
  it("documents 1099-INT, 1099-DIV, capital-lot, Schedule A, equity-comp, and W-2 fields", () => {
    const schema = JsonRecord.parse(JSON.parse(readResource("taxharness://schema/tax-return-input")));
    expect(propertyDescription(schema, "form1099Ints", "box1InterestCents")).toContain("EXCLUDING Box 3");
    expect(propertyDescription(schema, "form1099Ints", "box1InterestCents")).toContain("do not include Box 3 in Box 1");
    expect(propertyDescription(schema, "form1099Ints", "box3UsTreasuryInterestCents")).toContain("EXCLUDED from Box 1");
    expect(propertyDescription(schema, "form1099Ints", "box3UsTreasuryInterestCents")).toContain("state returns");
    expect(propertyDescription(schema, "form1099Divs", "usTreasuryDividendCents")).toContain("U.S. Treasury");
    expect(propertyDescription(schema, "form1099Divs", "usTreasuryDividendCents")).toContain("state subtraction");
    expect(propertyDescription(schema, "capitalLots", "adjustmentCents")).toContain("NEGATIVE increases basis");
    expect(propertyDescription(schema, "capitalLots", "adjustmentCents")).toContain("-1800000");
    expect(propertyDescription(schema, "capitalLots", "adjustmentCents")).toContain("Form 8949 column (g)");
    expect(propertyDescription(schema, "capitalLots", "adjustmentCode")).toContain("Form 8949 column (f)");
    expect(propertyDescription(schema, "capitalLots", "adjustmentCode")).toContain('"B"');
    expect(propertyDescription(schema, "scheduleA", "stateAndLocalTaxesCents")).toContain("income or sales taxes");
    expect(propertyDescription(schema, "scheduleA", "realEstateTaxesCents")).toContain("property taxes");
    for (const [top, field] of [
      ["equityCompFacts", "actualCostCents"],
      ["equityCompFacts", "acquisitionFmvCents"],
      ["equityCompFacts", "grantDate"],
      ["equityCompFacts", "acquiredDate"],
      ["w2s", "box1WagesCents"],
      ["w2s", "box2FedWithheldCents"],
    ] as const) {
      expect(propertyDescription(schema, top, field).length, `${top}.${field}`).toBeGreaterThan(10);
    }
  });

  it("explains the neededAdjustmentCents sign convention in the equity-comp tool description and payload", () => {
    const description = RECONCILE_EQUITY_COMP_TOOL.description ?? "";
    expect(description).toContain("esppOrdinaryIncomeCents");
    expect(description).toContain("basisReductionCents");
    expect(description).not.toContain("apply:true");
    const localDescription = LOCAL_REASONING_TOOLS.find((tool) => tool.name === RECONCILE_EQUITY_COMP_TOOL.name)?.description ?? "";
    expect(localDescription).toContain("apply:true");
    expect(localDescription).toContain("esppOrdinaryIncomeCents");
    expect(localDescription).toContain("basisReductionCents");
    const input: TaxReturnInputDraft = {
      ...READY_BASE,
      capitalLots: [
        {
          id: "rsu-lot",
          source: "1099-b",
          broker: "Broker",
          description: "RSU shares",
          term: "short",
          covered: true,
          dateAcquired: "2024-01-15",
          dateSold: "2025-03-01",
          proceedsCents: 2_000_000,
          costBasisCents: 0,
        },
      ],
      equityCompFacts: [
        { id: "rsu-fact", lotId: "rsu-lot", plan: "rsu", acquiredDate: "2024-01-15", actualCostCents: 0, acquisitionFmvCents: 1_800_000 },
      ],
    };
    const result = dispatchInvestorTool("taxharness_reconcile_equity_comp", { input });
    expect(result.isError).toBeUndefined();
    const payload = payloadOf(result);
    const convention = z.string().parse(payload.adjustmentConvention);
    expect(convention).toContain("apply: true");
    expect(convention).toContain("esppOrdinaryIncomeCents");
    expect(convention).toContain("basisReductionCents");
    expect(convention).toContain("'W'");
    const fixes = z.array(z.object({ lotId: z.string(), neededAdjustmentCents: z.number() })).parse(payload.fixes);
    expect(fixes[0]?.neededAdjustmentCents).toBe(-1_800_000);
  });
});

describe("whole-dollar-vs-cents hints", () => {
  it("flags both W-2 fields and adds a summary hint while keeping validation ok", () => {
    const result = callTool("taxharness_validate", {
      input: {
        ...READY_BASE,
        w2s: [{ id: "w2-1", owner: "primary", employer: "Example", box1WagesCents: 85_000, box2FedWithheldCents: 8_500 }],
      },
    });
    expect(result.isError).toBe(false);
    expect(result.payload.ok).toBe(true);
    const hints = z.array(z.string()).parse(result.payload.hints);
    expect(hints.some((hint) => hint.startsWith("W-2 #1 box1WagesCents is $850.00"))).toBe(true);
    expect(hints.some((hint) => hint.startsWith("W-2 #1 box2FedWithheldCents is $85.00"))).toBe(true);
    expect(hints.some((hint) => hint.startsWith("Summary: 2 amount(s)"))).toBe(true);
  });

  it("flags non-W-2 income entries and emits a summary instead of zero hints", () => {
    const result = callTool("taxharness_validate", {
      input: {
        ...READY_BASE,
        form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: 8_500 }],
        capitalLots: [
          {
            id: "lot-1",
            source: "1099-b",
            broker: "Broker",
            description: "Shares",
            term: "long",
            covered: true,
            dateAcquired: "2024-01-01",
            dateSold: "2025-02-01",
            proceedsCents: 18_000,
            costBasisCents: 0,
          },
        ],
      },
    });
    expect(result.payload.ok).toBe(true);
    const hints = z.array(z.string()).parse(result.payload.hints);
    expect(hints.some((hint) => hint.startsWith("1099-INT #1 box1InterestCents"))).toBe(true);
    expect(hints.some((hint) => hint.startsWith("capitalLots #1 proceedsCents"))).toBe(true);
    expect(hints.some((hint) => hint.startsWith("Summary: 2 amount(s)"))).toBe(true);
  });

  it("never fails a valid low-income return and stays quiet on normal-cent amounts", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 5_000_000 }), (wagesCents) => {
        const result = callTool("taxharness_validate", {
          input: {
            ...READY_BASE,
            w2s: [{ id: "w2-1", owner: "primary", employer: "Example", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          },
        });
        expect(result.payload.ok).toBe(true);
        const hints = z.array(z.string()).parse(result.payload.hints);
        const suspicious = wagesCents < 1_000_000;
        expect(hints.some((hint) => hint.startsWith("W-2 #1 box1WagesCents"))).toBe(suspicious);
        expect(hints.some((hint) => hint.startsWith("Summary:"))).toBe(suspicious);
      }),
      { numRuns: 50 },
    );
  });
});

describe("taxharness_workspace_patch DX", () => {
  it("describes every operation field in the tool schema", () => {
    const tool = WORKSPACE_TOOLS.find((entry) => entry.name === "taxharness_workspace_patch");
    if (!tool) throw new Error("missing workspace patch tool");
    const schema = JsonRecord.parse(tool.inputSchema);
    const properties = JsonRecord.parse(schema.properties);
    const operations = JsonRecord.parse(properties.operations);
    const items = JsonRecord.parse(operations.items);
    const opProperties = JsonRecord.parse(items.properties);
    for (const key of ["op", "field", "value", "collection", "id", "index", "record", "changes"]) {
      expect(z.object({ description: z.string().min(1) }).parse(opProperties[key]).description.length, key).toBeGreaterThan(0);
    }
  });

  it("returns a targeted small error for dotted fields and unknown field or collection names", async () => {
    const root = tempRoot();
    const input: TaxReturnInputDraft = {
      ...READY_BASE,
      w2s: [{ id: "w2-1", owner: "primary", employer: "Example", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 }],
    };
    const opened = await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "dx-ws", input }, { root, now: NOW });
    expect(opened.isError).toBeUndefined();
    const dotted = await dispatchWorkspaceTool(
      "taxharness_workspace_patch",
      { workspace: "dx-ws", expectedRevision: 1, operations: [{ op: "set", field: "scheduleA.charitableCashCents", value: 500 }] },
      { root, now: NOW },
    );
    expect(dotted.isError).toBe(true);
    const payload = payloadOf(dotted);
    const issues = z.array(z.object({ path: z.string(), message: z.string() })).parse(payload.issues);
    expect(issues[0]?.path).toBe("operations.0.field");
    expect(issues[0]?.message).toContain("top-level TaxReturnInput key");
    expect(issues[0]?.message).toContain("whole nested object");
    expect(issues[0]?.message).toContain("collection");
    expect(issues[0]?.message).toContain("changes");
    expect(payload.settableFields).toBeUndefined();
    expect(z.string().parse(payload.hint)).toContain("workspace_status");
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain("acceleratedDeathBenefits");

    expect(serialized.length).toBeLessThan(1500);
    for (const operation of [
      { op: "set", field: "notAField", value: 1 },
      { op: "add", collection: "notACollection", record: {} },
    ]) {
      const failed = await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        { workspace: "dx-ws", expectedRevision: 1, operations: [operation] },
        { root, now: NOW },
      );
      expect(failed.isError).toBe(true);
      const failedPayload = payloadOf(failed);
      const failedIssues = z.array(z.object({ message: z.string() })).parse(failedPayload.issues);
      expect(failedIssues[0]?.message.length ?? 0).toBeLessThan(300);
      expect(JSON.stringify(failedPayload)).not.toContain("acceleratedDeathBenefits");
    }
  });

  it("serves a workspace guide with fixed step numbering, patch examples, and the default directory", () => {
    const resource = readMcpResource("taxharness://guides/workspace", true);
    expect(resource.ok).toBe(true);
    if (!resource.ok) return;
    const text = resource.content.text;
    expect(text).not.toContain("data/private/workspaces");
    expect(text).toContain("`taxharness/workspaces/<id>` in the OS per-user app-data directory");
    expect(text).toContain("TAXHARNESS_WORKSPACE_DIR");
    expect(text).toContain("\n3. A blank draft");
    expect(text).toContain("\n4. For a filed packet");
    expect(text).toContain("\n5. Explain a line");
    expect(text).not.toMatch(/blockingReasons`\.\nFor a filed packet/);
    const lines = text.split("\n");
    const start = lines.indexOf('{"workspace":"my-return","expectedRevision":1,"operations":[');
    expect(start).toBeGreaterThan(0);
    expect(lines.slice(start, start + 4)).toEqual([
      '{"workspace":"my-return","expectedRevision":1,"operations":[',
      '  {"op":"set","field":"roundingMode","value":"wholeDollar"},',
      '  {"op":"set","field":"scheduleA","value":{"charitableCashCents":50000}}',
      "]}",
    ]);
    expect(lines[start + 4]).toBe("```");
    expect(text).toContain('{"op":"update","collection":"w2s","id":"w2-1","changes":{"box1WagesCents":8500000}}');
  });
});

describe("taxharness_txf outputPath", () => {
  it("writes an exclusive local .txf file and preserves inline output when omitted", async () => {
    const dir = tempRoot();
    const calls: string[] = [];
    const client = await startHeadless(dir, calls);
    const input = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Example Employer",
          box1WagesCents: 9_500_000,
          box2FedWithheldCents: 1_500_000,
          state: "NC",
          box16StateWagesCents: 9_500_000,
          box17StateWithheldCents: 350_000,
        },
      ],
      form1099Ints: [{ id: "int-1", owner: "primary", payer: "Example Bank", box1InterestCents: 10_000, box4FedWithheldCents: 0 }],
    };
    try {
      const outputPath = join(dir, "return.txf");
      const written = await client.call("taxharness_txf", { input, outputPath });
      expect(written.path).toBe(outputPath);
      expect(written.txf).toBeUndefined();
      const txf = readFileSync(outputPath, "utf8");
      expect(txf).toContain("V042");
      const byteLength = z.number().int().positive().parse(written.bytes);
      expect(byteLength).toBe(Buffer.byteLength(txf, "utf8"));
      expect(statSync(outputPath).mode & 0o777).toBe(0o600);

      const exists = await client.error("taxharness_txf", { input, outputPath });
      expect(String(exists.error)).toContain("already exists");
      const relative = await client.error("taxharness_txf", { input, outputPath: "relative.txf" });
      expect(String(relative.error)).toContain("Invalid outputPath");

      const inline = await client.call("taxharness_txf", { input });
      expect(z.string().parse(inline.txf)).toContain("V042");
      expect(inline.path).toBeUndefined();
      expect(inline.bytes).toBeUndefined();

      await client.call("taxharness_workspace_open", { workspace: "txf-ws", input });
      const workspaceOutput = join(dir, "workspace-return.txf");
      const fromWorkspace = await client.call("taxharness_txf", { workspace: "txf-ws", outputPath: workspaceOutput });
      expect(fromWorkspace.path).toBe(workspaceOutput);
      expect(fromWorkspace.txf).toBeUndefined();
      expect(readFileSync(workspaceOutput, "utf8")).toContain("V042");
    } finally {
      await client.stop();
    }
  });
});

describe("taxharness_explain_line line argument DX", () => {
  it("returns a targeted string-line error for numeric line values and documents examples", () => {
    const input: TaxReturnInputDraft = {
      ...READY_BASE,
      w2s: [{ id: "w2-1", owner: "primary", employer: "Example", box1WagesCents: 8_500_000, box2FedWithheldCents: 1_500_000 }],
    };
    const bad = dispatchReasoningTool("taxharness_explain_line", { input, line: 16 });
    expect(bad.isError).toBe(true);
    expect(payloadOf(bad).error).toBe('Pass line as a string, e.g. "16" or "16a".');
    const schema = JsonRecord.parse(EXPLAIN_LINE_TOOL.inputSchema);
    const properties = JsonRecord.parse(schema.properties);
    const line = z.object({ description: z.string(), examples: z.array(z.string()) }).parse(properties.line);
    expect(line.description).toContain("string");
    expect(line.examples).toEqual(expect.arrayContaining(["16", "16a"]));
    const good = dispatchReasoningTool("taxharness_explain_line", { input, line: "16" });
    expect(good.isError).toBeUndefined();
  });
});

describe("taxharness_reconcile_external U.S. Treasury state hint", () => {
  function treasuryInput(kind: "div" | "int", treasuryCents: number, omitSubtraction: boolean): TaxReturnInputDraft {
    const base: TaxReturnInputDraft = {
      ...READY_BASE,
      state: "NC",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Example", box1WagesCents: 9_500_000, box2FedWithheldCents: 1_500_000 }],
    };
    if (kind === "div") {
      return {
        ...base,
        form1099Divs: [
          {
            id: "div-1",
            payer: "Broker",
            box1aOrdinaryDividendsCents: 1_000_000,
            usTreasuryDividendCents: omitSubtraction ? 0 : treasuryCents,
          },
        ],
      };
    }
    return {
      ...base,
      form1099Ints: [
        {
          id: "int-1",
          payer: "Bank",
          box1InterestCents: omitSubtraction ? treasuryCents : 0,
          box3UsTreasuryInterestCents: omitSubtraction ? 0 : treasuryCents,
        },
      ],
    };
  }

  it("points at omitted 1099-DIV or 1099-INT state treasury subtraction when the tax diff tracks stateRate x treasury", () => {
    fc.assert(
      fc.property(fc.constantFrom<"div" | "int">("div", "int"), fc.integer({ min: 50_000, max: 1_000_000 }), (kind, treasuryCents) => {
        const input = treasuryInput(kind, treasuryCents, false);
        const omitted = treasuryInput(kind, treasuryCents, true);
        const calc = calculateReturn(input);
        const omittedCalc = calculateReturn(omitted);
        const f = calc.federal;
        const omittedState = omittedCalc.state;
        const result = callTool("taxharness_reconcile_external", {
          input,
          external: {
            federal: {
              agiCents: f.agiCents,
              taxableIncomeCents: f.taxableIncomeCents,
              totalTaxCents: f.totalTaxCents,
              refundOrOwedCents: f.refundOrOwedCents,
            },
            states: [
              {
                code: "NC",
                totalTaxCents: omittedState.totalTaxCents,
                refundOrOwedCents: omittedState.refundCents - omittedState.amountOwedCents,
              },
            ],
          },
        });
        expect(result.payload.matched).toBe(false);
        const causes = z.array(z.string()).parse(result.payload.likelyCauses);
        const expectedLabel = kind === "div" ? "1099-DIV U.S. Treasury dividends" : "1099-INT Box 3 U.S. Treasury interest";
        expect(causes.some((cause) => cause.includes("NC") && cause.includes("U.S. Treasury") && cause.includes(expectedLabel))).toBe(true);
      }),
      { numRuns: 12 },
    );
  });
});

describe("taxharness_template optional matching options", () => {
  it("returns a matching starter template for taxYear, filingStatus, and state and keeps defaults when omitted", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TAX_YEARS),
        fc.constantFrom(...FILING_STATUSES),
        fc.constantFrom("NC", "CA", "none"),
        (taxYear, filingStatus, state) => {
          const result = callTool("taxharness_template", { taxYear, filingStatus, state });
          expect(result.isError).toBe(false);
          expect(result.payload).toMatchObject({ taxYear, filingStatus, state, roundingMode: "wholeDollar" });
          expect(Array.isArray(result.payload.w2s)).toBe(true);
        },
      ),
      { numRuns: 20 },
    );
    const defaults = callTool("taxharness_template", {});
    expect(defaults.payload).toMatchObject({ taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "wholeDollar" });
  });
});
