import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { compactToolDefinitions } from "../../src/mcp/core/tool-list.js";
import { dispatchToolCall, MCP_TOOLS } from "../../src/mcp/core/tools.js";
import { DISCOVERY_TOOLS } from "../../src/mcp/tool-discovery.js";

type Json = Record<string, unknown>;

const record = (value: unknown): Json =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};

function textOf(args: Json): string {
  const result = dispatchToolCall("taxharness_template", args);
  expect(result.isError).not.toBe(true);
  const [block] = result.content;
  if (block?.type !== "text") throw new Error("expected a text block");
  return block.text;
}

const payload = (args: Json): Json => record(JSON.parse(textOf(args)));
const bytes = (value: unknown): number => Buffer.byteLength(typeof value === "string" ? value : JSON.stringify(value));

const ALL_FIELDS = (payload({ fields: ["*"] }).availableFields as string[]).slice();

function enumMembers(node: Json, defs: Json): unknown[] {
  if (typeof node.$ref === "string") return enumMembers(record(defs[node.$ref.replace("#/$defs/", "")]), defs);
  if (Array.isArray(node.anyOf)) return node.anyOf.flatMap((branch) => enumMembers(record(branch), defs));
  if (!Array.isArray(node.enum)) throw new Error("shared definition is not an enum");
  return node.enum;
}

function expand(value: unknown, defs: Json): unknown {
  if (Array.isArray(value)) return value.map((item) => expand(item, defs));
  if (typeof value !== "object" || value === null) return value;
  const node = record(value);
  const { $ref, ...rest } = node;
  const source = typeof $ref === "string" ? { ...rest, enum: enumMembers({ $ref }, defs) } : node;
  return Object.fromEntries(Object.entries(source).map(([key, child]) => [key, expand(child, defs)]));
}

function withoutImplied(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutImplied);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(
        ([key, child]) =>
          !(key === "minimum" && child === Number.MIN_SAFE_INTEGER) &&
          !(key === "maximum" && child === Number.MAX_SAFE_INTEGER) &&
          !(key === "additionalProperties" && child === false),
      )
      .map(([key, child]) => [key, withoutImplied(child)]),
  );
}

function asSets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(asSets);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [key, key === "enum" && Array.isArray(child) ? [...child].sort() : asSets(child)]),
  );
}

function inlineEnums(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(inlineEnums);
  if (typeof value !== "object" || value === null) return [];
  const node = record(value);
  const own = Array.isArray(node.enum) && node.enum.includes("AK") && node.enum.includes("WY") ? [JSON.stringify(node.enum)] : [];
  return [...own, ...Object.values(node).flatMap(inlineEnums)];
}

function expectLossless(fields: string[]): void {
  const compact = payload({ fields, detail: "full" });
  const raw = payload({ fields, raw: true });
  expect(asSets(expand(compact.fieldSchemas, record(compact.$defs)))).toEqual(asSets(withoutImplied(raw.fieldSchemas)));
  expect(inlineEnums([compact.$defs ?? {}, compact.fieldSchemas]).length).toBeLessThanOrEqual(1);
}

describe("taxharness_template compact field schemas", () => {
  it("preserves every property, constraint and enum value set of the raw schema", () => {
    for (let start = 0; start < ALL_FIELDS.length; start += 50) expectLossless(ALL_FIELDS.slice(start, start + 50));
    fc.assert(
      fc.property(fc.shuffledSubarray(ALL_FIELDS, { minLength: 1, maxLength: 12 }), (fields) => expectLossless(fields)),
      { numRuns: 60 },
    );
  });

  it("hoists the shared state enum into $defs when k1s and state are selected together", () => {
    for (const fields of [
      ["k1s", "state"],
      ["state", "k1s"],
    ]) {
      expectLossless(fields);
      const compact = payload({ fields });
      const defs = record(compact.$defs);
      expect(inlineEnums([compact.fieldSchemas]).length).toBe(0);
      expect(inlineEnums([defs]).length).toBe(1);
    }
  });

  it("omits safe-integer noise while keeping domain bounds in full detail", () => {
    const text = textOf({ fields: ["w2s", "scheduleCBusinesses", "seRetirement"], detail: "full" });
    expect(text).not.toContain(String(Number.MAX_SAFE_INTEGER));
    expect(text).not.toContain('"additionalProperties":false');
    expect(text).toContain('"minimum":0');
    expect(text).toContain('"maxLength":500');
    const compact = textOf({ fields: ["w2s", "scheduleCBusinesses", "seRetirement"] });
    expect(compact).not.toContain("W-2 records. Every amount is integer cents");
    expect(compact).not.toContain('"default":');
    expect(compact).toContain('"box1WagesCents":{"type":"integer"}');
  });

  it("shrinks multi-field responses", () => {
    const saved = (fields: string[]) => 1 - bytes(textOf({ fields })) / bytes(textOf({ fields, raw: true }));
    expect(saved(["form8958", "form2210", "scheduleK1s"])).toBeGreaterThanOrEqual(0.2);
    expect(saved(["w2s", "scheduleCBusinesses", "form1099Necs", "federalDependentCredits", "seRetirement"])).toBeGreaterThanOrEqual(0.08);
  });

  it("omits conventions when the field list resolves to no schemas", () => {
    const listed = payload({ fields: ["*"] });
    const raw = payload({ fields: ["*"], raw: true });
    expect(listed.conventions).toBeUndefined();
    expect(bytes(listed)).toBeLessThanOrEqual(bytes(raw));
    const unknown = payload({ fields: ["notARealField"] });
    expect(unknown.conventions).toBeUndefined();
  });

  it("returns unabridged JSON Schema when raw is true", () => {
    const raw = payload({ fields: ["w2s"], raw: true });
    expect(raw.$defs).toBeUndefined();
    expect(raw.conventions).toBeUndefined();
    const wages = record(record(record(record(raw.fieldSchemas).w2s).items).properties).box1WagesCents;
    expect(record(wages)).toMatchObject({ type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
    const invalid = dispatchToolCall("taxharness_template", { fields: ["w2s"], raw: "yes" });
    expect(invalid.isError).toBe(true);
    expect(JSON.stringify(invalid.content)).toContain("raw to be a boolean");
  });

  it("keeps tools/list within its byte budgets", () => {
    expect(bytes({ tools: compactToolDefinitions(DISCOVERY_TOOLS) })).toBeLessThanOrEqual(2_200);
    expect(bytes({ tools: compactToolDefinitions(MCP_TOOLS) })).toBeLessThanOrEqual(32 * 1024);
  });
});

describe("statutory input rules in template field schemas", () => {
  it("marks every obbbDeductions overtime input as premium half only, compact or raw", () => {
    const names = ["qualifiedOvertimeCents", "primaryQualifiedOvertimeCents", "spouseQualifiedOvertimeCents"] as const;
    fc.assert(
      fc.property(fc.constantFrom(...names), fc.boolean(), (name, raw) => {
        const schemas = record(payload({ fields: ["obbbDeductions"], raw }).fieldSchemas);
        const field = record(record(record(schemas.obbbDeductions).properties)[name]);
        expect(field.description).toMatch(/FLSA overtime premium half only/);
        expect(field.description).toMatch(/not gross overtime pay/);
      }),
    );
  });
});

function collectNodeLeaves(
  node: unknown,
  path: string,
  out: Map<string, { description?: string; pattern?: string }> = new Map(),
): Map<string, { description?: string; pattern?: string }> {
  if (Array.isArray(node)) {
    for (let index = 0; index < node.length; index += 1) collectNodeLeaves(node[index], `${path}[${index}]`, out);
    return out;
  }
  if (typeof node !== "object" || node === null) return out;
  const rec = record(node);
  if (typeof rec.description === "string" || typeof rec.pattern === "string") {
    out.set(path, {
      ...(typeof rec.description === "string" ? { description: rec.description } : {}),
      ...(typeof rec.pattern === "string" ? { pattern: rec.pattern } : {}),
    });
  }
  for (const [key, value] of Object.entries(rec)) {
    if (key === "properties" && typeof value === "object" && value !== null) {
      for (const [prop, child] of Object.entries(record(value))) {
        collectNodeLeaves(child, path ? `${path}.${prop}` : prop, out);
      }
      continue;
    }
    if (key === "items") {
      collectNodeLeaves(value, `${path}[]`, out);
      continue;
    }
    if (key !== "description" && key !== "pattern") {
      collectNodeLeaves(value, `${path}.${key}`, out);
    }
  }
  return out;
}

const PITFALL_ORACLE_PHRASES = [
  /\bnot both\b/i,
  /\bnever both\b/i,
  /double-count/i,
  /do not include/i,
  /EXCLUD(?:ING|ED) (?:Box 3|from Box 1)/i,
  /replaces full-year/i,
  /Qualifying Surviving Spouse/i,
  /withheld \(\$0\)/i,
  /not automatically deducted/i,
  /excluded from (?:taxable income|the 2% capital gains surtax)/i,
  /excludes real estate\/property taxes/i,
  /not counted in both/i,
  /avoid counting them in both/i,
  /Auto-summed from/i,
];

describe("pitfall warnings and compact regex patterns in default compact mode", () => {
  it("retains every raw pattern constraint and compacts verbose leap-year ISO date regexes", () => {
    const rawLeaves = new Map<string, { description?: string; pattern?: string }>();
    const compactLeaves = new Map<string, { description?: string; pattern?: string }>();
    const fullLeaves = new Map<string, { description?: string; pattern?: string }>();
    for (let start = 0; start < ALL_FIELDS.length; start += 50) {
      const batch = ALL_FIELDS.slice(start, start + 50);
      collectNodeLeaves(payload({ fields: batch, raw: true }).fieldSchemas, "", rawLeaves);
      collectNodeLeaves(payload({ fields: batch }).fieldSchemas, "", compactLeaves);
      collectNodeLeaves(payload({ fields: batch, detail: "full" }).fieldSchemas, "", fullLeaves);
    }

    const patternPaths = [...rawLeaves.entries()].filter(([, leaf]) => typeof leaf.pattern === "string");
    expect(patternPaths.length).toBeGreaterThanOrEqual(16);

    fc.assert(
      fc.property(fc.constantFrom(...patternPaths), ([path, rawLeaf]) => {
        const rawPattern = rawLeaf.pattern as string;
        const compactPattern = compactLeaves.get(path)?.pattern;
        const fullPattern = fullLeaves.get(path)?.pattern;
        expect(fullPattern, `${path} full pattern`).toBe(rawPattern);
        expect(compactPattern, `${path} compact pattern`).toBeTypeOf("string");
        if (rawPattern.length > 100 && rawPattern.includes("-02-29")) {
          expect(compactPattern, `${path} compacted ISO date`).toBe("^\\d{4}-\\d{2}-\\d{2}$");
        } else {
          expect(compactPattern, `${path} exact pattern`).toBe(rawPattern);
        }
      }),
      { numRuns: patternPaths.length * 2 },
    );
  });

  it("retains every raw pitfall warning description while stripping generic boilerplate in default compact mode", () => {
    const rawLeaves = new Map<string, { description?: string; pattern?: string }>();
    const compactLeaves = new Map<string, { description?: string; pattern?: string }>();
    const fullLeaves = new Map<string, { description?: string; pattern?: string }>();
    for (let start = 0; start < ALL_FIELDS.length; start += 50) {
      const batch = ALL_FIELDS.slice(start, start + 50);
      collectNodeLeaves(payload({ fields: batch, raw: true }).fieldSchemas, "", rawLeaves);
      collectNodeLeaves(payload({ fields: batch }).fieldSchemas, "", compactLeaves);
      collectNodeLeaves(payload({ fields: batch, detail: "full" }).fieldSchemas, "", fullLeaves);
    }

    const pitfallPaths = [...rawLeaves.entries()].filter(
      ([, leaf]) => typeof leaf.description === "string" && PITFALL_ORACLE_PHRASES.some((re) => re.test(leaf.description as string)),
    );
    expect(pitfallPaths.length).toBeGreaterThanOrEqual(24);

    fc.assert(
      fc.property(fc.constantFrom(...pitfallPaths), ([path, rawLeaf]) => {
        expect(compactLeaves.get(path)?.description, `${path} compact warning`).toBe(rawLeaf.description);
        expect(fullLeaves.get(path)?.description, `${path} full warning`).toBe(rawLeaf.description);
      }),
      { numRuns: pitfallPaths.length * 2 },
    );

    for (const boilerplatePath of [".w2s", ".form1099Ints", ".form1099Divs", ".hsa"]) {
      expect(rawLeaves.get(boilerplatePath)?.description).toBeTypeOf("string");
      expect(compactLeaves.get(boilerplatePath)?.description).toBeUndefined();
    }
  });
});
