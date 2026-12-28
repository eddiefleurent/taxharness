import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { createStdioToolDispatcher, translateStdioStoreError } from "../../src/mcp/stdio-dispatch.js";
import { loadWorkspaceState } from "../../src/mcp/workspace/binding.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { WORKSPACE_COMMIT_JOURNAL_FILE } from "../../src/workspace/commit-journal.js";
import { WorkspaceBusyError, WorkspaceConflictError, withFileLockAsync } from "../../src/workspace/lock.js";
import { readWorkspaceSidecar } from "../../src/workspace/sidecar-store.js";

const roots: string[] = [];
const NOW = () => "2026-05-01T00:00:00.000Z";
const LOCK_FILE = ".lock";
const EXPECTED_BUSY_MESSAGE = "Workspace is busy with another write; retry shortly.";
const EXPECTED_CONFLICT_MESSAGE = "Workspace changed concurrently; read status and retry.";

const SAMPLE_CSV = [
  "Account,Security Description,Symbol,CUSIP,Date Acquired,Date Sold,Proceeds,Cost Basis,Wash Sale Loss Disallowed,Term,Covered",
  'ACCT-1,"Fund Alpha",FAAA,000001000,2024-01-10,2025-02-01,$200.00,$100.00,--,Long Term,Yes',
].join("\n");

const SAMPLE_W2_DOC = {
  sourcePath: "/tmp/synthetic-w2.pdf",
  w2s: [{ payerOrEmployerName: "Synthetic Payroll", box1Wages: "80,000.00", box2FedWithheld: "10,000.00" }],
};

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-stdio-busy-")));
  roots.push(root);
  return root;
}

function parseOutcome(outcome: Awaited<ReturnType<ReturnType<typeof createStdioToolDispatcher>>>): {
  isError: boolean;
  payload: Record<string, unknown>;
} {
  expect(outcome.kind).toBe("result");
  if (outcome.kind !== "result") throw new Error("Expected result outcome");
  const result = outcome.result as { isError?: boolean; content: Array<{ text: string }> };
  return { isError: Boolean(result.isError), payload: JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown> };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("stdio dispatcher store busy and conflict error translation", () => {
  it("returns retryable busy flags for all six non-workspace tools and both control tools under contested recovery", async () => {
    const root = tempRoot();
    const csvPath = join(root, "lots.csv");
    const outDir = join(root, "packet-out");
    writeFileSync(csvPath, SAMPLE_CSV);
    mkdirSync(outDir);

    const previous = process.env.TAXHARNESS_WORKSPACE_DIR;
    process.env.TAXHARNESS_WORKSPACE_DIR = root;
    try {
      const opened = await dispatchWorkspaceTool(
        "taxharness_workspace_open",
        { workspace: "ws", input: { taxYear: 2025, filingStatus: "single", state: "CA", roundingMode: "cents" } },
        { root, now: NOW },
      );
      expect(opened.isError).toBeFalsy();

      const wsDir = join(root, "ws");
      writeFileSync(join(wsDir, WORKSPACE_COMMIT_JOURNAL_FILE), JSON.stringify({ schemaVersion: 1 }));

      const tools = new Map(resolveStdioTools(true).map((tool) => [tool.name, tool]));
      const dispatcher = createStdioToolDispatcher(true, tools);

      const cases: ReadonlyArray<{ name: string; args: Record<string, unknown> }> = [
        { name: "taxharness_calculate", args: { workspace: "ws" } },
        { name: "taxharness_diff_returns", args: { before: { workspace: "ws" }, after: { workspace: "ws" } } },
        { name: "taxharness_check_gaps", args: { workspace: "ws" } },
        { name: "taxharness_ingest_files", args: { workspace: "ws", paths: [csvPath] } },
        { name: "taxharness_submit_extraction", args: { workspace: "ws", documents: [SAMPLE_W2_DOC] } },
        { name: "taxharness_filing_packet", args: { workspace: "ws", outputDir: outDir } },
        { name: "taxharness_workspace_status", args: { workspace: "ws" } },
        { name: "taxharness_interview", args: { workspace: "ws" } },
      ];

      await withFileLockAsync(join(wsDir, LOCK_FILE), async () => {
        for (const testCase of cases) {
          const { isError, payload } = parseOutcome(await dispatcher(testCase.name, testCase.args));
          expect(isError, testCase.name).toBe(true);
          expect(payload, testCase.name).toEqual({ error: EXPECTED_BUSY_MESSAGE, conflict: false, busy: true, storage: false });
        }
      });
    } finally {
      if (previous === undefined) delete process.env.TAXHARNESS_WORKSPACE_DIR;
      else process.env.TAXHARNESS_WORKSPACE_DIR = previous;
    }
  });

  it("translates WorkspaceConflictError and WorkspaceBusyError while preserving generic fallbacks for non-store errors", () => {
    const conflict = translateStdioStoreError(new WorkspaceConflictError("changed"), "Local tool failed.");
    expect(conflict.isError).toBe(true);
    expect(JSON.parse(conflict.content[0]?.text ?? "{}")).toEqual({
      error: EXPECTED_CONFLICT_MESSAGE,
      conflict: true,
      busy: false,
      storage: false,
    });

    const busy = translateStdioStoreError(new WorkspaceBusyError("locked"), "Local tool failed.");
    expect(busy.isError).toBe(true);
    expect(JSON.parse(busy.content[0]?.text ?? "{}")).toEqual({
      error: EXPECTED_BUSY_MESSAGE,
      conflict: false,
      busy: true,
      storage: false,
    });

    const permissionErr = Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    const fallbacks = [
      "Local ingest tool failed.",
      "Local submit extraction tool failed.",
      "Local filing packet tool failed.",
      "Local tool failed.",
      "Local interview tool failed.",
      "Could not read the local input.",
    ];
    for (const fallback of fallbacks) {
      for (const err of [new Error("unexpected internal detail"), permissionErr]) {
        const result = translateStdioStoreError(err, fallback);
        expect(result.isError).toBe(true);
        const payload = JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
        expect(payload).toEqual({ error: fallback });
        expect(payload.busy).toBeUndefined();
        expect(payload.conflict).toBeUndefined();
        expect(payload.storage).toBeUndefined();
      }
    }
  });

  it("keeps non-store local input failures free of busy or storage flags in the stdio dispatcher", async () => {
    const root = tempRoot();
    const missingInput = join(root, "does-not-exist.json");
    const tools = new Map(resolveStdioTools(true).map((tool) => [tool.name, tool]));
    const dispatcher = createStdioToolDispatcher(true, tools);

    const nonStoreCases: ReadonlyArray<{ name: string; args: Record<string, unknown> }> = [
      { name: "taxharness_calculate", args: { inputPath: missingInput } },
      { name: "taxharness_check_gaps", args: { inputPath: missingInput } },
      { name: "taxharness_filing_packet", args: { inputPath: missingInput, outputDir: root } },
    ];

    for (const testCase of nonStoreCases) {
      const { isError, payload } = parseOutcome(await dispatcher(testCase.name, testCase.args));
      expect(isError, testCase.name).toBe(true);
      expect(typeof payload.error, testCase.name).toBe("string");
      expect(payload.busy, testCase.name).not.toBe(true);
      expect(payload.conflict, testCase.name).not.toBe(true);
      expect(payload.storage, testCase.name).not.toBe(true);
    }
  });

  it("preserves WorkspaceBusyError throwing behavior in loadWorkspaceState and readWorkspaceSidecar", async () => {
    const root = tempRoot();
    const opened = await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      { workspace: "ws", input: { taxYear: 2025, filingStatus: "single", state: "CA", roundingMode: "cents" } },
      { root, now: NOW },
    );
    expect(opened.isError).toBeFalsy();

    const wsDir = join(root, "ws");
    writeFileSync(join(wsDir, WORKSPACE_COMMIT_JOURNAL_FILE), JSON.stringify({ schemaVersion: 1 }));

    await withFileLockAsync(join(wsDir, LOCK_FILE), async () => {
      expect(() => loadWorkspaceState("ws", root)).toThrow(WorkspaceBusyError);
      expect(() => readWorkspaceSidecar({ dir: wsDir, id: "ws" })).toThrow(WorkspaceBusyError);
    });
  });
});
