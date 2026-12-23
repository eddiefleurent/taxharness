import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { dispatchHubTool } from "../../src/mcp/workspace/hub.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { TAX_YEARS, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { importCarryforwardJson } from "../../src/workspace/carryforward.js";
import { readHubIndexAt, readHubReturnInput } from "../../src/workspace/hub.js";
import { createHubAmendmentValidated, createHubReturnValidated } from "../../src/workspace/hub-service.js";
import { parseSnapshot, serializeSnapshot } from "../../src/workspace/return-snapshot.js";
import { openInitialWorkspace } from "../../src/workspace/snapshot-restore.js";
import { resolveWorkspaceRef } from "../../src/workspace/store.js";

const roots: string[] = [];
const NOW = () => "2026-04-01T00:00:00.000Z";
const BASKETS = ["passive", "general", "foreign_branch"] as const;

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-round3-ws-")));
  roots.push(root);
  return root;
}

function payloadOf(result: ReturnType<typeof dispatchToolCall>): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("carryforward hydration vintage validation", () => {
  it("keeps valid passive, general, and foreign_branch vintages through schema validation", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            taxYear: fc.integer({ min: 1980, max: 2025 }),
            amountCents: fc.integer({ min: 1, max: 50_000_000 }),
            basket: fc.constantFrom(...BASKETS),
          }),
          { minLength: 1, maxLength: 32 },
        ),
        (vintages) => {
          const base = { taxYear: 2026, filingStatus: "single", state: "none", roundingMode: "cents" } as const;
          const imported = importCarryforwardJson(base, JSON.stringify({ schemaVersion: 1, foreignTaxCreditVintages: vintages }));
          expect(imported.ok).toBe(true);
          if (!imported.ok) return;
          expect(imported.nextInput.foreignTaxCreditVintages).toEqual(vintages);
          const kinds = vintages.map(({ basket }) =>
            basket === "passive" ? "ftcPassive" : basket === "general" ? "ftcGeneral" : "ftcForeignBranch",
          );
          expect(imported.nextInput.carryoverLedger?.entries.map((entry) => entry.kind)).toEqual(kinds);
        },
      ),
      { numRuns: 20 },
    );
  });

  it("rejects out-of-range years and more than 32 vintages instead of dropping entries", () => {
    const oldYear = fc
      .record({
        taxYear: fc.integer({ min: 1900, max: 1979 }),
        amountCents: fc.integer({ min: 1, max: 100_000 }),
        basket: fc.constantFrom(...BASKETS),
      })
      .map((vintage) => [vintage]);
    const tooMany = fc
      .record({
        count: fc.integer({ min: 33, max: 40 }),
        taxYear: fc.integer({ min: 1980, max: 2025 }),
        basket: fc.constantFrom(...BASKETS),
      })
      .map(({ count, taxYear, basket }) => Array.from({ length: count }, (_, index) => ({ taxYear, amountCents: index + 1, basket })));
    fc.assert(
      fc.property(fc.oneof(oldYear, tooMany), (vintages) => {
        const imported = importCarryforwardJson(
          { taxYear: 2026, filingStatus: "single", state: "none", roundingMode: "cents" },
          JSON.stringify({ schemaVersion: 1, foreignTaxCreditVintages: vintages }),
        );
        expect(imported.ok).toBe(true);
        if (!imported.ok) return;
        expect(imported.nextInput.foreignTaxCreditVintages).toBeUndefined();
        expect(imported.nextInput.carryoverLedger).toBeUndefined();
        expect(imported.warnings.some((warning) => /vintages were not imported/i.test(warning))).toBe(true);
      }),
      { numRuns: 20 },
    );
  });
});

describe("hub create validation and archive flag", () => {
  it("persists schema-parsed input normalized without root $schema", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...TAX_YEARS), fc.boolean(), async (taxYear, useTemplate) => {
        const root = tempRoot();
        const template = useTemplate ? payloadOf(dispatchToolCall("taxharness_template", { taxYear, includeExamples: false })) : undefined;
        const result = await dispatchHubTool(
          "taxharness_hub_manage",
          { action: "create_return", householdLabel: "Home", taxYear, label: `${taxYear}`, ...(template ? { input: template } : {}) },
          root,
          NOW,
        );
        expect(result.isError).toBeUndefined();
        const payload = payloadOf(result as ReturnType<typeof dispatchToolCall>);
        const entry = payload.entry as { workspaceId: string };
        const stored = readHubReturnInput(root, entry.workspaceId);
        expect(stored.ok).toBe(true);
        if (!stored.ok) return;
        expect(stored.value.input).not.toHaveProperty("$schema");
        expect(TaxReturnInputSchema.safeParse(stored.value.input).success).toBe(true);
        if (!useTemplate) {
          expect(stored.value.input).toEqual({ taxYear });
          return;
        }
        expect(stored.value.input).toMatchObject({ taxYear, filingStatus: "single", state: "none", roundingMode: "wholeDollar" });
      }),
      { numRuns: 12 },
    );
  });

  it("copies the parent input into an amendment without inventing unanswered setup fields", () => {
    fc.assert(
      fc.property(fc.constantFrom(...TAX_YEARS), (taxYear) => {
        const root = tempRoot();
        const parent = createHubReturnValidated(root, { householdLabel: "Home", taxYear, label: "Original", now: NOW() });
        expect(parent.ok).toBe(true);
        if (!parent.ok) return;
        const amended = createHubAmendmentValidated(root, { workspaceId: parent.entry.workspaceId, now: NOW() });
        expect(amended.ok).toBe(true);
        if (!amended.ok) return;
        const stored = readHubReturnInput(root, amended.entry.workspaceId);
        expect(stored.ok).toBe(true);
        if (stored.ok) expect(stored.value.input).toEqual({ taxYear });
      }),
      { numRuns: 6 },
    );
  });

  it("rejects hub taxYear values outside TAX_YEARS on create and amendment", () => {
    const outside = fc.integer({ min: 2000, max: 2100 }).filter((year) => !TAX_YEARS.some((candidate) => candidate === year));
    fc.assert(
      fc.property(outside, (taxYear) => {
        const root = tempRoot();
        const created = createHubReturnValidated(root, { householdLabel: "Home", taxYear, label: `${taxYear}`, now: NOW() });
        expect(created.ok).toBe(false);
        if (!created.ok) expect(created.code).toBe("hub_rule");
        expect(readHubIndexAt(root).returns).toEqual([]);
        const parent = createHubReturnValidated(root, { householdLabel: "Home", taxYear: 2025, label: "2025", now: NOW() });
        expect(parent.ok).toBe(true);
        if (!parent.ok) return;
        const amended = createHubAmendmentValidated(root, { workspaceId: parent.entry.workspaceId, taxYear, label: "Amended", now: NOW() });
        expect(amended.ok).toBe(false);
        if (!amended.ok) expect(amended.code).toBe("hub_rule");
      }),
      { numRuns: 15 },
    );
  });

  it("rejects non-boolean archived values and defaults archived only when omitted", async () => {
    const root = tempRoot();
    const created = await dispatchHubTool(
      "taxharness_hub_manage",
      { action: "create_return", householdLabel: "Home", taxYear: 2025, label: "2025" },
      root,
      NOW,
    );
    expect(created.isError).toBeUndefined();
    const entry = payloadOf(created as ReturnType<typeof dispatchToolCall>).entry as { workspaceId: string };
    const badValues = ["true", "yes", 1, 0, null, {}, [], "false"];
    for (const archived of badValues) {
      const rejected = await dispatchHubTool(
        "taxharness_hub_archive",
        { workspace: entry.workspaceId, expectedRevision: 1, archived },
        root,
        NOW,
      );
      expect(rejected.isError).toBe(true);
      expect(readHubIndexAt(root).returns[0]?.archivedAt).toBeUndefined();
    }
    const archived = await dispatchHubTool("taxharness_hub_archive", { workspace: entry.workspaceId, expectedRevision: 1 }, root, NOW);
    expect(archived.isError).toBeUndefined();
    expect(readHubIndexAt(root).returns[0]?.archivedAt).toBe(NOW());
    const unarchived = await dispatchHubTool(
      "taxharness_hub_archive",
      { workspace: entry.workspaceId, expectedRevision: 2, archived: false },
      root,
      NOW,
    );
    expect(unarchived.isError).toBeUndefined();
    expect(readHubIndexAt(root).returns[0]?.archivedAt).toBeUndefined();
  });
});

describe("snapshot confirmation schema validation", () => {
  it("rejects oversized snapshot confirmations before workspace initialization", async () => {
    const input = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "NC", roundingMode: "wholeDollar" });
    const options = { taxYear: 2025, filingStatus: "single", state: "NC", roundingMode: "wholeDollar" } as const;
    const tooManyPages = fc
      .integer({ min: 501, max: 530 })
      .map((count) => Object.fromEntries(Array.from({ length: count }, (_, index) => [`unreadPage:p${index}`, "resolved"])));
    const longPage = fc
      .string({ minLength: 301, maxLength: 330 })
      .filter((value) => value.length > 300)
      .map((value) => ({ [`unreadPage:${value}`]: "resolved" }));
    await fc.assert(
      fc.asyncProperty(fc.oneof(tooManyPages, longPage), async (confirmations) => {
        const root = tempRoot();
        const serialized = await serializeSnapshot({ options, taxInput: input, confirmations, importWarnings: [] }, new Date(NOW()));
        expect(serialized.ok).toBe(true);
        if (!serialized.ok) return;
        const parsed = await parseSnapshot(serialized.value);
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        const ref = resolveWorkspaceRef("snap-reject", root);
        expect(ref.ok).toBe(true);
        if (!ref.ok) return;
        expect(() => openInitialWorkspace(ref.value, { ...input }, parsed.value, NOW())).toThrow(/confirmations/i);
        expect(existsSync(join(root, "snap-reject"))).toBe(false);
      }),
      { numRuns: 10 },
    );
  });

  it("strips root $schema when storing workspace inputs", async () => {
    const root = tempRoot();
    const template = payloadOf(dispatchToolCall("taxharness_template", { taxYear: 2025, includeExamples: false }));
    expect(template.$schema).toBe("taxharness://schema/tax-return-input");
    const opened = await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "ws", input: template }, { root, now: NOW });
    expect(opened.isError).toBeUndefined();
    const status = await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "ws", includeInput: true }, { root, now: NOW });
    expect(status.isError).toBeUndefined();
    const input = payloadOf(status as ReturnType<typeof dispatchToolCall>).input as Record<string, unknown>;
    expect(input).not.toHaveProperty("$schema");
    expect(input).toMatchObject({ taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "wholeDollar" });
  });
});
