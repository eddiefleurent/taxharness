import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { validateIntent } from "../../src/mcp/core/intent.js";
import { MCP_PROTOCOL_VERSION_META, type McpToolAnnotations, type McpToolDefinition } from "../../src/mcp/core/protocol.js";
import { handleMcpRequestAsync } from "../../src/mcp/core/server.js";
import { compactToolDefinitions } from "../../src/mcp/core/tool-list.js";
import { MCP_TOOLS } from "../../src/mcp/core/tools.js";
import { argumentSummary } from "../../src/mcp/search-compact.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { createStdioToolDispatcher } from "../../src/mcp/stdio-dispatch.js";
import { DISCOVERY_TOOLS, searchTools } from "../../src/mcp/tool-discovery.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { AuditInputSchema } from "../../src/tax/index.js";
import { createArchive } from "../../src/ui/amend/filed-archive.js";

const LEGACY_AMEND_ALIASES = ["filed", "frozenFiledValues", "filedArchive", "archivedReturn", "archive"] as const;
const SUBMIT_DISALLOWED_BATCH_SIBLINGS = [
  "documents",
  "draft",
  "workspace",
  "expectedRevision",
  "taxYear",
  "filingStatus",
  "state",
] as const;

const effective = (a: McpToolAnnotations) => {
  const readOnly = a.readOnlyHint ?? false;
  return {
    readOnly,
    destructive: readOnly ? false : (a.destructiveHint ?? true),
    idempotent: readOnly ? true : (a.idempotentHint ?? false),
    openWorld: a.openWorldHint ?? true,
  };
};

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};

function matchesObjectConstraint(schema: Record<string, unknown>, value: Record<string, unknown>): boolean {
  if (Array.isArray(schema.required) && !schema.required.every((key) => typeof key === "string" && Object.hasOwn(value, key))) {
    return false;
  }
  if (schema.not !== undefined && matchesObjectConstraint(record(schema.not), value)) {
    return false;
  }
  if (schema.additionalProperties === false) {
    const allowed = record(schema.properties);
    if (!Object.keys(value).every((key) => Object.hasOwn(allowed, key))) return false;
  }
  if (Array.isArray(schema.oneOf)) {
    const matched = schema.oneOf.filter((branch) => matchesObjectConstraint(record(branch), value)).length;
    if (matched !== 1) return false;
  }
  if (Array.isArray(schema.anyOf)) {
    if (!schema.anyOf.some((branch) => matchesObjectConstraint(record(branch), value))) return false;
  }
  return true;
}

const VALUE_CONSTRAINTS = ["type", "enum", "const", "default", "$ref"] as const;
const NESTED_CONSTRAINTS = ["items", "not", "propertyNames"] as const;
const BRANCH_CONSTRAINTS = ["oneOf", "anyOf", "allOf"] as const;
const NAMED_CONSTRAINTS = ["properties", "$defs"] as const;

function contract(schema: unknown): unknown {
  const node = record(schema);
  const out: Record<string, unknown> = {};
  for (const key of VALUE_CONSTRAINTS) if (node[key] !== undefined) out[key] = node[key];
  for (const key of NESTED_CONSTRAINTS) if (node[key] !== undefined) out[key] = contract(node[key]);
  for (const key of BRANCH_CONSTRAINTS) {
    const branches = node[key];
    if (Array.isArray(branches)) out[key] = branches.map(contract);
  }
  for (const key of NAMED_CONSTRAINTS) {
    if (node[key] === undefined) continue;
    out[key] = Object.fromEntries(Object.entries(record(node[key])).map(([name, child]) => [name, contract(child)]));
  }
  if (Array.isArray(node.required) && node.required.length > 0) out.required = node.required;
  const extra = node.additionalProperties;
  if (extra !== undefined && extra !== true) out.additionalProperties = typeof extra === "object" ? contract(extra) : extra;
  return out;
}

const carriesDetail = (schema: unknown): boolean =>
  ["properties", "items", "enum", "description", "oneOf", "anyOf"].some((key) => record(schema)[key] !== undefined);

function checkTool(original: McpToolDefinition, listed: McpToolDefinition): void {
  expect(listed.name).toBe(original.name);
  expect(listed.description).toBe(original.description);
  expect(listed.title).toBe(original.title);
  expect(effective(listed.annotations)).toEqual(effective(original.annotations));
  expect(contract(listed.inputSchema), original.name).toEqual(contract(original.inputSchema));
  const declared = record(record(original.outputSchema).properties);
  const rawRequired = record(original.outputSchema).required;
  const survivingRequired = Array.isArray(rawRequired)
    ? rawRequired.filter((key): key is string => typeof key === "string" && Object.hasOwn(declared, key))
    : [];
  if (survivingRequired.length === 0) {
    expect(listed.outputSchema, original.name).toBeUndefined();
    return;
  }
  const shown = record(record(listed.outputSchema).properties);
  for (const [key, schema] of Object.entries(shown)) expect(contract(schema), key).toEqual(contract(declared[key]));
  for (const [key, schema] of Object.entries(declared)) {
    if (survivingRequired.includes(key) || carriesDetail(schema)) expect(shown, `${original.name}.${key}`).toHaveProperty(key);
  }
}

describe("MCP tools/list compaction", () => {
  it("keeps every stdio and HTTP tool's name, text, input schema meaning and effective annotations", () => {
    for (const tools of [resolveStdioTools(false), MCP_TOOLS]) {
      const listed = compactToolDefinitions(tools);
      expect(listed).toHaveLength(tools.length);
      tools.forEach((tool, index) => {
        const shown = listed[index];
        if (!shown) throw new Error(`missing ${tool.name}`);
        checkTool(tool, shown);
      });
      expect(Buffer.byteLength(JSON.stringify(listed))).toBeLessThan(Buffer.byteLength(JSON.stringify(tools)));
    }
  });

  it("keeps the full 39-tool wire payload under 30,000 bytes across protocol versions and omits optional-only outputSchema", async () => {
    const raw = resolveStdioTools(false);
    const listed = compactToolDefinitions(raw);
    expect(listed).toHaveLength(39);
    const wireBytes = Buffer.byteLength(JSON.stringify({ tools: listed }));
    expect(wireBytes).toBeLessThanOrEqual(30_000);
    const defaultWire = await handleMcpRequestAsync({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { listedTools: listed });
    expect(defaultWire && "result" in defaultWire).toBe(true);
    if (defaultWire && "result" in defaultWire) {
      expect(Buffer.byteLength(JSON.stringify(defaultWire.result))).toBe(wireBytes);
      expect(Buffer.byteLength(JSON.stringify(defaultWire.result))).toBeLessThanOrEqual(30_000);
    }
    const wire2026 = await handleMcpRequestAsync(
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: { _meta: { [MCP_PROTOCOL_VERSION_META]: "2026-07-28" } } },
      { listedTools: listed },
    );
    expect(wire2026 && "result" in wire2026).toBe(true);
    if (wire2026 && "result" in wire2026) {
      expect(record(wire2026.result).ttlMs).toBe(3600000);
      expect(Buffer.byteLength(JSON.stringify(wire2026.result))).toBeLessThanOrEqual(30_000);
    }
    const compactBytes = Buffer.byteLength(JSON.stringify({ tools: compactToolDefinitions(DISCOVERY_TOOLS) }));
    expect(compactBytes).toBeLessThanOrEqual(2_050);
    expect(wireBytes).toBeLessThanOrEqual(30_000);
    const crossCheck = listed.find((candidate) => candidate.name === "taxharness_cross_check");
    expect(crossCheck?.description).toBe("Compare filed 1040 text or cent filedLines vs return");
    const hubManage = listed.find((candidate) => candidate.name === "taxharness_hub_manage");
    expect(hubManage?.description).toContain("householdId|householdLabel");
    expect(hubManage?.description).not.toContain("householdId|Label");
    const secondOpinion = listed.find((candidate) => candidate.name === "taxharness_second_opinion");
    const secondOpinionProps = record(record(secondOpinion?.inputSchema).properties);
    expect(record(secondOpinionProps.input).required).toEqual(["taxYear", "filingStatus", "state", "roundingMode"]);
    expect(record(record(record(secondOpinionProps.packet).properties).input).required).toEqual([
      "taxYear",
      "filingStatus",
      "state",
      "roundingMode",
    ]);
    const filingPacket = listed.find((candidate) => candidate.name === "taxharness_filing_packet");
    expect(record(record(record(filingPacket?.inputSchema).properties).filer).additionalProperties).toBe(false);
    const diffReturns = listed.find((candidate) => candidate.name === "taxharness_diff_returns");
    expect(record(record(record(diffReturns?.inputSchema).$defs).s).additionalProperties).toBe(false);
    const intentTools = listed.filter((candidate) => Object.hasOwn(record(candidate.inputSchema.properties), "intent"));
    expect(intentTools).toHaveLength(37);
    for (const tool of intentTools) {
      expect(record(tool.inputSchema.properties).intent, tool.name).toEqual({ type: "string" });
    }
    expect(validateIntent({ intent: "x".repeat(200) }).ok).toBe(true);
    expect(validateIntent({ intent: "x".repeat(201) }).ok).toBe(false);
    const schemaText = (name: string): string => JSON.stringify(listed.find((candidate) => candidate.name === name)?.inputSchema);
    expect(schemaText("taxharness_template")).toContain('[\\"*\\"]');
    expect(schemaText("taxharness_workspace_open")).toContain("partYearStates");
    expect(schemaText("taxharness_workspace_patch")).toContain("box3UsTreasuryInterestCents");
    expect(schemaText("taxharness_cross_check")).toContain("13b");
    expect(schemaText("taxharness_cross_check")).not.toContain("maxLength");
    const oversized = resolveStdioTools(false).find((candidate) => candidate.name === "taxharness_cross_check");
    expect(JSON.stringify(oversized?.inputSchema)).toContain("maxLength");
    expect(schemaText("taxharness_calculate")).toContain('"description":"Replaces state');
    const omittedOutputTools = raw
      .filter((tool) => tool.outputSchema !== undefined)
      .filter((tool) => {
        const shown = listed.find((candidate) => candidate.name === tool.name);
        return shown?.outputSchema === undefined;
      });
    expect(omittedOutputTools).toHaveLength(13);
    expect(listed.filter((tool) => tool.outputSchema !== undefined).map((tool) => tool.name)).toEqual(["taxharness_filing_plan"]);
    for (const tool of listed) {
      if (tool.outputSchema !== undefined) {
        expect(tool.outputSchema.type).toBe("object");
        expect(Array.isArray(tool.outputSchema.required) && tool.outputSchema.required.length > 0).toBe(true);
      }
    }
    for (const toolName of ["taxharness_calculate", "taxharness_validate"] as const) {
      const tool = listed.find((candidate) => candidate.name === toolName);
      const inputProps = record(record(record(tool?.inputSchema).properties).input).properties;
      const advertised = record(inputProps);
      expect(advertised.roundingMode, toolName).toEqual({ type: "string", enum: ["cents", "wholeDollar"] });
      expect(advertised.federalDependentCredits, toolName).toEqual({ type: "object" });
    }
  });

  it("omits legacy amendment aliases from advertised schemas while accepting them through stdio dispatch", async () => {
    const registered = resolveStdioTools(false);
    const listed = compactToolDefinitions(registered);
    const amendTool = listed.find((tool) => tool.name === "taxharness_amend_return");
    expect(amendTool?.name).toBe("taxharness_amend_return");
    const topProps = record(amendTool?.inputSchema.properties);
    const nestedProps = record(record(topProps.amendment).properties);
    expect(topProps).toHaveProperty("filedValues");
    expect(nestedProps).toHaveProperty("filedValues");
    for (const alias of LEGACY_AMEND_ALIASES) {
      expect(topProps).not.toHaveProperty(alias);
      expect(nestedProps).not.toHaveProperty(alias);
    }

    const baseInput = (interestCents: number) =>
      AuditInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        state: "none",
        roundingMode: "wholeDollar",
        form1099Ints: [{ id: "int-1", payer: "Test Bank", box1InterestCents: interestCents }],
      });
    const original = baseInput(50_000);
    const frozenSource = baseInput(150_000);
    const corrected = baseInput(250_000);
    const archive = await createArchive(original, calculateReturn(frozenSource), "legacy-test");
    const expectedOriginalAgi = calculateReturn(frozenSource).federal.agiCents;
    const amendment = { original, previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "income", confirmed: true };
    const dispatcher = createStdioToolDispatcher(false, new Map(registered.map((tool) => [tool.name, tool])));

    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...LEGACY_AMEND_ALIASES), fc.boolean(), async (alias, nested) => {
        const args = nested
          ? { input: corrected, amendment: { ...amendment, [alias]: archive } }
          : { input: corrected, amendment, [alias]: archive };
        const outcome = await dispatcher("taxharness_amend_return", args);
        expect(outcome.kind).toBe("result");
        if (outcome.kind !== "result") return;
        const result = record(outcome.result);
        expect(result.isError).not.toBe(true);
        const structured = record(result.structuredContent);
        const rows = Array.isArray(record(structured.report).rows) ? (record(structured.report).rows as unknown[]) : [];
        const line1 = rows.map(record).find((entry) => entry.line === "1");
        expect(line1?.originalCents).toBe(expectedOriginalAgi);
      }),
      { numRuns: 10 },
    );
  });

  it("aligns taxharness_submit_extraction batch schema constraints and wrapper keys with stdio dispatch", async () => {
    const registered = resolveStdioTools(false);
    const listed = compactToolDefinitions(registered);
    const submitTool = listed.find((tool) => tool.name === "taxharness_submit_extraction");
    expect(submitTool?.name).toBe("taxharness_submit_extraction");
    const schema = record(submitTool?.inputSchema);
    const itemProps = record(record(record(record(schema.properties).documents).items).properties);
    for (const key of ["formType", "record", "kind", "records", "priorYearForm1040"]) {
      expect(itemProps).toHaveProperty(key);
    }

    const batchValue = { action: "discard", token: "00000000-0000-4000-8000-000000000000" };
    expect(matchesObjectConstraint(schema, { batch: batchValue })).toBe(true);
    expect(matchesObjectConstraint(schema, { batch: batchValue, includeInput: false })).toBe(true);
    expect(matchesObjectConstraint(schema, { batch: batchValue, intent: "discard staged batch" })).toBe(true);
    expect(matchesObjectConstraint(schema, { documents: [{ pageKind: "noise" }] })).toBe(true);
    expect(matchesObjectConstraint(schema, { batch: batchValue, taxYear: 2025 })).toBe(false);

    const dispatcher = createStdioToolDispatcher(false, new Map(registered.map((tool) => [tool.name, tool])));
    const siblingValues: Record<(typeof SUBMIT_DISALLOWED_BATCH_SIBLINGS)[number], unknown> = {
      documents: [{ pageKind: "noise" }],
      draft: {},
      workspace: "ws",
      expectedRevision: 1,
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
    };

    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...SUBMIT_DISALLOWED_BATCH_SIBLINGS), async (sibling) => {
        const args = { batch: batchValue, [sibling]: siblingValues[sibling] };
        expect(matchesObjectConstraint(schema, args)).toBe(false);
        const outcome = await dispatcher("taxharness_submit_extraction", args);
        expect(outcome.kind).toBe("result");
        if (outcome.kind !== "result") return;
        const result = record(outcome.result);
        expect(result.isError).toBe(true);
        const content = Array.isArray(result.content) ? record(result.content[0]) : {};
        expect(String(content.text)).toContain("Provide batch as the only argument.");
      }),
      { numRuns: 14 },
    );
  });

  it("drops only default-valued annotation hints, whatever the combination", () => {
    const hint = fc.option(fc.boolean(), { nil: undefined });
    fc.assert(
      fc.property(fc.record({ readOnlyHint: hint, destructiveHint: hint, idempotentHint: hint, openWorldHint: hint }), (raw) => {
        const annotations: McpToolAnnotations = Object.fromEntries(Object.entries(raw).filter(([, value]) => value !== undefined));
        const tool: McpToolDefinition = { name: "t", description: "d", inputSchema: { type: "object" }, annotations };
        const [shown] = compactToolDefinitions([tool]);
        expect(effective(shown?.annotations ?? {})).toEqual(effective(annotations));
        expect(Object.values(shown?.annotations ?? {}).every((value) => typeof value === "boolean")).toBe(true);
      }),
    );
  });

  it("omits outputSchema whenever no required properties survive compaction", () => {
    const fieldName = fc.constantFrom("a", "b", "c", "d");
    const fieldSchema = fc.oneof(
      fc.constant({ type: "string" }),
      fc.constant({ type: "integer" }),
      fc.constant({ type: "array", items: { type: "string" } }),
      fc.constant({ type: "string", enum: ["x", "y"] }),
    );
    fc.assert(
      fc.property(
        fc.dictionary(fieldName, fieldSchema, { minKeys: 1, maxKeys: 4 }),
        fc.subarray(["a", "b", "c", "d", "missing"]),
        (properties, required) => {
          const tool: McpToolDefinition = {
            name: "synthetic_tool",
            description: "d",
            inputSchema: { type: "object" },
            outputSchema: { type: "object", properties, ...(required.length > 0 ? { required } : {}), additionalProperties: true },
            annotations: { readOnlyHint: true },
          };
          const [shown] = compactToolDefinitions([tool]);
          const survivingRequired = required.filter((key) => Object.hasOwn(properties, key));
          if (survivingRequired.length === 0) {
            expect(shown?.outputSchema).toBeUndefined();
          } else {
            const shownProps = record(record(shown?.outputSchema).properties);
            for (const key of survivingRequired) expect(shownProps).toHaveProperty(key);
            for (const [key, value] of Object.entries(properties)) {
              if (carriesDetail(value)) expect(shownProps).toHaveProperty(key);
            }
          }
        },
      ),
    );
  });

  it("summarizes local $defs/$ref schemas identically to inlined schemas in argumentSummary", () => {
    const diffTool = resolveStdioTools(false).find((tool) => tool.name === "taxharness_diff_returns");
    expect(diffTool?.name).toBe("taxharness_diff_returns");
    if (!diffTool) throw new Error("missing taxharness_diff_returns");
    const summary = argumentSummary(diffTool.inputSchema);
    expect(summary.argKeys.before).toBe("{input?,inputPath?,workspace?,revision?}");
    expect(summary.argKeys.after).toBe("{input?,inputPath?,workspace?,revision?}");
    const propKey = fc.constantFrom("input", "inputPath", "workspace", "revision");
    const subSchema = fc
      .subarray(["input", "inputPath", "workspace", "revision"], { minLength: 1, maxLength: 4 })
      .chain((keys) => fc.subarray(keys).map((required) => ({ keys, required })));
    fc.assert(
      fc.property(subSchema, fc.constantFrom("s", "side", "ref1"), propKey, ({ keys, required }, defName, extraKey) => {
        const shared = {
          type: "object",
          properties: Object.fromEntries(keys.map((key) => [key, { type: "string" }])),
          ...(required.length > 0 ? { required } : {}),
        };
        const inlined = { type: "object", properties: { before: shared, after: shared, [extraKey]: { type: "boolean" } } };
        const deduplicated = {
          type: "object",
          $defs: { [defName]: shared },
          properties: { before: { $ref: `#/$defs/${defName}` }, after: { $ref: `#/$defs/${defName}` }, [extraKey]: { type: "boolean" } },
        };
        expect(argumentSummary(deduplicated)).toEqual(argumentSummary(inlined));
      }),
    );
  });

  it("finds tools for exact description keywords restored after compaction", () => {
    const registered = resolveStdioTools(false);
    const cases: readonly (readonly [string, string])[] = [
      ["rollForwardFromPacket", "taxharness_workspace_open"],
      ["inputsConfirmed", "taxharness_second_opinion"],
      ["hashes", "taxharness_workpaper_verify"],
      ["checklist", "taxharness_filing_packet"],
    ];
    for (const [query, expectedTool] of cases) {
      const found = record(searchTools(registered, { query }).structuredContent).matches;
      const names = Array.isArray(found) ? found.map((entry) => String(record(entry).name)) : [];
      expect(names, query).toContain(expectedTool);
    }
  });

  it("preserves every hand-authored parameter description across all tools without silent stripping", () => {
    function collectDescriptions(node: unknown, path = ""): Array<[string, string]> {
      if (Array.isArray(node)) return node.flatMap((item, index) => collectDescriptions(item, `${path}[${index}]`));
      const obj = record(node);
      if (Object.keys(obj).length === 0) return [];
      const found: Array<[string, string]> = [];
      for (const [key, value] of Object.entries(obj)) {
        if (key === "description" && typeof value === "string") found.push([path || "root", value]);
        else found.push(...collectDescriptions(value, path ? `${path}.${key}` : key));
      }
      return found;
    }

    for (const tools of [resolveStdioTools(false), MCP_TOOLS, DISCOVERY_TOOLS]) {
      const compacted = compactToolDefinitions(tools);
      tools.forEach((rawTool, index) => {
        const listedTool = compacted[index];
        if (!listedTool) throw new Error(`missing ${rawTool.name}`);
        expect(collectDescriptions(listedTool.inputSchema), rawTool.name).toEqual(collectDescriptions(rawTool.inputSchema));
      });
    }

    const scenarioPlan = compactToolDefinitions(resolveStdioTools(false)).find((tool) => tool.name === "taxharness_scenario_plan");
    const scenariosDesc = String(record(record(record(scenarioPlan?.inputSchema).properties).scenarios).description ?? "");
    for (const token of [
      "roth_conversion",
      "capital_gain_harvest",
      "traditional_401k_or_ira",
      "hsa_contribution",
      "charitable_gift",
      "filing_status_compare",
      "custom_patch",
      "TLH",
      "TaxReturnInput",
    ]) {
      expect(scenariosDesc, token).toContain(token);
    }

    fc.assert(
      fc.property(
        fc.stringMatching(/^taxharness_[a-z_]{3,16}$/),
        fc.stringMatching(/^[a-z][a-zA-Z0-9]{1,12}$/),
        fc.string({ minLength: 1, maxLength: 60 }),
        fc.string({ minLength: 1, maxLength: 60 }),
        (toolName, field, topDesc, nestedDesc) => {
          const tool: McpToolDefinition = {
            name: toolName,
            description: "Synthetic",
            inputSchema: {
              type: "object",
              properties: {
                [field]: { type: "object", description: topDesc, properties: { inner: { type: "string", description: nestedDesc } } },
              },
            },
            annotations: { readOnlyHint: true },
          };
          const [listed] = compactToolDefinitions([tool]);
          expect(collectDescriptions(listed?.inputSchema)).toEqual(collectDescriptions(tool.inputSchema));
        },
      ),
      { numRuns: 30 },
    );
  });
});
