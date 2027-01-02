import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { resolveObjectKeysForPath, resolveSchemaPath } from "../../src/mcp/core/schema-path.js";
import { dispatchTemplateCall } from "../../src/mcp/core/template-tool.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { validationHintFields } from "../../src/mcp/core/validation-hints.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";

type Json = Record<string, unknown>;

interface DiscoveredRecordMap {
  queryPrefix: string;
  canonicalPrefix: string;
  allowedKeys: string[];
  valueSchema: Json;
  entryObjectKeys: string[];
}

function asRecord(value: unknown): Json {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};
}

function extractObjectKeys(node: unknown): string[] {
  const rec = asRecord(node);
  const keys = new Set<string>();
  if (rec.properties && typeof rec.properties === "object") {
    for (const key of Object.keys(asRecord(rec.properties))) keys.add(key);
  }
  for (const branchKey of ["anyOf", "oneOf"] as const) {
    const branches = rec[branchKey];
    if (!Array.isArray(branches)) continue;
    for (const branch of branches) {
      for (const key of Object.keys(asRecord(asRecord(branch).properties))) keys.add(key);
    }
  }
  return [...keys];
}

function discoverRecordMaps(root: Json): DiscoveredRecordMap[] {
  const found: DiscoveredRecordMap[] = [];
  const visit = (node: unknown, queryParts: string[], canonicalParts: string[]) => {
    const rec = asRecord(node);
    const addl = rec.additionalProperties;
    if (typeof addl === "object" && addl !== null && !Array.isArray(addl)) {
      const propNames = asRecord(rec.propertyNames);
      const allowedKeys = Array.isArray(propNames.enum) ? propNames.enum.filter((v): v is string => typeof v === "string") : [];
      const valueSchema = asRecord(addl);
      found.push({
        queryPrefix: queryParts.join("."),
        canonicalPrefix: canonicalParts.join("."),
        allowedKeys,
        valueSchema,
        entryObjectKeys: extractObjectKeys(valueSchema),
      });
    }
    if (rec.properties && typeof rec.properties === "object") {
      for (const [key, child] of Object.entries(asRecord(rec.properties))) {
        visit(child, [...queryParts, key], [...canonicalParts, key]);
      }
    }
    if (rec.type === "array" && rec.items && typeof rec.items === "object" && queryParts.length > 0) {
      const indexedQuery = [...queryParts.slice(0, -1), `${queryParts[queryParts.length - 1]}[0]`];
      visit(rec.items, indexedQuery, canonicalParts);
    }
    for (const branchKey of ["anyOf", "oneOf"] as const) {
      const branches = rec[branchKey];
      if (!Array.isArray(branches)) continue;
      for (const branch of branches) visit(branch, queryParts, canonicalParts);
    }
  };
  visit(root, [], []);
  return found;
}

function callTemplate(args: Json): { text: string; body: Json } {
  const result = dispatchTemplateCall(args);
  expect(result.isError).not.toBe(true);
  const text = result.content[0]?.text ?? "";
  return { text, body: asRecord(JSON.parse(text)) };
}

describe("schema-path validated record-map and wildcard traversal", () => {
  const oracleRoot = asRecord(z.toJSONSchema(TaxReturnInputSchema, { io: "input" }));
  const recordMaps = discoverRecordMaps(oracleRoot);

  it("discovers all 9 z.record fields in TaxReturnInputSchema via independent JSON Schema walk", () => {
    expect(recordMaps.map((entry) => entry.canonicalPrefix).sort()).toEqual([
      "form8958.stateEstimatedPayments",
      "form8958.stateWithholding",
      "partnershipBases.losses",
      "sCorpBases.increases",
      "sCorpBases.losses",
      "stateEstimatedPaymentsCents",
      "stateExtensionPaymentsCents",
      "statePriorYearAppliedCents",
      "stateUseTaxCents",
    ]);
    for (const entry of recordMaps) {
      expect(entry.allowedKeys.length).toBeGreaterThan(0);
    }
  });

  it("resolves every discovered z.record field with valid enum keys and * without fallback dumps or key echoing", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: recordMaps.length - 1 }),
        fc.integer({ min: 0, max: 1000 }),
        fc.integer({ min: 1, max: 1000 }),
        (mapIdx, seedA, seedB) => {
          const entry = recordMaps[mapIdx];
          if (!entry) return;
          const keyA = entry.allowedKeys[seedA % entry.allowedKeys.length] ?? "";
          const keyB = entry.allowedKeys[(seedA + seedB) % entry.allowedKeys.length] ?? "";
          const expectedCanonical = `${entry.canonicalPrefix}.*`;

          const compact = callTemplate({
            fields: [`${entry.queryPrefix}.${keyA}`, `${entry.queryPrefix}.${keyB}`, `${entry.queryPrefix}.*`],
          });
          expect(compact.body.unknownFieldCount).toBeUndefined();
          expect(compact.body.unknownFieldIndices).toBeUndefined();
          expect(compact.body.availableFields).toBeUndefined();
          expect(Buffer.byteLength(compact.text)).toBeLessThan(5_000);
          const compactSchemas = asRecord(compact.body.fieldSchemas);
          expect(Object.keys(compactSchemas)).toEqual([expectedCanonical]);

          const raw = callTemplate({ fields: [`${entry.queryPrefix}.${keyA}`, `${entry.queryPrefix}.*`], raw: true });
          expect(raw.body.unknownFieldCount).toBeUndefined();
          expect(raw.body.availableFields).toBeUndefined();
          const rawSchemas = asRecord(raw.body.fieldSchemas);
          expect(Object.keys(rawSchemas)).toEqual([expectedCanonical]);
          expect(rawSchemas[expectedCanonical]).toEqual(entry.valueSchema);
        },
      ),
      { numRuns: 45 },
    );
  });

  it("resolves required record-map and [*] wildcard paths and deduplicates canonical keys", () => {
    const paths = [
      "form8958.stateWithholding.CA",
      "form8958.stateWithholding.*",
      "stateEstimatedPaymentsCents.CA",
      "sCorpBases[0].increases.ordinaryBusinessIncomeCents",
      "w2s[*]",
      "w2s[*].box1WagesCents",
      "scheduleCBusinesses[*].otherExpenses",
    ];
    const { text, body } = callTemplate({ fields: paths });
    expect(body.unknownFieldCount).toBeUndefined();
    expect(body.unknownFieldIndices).toBeUndefined();
    expect(body.availableFields).toBeUndefined();
    expect(Object.keys(asRecord(body.fieldSchemas)).sort()).toEqual([
      "form8958.stateWithholding.*",
      "sCorpBases.increases.*",
      "scheduleCBusinesses.otherExpenses",
      "stateEstimatedPaymentsCents.*",
      "w2s.box1WagesCents",
      "w2s[]",
    ]);
    expect(text).not.toContain("ordinaryBusinessIncomeCents");

    const dedupeRecord = callTemplate({ fields: ["form8958.stateWithholding.CA", "form8958.stateWithholding.NY"], raw: true });
    expect(dedupeRecord.body.unknownFieldCount).toBeUndefined();
    expect(Object.keys(asRecord(dedupeRecord.body.fieldSchemas))).toEqual(["form8958.stateWithholding.*"]);

    const dedupeArray = callTemplate({ fields: ["w2s[*].box1WagesCents", "w2s[0].box1WagesCents"], raw: true });
    expect(dedupeArray.body.unknownFieldCount).toBeUndefined();
    expect(Object.keys(asRecord(dedupeArray.body.fieldSchemas))).toEqual(["w2s.box1WagesCents"]);

    const wildcardItem = callTemplate({ fields: ["w2s[*]"], raw: true });
    expect(wildcardItem.body.unknownFieldCount).toBeUndefined();
    const w2sSchema = asRecord(asRecord(oracleRoot.properties).w2s);
    expect(asRecord(wildcardItem.body.fieldSchemas)["w2s[]"]).toEqual(w2sSchema.items);
  });

  it("rejects unlisted, sensitive, prototype, and malformed wildcard keys without echoing them", () => {
    const invalidPaths = [
      "stateEstimatedPaymentsCents.ZZ",
      "stateEstimatedPaymentsCents.SSN-123-45-6789",
      "sCorpBases[0].increases.capitalContributionsCents",
      "form8958.stateWithholding.EIN-12-3456789",
      "form8958.stateWithholding.constructor",
      "form8958.stateWithholding.__proto__",
      "form8958.stateWithholding.toString",
      "hsa.*",
      "w2s[**].box1WagesCents",
      "w2s[0*].box1WagesCents",
      "[*].box1WagesCents",
    ];
    fc.assert(
      fc.property(fc.shuffledSubarray(invalidPaths, { minLength: 1, maxLength: 5 }), (badSelection) => {
        const fields = ["form8958.stateWithholding.CA", ...badSelection, "w2s[*].box1WagesCents"];
        const { text, body } = callTemplate({ fields });
        expect(Object.keys(asRecord(body.fieldSchemas)).sort()).toEqual(["form8958.stateWithholding.*", "w2s.box1WagesCents"]);
        expect(body.unknownFieldCount).toBe(badSelection.length);
        expect(body.unknownFieldIndices).toEqual(badSelection.map((_, offset) => offset + 1));
        for (const bad of badSelection) {
          expect(text).not.toContain(bad);
        }
        expect(text).not.toContain("123-45-6789");
        expect(text).not.toContain("12-3456789");
        expect(text).not.toContain("ZZ");
      }),
      { numRuns: 30 },
    );
  });

  it("reports entry object validKeys under canonical .* labels for nested record-map validation errors", () => {
    const f8958Entry = recordMaps.find((entry) => entry.canonicalPrefix === "form8958.stateWithholding");
    const sCorpLossesEntry = recordMaps.find((entry) => entry.canonicalPrefix === "sCorpBases.losses");
    const partnershipLossesEntry = recordMaps.find((entry) => entry.canonicalPrefix === "partnershipBases.losses");
    if (!f8958Entry || !sCorpLossesEntry || !partnershipLossesEntry) {
      throw new Error("Expected record map entries for form8958.stateWithholding, sCorpBases.losses, and partnershipBases.losses");
    }

    const f8958Hint = validationHintFields([{ path: "form8958.stateWithholding.CA.badKey", message: "Unrecognized key" }]);
    expect(f8958Hint.validKeys?.["form8958.stateWithholding.*"]).toEqual([
      "label",
      "totalCents",
      "taxpayerCents",
      "spouseCents",
      "ownershipItems",
    ]);
    expect(f8958Hint.validKeys?.form8958).toBeUndefined();

    const dedupeHint = validationHintFields([
      { path: "form8958.stateWithholding.CA.badKey", message: "Unrecognized key" },
      { path: "form8958.stateWithholding.NY.otherBadKey", message: "Unrecognized key" },
    ]);
    expect(Object.keys(dedupeHint.validKeys ?? {})).toEqual(["form8958.stateWithholding.*"]);

    const sCorpHint = validationHintFields([{ path: "sCorpBases[0].losses.ordinaryBusiness.badKey", message: "Unrecognized key" }]);
    expect(sCorpHint.validKeys?.["sCorpBases.losses.*"]).toEqual(sCorpLossesEntry.entryObjectKeys);

    const partnershipHint = validationHintFields([
      { path: "partnershipBases[0].losses.ordinaryBusiness.badKey", message: "Unrecognized key" },
    ]);
    expect(partnershipHint.validKeys?.["partnershipBases.losses.*"]).toEqual(partnershipLossesEntry.entryObjectKeys);

    const validateResult = dispatchToolCall("taxharness_validate", {
      input: {
        taxYear: 2025,
        filingStatus: "married_filing_separately",
        state: "CA",
        roundingMode: "wholeDollar",
        federalDependentCredits: { dependents: [] },
        form8958: { stateWithholding: { CA: { badKey: 123 } } },
      },
    });
    const validateBody = asRecord(JSON.parse(validateResult.content[0]?.text ?? "{}"));
    expect(validateBody.ok).toBe(false);
    expect(asRecord(validateBody.validKeys)["form8958.stateWithholding.*"]).toEqual(f8958Entry.entryObjectKeys);

    const invalidKeyHint = validationHintFields([
      { path: "stateEstimatedPaymentsCents.SSN-123-45-6789", message: "Invalid key" },
      { path: "sCorpBases[0].increases.capitalContributionsCents", message: "Invalid key" },
    ]);
    expect(invalidKeyHint.validKeys?.stateEstimatedPaymentsCents).toEqual(
      recordMaps.find((entry) => entry.canonicalPrefix === "stateEstimatedPaymentsCents")?.allowedKeys,
    );
    expect(invalidKeyHint.validKeys?.["sCorpBases.increases"]).toEqual(
      recordMaps.find((entry) => entry.canonicalPrefix === "sCorpBases.increases")?.allowedKeys,
    );
    expect(JSON.stringify(invalidKeyHint)).not.toContain("SSN-123-45-6789");
    expect(JSON.stringify(invalidKeyHint)).not.toContain("capitalContributionsCents");
  });

  it("rejects prototype keys and canonicalizes unconstrained and branched additionalProperties maps", () => {
    const syntheticRoot: Record<string, unknown> = {
      freeMap: {
        type: "object",
        additionalProperties: { type: "object", properties: { amountCents: { type: "integer" } }, additionalProperties: false },
      },
      unionMap: {
        oneOf: [
          { type: "null" },
          {
            type: "object",
            propertyNames: { type: "string", enum: ["alpha", "beta"] },
            additionalProperties: {
              anyOf: [
                { type: "object", properties: { firstCents: { type: "integer" } } },
                { type: "object", properties: { secondCents: { type: "integer" } } },
              ],
            },
          },
        ],
      },
    };

    for (const protoKey of ["constructor", "__proto__", "toString", "valueOf", "hasOwnProperty", "prototype"]) {
      expect(resolveSchemaPath(syntheticRoot, `freeMap.${protoKey}`)).toBeNull();
      expect(resolveSchemaPath(syntheticRoot, `unionMap.${protoKey}`)).toBeNull();
    }

    const freeResolved = resolveSchemaPath(syntheticRoot, "freeMap.SSN-123-45-6789.amountCents");
    expect(freeResolved?.canonicalPath).toBe("freeMap.*.amountCents");
    expect(resolveObjectKeysForPath(syntheticRoot, "freeMap.SSN-123-45-6789.badKey")).toEqual({
      label: "freeMap.*",
      keys: ["amountCents"],
    });

    expect(resolveSchemaPath(syntheticRoot, "unionMap.alpha.firstCents")?.canonicalPath).toBe("unionMap.*.firstCents");
    expect(resolveSchemaPath(syntheticRoot, "unionMap.*.secondCents")?.canonicalPath).toBe("unionMap.*.secondCents");
    expect(resolveSchemaPath(syntheticRoot, "unionMap.gamma")).toBeNull();
    expect(resolveObjectKeysForPath(syntheticRoot, "unionMap.gamma")).toEqual({ label: "unionMap", keys: ["alpha", "beta"] });
    expect(resolveObjectKeysForPath(syntheticRoot, "unionMap.alpha.badKey")).toEqual({
      label: "unionMap.*",
      keys: ["firstCents", "secondCents"],
    });
  });
});
