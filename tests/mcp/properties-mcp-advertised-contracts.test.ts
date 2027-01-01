import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { dispatchCrossCheck } from "../../src/mcp/core/cross-check-tool.js";
import { compactToolDefinitions } from "../../src/mcp/core/tool-list.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";

const NOW = () => "2026-04-01T12:00:00.000Z";
const roots: string[] = [];

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "taxharness-contracts-"));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};

function publishedProperty(toolName: string, property: string): Record<string, unknown> {
  const tool = compactToolDefinitions(resolveStdioTools(false)).find((candidate) => candidate.name === toolName);
  return record(record(tool?.inputSchema.properties)[property]);
}

function objectVariant(schema: Record<string, unknown>): Record<string, unknown> {
  const variants = Array.isArray(schema.anyOf) ? schema.anyOf : [schema];
  return record(variants.find((variant) => record(variant).type === "object") ?? schema);
}

function acceptsAdvertisedTransferRow(schema: Record<string, unknown>, row: Record<string, unknown>): boolean {
  const variants = Array.isArray(schema.anyOf) ? schema.anyOf : [];
  const arraySchema = record(variants.find((variant) => record(variant).type === "array"));
  const items = record(arraySchema.items);
  const properties = record(items.properties);
  const required = Array.isArray(items.required) ? items.required : [];
  return (
    arraySchema.type === "array" &&
    items.type === "object" &&
    ["form", "line", "amountCents"].every((key) => required.includes(key)) &&
    record(properties.form).type === "string" &&
    record(properties.line).type === "string" &&
    record(properties.amountCents).type === "integer" &&
    typeof row.form === "string" &&
    typeof row.line === "string" &&
    Number.isInteger(row.amountCents)
  );
}

function violations(schema: Record<string, unknown>, value: Record<string, unknown>): string[] {
  const known = new Set(["type", "description", "properties", "propertyNames", "additionalProperties"]);
  const out = Object.keys(schema)
    .filter((keyword) => !known.has(keyword))
    .map((keyword) => `unsupported keyword ${keyword}`);
  const names = record(schema.propertyNames).enum;
  for (const [key, child] of Object.entries(value)) {
    if (Array.isArray(names) && !names.includes(key)) out.push(`property name ${key}`);
    const declared = record(schema.properties)[key] ?? schema.additionalProperties;
    if (declared === false) out.push(`additional property ${key}`);
    if (record(declared).type === "integer" && !Number.isInteger(child)) out.push(`type of ${key}`);
  }
  return out;
}

const FILED_KEYS = [
  ...["1a", "1z", "2b", "3a", "3b", "7", "7a", "9", "10", "11", "11a", "11b", "12", "12e", "13a", "13b"],
  ...["15", "16", "23", "24", "25d", "33", "34", "37", "38", "13B", "line13b", "Line24", "taxYear"],
  ...["line1aWagesCents", "line1zWagesCents", "line3aQualifiedDividendsCents", "line11AgiCents", "line38PenaltyCents"],
  ...["line13QbiDeductionCents", "line13ScheduleOneADeductionCents", "line24TotalTaxCents"],
  ...["line13bObbbDeductionsCents", "line13ObbbDeductionsCents", "line13aScheduleOneADeductionCents"],
];

const INPUT = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
  w2s: [{ id: "w2-1", owner: "primary", employer: "Synthetic Co", box1WagesCents: 6_000_000, box2FedWithheldCents: 900_000 }],
};

describe("advertised cross-check filedLines schema", () => {
  it("accepts every filedLines key the tool itself accepts", () => {
    const schema = publishedProperty("taxharness_cross_check", "filedLines");
    fc.assert(
      fc.property(fc.constantFrom(...FILED_KEYS), fc.integer({ min: 0, max: 5_000_000 }), (key, cents) => {
        const filedLines = { [key]: key === "taxYear" ? 2025 : cents };
        expect(violations(objectVariant(schema), filedLines)).toEqual([]);
        const result = dispatchCrossCheck({ input: INPUT, filedLines });
        expect(result.isError, result.content[0]?.text).not.toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  it("accepts transfer_sheet rows in the advertised filedLines schema", () => {
    const schema = publishedProperty("taxharness_cross_check", "filedLines");
    fc.assert(
      fc.property(fc.constantFrom("2a", "20", "35a"), fc.integer({ min: 0, max: 5_000_000 }), (line, amountCents) => {
        const row = { form: "Form 1040", line, amountCents };
        expect(acceptsAdvertisedTransferRow(schema, row)).toBe(true);
        const result = dispatchCrossCheck({ input: INPUT, filedLines: [row] });
        expect(result.isError, result.content[0]?.text).not.toBe(true);
      }),
      { numRuns: 50 },
    );
  });

  it("names every camelCase key and line number so agents can discover them", () => {
    const text = String(publishedProperty("taxharness_cross_check", "filedLines").description);
    const words = new Set(text.split(/[^A-Za-z0-9]+/));
    expect(words).toContain("12f");
    for (const key of FILED_KEYS.filter((k) => /^(\d+[a-z]?|line\d+[a-z]?[A-Z][A-Za-z]+Cents|taxYear)$/.test(k))) {
      if (/^line13[ab]?(Obbb|aSchedule)/.test(key)) continue;
      expect([...words], key).toContain(key);
    }
  });
});

const SAMPLES: Record<string, Record<string, unknown>> = {
  set: { field: "roundingMode", value: "cents" },
  merge: { field: "federalDependentCredits", value: { dependents: [] } },
  add: { collection: "w2s", record: { ...INPUT.w2s[0], id: "w2-2" } },
  update: { collection: "w2s", id: "w2-1", changes: { box1WagesCents: 6_100_000 } },
  remove: { collection: "w2s", id: "w2-1" },
};
const ID_LESS = { collection: "partYearStates", index: 0, changes: { residentDays: 180 } };
const PART_YEAR = [
  { state: "NC", residency: "part_year", residentDays: 182, stateSourceIncomeCents: 3_000_000 },
  { state: "CA", residency: "part_year", residentDays: 183, stateSourceIncomeCents: 3_000_000 },
];

function advertisedOperations(): Array<Record<string, unknown>> {
  const items = record(publishedProperty("taxharness_workspace_patch", "operations").items);
  const signatures = String(record(record(items.properties).op).description);
  return signatures.split(";").flatMap((clause) => {
    const [ops = "", shape = ""] = clause.trim().split(":");
    const parts = shape
      .replace(/\(.*\)/, "")
      .trim()
      .split("+")
      .map((part) => part.split("|"));
    const variants = parts.reduce<string[][]>(
      (acc, choices) => acc.flatMap((prefix) => choices.map((choice) => [...prefix, choice])),
      [[]],
    );
    return ops.split("/").flatMap((op) =>
      variants.map((fields) => {
        const sample = fields.includes("index") ? { ...ID_LESS } : record(SAMPLES[op]);
        return { op, ...Object.fromEntries(fields.map((field) => [field, record(sample)[field]])) };
      }),
    );
  });
}

describe("advertised workspace_patch operation signatures", () => {
  it("are all accepted by the real patch validator", async () => {
    const operations = advertisedOperations();
    expect(new Set(operations.map((operation) => operation.op))).toEqual(new Set(["set", "merge", "add", "update", "remove"]));
    expect(operations.some((operation) => "index" in operation)).toBe(true);
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...operations), async (operation) => {
        const root = tempRoot();
        const input = { ...INPUT, state: "NC", partYearStates: PART_YEAR };
        const opened = await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "ws", input }, { root, now: NOW });
        expect(opened.isError, opened.content[0]?.text).not.toBe(true);
        const patched = await dispatchWorkspaceTool(
          "taxharness_workspace_patch",
          { workspace: "ws", expectedRevision: 1, operations: [operation] },
          { root, now: NOW },
        );
        expect(patched.isError, patched.content[0]?.text).not.toBe(true);
      }),
      { numRuns: 20, examples: operations.map((operation) => [operation]) },
    );
  }, 60_000);
});
