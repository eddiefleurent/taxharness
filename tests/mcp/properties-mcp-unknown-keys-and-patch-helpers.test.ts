import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { findUnknownKeys } from "../../src/mcp/core/input-diagnostics.js";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { COLLECTION_NAMES, WORKSPACE_COLLECTIONS } from "../../src/workspace/collections.js";
import { applyOperations, parseOperations } from "../../src/workspace/patch.js";
import { COLLECTION_FIXTURES } from "../helpers/workspace-collection-fixtures.js";

const JsonRecord = z.record(z.string(), z.unknown());
const UnknownKeys = z.array(z.object({ path: z.string(), key: z.string(), suggestion: z.string().optional() }));
const Issues = z.array(z.object({ path: z.string(), message: z.string() }));
const NOW = () => "2026-03-15T12:00:00.000Z";
const BASE = {
  taxYear: 2025,
  filingStatus: "single",
  state: "NC",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
} as const;
const TYPO_KEY = fc
  .stringMatching(/^[a-z][A-Za-z0-9]{2,18}$/)
  .filter((key) => !["known", "child", "label", "ownership", "amountCents", "totalCents", "taxpayerCents", "spouseCents"].includes(key));

const roots: string[] = [];

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-patch-helpers-")));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.length = 0;
});

function payloadOf(result: McpToolCallResult): Record<string, unknown> {
  return JsonRecord.parse(JSON.parse(result.content[0]?.text ?? "{}"));
}

function nestedSchema(depth: number): Record<string, unknown> {
  let node: Record<string, unknown> = { type: "object", properties: { known: { type: "string" } }, required: ["known"] };
  for (let level = 0; level < depth; level += 1) {
    node = { type: "object", properties: { child: node }, required: ["child"] };
  }
  return node;
}

function nestedValue(depth: number, key: string, value: unknown): Record<string, unknown> {
  let node: Record<string, unknown> = { known: "ok", [key]: value };
  for (let level = 0; level < depth; level += 1) node = { child: node };
  return node;
}

function validatePayload(input: unknown): Record<string, unknown> {
  const result = dispatchToolCall("taxharness_validate", { input });
  return payloadOf(result);
}

describe("findUnknownKeys deep and record traversal", () => {
  it("finds unknown keys below the old depth cutoff in deeply nested schemas", () => {
    fc.assert(
      fc.property(fc.integer({ min: 11, max: 40 }), TYPO_KEY, (depth, key) => {
        const expectedPath = Array.from({ length: depth }, () => "child").join(".");
        const found = findUnknownKeys(nestedValue(depth, key, 1), nestedSchema(depth));
        expect(found).toEqual(expect.arrayContaining([expect.objectContaining({ path: expectedPath, key })]));
      }),
      { numRuns: 30 },
    );
  });

  it("reports unknown keys inside record-map values instead of dropping them", () => {
    fc.assert(
      fc.property(TYPO_KEY, (key) => {
        const input = {
          ...BASE,
          form8958: { stateWithholding: { NC: { label: "NC", totalCents: 100, taxpayerCents: 100, spouseCents: 0, [key]: 1 } } },
        };
        const payload = validatePayload(input);
        expect(payload.ok).toBe(false);
        const unknownKeys = UnknownKeys.parse(payload.unknownKeys);
        expect(unknownKeys).toEqual(expect.arrayContaining([expect.objectContaining({ path: "form8958.stateWithholding.NC", key })]));
      }),
      { numRuns: 30 },
    );
  });

  it("reports unknown keys nested inside record-map union and array values", () => {
    fc.assert(
      fc.property(TYPO_KEY, (key) => {
        const input = {
          ...BASE,
          form8958: {
            stateWithholding: {
              NC: { label: "NC", ownershipItems: [{ label: "Wages", ownership: "taxpayer", amountCents: 100, [key]: 1 }] },
            },
          },
        };
        const payload = validatePayload(input);
        expect(payload.ok).toBe(false);
        const unknownKeys = UnknownKeys.parse(payload.unknownKeys);
        expect(unknownKeys).toEqual(
          expect.arrayContaining([expect.objectContaining({ path: "form8958.stateWithholding.NC.ownershipItems.0", key })]),
        );
      }),
      { numRuns: 20 },
    );
  });

  it("ignores Object.prototype keys like constructor and toString when formatting unknown-key hints", () => {
    for (const protoKey of ["constructor", "toString", "valueOf", "hasOwnProperty"] as const) {
      const payload = validatePayload({ ...BASE, [protoKey]: "unexpected" });
      expect(payload.ok).toBe(false);
      const issues = Issues.parse(payload.issues);
      const message = issues.find((issue) => issue.path === protoKey)?.message ?? "";
      expect(message).toContain(`Unknown field "${protoKey}"`);
      expect(message).not.toContain("[native code]");
      expect(message).not.toContain("function ");
    }
  });
});

describe("taxharness_workspace_patch collection hints and shallow merge", () => {
  it("suggests the closest WORKSPACE_COLLECTIONS name for unknown collections", () => {
    const typos = [
      { typo: "w2", expected: "w2s" },
      { typo: "w2ss", expected: "w2s" },
      { typo: "capitalLot", expected: "capitalLots" },
      { typo: "form1099Int", expected: "form1099Ints" },
      { typo: "dependentss", expected: "dependents" },
      { typo: "scheduleALongTermCarePremium", expected: "scheduleALongTermCarePremiums" },
    ] as const;
    fc.assert(
      fc.property(fc.constantFrom(...typos), ({ typo, expected }) => {
        const parsed = parseOperations([{ op: "add", collection: typo, record: {} }]);
        expect(parsed.ok).toBe(false);
        if (parsed.ok) return;
        const message = Issues.parse(parsed.issues)
          .map((issue) => issue.message)
          .join(" ");
        expect(message).toContain(`Did you mean "${expected}"?`);
        expect(message.length).toBeLessThan(300);
      }),
      { numRuns: typos.length * 2 },
    );
  });

  it("surfaces collection hints in workspace patch errors without changing the workspace", async () => {
    const root = tempRoot();
    const opened = await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "hints", input: BASE }, { root, now: NOW });
    expect(opened.isError).toBeUndefined();
    const failed = await dispatchWorkspaceTool(
      "taxharness_workspace_patch",
      { workspace: "hints", expectedRevision: 1, operations: [{ op: "add", collection: "capitalLot", record: {} }] },
      { root, now: NOW },
    );
    expect(failed.isError).toBe(true);
    const payload = payloadOf(failed);
    const issues = Issues.parse(payload.issues);
    expect(issues[0]?.message).toContain('Did you mean "capitalLots"?');
    expect(payload.revision).toBe(1);
  });

  it("shallow-merges object fields without replacing sibling keys", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 2_000_000 }),
        fc.integer({ min: 0, max: 2_000_000 }),
        fc.integer({ min: 0, max: 2_000_000 }),
        (initialCash, siblingTaxes, nextCash) => {
          const base = { ...BASE, scheduleA: { charitableCashCents: initialCash, stateAndLocalTaxesCents: siblingTaxes } };
          const parsed = parseOperations([{ op: "merge", field: "scheduleA", value: { charitableCashCents: nextCash } }]);
          expect(parsed.ok).toBe(true);
          if (!parsed.ok) return;
          const applied = applyOperations(base, parsed.operations);
          expect(applied.ok).toBe(true);
          if (!applied.ok) return;
          expect(applied.input.scheduleA).toEqual({ charitableCashCents: nextCash, stateAndLocalTaxesCents: siblingTaxes });
          expect(TaxReturnInputSchema.safeParse(applied.input).success).toBe(true);
        },
      ),
      { numRuns: 30 },
    );
  });

  it("merge with null deletes a key and merge on a scalar field is rejected", () => {
    const parsed = parseOperations([{ op: "merge", field: "scheduleA", value: { charitableCashCents: null } }]);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const applied = applyOperations(
      { ...BASE, scheduleA: { charitableCashCents: 1_000, stateAndLocalTaxesCents: 2_000 } },
      parsed.operations,
    );
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.input.scheduleA).toEqual({ stateAndLocalTaxesCents: 2_000 });

    const scalarParse = parseOperations([{ op: "merge", field: "filingStatus", value: { single: true } }]);
    expect(scalarParse.ok).toBe(true);
    if (!scalarParse.ok) return;
    const scalarApplied = applyOperations({ ...BASE, filingStatus: "single" }, scalarParse.operations);
    expect(scalarApplied.ok).toBe(false);
  });
});

describe("taxharness_workspace_patch unknown-key diagnostics with sanitized paths", () => {
  it("keeps w2s validKeys and the template hint when a W-2 unknown key sanitizes to [invalid_key], while template still rejects malformed paths", async () => {
    const unknownKeyArb = fc
      .tuple(fc.stringMatching(/^[a-z]{1,8}$/), fc.constantFrom(" ", "  ", " - ", "#"), fc.stringMatching(/^[a-z]{1,8}$/))
      .map(([left, separator, right]) => `${left}${separator}${right}`);

    await fc.assert(
      fc.asyncProperty(unknownKeyArb, async (unknownKey) => {
        const root = tempRoot();
        const opened = await dispatchWorkspaceTool(
          "taxharness_workspace_open",
          {
            workspace: "hints",
            input: { ...BASE, w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 800_000, box2FedWithheldCents: 0 }] },
          },
          { root, now: NOW },
        );
        expect(opened.isError).toBeUndefined();

        const failed = await dispatchWorkspaceTool(
          "taxharness_workspace_patch",
          {
            workspace: "hints",
            expectedRevision: 1,
            operations: [{ op: "update", collection: "w2s", id: "w2-1", changes: { [unknownKey]: 1 } }],
          },
          { root, now: NOW },
        );
        expect(failed.isError).toBe(true);
        const payload = payloadOf(failed);
        expect(payload.revision).toBe(1);
        expect(JSON.stringify(payload)).not.toContain(unknownKey);
        expect(Issues.parse(payload.issues)).toEqual([expect.objectContaining({ path: "w2s.0.[invalid_key]" })]);
        expect(payload.validKeys).toMatchObject({
          w2s: expect.arrayContaining(["id", "owner", "employer", "box1WagesCents", "box2FedWithheldCents"]),
        });
        expect(payload.hint).toBe('Inspect exact field shapes with taxharness_template({ fields: ["w2s"] }).');

        const template = dispatchToolCall("taxharness_template", { fields: ["w2s[0].[invalid_key]"] });
        const templateText = template.content[0]?.text ?? "";
        const templatePayload = payloadOf(template);
        expect(templatePayload.unknownFieldCount).toBe(1);
        expect(templatePayload.unknownFieldIndices).toEqual([0]);
        expect(templatePayload.fieldSchemas).toEqual({});
        expect(templateText).not.toContain("invalid_key");
      }),
      { numRuns: 12 },
    );
  });
});

describe("nested collection blank-parent initialization", () => {
  const nestedCollections = COLLECTION_NAMES.filter((name) => WORKSPACE_COLLECTIONS[name].length > 1);
  const autoInitializedCollections = [
    "form8962Months",
    "form8962SharedPolicyAllocations",
    "form2210EstimatedPayments",
    "form2210RatePeriods",
    "carryoverLedgerEntries",
    "carryoverLedgerExpectedDocuments",
    "carryoverLedgerWarnings",
  ] as const;

  it("initializes blank parent objects for every nested collection", () => {
    fc.assert(
      fc.property(fc.constantFrom(...nestedCollections), (collection) => {
        const fixture = COLLECTION_FIXTURES[collection];
        const addOp =
          fixture.value !== undefined
            ? { op: "add", collection, value: fixture.value }
            : { op: "add", collection, record: fixture.record ?? {} };
        const parsed = parseOperations([addOp]);
        expect(parsed.ok, `${collection} parse`).toBe(true);
        if (!parsed.ok) return;
        const applied = applyOperations({ ...BASE }, parsed.operations);
        expect(applied.ok, `${collection} apply`).toBe(true);
        if (!applied.ok) return;
        expect(findUnknownKeys(applied.input), `${collection} unknown keys`).toEqual([]);
        expect(TaxReturnInputSchema.safeParse(applied.input).success, `${collection} validate`).toBe(true);
      }),
      { numRuns: nestedCollections.length * 2 },
    );
  });

  it("covers all seven nested collections that previously rejected blank-parent adds", () => {
    for (const collection of autoInitializedCollections) {
      const fixture = COLLECTION_FIXTURES[collection];
      const addOp =
        fixture.value !== undefined
          ? { op: "add", collection, value: fixture.value }
          : { op: "add", collection, record: fixture.record ?? {} };
      const parsed = parseOperations([addOp]);
      expect(parsed.ok, `${collection} parse`).toBe(true);
      if (!parsed.ok) continue;
      const applied = applyOperations({ ...BASE }, parsed.operations);
      expect(applied.ok, `${collection} apply`).toBe(true);
      if (!applied.ok) continue;
      expect(TaxReturnInputSchema.safeParse(applied.input).success, `${collection} validate`).toBe(true);
    }
  });

  it("preserves existing parent fields while filling missing required siblings", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.integer({ min: 0, max: 1_000_000 }),
        (familySize, priorYearTaxCents, originalCash) => {
          const base = {
            ...BASE,
            carryoverLedger: { version: 1, sourceYear: 2024, provenance: "calculated", entries: [], expectedDocuments: [], warnings: [] },
            form8962: { familySize },
            form2210: { priorYearTaxCents },
            scheduleA: { charitableCashCents: originalCash },
          };
          const parsed = parseOperations([
            { op: "add", collection: "form8962Months", record: COLLECTION_FIXTURES.form8962Months.record },
            { op: "add", collection: "form2210RatePeriods", record: COLLECTION_FIXTURES.form2210RatePeriods.record },
            { op: "merge", field: "scheduleA", value: { charitableCashCents: originalCash + 1 } },
          ]);
          expect(parsed.ok).toBe(true);
          if (!parsed.ok) return;
          const applied = applyOperations(base, parsed.operations);
          expect(applied.ok).toBe(true);
          if (!applied.ok) return;
          const parsedInput = z
            .object({
              form8962: z.object({ familySize: z.number(), months: z.array(z.unknown()) }),
              form2210: z.object({
                priorYearTaxCents: z.number(),
                penaltyTiming: z.object({ estimatedPayments: z.array(z.unknown()), asOfDate: z.string() }),
              }),
              scheduleA: z.object({ charitableCashCents: z.number() }),
            })
            .parse(applied.input);
          expect(parsedInput.form8962.familySize).toBe(familySize);
          expect(parsedInput.form8962.months).toHaveLength(1);
          expect(parsedInput.form2210.priorYearTaxCents).toBe(priorYearTaxCents);
          expect(parsedInput.form2210.penaltyTiming.estimatedPayments).toEqual([]);
          expect(parsedInput.form2210.penaltyTiming.asOfDate).toBe("2026-04-15");
          expect(parsedInput.scheduleA.charitableCashCents).toBe(originalCash + 1);
          expect(TaxReturnInputSchema.safeParse(applied.input).success).toBe(true);
        },
      ),
      { numRuns: 20 },
    );
  });
});
