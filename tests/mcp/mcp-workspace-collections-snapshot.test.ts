import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { findUnknownKeys } from "../../src/mcp/core/input-diagnostics.js";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { readLocalTaxInputFile } from "../../src/mcp/io/local-input.js";
import { findDuplicateCollectionIdIssues } from "../../src/mcp/workspace/eval.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { parsePriorYearCarryforward } from "../../src/parsers/carryforward.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { createArchive } from "../../src/ui/amend/filed-archive.js";
import { buildCarryforwardExport } from "../../src/workspace/carryforward.js";
import { COLLECTION_NAMES } from "../../src/workspace/collections.js";
import type { ArchivedFiledReturn } from "../../src/workspace/filed-archive-schema.js";
import { applyOperations, collectSchemaArrayPaths, parseOperations, WORKSPACE_COLLECTIONS } from "../../src/workspace/patch.js";
import { parseSnapshot, SNAPSHOT_FORMAT, serializeSnapshot } from "../../src/workspace/return-snapshot.js";

const roots: string[] = [];
const NOW = () => "2026-03-15T12:00:00.000Z";
const BASE = { taxYear: 2025, filingStatus: "single", state: "NC", roundingMode: "wholeDollar" } as const;
function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-coll-snap-")));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.length = 0;
});

function payloadOf(result: McpToolCallResult): Record<string, unknown> {
  return z.record(z.string(), z.unknown()).parse(JSON.parse(result.content[0]?.text ?? "{}"));
}

async function call(root: string, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const result = await dispatchWorkspaceTool(name, args, { root, now: NOW });
  const payload = payloadOf(result);
  expect(result.isError, JSON.stringify(payload)).toBeUndefined();
  return payload;
}

async function callError(root: string, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const result = await dispatchWorkspaceTool(name, args, { root, now: NOW });
  expect(result.isError).toBe(true);
  return payloadOf(result);
}

function findMissingCollections(schema: z.ZodType, registry: Record<string, readonly string[]>): string[] {
  const registered = new Set(Object.values(registry).map((path) => path.join(".")));
  return collectSchemaArrayPaths(schema)
    .map((path) => path.join("."))
    .filter((path) => !registered.has(path))
    .sort();
}

import { COLLECTION_FIXTURES } from "../helpers/workspace-collection-fixtures.js";

describe("WORKSPACE_COLLECTIONS schema-drift guard", () => {
  it("registers every array path in TaxReturnInputSchema with zero omissions or stale entries", () => {
    const schemaPaths = collectSchemaArrayPaths(TaxReturnInputSchema)
      .map((path) => path.join("."))
      .sort();
    const registeredPaths = Object.values(WORKSPACE_COLLECTIONS)
      .map((path) => path.join("."))
      .sort();
    expect(registeredPaths.length).toBeGreaterThanOrEqual(46);
    expect(findMissingCollections(TaxReturnInputSchema, WORKSPACE_COLLECTIONS)).toEqual([]);
    expect(registeredPaths).toEqual(schemaPaths);
  });

  it("fails the drift check when a mock schema adds an unregistered top-level or nested array field", () => {
    const withTopLevel = z.object({
      w2s: z.array(z.object({ id: z.string() })),
      unregisteredFutureItems: z.array(z.object({ id: z.string() })).optional(),
    });
    expect(findMissingCollections(withTopLevel, WORKSPACE_COLLECTIONS)).toEqual(["unregisteredFutureItems"]);

    const withNested = z.object({
      form4562: z
        .object({ assets: z.array(z.object({ costBasisCents: z.number() })), unregisteredNestedArray: z.array(z.number()).optional() })
        .optional(),
    });
    expect(findMissingCollections(withNested, WORKSPACE_COLLECTIONS)).toEqual(["form4562.unregisteredNestedArray"]);
  });
});

describe("WORKSPACE_COLLECTIONS add/update/remove coverage", () => {
  it("supports add, update, and remove across every registered collection with valid schema evaluation", () => {
    expect(COLLECTION_NAMES.length).toBe(Object.keys(COLLECTION_FIXTURES).length);

    for (const collection of COLLECTION_NAMES) {
      const fixture = COLLECTION_FIXTURES[collection];
      const base: Record<string, unknown> = { ...BASE, ...(fixture.seed ?? {}) };
      expect(findUnknownKeys(base), `${collection} fixture seed unknown keys`).toEqual([]);
      const isPrimitive = fixture.value !== undefined;
      const selector = fixture.id !== undefined ? { id: fixture.id } : { index: 0 };

      const addOp = isPrimitive ? { op: "add", collection, value: fixture.value } : { op: "add", collection, record: fixture.record };
      const updateOp = isPrimitive
        ? { op: "update", collection, index: 0, value: fixture.updatedValue }
        : { op: "update", collection, ...selector, changes: fixture.changes };
      const removeOp = { op: "remove", collection, ...selector };

      const parsedAdd = parseOperations([addOp]);
      expect(parsedAdd.ok, `${collection} parse add`).toBe(true);
      if (!parsedAdd.ok) continue;
      const added = applyOperations(base, parsedAdd.operations);
      expect(added.ok, `${collection} apply add`).toBe(true);
      if (!added.ok) continue;
      expect(findUnknownKeys(added.input), `${collection} add unknown keys`).toEqual([]);
      expect(TaxReturnInputSchema.safeParse(added.input).success, `${collection} validate add`).toBe(true);

      const parsedUpdate = parseOperations([updateOp]);
      expect(parsedUpdate.ok, `${collection} parse update`).toBe(true);
      if (!parsedUpdate.ok) continue;
      const updated = applyOperations(added.input, parsedUpdate.operations);
      expect(updated.ok, `${collection} apply update`).toBe(true);
      if (!updated.ok) continue;
      expect(findUnknownKeys(updated.input), `${collection} update unknown keys`).toEqual([]);
      expect(TaxReturnInputSchema.safeParse(updated.input).success, `${collection} validate update`).toBe(true);

      const parsedRemove = parseOperations([removeOp]);
      expect(parsedRemove.ok, `${collection} parse remove`).toBe(true);
      if (!parsedRemove.ok) continue;
      const removed = applyOperations(updated.input, parsedRemove.operations);
      expect(removed.ok, `${collection} apply remove`).toBe(true);
      if (!removed.ok) continue;
      expect(findUnknownKeys(removed.input), `${collection} remove unknown keys`).toEqual([]);
      expect(TaxReturnInputSchema.safeParse(removed.input).success, `${collection} validate remove`).toBe(true);
    }
  });

  it("supports primitive arrays via record/changes aliases and rejects id selectors or object payloads", async () => {
    const root = tempRoot();
    await call(root, "taxharness_workspace_open", { workspace: "doors", input: BASE });
    await call(root, "taxharness_workspace_patch", {
      workspace: "doors",
      operations: [
        { op: "add", collection: "form5695ExteriorDoorCostsCents", value: 25_000 },
        { op: "add", collection: "form5695ExteriorDoorCostsCents", record: 30_000 },
        { op: "update", collection: "form5695ExteriorDoorCostsCents", index: 1, changes: 35_000 },
      ],
    });
    const status = await call(root, "taxharness_workspace_status", { workspace: "doors", includeInput: true });
    expect(status.input).toMatchObject({ form5695: { exteriorDoorCostsCents: [25_000, 35_000] } });

    const badId = await callError(root, "taxharness_workspace_patch", {
      workspace: "doors",
      operations: [{ op: "update", collection: "form5695ExteriorDoorCostsCents", id: "0", value: 40_000 }],
    });
    expect(badId.issues).toEqual([{ path: "operations.0.id", message: expect.stringContaining("index") }]);

    const badObj = await callError(root, "taxharness_workspace_patch", {
      workspace: "doors",
      operations: [{ op: "add", collection: "form5695ExteriorDoorCostsCents", record: { cost: 100 } }],
    });
    expect(badObj.issues).toEqual([{ path: "operations.0", message: expect.stringContaining("scalar") }]);
  });

  it("enforces duplicate-ID validation on newly registered ID-bearing collections", () => {
    const dupInput = {
      ...BASE,
      equityCompFacts: [
        { id: "eq-dup", lotId: "lot-1", plan: "rsu" },
        { id: "eq-dup", lotId: "lot-2", plan: "espp" },
      ],
      form6781: {
        contracts: [
          { id: "c-dup", description: "A", gainCents: 100 },
          { id: "c-dup", description: "B", gainCents: 200 },
        ],
      },
    };
    const issues = findDuplicateCollectionIdIssues(dupInput);
    expect(issues).toEqual([
      { path: "equityCompFacts.1.id", message: expect.stringContaining("eq-dup") },
      { path: "form6781.contracts.1.id", message: expect.stringContaining("c-dup") },
    ]);
  });

  it("cleans up nested min(1) arrays without deleting sibling fields on the parent object", () => {
    const seeded8962: Record<string, unknown> = {
      ...BASE,
      form8962: { familySize: 2, months: [{ enrollmentPremiumsCents: 50_000, slcspCents: 55_000, aptcCents: 20_000 }] },
    };
    const parsed = parseOperations([{ op: "remove", collection: "form8962Months", index: 0 }]);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const removed = applyOperations(seeded8962, parsed.operations);
    expect(removed.ok).toBe(true);
    if (!removed.ok) return;
    expect(removed.input.form8962).toEqual({ familySize: 2 });
    expect(TaxReturnInputSchema.safeParse(removed.input).success).toBe(true);

    const seeded2210: Record<string, unknown> = {
      ...BASE,
      form2210: {
        priorYearTaxCents: 0,
        penaltyTiming: {
          estimatedPayments: [{ date: "2025-04-15", amountCents: 100_000 }],
          ratePeriods: [{ startDate: "2025-01-01", annualRateBasisPoints: 700 }],
          asOfDate: "2026-04-15",
        },
      },
    };
    const parsed2210 = parseOperations([{ op: "remove", collection: "form2210RatePeriods", index: 0 }]);
    expect(parsed2210.ok).toBe(true);
    if (!parsed2210.ok) return;
    const removed2210 = applyOperations(seeded2210, parsed2210.operations);
    expect(removed2210.ok).toBe(true);
    if (!removed2210.ok) return;
    expect(removed2210.input.form2210).toEqual({
      priorYearTaxCents: 0,
      penaltyTiming: { estimatedPayments: [{ date: "2025-04-15", amountCents: 100_000 }], asOfDate: "2026-04-15" },
    });
    expect(TaxReturnInputSchema.safeParse(removed2210.input).success).toBe(true);
  });
});

describe("Snapshot and carryforward headless I/O", () => {
  const sampleReturn = {
    ...BASE,
    federalDependentCredits: { dependents: [] },
    w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 9_000_000, box2FedWithheldCents: 1_200_000 }],
    capitalLots: [
      {
        id: "lot-loss",
        source: "1099-b",
        broker: "Broker",
        description: "Loss Lot",
        dateAcquired: "2024-01-01",
        dateSold: "2025-06-01",
        proceedsCents: 100_000,
        costBasisCents: 1_000_000,
        term: "long",
      },
    ],
  };

  it("readLocalTaxInputFile accepts raw, { input }, and .taxharness.json snapshots and rejects tampered snapshots", async () => {
    const dir = tempRoot();
    const rawPath = join(dir, "raw.json");
    const wrappedPath = join(dir, "wrapped.json");
    const snapPath = join(dir, "return.taxharness.json");
    const tamperedPath = join(dir, "tampered.taxharness.json");

    writeFileSync(rawPath, JSON.stringify(sampleReturn));
    writeFileSync(wrappedPath, JSON.stringify({ input: sampleReturn }));
    const serialized = await serializeSnapshot(
      {
        options: { taxYear: 2025, filingStatus: "single", state: "NC", roundingMode: "wholeDollar" },
        taxInput: TaxReturnInputSchema.parse(sampleReturn),
        confirmations: { a: "ok" },
        importWarnings: [],
      },
      new Date(NOW()),
    );
    expect(serialized.ok).toBe(true);
    if (!serialized.ok) return;
    writeFileSync(snapPath, serialized.value);
    writeFileSync(tamperedPath, serialized.value.replace("9000000", "9000001"));

    const r1 = await readLocalTaxInputFile(rawPath);
    const r2 = await readLocalTaxInputFile(wrappedPath);
    const r3 = await readLocalTaxInputFile(snapPath);
    expect(r1.ok && r2.ok && r3.ok).toBe(true);
    if (r3.ok) expect(r3.input).toMatchObject({ taxYear: 2025, filingStatus: "single", state: "NC" });

    const bad = await readLocalTaxInputFile(tamperedPath);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toContain("checksum does not match");

    const wsRoot = tempRoot();
    const opened = await call(wsRoot, "taxharness_workspace_open", { workspace: "from-snap", inputPath: snapPath });
    expect(opened.created).toBe(true);
    expect(opened.revision).toBe(1);
  });

  it("exports valid 0o600 .taxharness.json snapshots and carryforward JSON matching web UI helpers", async () => {
    const root = tempRoot();
    const outDir = tempRoot();
    await call(root, "taxharness_workspace_open", { workspace: "ws", input: sampleReturn });

    const snapPath = join(outDir, "custom.taxharness.json");
    const snapRes = await call(root, "taxharness_workspace_export_snapshot", { workspace: "ws", outputPath: snapPath });
    expect(snapRes).toMatchObject({
      workspace: "ws",
      revision: 1,
      path: snapPath,
      filename: "custom.taxharness.json",
      format: SNAPSHOT_FORMAT,
      version: 2,
    });
    expect(statSync(snapPath).mode & 0o777).toBe(0o600);
    const parsedSnap = await parseSnapshot(readFileSync(snapPath, "utf8"));
    expect(parsedSnap.ok).toBe(true);
    if (parsedSnap.ok) {
      expect(parsedSnap.value.confirmations).toEqual({});
      expect(parsedSnap.value.importWarnings).toEqual([]);
      expect(parsedSnap.value.taxInput.w2s).toHaveLength(1);
    }

    const cfRes = await call(root, "taxharness_workspace_export_carryforward", { workspace: "ws", outputDir: outDir });
    const expectedPath = join(outDir, "taxharness-carryforward-2025-to-2026.json");
    expect(cfRes).toMatchObject({
      workspace: "ws",
      revision: 1,
      path: expectedPath,
      filename: "taxharness-carryforward-2025-to-2026.json",
      priorTaxYear: 2025,
      nextTaxYear: 2026,
    });
    expect(statSync(expectedPath).mode & 0o777).toBe(0o600);
    const writtenJson = readFileSync(expectedPath, "utf8");
    const expectedExport = buildCarryforwardExport(calculateReturn(TaxReturnInputSchema.parse(sampleReturn)));
    expect(writtenJson).toBe(expectedExport.json);
    const parsedCf = parsePriorYearCarryforward(writtenJson);
    expect(parsedCf.carryforward.longTermLossCarryforwardCents).toBeGreaterThan(0);

    await callError(root, "taxharness_workspace_export_snapshot", { workspace: "ws", outputPath: snapPath });
    await callError(root, "taxharness_workspace_export_carryforward", { workspace: "ws", outputPath: expectedPath });
  });

  it("rejects relative paths, parent traversal, symlinks, and repository source writes on export", async () => {
    const root = tempRoot();
    const outDir = tempRoot();
    const realDir = join(outDir, "real");
    mkdirSync(realDir);
    const linkDir = join(outDir, "link");
    symlinkSync(realDir, linkDir);
    await call(root, "taxharness_workspace_open", { workspace: "ws", input: sampleReturn });

    const badPaths = [
      "relative.taxharness.json",
      `${outDir}/../escape.taxharness.json`,
      join(linkDir, "via-link.taxharness.json"),
      resolve(process.cwd(), "assets/forms", "evil.taxharness.json"),
    ];
    for (const outputPath of badPaths) {
      await callError(root, "taxharness_workspace_export_snapshot", { workspace: "ws", outputPath });
      await callError(root, "taxharness_workspace_export_carryforward", { workspace: "ws", outputPath });
    }
    await callError(root, "taxharness_workspace_export_snapshot", { workspace: "ws" });
    await callError(root, "taxharness_workspace_export_snapshot", {
      workspace: "ws",
      outputPath: join(outDir, "a.taxharness.json"),
      outputDir: outDir,
    });
  });

  it("rolls back snapshot workspace init atomically on new and pre-existing empty directories when sidecar write fails", async () => {
    const dir = tempRoot();
    const parsedInput = TaxReturnInputSchema.parse(sampleReturn);
    const archive = await createArchive(parsedInput, calculateReturn(parsedInput));
    const oversizedArchive: ArchivedFiledReturn = {
      ...archive.body,
      packetLines: Array.from({ length: 25_001 }, () => ({ form: "Form 1040", line: "11", amountCents: 0 })),
    };
    const badSnap = await serializeSnapshot(
      {
        options: { taxYear: 2025, filingStatus: "single", state: "NC", roundingMode: "wholeDollar" },
        taxInput: parsedInput,
        confirmations: { "w2Owner:w2-1": "primary" },
        importWarnings: [],
        filedArchives: [oversizedArchive],
      },
      new Date(NOW()),
    );
    expect(badSnap.ok).toBe(true);
    if (!badSnap.ok) return;
    const badSnapPath = join(dir, "oversized.taxharness.json");
    writeFileSync(badSnapPath, badSnap.value);

    const goodSnap = await serializeSnapshot(
      {
        options: { taxYear: 2025, filingStatus: "single", state: "NC", roundingMode: "wholeDollar" },
        taxInput: parsedInput,
        confirmations: { "w2Owner:w2-1": "primary" },
        importWarnings: [],
        filingProgress: { federal: "pending" },
      },
      new Date(NOW()),
    );
    expect(goodSnap.ok).toBe(true);
    if (!goodSnap.ok) return;
    const goodSnapPath = join(dir, "valid.taxharness.json");
    writeFileSync(goodSnapPath, goodSnap.value);

    const wsRoot = tempRoot();
    await callError(wsRoot, "taxharness_workspace_open", { workspace: "new-ws", inputPath: badSnapPath });
    expect(readdirSync(wsRoot)).toEqual([]);
    const retriedNew = await call(wsRoot, "taxharness_workspace_open", { workspace: "new-ws", inputPath: goodSnapPath });
    expect(retriedNew).toMatchObject({ created: true, revision: 1 });
    expect(readdirSync(join(wsRoot, "new-ws")).sort()).toEqual(["head.json", "revisions", "sidecar.json", "workspace.json"]);

    const emptyTarget = join(wsRoot, "preexisting-empty");
    mkdirSync(emptyTarget);
    await callError(wsRoot, "taxharness_workspace_open", { workspace: emptyTarget, inputPath: badSnapPath });
    expect(readdirSync(emptyTarget)).toEqual([]);
    const retriedEmpty = await call(wsRoot, "taxharness_workspace_open", { workspace: emptyTarget, inputPath: goodSnapPath });
    expect(retriedEmpty).toMatchObject({ created: true, revision: 1 });
    expect(readdirSync(emptyTarget).sort()).toEqual(["head.json", "revisions", "sidecar.json", "workspace.json"]);
  });
});
