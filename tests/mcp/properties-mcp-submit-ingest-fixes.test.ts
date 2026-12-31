import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { PDFDocument } from "pdf-lib";
import { afterEach, describe, expect, it } from "vitest";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { createStdioToolDispatcher } from "../../src/mcp/stdio-dispatch.js";
import { createStagedSubmit } from "../../src/mcp/submit/batch.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { TAX_YEARS } from "../../src/tax/core/schemas.js";

const roots: string[] = [];
const NOW_ISO = "2026-05-01T00:00:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);
const NOW = () => NOW_ISO;
const PAGE = "a".repeat(64);
const DOCUMENT_ID = `taxharness-pdf-v1:1:${PAGE}`;
const STATUSES = ["single", "mfj", "hoh", "mfs"] as const;
const STATES = ["CA", "NY", "NC", "TX"] as const;

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-round4-submit-")));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function payloadOf(result: { content: Array<{ text: string }> }): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}

function documentIdFor(seed: string): string {
  return `taxharness-pdf-v1:1:${createHash("sha256").update(seed).digest("hex")}`;
}

function nextValue<T>(items: readonly T[], value: T): T {
  return items[(items.indexOf(value) + 1) % items.length] as T;
}

async function submitPayload(args: Record<string, unknown>) {
  const result = await dispatchLocalSubmitExtraction(args);
  return { isError: Boolean(result.isError), payload: payloadOf(result) };
}

async function readBatchOutput(read: (offset: number) => Promise<{ isError: boolean; payload: Record<string, unknown> }>) {
  let offset: number | null = 0;
  let json = "";
  while (offset !== null) {
    const page = await read(offset);
    expect(page.isError).toBe(false);
    json += String(page.payload.json);
    offset = page.payload.nextOffset as number | null;
  }
  return JSON.parse(json) as Record<string, unknown>;
}

describe("Round 4 submit extraction fixes", () => {
  it("accepts recordless instructions, blank, unsupported, and noise pages while still rejecting missing tax-form reads", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom("instructions", "blank", "unsupported", "noise"), async (pageKind) => {
        const accepted = await submitPayload({ documents: [{ documentId: DOCUMENT_ID, pageNumber: 1, taxYear: 2025, pageKind }] });
        expect(accepted.isError, JSON.stringify(accepted.payload)).toBe(false);
      }),
      { numRuns: 8 },
    );
    await fc.assert(
      fc.asyncProperty(fc.constantFrom("tax_form", "continuation", "summary"), async (pageKind) => {
        const rejected = await submitPayload({ documents: [{ documentId: DOCUMENT_ID, pageNumber: 1, taxYear: 2025, pageKind }] });
        expect(rejected.isError).toBe(true);
        expect(String(rejected.payload.error)).toContain("Missing PDF page extraction");
      }),
      { numRuns: 6 },
    );
  });

  it("lets explicit top-level filingStatus, state, and taxYear override draft values consistently for draft and page processing", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...TAX_YEARS),
        fc.constantFrom(...STATUSES),
        fc.constantFrom(...STATES),
        fc.boolean(),
        async (targetYear, targetStatus, targetState, includeDraft) => {
          const draftYear = nextValue(TAX_YEARS, targetYear);
          const draftStatus = nextValue(STATUSES, targetStatus);
          const draftState = nextValue(STATES, targetState);
          const result = await submitPayload({
            ...(includeDraft ? { draft: { taxYear: draftYear, filingStatus: draftStatus, state: draftState } } : {}),
            taxYear: targetYear,
            filingStatus: targetStatus,
            state: targetState,
            documents: [
              {
                documentId: documentIdFor(`${targetYear}-${targetStatus}-${targetState}`),
                pageNumber: 1,
                taxYear: targetYear,
                pageKind: "noise",
              },
            ],
          });
          expect(result.isError, JSON.stringify(result.payload)).toBe(false);
          expect(result.payload.draft).toMatchObject({ taxYear: targetYear, filingStatus: targetStatus, state: targetState });
        },
      ),
      { numRuns: 10 },
    );
  });

  it("honors includeInput in staged batch start", async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), fc.integer({ min: 100, max: 500_000 }), async (includeInput, interestCents) => {
        const root = tempRoot();
        await dispatchWorkspaceTool(
          "taxharness_workspace_open",
          { workspace: "ws", input: { taxYear: 2025, filingStatus: "single", state: "NC", roundingMode: "cents" } },
          { root, now: NOW },
        );
        const staged = createStagedSubmit({ root, now: () => NOW_MS });
        const documentId = documentIdFor(`batch-${includeInput}-${interestCents}`);
        const started = await staged.dispatch({ action: "start", documentId, workspace: "ws", expectedRevision: 1, includeInput });
        expect(started.isError, started.content[0]?.text).toBeUndefined();
        const token = String(payloadOf(started).token);
        const appended = await staged.dispatch({
          action: "append",
          token,
          documents: [
            { documentId, pageNumber: 1, taxYear: 2025, form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: interestCents }] },
          ],
        });
        expect(appended.isError, appended.content[0]?.text).toBeUndefined();
        const finalized = await staged.dispatch({ action: "finalize", token });
        expect(finalized.isError, finalized.content[0]?.text).toBeUndefined();
        const output = await readBatchOutput(async (offset) => {
          const read = await staged.dispatch({ action: "read", token, offset });
          return { isError: Boolean(read.isError), payload: payloadOf(read) };
        });
        expect(output.workspace).toBe("ws");
        expect(output.revision).toBe(2);
        expect(Object.hasOwn(output, "draft")).toBe(includeInput);
        const status = payloadOf(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "ws" }, { root, now: NOW }));
        expect(status.revision).toBe(2);
      }),
      { numRuns: 4 },
    );
  });

  it("accepts top-level includeInput alongside batch on the stdio dispatcher", async () => {
    const root = tempRoot();
    const previous = process.env.TAXHARNESS_WORKSPACE_DIR;
    process.env.TAXHARNESS_WORKSPACE_DIR = root;
    try {
      await dispatchWorkspaceTool(
        "taxharness_workspace_open",
        { workspace: "ws", input: { taxYear: 2025, filingStatus: "single", state: "NC", roundingMode: "cents" } },
        { root, now: NOW },
      );
      const dispatcher = createStdioToolDispatcher(false, new Map(resolveStdioTools(false).map((tool) => [tool.name, tool])));
      const call = async (args: Record<string, unknown>) => {
        const outcome = await dispatcher("taxharness_submit_extraction", args);
        expect(outcome.kind).toBe("result");
        if (outcome.kind !== "result") throw new Error("Expected result outcome");
        const result = outcome.result as { isError?: boolean; content: Array<{ text: string }> };
        return { isError: Boolean(result.isError), payload: JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown> };
      };
      const documentId = documentIdFor("stdio-include-input");
      const started = await call({ batch: { action: "start", documentId, workspace: "ws", expectedRevision: 1 }, includeInput: false });
      expect(started.isError, JSON.stringify(started.payload)).toBe(false);
      const token = String(started.payload.token);
      const appended = await call({
        batch: {
          action: "append",
          token,
          documents: [{ documentId, pageNumber: 1, taxYear: 2025, form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: 500 }] }],
        },
      });
      expect(appended.isError, JSON.stringify(appended.payload)).toBe(false);
      const finalized = await call({ batch: { action: "finalize", token } });
      expect(finalized.isError, JSON.stringify(finalized.payload)).toBe(false);
      const output = await readBatchOutput(async (offset) => call({ batch: { action: "read", token, offset } }));
      expect(output.workspace).toBe("ws");
      expect(output).not.toHaveProperty("draft");
      const status = payloadOf(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "ws" }, { root, now: NOW }));
      expect(status.revision).toBe(2);
    } finally {
      if (previous === undefined) delete process.env.TAXHARNESS_WORKSPACE_DIR;
      else process.env.TAXHARNESS_WORKSPACE_DIR = previous;
    }
  });

  it("finalizes a staged batch compactly without exceeding the result budget on a large workspace", async () => {
    const root = tempRoot();
    const description = "A".repeat(500);
    const capitalLots = Array.from({ length: 5000 }, (_, index) => ({
      id: `lot-${index}`,
      source: "1099-b",
      broker: "Broker",
      description,
      term: "short",
      proceedsCents: 1_000,
      costBasisCents: 500,
    }));
    const capitalAcquisitions = Array.from({ length: 5000 }, (_, index) => ({
      id: `acq-${index}`,
      broker: "Broker",
      description,
      dateAcquired: "2025-01-01",
      costBasisCents: 500,
    }));
    const opened = await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      {
        workspace: "ws",
        input: { taxYear: 2025, filingStatus: "single", state: "NC", roundingMode: "cents", capitalLots, capitalAcquisitions },
      },
      { root, now: NOW },
    );
    expect(opened.isError).toBeUndefined();
    const staged = createStagedSubmit({ root, now: () => NOW_MS });
    const documentId = documentIdFor("batch-budget");
    const started = await staged.dispatch({ action: "start", documentId, workspace: "ws", expectedRevision: 1 });
    expect(started.isError).toBeUndefined();
    const token = String(payloadOf(started).token);
    const appended = await staged.dispatch({
      action: "append",
      token,
      documents: [{ documentId, pageNumber: 1, taxYear: 2025, pageKind: "noise" }],
    });
    expect(appended.isError).toBeUndefined();
    const finalized = await staged.dispatch({ action: "finalize", token });
    expect(finalized.isError).toBeUndefined();
    const output = await readBatchOutput(async (offset) => {
      const read = await staged.dispatch({ action: "read", token, offset });
      return { isError: Boolean(read.isError), payload: payloadOf(read) };
    });
    expect(output).not.toHaveProperty("draft");
    expect(output.revision).toBe(2);
    const status = payloadOf(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "ws" }, { root, now: NOW }));
    expect(status.revision).toBe(2);
  });

  it("checks the result budget before branching past a revision digit boundary after undo", async () => {
    const root = tempRoot();
    const workspace = "branch";
    const options = { root, now: NOW };
    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace, input: { taxYear: 2025 } }, options);
    const args = { workspace, documents: [{ form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: 500 }] }] };
    let bytes = 0;
    for (let revision = 2; revision <= 9; revision++) {
      const result = payloadOf(await dispatchLocalSubmitExtraction(args, options));
      expect(result.revision).toBe(revision);
      bytes = Buffer.byteLength(JSON.stringify(result));
      const undone = payloadOf(await dispatchWorkspaceTool("taxharness_workspace_undo", { workspace }, options));
      expect(undone.revision).toBe(1);
    }
    const rejected = await dispatchLocalSubmitExtraction(args, { ...options, maxResultBytes: bytes });
    expect(payloadOf(rejected).error).toContain("bounded batch budget");
    expect(payloadOf(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace }, options)).revision).toBe(1);
  });

  it("rejects over-budget extraction results before committing a workspace revision", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 100, max: 500_000 }), async (interestCents) => {
        const root = tempRoot();
        await dispatchWorkspaceTool(
          "taxharness_workspace_open",
          { workspace: "ws", input: { taxYear: 2025, filingStatus: "single", state: "NC", roundingMode: "cents" } },
          { root, now: NOW },
        );
        const rejected = await dispatchLocalSubmitExtraction(
          {
            workspace: "ws",
            documents: [
              {
                sourcePath: "/tmp/synthetic-budget.pdf",
                legibility: "unclear",
                form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: interestCents }],
              },
            ],
          },
          { root, now: NOW, maxResultBytes: 1 },
        );
        expect(rejected.isError).toBe(true);
        expect(String(payloadOf(rejected).error)).toContain("bounded batch budget");
        const status = payloadOf(
          await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "ws", includeInput: true }, { root, now: NOW }),
        );
        expect(status.revision).toBe(1);
        expect(status.input).not.toHaveProperty("form1099Ints");
        const accepted = await dispatchLocalSubmitExtraction(
          {
            workspace: "ws",
            documents: [
              {
                sourcePath: "/tmp/synthetic-budget.pdf",
                legibility: "clear",
                form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: interestCents }],
              },
            ],
          },
          { root, now: NOW, maxResultBytes: 10_000_000 },
        );
        expect(accepted.isError).toBeUndefined();
        const after = payloadOf(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "ws" }, { root, now: NOW }));
        expect(after.revision).toBe(2);
      }),
      { numRuns: 4 },
    );
  });

  it("allows default no-op flags alongside pdfPages and rejects non-default or invalid flag values", async () => {
    const dir = tempRoot();
    const pdf = await PDFDocument.create();
    pdf.addPage();
    const pdfPath = join(dir, "one-page.pdf");
    writeFileSync(pdfPath, await pdf.save());
    const flagArb = fc
      .record({
        dryRun: fc.option(fc.constant(false), { nil: undefined }),
        includeInput: fc.option(fc.boolean(), { nil: undefined }),
        recursive: fc.option(fc.boolean(), { nil: undefined }),
      })
      .map(({ dryRun, includeInput, recursive }) => ({
        ...(dryRun !== undefined ? { dryRun } : {}),
        ...(includeInput !== undefined ? { includeInput } : {}),
        ...(recursive !== undefined ? { recursive } : {}),
      }));
    await fc.assert(
      fc.asyncProperty(flagArb, async (flags) => {
        const result = await dispatchLocalIngestFiles({ paths: [pdfPath], pdfPages: { mode: "triage" }, ...flags });
        expect(result.isError, result.content[0]?.text).toBeUndefined();
        expect(payloadOf(result).pageCount).toBe(1);
      }),
      { numRuns: 8 },
    );
    const badRecursive = await dispatchLocalIngestFiles({ paths: [pdfPath], pdfPages: { mode: "triage" }, recursive: "yes" });
    expect(badRecursive.isError).toBe(true);
    expect(String(payloadOf(badRecursive).error)).toContain("Invalid recursive");
    const badInclude = await dispatchLocalIngestFiles({ paths: [pdfPath], pdfPages: { mode: "triage" }, includeInput: "yes" });
    expect(badInclude.isError).toBe(true);
    expect(String(payloadOf(badInclude).error)).toContain("Invalid includeInput");
    const trueDryRun = await dispatchLocalIngestFiles({ paths: [pdfPath], pdfPages: { mode: "triage" }, dryRun: true });
    expect(trueDryRun.isError).toBe(true);
    expect(String(payloadOf(trueDryRun).error)).toContain("dryRun cannot be combined with pdfPages");
    const trueByok = await dispatchLocalIngestFiles({ paths: [pdfPath], pdfPages: { mode: "triage" }, useByokAi: true });
    expect(trueByok.isError).toBe(true);
    expect(String(payloadOf(trueByok).error)).toContain("Unexpected tool argument");
  });
});
