import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { McpToolAnnotations, McpToolDefinition } from "../../src/mcp/core/protocol.js";
import { compactToolDefinitions } from "../../src/mcp/core/tool-list.js";
import { MCP_TOOLS } from "../../src/mcp/core/tools.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { createStdioToolDispatcher } from "../../src/mcp/stdio-dispatch.js";
import { DISCOVERY_TOOLS } from "../../src/mcp/tool-discovery.js";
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

const OMITTED_LIST_KEYS = new Set(["maxLength", "minLength", "minimum", "maximum", "maxItems", "minItems", "pattern", "format"]);
const KEPT_SCHEMA_DESCRIPTIONS = new Set([
  "taxharness_template",
  "taxharness_cross_check",
  "taxharness_filing_packet",
  "taxharness_workspace_open",
  "taxharness_workspace_patch",
]);

function normalized(value: unknown, keepOpenHints: boolean, stripDescriptions = false): unknown {
  if (Array.isArray(value)) return value.map((item) => normalized(item, keepOpenHints, stripDescriptions));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(
        ([key, child]) =>
          !(key === "additionalProperties" && child === true && !(keepOpenHints && "properties" in value)) &&
          !(key === "required" && Array.isArray(child) && child.length === 0) &&
          !(keepOpenHints && OMITTED_LIST_KEYS.has(key)) &&
          !(stripDescriptions && key === "description"),
      )
      .map(([key, child]) => [key, normalized(child, keepOpenHints, stripDescriptions)]),
  );
}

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

function checkTool(original: McpToolDefinition, listed: McpToolDefinition): void {
  expect(listed.name).toBe(original.name);
  expect(listed.description).toBe(original.description);
  expect(listed.title).toBe(original.title);
  expect(effective(listed.annotations)).toEqual(effective(original.annotations));
  expect(listed.inputSchema).toEqual(normalized(original.inputSchema, true, !KEPT_SCHEMA_DESCRIPTIONS.has(original.name)));
  if (!original.outputSchema) {
    expect(listed.outputSchema).toBeUndefined();
    return;
  }
  const full = record(normalized(original.outputSchema, false));
  const fullProps = record(full.properties);
  const required = new Set(Array.isArray(full.required) ? full.required : []);
  const keptEntries = Object.entries(fullProps).filter(([key, schema]) => {
    const bare = Object.keys(record(schema)).length === 1 && typeof record(schema).type === "string";
    return required.has(key) || !bare;
  });
  const baseWithoutProps = Object.fromEntries(Object.entries(full).filter(([key]) => key !== "properties"));
  if (keptEntries.length === 0 && Object.keys(baseWithoutProps).length === 1 && baseWithoutProps.type === "object") {
    expect(listed.outputSchema).toBeUndefined();
    return;
  }
  const shown = record(listed.outputSchema);
  expect(shown.type).toBe("object");
  const shownProps = record(shown.properties);
  expect({ ...shown, properties: undefined }).toEqual({ ...full, properties: undefined });
  for (const [key, schema] of Object.entries(fullProps)) {
    const bare = Object.keys(record(schema)).length === 1 && typeof record(schema).type === "string";
    if (required.has(key) || !bare) expect(shownProps[key]).toEqual(schema);
    else expect(shownProps[key]).toBeUndefined();
  }
  for (const key of Object.keys(shownProps)) expect(fullProps).toHaveProperty(key);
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

  it("keeps the full 38-tool compacted list under 30,000 bytes and omits trivial outputSchema", () => {
    const raw = resolveStdioTools(false);
    const listed = compactToolDefinitions(raw);
    expect(listed).toHaveLength(38);
    const bytes = Buffer.byteLength(JSON.stringify(listed));
    expect(bytes).toBeLessThan(30_000);
    const compactBytes = Buffer.byteLength(JSON.stringify(compactToolDefinitions(DISCOVERY_TOOLS)));
    expect(compactBytes).toBeLessThanOrEqual(2_200);
    const templateTool = listed.find((candidate) => candidate.name === "taxharness_template");
    const fieldsProp = record(record(record(templateTool?.inputSchema).properties).fields);
    expect(String(fieldsProp.description)).toContain('["*"]');
    const trivialTools = raw
      .filter((tool) => tool.outputSchema !== undefined)
      .filter((tool) => {
        const shown = listed.find((candidate) => candidate.name === tool.name);
        return shown?.outputSchema === undefined;
      });
    expect(trivialTools).toHaveLength(10);
    for (const tool of listed) {
      if (tool.outputSchema !== undefined) {
        expect(tool.outputSchema.type).toBe("object");
        expect(Object.keys(tool.outputSchema).length).toBeGreaterThan(1);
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
});
