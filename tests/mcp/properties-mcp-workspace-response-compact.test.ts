import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";
import { createStagedSubmit } from "../../src/mcp/submit/batch.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";

const INLINE_CAP_BYTES = 32_768;
const NOW = "2026-04-01T12:00:00.000Z";
const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "taxharness-compact-ws-"));
  dirs.push(dir);
  return dir;
}

function payloadOf(result: McpToolCallResult): Record<string, unknown> {
  const text = result.content[0]?.text ?? "";
  expect(result.isError, text).not.toBe(true);
  return JSON.parse(text) as Record<string, unknown>;
}

function textBytesOf(result: McpToolCallResult): number {
  return Buffer.byteLength(result.content[0]?.text ?? "");
}

function buildLotCsv(count: number, seedOffset: number): string {
  const header = "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered,Reported on 1099-B,Symbol";
  const rows = Array.from({ length: count }, (_, idx) => {
    const id = idx + 1;
    const month = String((idx % 9) + 1).padStart(2, "0");
    const day = String((idx % 20) + 1).padStart(2, "0");
    const proceeds = ((id * 100 + seedOffset) / 100).toFixed(2);
    const basis = ((id * 50 + seedOffset) / 100).toFixed(2);
    return `Synthetic Security Lot ${String(id).padStart(3, "0")} Series Alpha,2023-${month}-${day},2025-${month}-${day},${proceeds},${basis},Long Term,Yes,Yes,SYM${id}`;
  });
  return [header, ...rows, ""].join("\n");
}

function buildExtractedLots(count: number, seedOffset: number) {
  return Array.from({ length: count }, (_, idx) => {
    const id = idx + 1;
    const month = String((idx % 9) + 1).padStart(2, "0");
    const day = String((idx % 20) + 1).padStart(2, "0");
    return {
      id: `lot-${String(id).padStart(3, "0")}`,
      source: "1099-b" as const,
      broker: "Synthetic Brokerage LLC",
      description: `Synthetic Equity Position ${String(id).padStart(3, "0")} Class A Common`,
      symbol: `SYN${id}`,
      term: "long" as const,
      covered: true,
      reportedOn1099B: true,
      dateAcquired: `2023-${month}-${day}`,
      dateSold: `2025-${month}-${day}`,
      proceedsCents: id * 10_000 + seedOffset,
      costBasisCents: id * 5_000 + seedOffset,
    };
  });
}

async function openWorkspace(root: string, workspace = "ws") {
  const opened = await dispatchWorkspaceTool(
    "taxharness_workspace_open",
    { workspace, taxYear: 2025, filingStatus: "single", state: "NC" },
    { root, now: () => NOW },
  );
  expect(opened.isError, opened.content[0]?.text).toBeUndefined();
}

async function workspaceLotsCount(root: string, workspace = "ws"): Promise<number> {
  const status = payloadOf(
    await dispatchWorkspaceTool("taxharness_workspace_status", { workspace, includeInput: true }, { root, now: () => NOW }),
  );
  const input = status.input as { capitalLots?: unknown[] };
  return input.capitalLots?.length ?? 0;
}

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

describe("workspace-mode compact responses and inline draft cap", () => {
  it("keeps sequential workspace mutation responses compact and size-stable", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 6, max: 12 }), async (patchCount) => {
        const dir = tempDir();
        const root = join(dir, "store");
        await openWorkspace(root);
        const sizes: number[] = [];
        let revision = 1;
        for (let index = 0; index < patchCount; index += 1) {
          const amount = 1_000 + index * 100;
          const result = await dispatchWorkspaceTool(
            "taxharness_workspace_patch",
            { workspace: "ws", expectedRevision: revision, operations: [{ op: "set", field: "fedEstimatedPaymentsCents", value: amount }] },
            { root, now: () => NOW },
          );
          const payload = payloadOf(result);
          expect(payload.revision).toBe(index + 2);
          expect(payload.parentRevision).toBe(index + 1);
          expect(payload.redoCount).toBe(0);
          expect(payload.canUndo).toBe(true);
          expect(payload.canRedo).toBe(false);
          const delta = payload.delta as { refundOrOwedDeltaCents: number; federal: Array<{ field: string; deltaCents: number }> };
          const expectedDelta = index === 0 ? 1_000 : 100;
          expect(delta.refundOrOwedDeltaCents).toBe(expectedDelta);
          expect(delta.federal.find((change) => change.field === "totalPaymentsCents")?.deltaCents).toBe(expectedDelta);
          const readiness = payload.readiness as Record<string, unknown>;
          expect(payload.filingReadiness).toBe("draft");
          expect(typeof readiness.blockingReasonCount).toBe("number");
          for (const key of [
            "history",
            "redoRevisions",
            "recordIds",
            "recordIdHint",
            "path",
            "totals",
            "filingProgress",
            "blockingReasons",
          ]) {
            expect(payload).not.toHaveProperty(key);
          }
          sizes.push(textBytesOf(result));
          revision = payload.revision as number;
        }
        expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(32);

        const undone = payloadOf(await dispatchWorkspaceTool("taxharness_workspace_undo", { workspace: "ws" }, { root, now: () => NOW }));
        expect(undone.revision).toBe(patchCount);
        expect(undone.parentRevision).toBe(patchCount - 1);
        expect(undone.redoCount).toBe(1);
        for (const key of ["history", "redoRevisions", "recordIds", "recordIdHint"]) expect(undone).not.toHaveProperty(key);

        const redone = payloadOf(await dispatchWorkspaceTool("taxharness_workspace_redo", { workspace: "ws" }, { root, now: () => NOW }));
        expect(redone.revision).toBe(patchCount + 1);
        expect(redone.parentRevision).toBe(patchCount);
        expect(redone.redoCount).toBe(0);
        for (const key of ["history", "redoRevisions", "recordIds", "recordIdHint"]) expect(redone).not.toHaveProperty(key);
      }),
      { numRuns: 3 },
    );
  });

  it("returns record-id discovery once at workspace_open without repeating it in mutations", async () => {
    const dir = tempDir();
    const root = join(dir, "store");
    const input = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      w2s: [{ id: "w2-main", owner: "primary", employer: "Employer", box1WagesCents: 100_000, box2FedWithheldCents: 10_000 }],
    };
    const opened = payloadOf(
      await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "ws", input }, { root, now: () => NOW }),
    );
    expect(opened.recordIds).toEqual({ w2s: ["w2-main"] });
    expect(String(opened.recordIdHint)).toContain("not array index");
    expect(opened.parentRevision).toBeNull();
    expect(opened.redoCount).toBe(0);
    expect(opened).not.toHaveProperty("history");
    expect(opened).not.toHaveProperty("redoRevisions");

    const patched = payloadOf(
      await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        {
          workspace: "ws",
          expectedRevision: 1,
          operations: [{ op: "update", collection: "w2s", id: "w2-main", changes: { box2FedWithheldCents: 11_000 } }],
        },
        { root, now: () => NOW },
      ),
    );
    expect(patched.changes).toEqual([{ op: "update", target: "w2s", id: "w2-main" }]);
    expect(patched).not.toHaveProperty("recordIds");
    expect(patched).not.toHaveProperty("recordIdHint");
  });

  it("emits sparse nonzero ingest count objects for the record types present in a batch", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 8 }), async (lotCount) => {
        const dir = tempDir();
        const csvPath = join(dir, "lots.csv");
        writeFileSync(csvPath, buildLotCsv(lotCount, 23));
        const result = await dispatchLocalIngestFiles({ paths: [csvPath], taxYear: 2025, filingStatus: "single", state: "NC" });
        const payload = payloadOf(result);
        for (const key of ["counts", "parsedCounts"] as const) {
          const counts = payload[key] as Record<string, number>;
          expect(Object.keys(counts)).toEqual(["capitalLots"]);
          expect(counts.capitalLots).toBe(lotCount);
          expect(Object.values(counts).every((value) => Number.isInteger(value) && value > 0)).toBe(true);
          expect(counts.w2s ?? 0).toBe(0);
          expect(counts.form1099Ints ?? 0).toBe(0);
          expect(Buffer.byteLength(JSON.stringify(counts))).toBeLessThan(40);
        }
      }),
      { numRuns: 4 },
    );
  });

  it("omits input by default in workspace-mode taxharness_ingest_files even for 120-lot returns", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 500 }), async (seedOffset) => {
        const dir = tempDir();
        const root = join(dir, "store");
        await openWorkspace(root);
        const csvPath = join(dir, "lots.csv");
        writeFileSync(csvPath, buildLotCsv(120, seedOffset));
        const result = await dispatchLocalIngestFiles(
          { workspace: "ws", expectedRevision: 1, paths: [csvPath], taxYear: 2025 },
          { root, now: () => NOW },
        );
        const payload = payloadOf(result);
        expect(payload).not.toHaveProperty("input");
        expect(payload).not.toHaveProperty("inputOmitted");
        expect(payload.workspace).toBe("ws");
        expect(payload.revision).toBe(2);
        expect((payload.counts as { capitalLots: number }).capitalLots).toBe(120);
        expect(textBytesOf(result)).toBeLessThan(2_048);
        expect(await workspaceLotsCount(root)).toBe(120);
      }),
      { numRuns: 4 },
    );
  });

  it("omits draft by default in workspace-mode taxharness_submit_extraction even for 120-lot returns", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 500 }), async (seedOffset) => {
        const dir = tempDir();
        const root = join(dir, "store");
        await openWorkspace(root);
        const lots = buildExtractedLots(120, seedOffset);
        const result = await dispatchLocalSubmitExtraction(
          {
            workspace: "ws",
            expectedRevision: 1,
            documents: [{ pageNumber: 1, pageKind: "1099-b", legibility: "clear", capitalLots: lots }],
          },
          { root, now: () => NOW },
        );
        const payload = payloadOf(result);
        expect(payload).not.toHaveProperty("draft");
        expect(payload).not.toHaveProperty("draftOmitted");
        expect(payload.workspace).toBe("ws");
        expect(payload.revision).toBe(2);
        expect(payload.appliedCount).toBe(120);
        expect(textBytesOf(result)).toBeLessThan(4_096);
        expect(await workspaceLotsCount(root)).toBe(120);
      }),
      { numRuns: 4 },
    );
  });

  it("returns input/draft on explicit includeInput: true when small and caps when oversized", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 50 }), async (smallCount) => {
        const smallLots = smallCount > 5 ? (smallCount % 5) + 1 : smallCount;
        const dir = tempDir();
        const root = join(dir, "store");
        await openWorkspace(root);
        const csvSmall = join(dir, "small.csv");
        writeFileSync(csvSmall, buildLotCsv(smallLots, 11));
        const ingestSmall = payloadOf(
          await dispatchLocalIngestFiles(
            { workspace: "ws", expectedRevision: 1, paths: [csvSmall], taxYear: 2025, includeInput: true },
            { root, now: () => NOW },
          ),
        );
        expect(ingestSmall).toHaveProperty("input");
        expect((ingestSmall.input as { capitalLots: unknown[] }).capitalLots).toHaveLength(smallLots);

        const csvLarge = join(dir, "large.csv");
        writeFileSync(csvLarge, buildLotCsv(120, 77));
        const ingestLarge = await dispatchLocalIngestFiles(
          { workspace: "ws", expectedRevision: 2, paths: [csvLarge], taxYear: 2025, includeInput: true },
          { root, now: () => NOW },
        );
        const ingestLargePayload = payloadOf(ingestLarge);
        expect(ingestLargePayload).not.toHaveProperty("input");
        expect(ingestLargePayload.inputOmitted).toBe(true);
        expect(Number(ingestLargePayload.inputBytes)).toBeGreaterThan(INLINE_CAP_BYTES);
        expect(String(ingestLargePayload.hint)).toContain("taxharness_workspace_status");
        expect(textBytesOf(ingestLarge)).toBeLessThan(2_048);

        const submitRoot = join(dir, "submit-store");
        await openWorkspace(submitRoot);
        const submitSmall = payloadOf(
          await dispatchLocalSubmitExtraction(
            {
              workspace: "ws",
              expectedRevision: 1,
              includeInput: true,
              documents: [{ pageNumber: 1, pageKind: "1099-b", legibility: "clear", capitalLots: buildExtractedLots(smallLots, 19) }],
            },
            { root: submitRoot, now: () => NOW },
          ),
        );
        expect(submitSmall).toHaveProperty("draft");
        expect((submitSmall.draft as { capitalLots: unknown[] }).capitalLots).toHaveLength(smallLots);

        const submitLarge = await dispatchLocalSubmitExtraction(
          {
            workspace: "ws",
            expectedRevision: 2,
            includeInput: true,
            documents: [{ pageNumber: 1, pageKind: "1099-b", legibility: "clear", capitalLots: buildExtractedLots(120, 99) }],
          },
          { root: submitRoot, now: () => NOW },
        );
        const submitLargePayload = payloadOf(submitLarge);
        expect(submitLargePayload).not.toHaveProperty("draft");
        expect(submitLargePayload.draftOmitted).toBe(true);
        expect(Number(submitLargePayload.draftBytes)).toBeGreaterThan(INLINE_CAP_BYTES);
        expect(String(submitLargePayload.hint)).toContain("taxharness_workspace_status");
        expect(textBytesOf(submitLarge)).toBeLessThan(4_096);
      }),
      { numRuns: 3 },
    );
  });

  it("keeps stateless mode returning small drafts and omitting oversized ones with a notice", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 5 }), async (smallLots) => {
        const dir = tempDir();
        const csvSmall = join(dir, "small.csv");
        writeFileSync(csvSmall, buildLotCsv(smallLots, 5));
        const ingestSmall = payloadOf(await dispatchLocalIngestFiles({ paths: [csvSmall], taxYear: 2025 }));
        expect(ingestSmall).toHaveProperty("input");
        expect((ingestSmall.input as { capitalLots: unknown[] }).capitalLots).toHaveLength(smallLots);

        const csvLarge = join(dir, "large.csv");
        writeFileSync(csvLarge, buildLotCsv(120, 5));
        const ingestLarge = payloadOf(await dispatchLocalIngestFiles({ paths: [csvLarge], taxYear: 2025 }));
        expect(ingestLarge).not.toHaveProperty("input");
        expect(ingestLarge.inputOmitted).toBe(true);
        expect(Number(ingestLarge.inputBytes)).toBeGreaterThan(INLINE_CAP_BYTES);
        expect(String(ingestLarge.hint)).toContain("workspace");

        const submitSmall = payloadOf(
          await dispatchLocalSubmitExtraction({
            taxYear: 2025,
            filingStatus: "single",
            state: "none",
            documents: [{ pageNumber: 1, pageKind: "1099-b", legibility: "clear", capitalLots: buildExtractedLots(smallLots, 5) }],
          }),
        );
        expect(submitSmall).toHaveProperty("draft");
        expect((submitSmall.draft as { capitalLots: unknown[] }).capitalLots).toHaveLength(smallLots);

        const submitLarge = payloadOf(
          await dispatchLocalSubmitExtraction({
            taxYear: 2025,
            filingStatus: "single",
            state: "none",
            documents: [{ pageNumber: 1, pageKind: "1099-b", legibility: "clear", capitalLots: buildExtractedLots(120, 5) }],
          }),
        );
        expect(submitLarge).not.toHaveProperty("draft");
        expect(submitLarge.draftOmitted).toBe(true);
        expect(Number(submitLarge.draftBytes)).toBeGreaterThan(INLINE_CAP_BYTES);
        expect(String(submitLarge.hint)).toContain("workspace");

        const dryRunLarge = payloadOf(
          await dispatchLocalIngestFiles({ paths: [csvLarge], taxYear: 2025, dryRun: true, includeInput: true }),
        );
        expect(dryRunLarge).not.toHaveProperty("input");
        expect(dryRunLarge.inputOmitted).toBe(true);
        expect(String(dryRunLarge.hint)).toContain("Dry-run");
      }),
      { numRuns: 3 },
    );
  });

  it("preserves oversized draft in stateless paginated batch results", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 230, max: 260 }), async (lotCount) => {
        const dir = tempDir();
        const root = join(dir, "store");
        const staged = createStagedSubmit({ root, now: () => Date.parse(NOW) });
        const documentId = `taxharness-pdf-v1:1:${"a".repeat(64)}`;
        const started = payloadOf(
          await staged.dispatch({ action: "start", documentId, taxYear: 2025, filingStatus: "single", state: "none" }),
        );
        const token = String(started.token);
        const lots = buildExtractedLots(lotCount, 7);
        const chunkSize = 20;
        let fragmentIndex = 0;
        for (let index = 0; index < lots.length; index += chunkSize, fragmentIndex++) {
          const complete = index + chunkSize >= lots.length;
          const appended = await staged.dispatch({
            action: "append",
            token,
            documents: [
              {
                documentId,
                pageNumber: 1,
                fragmentIndex,
                ...(complete ? {} : { complete: false }),
                capitalLots: lots.slice(index, index + chunkSize),
              },
            ],
          });
          expect(appended.isError, appended.content[0]?.text).toBeUndefined();
        }
        const finalized = payloadOf(await staged.dispatch({ action: "finalize", token }));
        expect(finalized.resultOffset).toBe(0);
        let offset: number | null = 0;
        let json = "";
        while (offset !== null) {
          const part = payloadOf(await staged.dispatch({ action: "read", token, offset }));
          json += String(part.json);
          offset = part.nextOffset as number | null;
        }
        const output = JSON.parse(json) as { draft?: { capitalLots?: unknown[] } };
        expect(output.draft?.capitalLots).toHaveLength(lotCount);
        expect(Buffer.byteLength(JSON.stringify(output.draft))).toBeGreaterThan(INLINE_CAP_BYTES);
      }),
      { numRuns: 2 },
    );
  });

  it("omits input/draft without omission notices when includeInput is explicitly false", async () => {
    const dir = tempDir();
    const csvLarge = join(dir, "large.csv");
    writeFileSync(csvLarge, buildLotCsv(120, 1));
    const ingestRes = payloadOf(await dispatchLocalIngestFiles({ paths: [csvLarge], taxYear: 2025, includeInput: false }));
    expect(ingestRes).not.toHaveProperty("input");
    expect(ingestRes).not.toHaveProperty("inputOmitted");
    expect(ingestRes).not.toHaveProperty("hint");

    const submitRes = payloadOf(
      await dispatchLocalSubmitExtraction({
        taxYear: 2025,
        filingStatus: "single",
        state: "none",
        includeInput: false,
        documents: [{ pageNumber: 1, pageKind: "1099-b", legibility: "clear", capitalLots: buildExtractedLots(120, 1) }],
      }),
    );
    expect(submitRes).not.toHaveProperty("draft");
    expect(submitRes).not.toHaveProperty("draftOmitted");
    expect(submitRes).not.toHaveProperty("hint");
  });
});
