import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { INTENT_SCHEMA_PROPERTY } from "../../src/mcp/core/intent.js";
import { attachExtractionReviews, EXTRACTION_REVIEW_CODE } from "../../src/mcp/core/review-queue.js";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";
import { validateStdioToolArgs } from "../../src/mcp/io/stdio-envelope.js";
import { amendReturn } from "../../src/mcp/packet/amend.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { HUB_TOOLS } from "../../src/mcp/workspace/hub-tools.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { parseSnapshot } from "../../src/workspace/return-snapshot.js";

const roots: string[] = [];
const NOW = () => "2026-05-01T00:00:00.000Z";

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-round4-mcp-")));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function payloadOf(result: { content: Array<{ text: string }> }): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}

function readyInput(taxYear: number, wagesCents = 10_000_000) {
  return {
    taxYear,
    filingStatus: "single",
    state: "TX",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: [{ id: "w1", owner: "primary", employer: "Synthetic Co", box1WagesCents: wagesCents, box2FedWithheldCents: 2_500_000 }],
  };
}

async function seedPendingExtraction(root: string, workspace: string, interestCents: number) {
  const opened = await dispatchWorkspaceTool("taxharness_workspace_open", { workspace, input: readyInput(2024) }, { root, now: NOW });
  expect(opened.isError, JSON.stringify(payloadOf(opened))).toBeUndefined();
  const submitted = await dispatchLocalSubmitExtraction(
    {
      workspace,
      expectedRevision: 1,
      documents: [
        {
          sourcePath: "/tmp/synthetic-round4.pdf",
          legibility: "unclear",
          form1099Ints: [{ id: "int-1", payer: "Synthetic Bank", box1InterestCents: interestCents }],
        },
      ],
    },
    { root, now: NOW },
  );
  expect(submitted.isError, submitted.content[0]?.text).toBeUndefined();
  const status = payloadOf(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace }, { root, now: NOW }));
  expect(status.needs_review).toEqual(expect.arrayContaining([expect.objectContaining({ code: "legibility" })]));
  expect(status.blockingReasons).toEqual(expect.arrayContaining([expect.objectContaining({ code: EXTRACTION_REVIEW_CODE })]));
  return status;
}

describe("Round 4 MCP extraction-review export gates", () => {
  it("blocks workpaper filing-packet export while pending extraction reviews exist, then allows it after confirmation", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 100, max: 1_000_000 }), async (interestCents) => {
        const base = tempRoot();
        const root = join(base, "ws");
        const outputDir = join(base, "out");
        mkdirSync(outputDir);
        const workspace = "pending";
        await seedPendingExtraction(root, workspace, interestCents);
        const blocked = await dispatchWorkspaceTool(
          "taxharness_workspace_export_workpaper",
          { workspace, mode: "full", includeFilingPacket: true, outputDir },
          { root, now: NOW },
        );
        expect(blocked.isError).toBe(true);
        expect(payloadOf(blocked).error).toMatch(/Export blocked/i);
        expect(readdirSync(outputDir)).toEqual([]);
        const confirmed = await dispatchWorkspaceTool(
          "taxharness_workspace_confirm",
          { workspace, confirmWarnings: [EXTRACTION_REVIEW_CODE] },
          { root, now: NOW },
        );
        expect(confirmed.isError, JSON.stringify(payloadOf(confirmed))).toBeUndefined();
        const allowed = await dispatchWorkspaceTool(
          "taxharness_workspace_export_workpaper",
          { workspace, mode: "full", includeFilingPacket: true, outputDir },
          { root, now: NOW },
        );
        expect(allowed.isError, JSON.stringify(payloadOf(allowed))).toBeUndefined();
        expect(readdirSync(outputDir)).toHaveLength(1);
      }),
      { numRuns: 2 },
    );
  });

  it("blocks amendment packet and draft output when extraction reviews are pending even after root $schema stripping", async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), fc.integer({ min: 100, max: 1_000_000 }), async (packet, interestCents) => {
        const outputDir = tempRoot();
        const original = {
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "wholeDollar",
          federalDependentCredits: { dependents: [] },
          form1099Ints: [],
        };
        const corrected = { ...original, form1099Ints: [{ id: "int-1", payer: "Synthetic Bank", box1InterestCents: interestCents }] };
        const inputWithSchema = { $schema: "taxharness://schema/tax-return-input", ...corrected };
        attachExtractionReviews(inputWithSchema, [
          {
            code: "legibility",
            message: "Source page legibility was not clear; extracted values need manual verification.",
            pathDigest: null,
          },
        ]);
        const result = await amendReturn({
          input: inputWithSchema,
          amendment: { original, previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "income", confirmed: true },
          outputDir,
          ...(packet ? { packet: true } : {}),
        });
        expect(result.isError).toBe(true);
        const payload = payloadOf(result);
        expect(payload.error).toBe("export_blocked_not_ready");
        expect(JSON.stringify(payload.reasons)).toContain(EXTRACTION_REVIEW_CODE);
        expect(readdirSync(outputDir)).toEqual([]);
      }),
      { numRuns: 4 },
    );
  });

  it("round-trips pending extraction reviews and sanitized ingest warnings through workspace snapshots", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 100, max: 500_000 }), async (interestCents) => {
        const base = tempRoot();
        const root = join(base, "ws");
        const snapshotDir = join(base, "snap");
        mkdirSync(snapshotDir);
        const workspace = "ws";
        await seedPendingExtraction(root, workspace, interestCents);
        const snapshotPath = join(snapshotDir, "pending.taxharness.json");
        const exported = await dispatchWorkspaceTool(
          "taxharness_workspace_export_snapshot",
          { workspace, outputPath: snapshotPath },
          { root, now: NOW },
        );
        expect(exported.isError, JSON.stringify(payloadOf(exported))).toBeUndefined();
        const parsed = await parseSnapshot(readFileSync(snapshotPath, "utf8"));
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        expect(parsed.value.ingestWarnings).toEqual(
          expect.arrayContaining([expect.objectContaining({ code: expect.stringMatching(/^nr:/) })]),
        );
        for (const warning of parsed.value.ingestWarnings ?? []) expect(warning).not.toHaveProperty("revision");
        const restoredRoot = tempRoot();
        const restored = await dispatchWorkspaceTool(
          "taxharness_workspace_open",
          { workspace: "restored", inputPath: snapshotPath },
          { root: restoredRoot, now: NOW },
        );
        expect(restored.isError, JSON.stringify(payloadOf(restored))).toBeUndefined();
        const status = payloadOf(
          await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "restored" }, { root: restoredRoot, now: NOW }),
        );
        expect(status.needs_review).toEqual(expect.arrayContaining([expect.objectContaining({ code: "legibility" })]));
        expect(status.blockingReasons).toEqual(expect.arrayContaining([expect.objectContaining({ code: EXTRACTION_REVIEW_CODE })]));
      }),
      { numRuns: 2 },
    );
    await fc.assert(
      fc.asyncProperty(fc.string({ minLength: 1, maxLength: 20 }), async (token) => {
        const base = tempRoot();
        const root = join(base, "ws");
        const snapshotDir = join(base, "snap");
        mkdirSync(snapshotDir);
        const workspace = "ws";
        const opened = await dispatchWorkspaceTool("taxharness_workspace_open", { workspace, input: readyInput(2025) }, { root, now: NOW });
        expect(opened.isError).toBeUndefined();
        const notePath = join(base, "synthetic-note.txt");
        writeFileSync(notePath, `Synthetic note ${token} without tax form content.`);
        const ingested = await dispatchLocalIngestFiles({ workspace, paths: [notePath] }, { root, now: NOW });
        expect(ingested.isError, ingested.content[0]?.text).toBeUndefined();
        expect(Array.isArray(payloadOf(ingested).warnings)).toBe(true);
        const snapshotPath = join(snapshotDir, "ingest.taxharness.json");
        const exported = await dispatchWorkspaceTool(
          "taxharness_workspace_export_snapshot",
          { workspace, outputPath: snapshotPath },
          { root, now: NOW },
        );
        expect(exported.isError, JSON.stringify(payloadOf(exported))).toBeUndefined();
        const parsed = await parseSnapshot(readFileSync(snapshotPath, "utf8"));
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        expect(parsed.value.ingestWarnings).toEqual(
          expect.arrayContaining([expect.objectContaining({ code: "needs_ai_or_manual_review" })]),
        );
        expect(JSON.stringify(parsed.value.ingestWarnings)).not.toContain(notePath);
        const restoredRoot = tempRoot();
        const restored = await dispatchWorkspaceTool(
          "taxharness_workspace_open",
          { workspace: "restored", inputPath: snapshotPath },
          { root: restoredRoot, now: NOW },
        );
        expect(restored.isError, JSON.stringify(payloadOf(restored))).toBeUndefined();
        const status = payloadOf(
          await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "restored" }, { root: restoredRoot, now: NOW }),
        );
        expect(status.ingestWarnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: "needs_ai_or_manual_review" })]));
      }),
      { numRuns: 2 },
    );
  });

  it("advertises intent on every Hub tool schema and strips it before dispatch", () => {
    const names = HUB_TOOLS.map((tool) => tool.name);
    fc.assert(
      fc.property(fc.constantFrom(...names), fc.string({ maxLength: 200 }), (name, intent) => {
        const tool = HUB_TOOLS.find((candidate) => candidate.name === name);
        expect(tool?.name).toBe(name);
        if (!tool) return;
        const schema = tool.inputSchema as { properties?: Record<string, unknown> };
        expect(schema.properties?.intent).toEqual(INTENT_SCHEMA_PROPERTY);
        const checked = validateStdioToolArgs(tool, { intent });
        expect(checked.ok).toBe(true);
        if (checked.ok) expect(checked.args).not.toHaveProperty("intent");
      }),
      { numRuns: 20 },
    );
  });
});
