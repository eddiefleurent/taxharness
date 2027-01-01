import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { taxInputJsonSchema } from "../../src/mcp/core/input-diagnostics.js";
import { TEMPLATE_TOOL } from "../../src/mcp/core/template-tool.js";
import { compactToolDefinitions } from "../../src/mcp/core/tool-list.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { DISCOVERY_TOOLS } from "../../src/mcp/tool-discovery.js";
import { validationFailureExtra } from "../../src/mcp/workspace/patch-diagnostics.js";

type Json = Record<string, unknown>;

const GAP_DOTTED_PATHS = [
  "form8863.students",
  "iraDeduction.primary.traditionalContributionCents",
  "iraDeduction.spouse.traditionalContributionCents",
  "studentLoanInterest.interestPaidCents",
  "educatorExpenses.primaryExpensesCents",
  "educatorExpenses.spouseExpensesCents",
  "obbbDeductions.qualifiedTipsCents",
  "obbbDeductions.qualifiedOvertimeCents",
  "obbbDeductions.qualifiedAutoLoanInterestCents",
  "obbbDeductions.nonItemizerCharitableCashCents",
  "scheduleA.realEstateTaxesCents",
  "ilCredits.primaryEducatorCents",
  "ilCredits.spouseEducatorCents",
  "ilCredits.propertyTaxCents",
] as const;

const BLOCKER_LEAF_PATHS = [
  { path: "form8615.otherChildrenPreferentialIncome", canonical: "form8615.otherChildrenPreferentialIncome" },
  { path: "w2s[0].box3SsWagesCents", canonical: "w2s.box3SsWagesCents" },
  { path: "w2s[0].box17StateWithheldCents", canonical: "w2s.box17StateWithheldCents" },
  { path: "w2s[0].socialSecurityTaxWithheldCents", canonical: "w2s.socialSecurityTaxWithheldCents" },
  { path: "w2s[0].state", canonical: "w2s.state" },
  { path: "w2s[0].owner", canonical: "w2s.owner" },
  { path: "form1099Ks[0].isPersonalOrNonBusiness", canonical: "form1099Ks.isPersonalOrNonBusiness" },
  { path: "form1099Divs[0].box3NondividendDistributionsCents", canonical: "form1099Divs.box3NondividendDistributionsCents" },
  { path: "form1099Gs[0].box2StateLocalRefundCents", canonical: "form1099Gs.box2StateLocalRefundCents" },
  { path: "w2s[0].box13.retirementPlan", canonical: "w2s.box13.retirementPlan" },
] as const;

const BLOCKER_ITEM_PATHS = [
  { path: "w2s[0]", canonical: "w2s[]" },
  { path: "capitalLots[0]", canonical: "capitalLots[]" },
  { path: "form1099Ints[0]", canonical: "form1099Ints[]" },
  { path: "form1099Divs[0]", canonical: "form1099Divs[]" },
  { path: "formW2Gs[0]", canonical: "formW2Gs[]" },
] as const;

function asRecord(value: unknown): Json {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};
}

function callTemplate(args: Json): { text: string; body: Json } {
  const result = dispatchToolCall("taxharness_template", args);
  expect(result.isError).not.toBe(true);
  const text = result.content[0]?.text ?? "";
  return { text, body: asRecord(JSON.parse(text)) };
}

function oracleWalkSchema(root: Json, dottedTokens: readonly string[], unwrapFinalArray = false): unknown {
  let current: unknown = root;
  for (const token of dottedTokens) {
    const rec = asRecord(current);
    const props = asRecord(rec.properties);
    const next = Object.hasOwn(props, token) ? props[token] : undefined;
    if (next === undefined) {
      const items = asRecord(rec.items);
      const itemProps = asRecord(items.properties);
      if (!Object.hasOwn(itemProps, token)) return undefined;
      current = itemProps[token];
      continue;
    }
    current = next;
  }
  if (unwrapFinalArray) {
    const rec = asRecord(current);
    return rec.type === "array" ? rec.items : undefined;
  }
  return current;
}

function enumMembers(node: Json, defs: Json): unknown[] {
  if (typeof node.$ref === "string") return enumMembers(asRecord(defs[node.$ref.replace("#/$defs/", "")]), defs);
  if (Array.isArray(node.anyOf)) return node.anyOf.flatMap((branch) => enumMembers(asRecord(branch), defs));
  if (!Array.isArray(node.enum)) throw new Error("shared definition is not an enum");
  return node.enum;
}

function expandRefs(value: unknown, defs: Json): unknown {
  if (Array.isArray(value)) return value.map((item) => expandRefs(item, defs));
  if (typeof value !== "object" || value === null) return value;
  const node = asRecord(value);
  const { $ref, ...rest } = node;
  const source = typeof $ref === "string" ? { ...rest, enum: enumMembers({ $ref }, defs) } : node;
  return Object.fromEntries(Object.entries(source).map(([key, child]) => [key, expandRefs(child, defs)]));
}

function stripImpliedBounds(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripImpliedBounds);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(
        ([key, child]) =>
          !(key === "minimum" && child === Number.MIN_SAFE_INTEGER) &&
          !(key === "maximum" && child === Number.MAX_SAFE_INTEGER) &&
          !(key === "additionalProperties" && child === false),
      )
      .map(([key, child]) => [key, stripImpliedBounds(child)]),
  );
}

function normalizeEnums(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeEnums);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [key, key === "enum" && Array.isArray(child) ? [...child].sort() : normalizeEnums(child)]),
  );
}

describe("taxharness_template nested dotted and bracket-indexed path resolution", () => {
  const rootSchema = asRecord(taxInputJsonSchema());

  it("resolves every gap-discovery dotted inputField without fallback dumps", () => {
    const { text, body } = callTemplate({ fields: [...GAP_DOTTED_PATHS] });
    expect(body.unknownFieldCount).toBeUndefined();
    expect(body.unknownFieldIndices).toBeUndefined();
    expect(body.availableFields).toBeUndefined();
    expect(Buffer.byteLength(text)).toBeLessThan(5_497);
    const schemas = asRecord(body.fieldSchemas);
    expect(Object.keys(schemas).sort()).toEqual([...GAP_DOTTED_PATHS].sort());
    for (const path of GAP_DOTTED_PATHS) {
      expect(Object.keys(asRecord(schemas[path])).length).toBeGreaterThan(0);
    }

    const raw = callTemplate({ fields: [...GAP_DOTTED_PATHS], raw: true }).body;
    const rawSchemas = asRecord(raw.fieldSchemas);
    for (const path of GAP_DOTTED_PATHS) {
      expect(rawSchemas[path]).toEqual(oracleWalkSchema(rootSchema, path.split(".")));
    }
  });

  it("resolves every readiness-blocker indexed leaf and item path to the exact target subschema", () => {
    const leafCall = callTemplate({ fields: BLOCKER_LEAF_PATHS.map((entry) => entry.path), raw: true });
    expect(leafCall.body.unknownFieldCount).toBeUndefined();
    expect(leafCall.body.unknownFieldIndices).toBeUndefined();
    expect(leafCall.body.availableFields).toBeUndefined();
    const leafSchemas = asRecord(leafCall.body.fieldSchemas);
    for (const entry of BLOCKER_LEAF_PATHS) {
      expect(leafSchemas[entry.canonical]).toEqual(oracleWalkSchema(rootSchema, entry.canonical.split(".")));
    }

    const itemCall = callTemplate({ fields: BLOCKER_ITEM_PATHS.map((entry) => entry.path), raw: true });
    expect(itemCall.body.unknownFieldCount).toBeUndefined();
    expect(itemCall.body.unknownFieldIndices).toBeUndefined();
    expect(itemCall.body.availableFields).toBeUndefined();
    const itemSchemas = asRecord(itemCall.body.fieldSchemas);
    for (const entry of BLOCKER_ITEM_PATHS) {
      const top = entry.canonical.replace("[]", "");
      expect(itemSchemas[entry.canonical]).toEqual(oracleWalkSchema(rootSchema, [top], true));
    }
  });

  it("strips and deduplicates arbitrary non-negative array indices without echoing caller indices", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 123_456, max: 987_654 }),
        fc.integer({ min: 1_234_567, max: 9_876_543 }),
        fc.constantFrom(
          { group: "w2s", leaf: "box3SsWagesCents" },
          { group: "form1099Ks", leaf: "isPersonalOrNonBusiness" },
          { group: "form1099Divs", leaf: "box3NondividendDistributionsCents" },
        ),
        (idxA, idxB, target) => {
          const { text, body } = callTemplate({
            fields: [
              `${target.group}[${idxA}].${target.leaf}`,
              `${target.group}[${idxB}].${target.leaf}`,
              `${target.group}[].${target.leaf}`,
            ],
          });
          expect(body.unknownFieldCount).toBeUndefined();
          expect(body.unknownFieldIndices).toBeUndefined();
          expect(body.availableFields).toBeUndefined();
          expect(Object.keys(asRecord(body.fieldSchemas))).toEqual([`${target.group}.${target.leaf}`]);
          expect(text).not.toContain(String(idxA));
          expect(text).not.toContain(String(idxB));

          const arrayAndItem = callTemplate({ fields: [target.group, `${target.group}[${idxA}]`, `${target.group}[]`], raw: true });
          expect(arrayAndItem.body.unknownFieldCount).toBeUndefined();
          const schemas = asRecord(arrayAndItem.body.fieldSchemas);
          expect(Object.keys(schemas).sort()).toEqual([target.group, `${target.group}[]`]);
          expect(asRecord(schemas[target.group]).type).toBe("array");
          expect(asRecord(schemas[`${target.group}[]`]).type).toBe("object");
          expect(arrayAndItem.text).not.toContain(String(idxA));
        },
      ),
      { numRuns: 30 },
    );
  });

  it("keeps compactFieldSchemas and raw:true semantically equivalent across arbitrary top-level and nested paths", () => {
    const pool = [
      "state",
      "hsa",
      "w2s[0].state",
      "form1099Divs[0].state",
      "form8863.students",
      "iraDeduction.primary.traditionalContributionCents",
      "obbbDeductions.qualifiedTipsCents",
      "obbbDeductions.qualifiedOvertimeCents",
      "scheduleA.realEstateTaxesCents",
      "w2s[0].box3SsWagesCents",
      "form1099Ks[0].isPersonalOrNonBusiness",
      "w2s[0].box13.retirementPlan",
    ];
    fc.assert(
      fc.property(fc.shuffledSubarray(pool, { minLength: 1, maxLength: 8 }), (fields) => {
        const compact = callTemplate({ fields, detail: "full" }).body;
        const raw = callTemplate({ fields, raw: true }).body;
        expect(compact.unknownFieldCount).toBeUndefined();
        expect(normalizeEnums(expandRefs(compact.fieldSchemas, asRecord(compact.$defs)))).toEqual(
          normalizeEnums(stripImpliedBounds(raw.fieldSchemas)),
        );
      }),
      { numRuns: 40 },
    );

    const sharedEnum = callTemplate({ fields: ["partYearStates[0].state", "state"], detail: "full" }).body;
    expect(Object.keys(asRecord(sharedEnum.$defs)).length).toBeGreaterThan(0);
    expect(asRecord(asRecord(sharedEnum.fieldSchemas)["partYearStates.state"]).$ref).toBe("#/$defs/enum1");
    expect(asRecord(asRecord(sharedEnum.fieldSchemas).state).$ref).toBe("#/$defs/enum2");
  });

  it("reports 0-based unknownFieldIndices without echoing invalid paths, prototype keys, or SSN/EIN strings", () => {
    const badPaths = [
      "constructor",
      "__proto__",
      "toString",
      "hsa.constructor",
      "hsa.__proto__",
      "w2s[0].toString",
      "iraDeduction.primary.__proto__",
      "hsa[0]",
      "hsa[0].coverage",
      "w2s[-1].box1WagesCents",
      "w2s[abc].box1WagesCents",
      "w2s[0.box1WagesCents",
      "w2s].box1WagesCents",
      "[0].box1WagesCents",
      ".w2s",
      "hsa.",
      "w2s..box1WagesCents",
      "SSN-123-45-6789",
      "w2s[0].EIN-12-3456789",
    ];
    fc.assert(
      fc.property(fc.shuffledSubarray(badPaths, { minLength: 1, maxLength: 5 }), (invalidSelection) => {
        const fields = ["obbbDeductions.qualifiedTipsCents", ...invalidSelection, "w2s[0].box3SsWagesCents"];
        const { text, body } = callTemplate({ fields });
        expect(Object.keys(asRecord(body.fieldSchemas)).sort()).toEqual(["obbbDeductions.qualifiedTipsCents", "w2s.box3SsWagesCents"]);
        expect(body.unknownFieldCount).toBe(invalidSelection.length);
        expect(body.unknownFieldIndices).toEqual(invalidSelection.map((_, offset) => offset + 1));
        expect(body.unknownFields).toBeUndefined();
        expect(Array.isArray(body.availableFields)).toBe(true);
        for (const bad of invalidSelection) {
          expect(text).not.toContain(bad);
        }
        expect(text).not.toContain("123-45-6789");
        expect(text).not.toContain("12-3456789");
      }),
      { numRuns: 30 },
    );
  });

  it("shares bracket-indexed traversal with patch-diagnostics validationFailureExtra", () => {
    const dotted = validationFailureExtra([{ path: "w2s.0.box13.retirement", message: "Unrecognized key" }], 2);
    const bracketed = validationFailureExtra([{ path: "w2s[0].box13.retirement", message: "Unrecognized key" }], 2);
    expect(bracketed.validKeys).toEqual(dotted.validKeys);
    expect(bracketed.hint).toBe(dotted.hint);
    expect(asRecord(bracketed.validKeys)["w2s.box13"]).toEqual(["statutoryEmployee", "retirementPlan", "thirdPartySickPay"]);
  });

  it("updates TEMPLATE_TOOL fields description with zero net byte growth under tools/list ceilings", () => {
    const props = asRecord(asRecord(TEMPLATE_TOOL.inputSchema).properties);
    expect(asRecord(props.fields).description).toBe('Paths or ["*"]');
    const fullBytes = Buffer.byteLength(JSON.stringify({ tools: compactToolDefinitions(resolveStdioTools(false)) }));
    const compactBytes = Buffer.byteLength(JSON.stringify({ tools: compactToolDefinitions(DISCOVERY_TOOLS) }));
    expect(fullBytes).toBeLessThan(30_000);
    expect(compactBytes).toBeLessThanOrEqual(2_200);
  });
});
