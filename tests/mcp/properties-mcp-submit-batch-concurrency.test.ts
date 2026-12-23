import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, describe, expect, it } from "vitest";
import { createStagedSubmit } from "../../src/mcp/submit/batch.js";
import { STAGED_BATCHES_DIR, withBatchLockAsync } from "../../src/mcp/submit/batch-store.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { isRecord } from "../../src/workspace/fs-safe.js";
import { WorkspaceBusyError, withFileLockAsync } from "../../src/workspace/lock.js";
import { MCP_LOCAL_SERVER } from "../helpers/mcp-server.js";

const dirs: string[] = [];

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-batch-conc-")));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeDocumentId(pageCount: number, seed: string): string {
  return `taxharness-pdf-v1:${pageCount}:${createHash("sha256").update(seed).digest("hex")}`;
}

function makeLotPage(documentId: string, pageNumber: number, description: string, proceeds: string, basis: string) {
  return {
    documentId,
    pageNumber,
    taxYear: 2025,
    capitalLots: [
      {
        source: "1099-b",
        payerOrEmployerName: "Synthetic Broker",
        term: "short",
        covered: false,
        form8949Box: "B",
        description,
        proceeds,
        basis,
      },
    ],
  };
}

function makeSummaryPage(documentId: string, pageNumber: number, rowCount: number, proceeds: string, basis: string) {
  return {
    documentId,
    pageNumber,
    taxYear: 2025,
    form1099BSummaries: [
      {
        source: "1099-b",
        payerOrEmployerName: "Synthetic Broker",
        term: "short",
        covered: false,
        form8949Box: "B",
        rowCount,
        proceeds,
        basis,
      },
    ],
  };
}

function parseResult(res: { content: Array<{ text: string }>; isError?: boolean }) {
  const payload: unknown = JSON.parse(res.content[0]?.text ?? "null");
  if (!isRecord(payload)) throw new Error("Expected an MCP result object");
  return { payload, isError: Boolean(res.isError) };
}

async function startStdioServer(workspaceDir: string) {
  const child = spawn("bun", [MCP_LOCAL_SERVER], {
    cwd: process.cwd(),
    env: { PATH: process.env.PATH, HOME: workspaceDir, TMPDIR: workspaceDir, TAXHARNESS_WORKSPACE_DIR: workspaceDir },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const lines = createInterface({ input: child.stdout });
  const reader = lines[Symbol.asyncIterator]();
  const exited = new Promise<void>((done) => child.once("close", () => done()));
  child.stderr.resume();
  let lastId = 0;

  async function request(method: string, params: Record<string, unknown>) {
    const id = ++lastId;
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    const next = await reader.next();
    if (next.done) throw new Error("MCP server closed before replying");
    return JSON.parse(next.value).result;
  }

  await request("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "batch-conc", version: "1" } });

  async function toolCall(name: string, args: Record<string, unknown>) {
    const res = await request("tools/call", { name, arguments: args });
    return parseResult(res);
  }

  async function batchCall(batch: Record<string, unknown>) {
    return toolCall("taxharness_submit_extraction", { batch });
  }

  async function stopGraceful() {
    child.stdin.end();
    await exited;
    lines.close();
  }

  return { toolCall, batchCall, stopGraceful };
}

describe("staged batch async lock and multi-process concurrency", () => {
  it("rejects expectedRevision on start or finalize when workspace is absent", async () => {
    const root = tempDir();
    const staged = createStagedSubmit({ root });
    const docId = makeDocumentId(1, "expected-rev-no-ws");

    const startErr = parseResult(await staged.dispatch({ action: "start", documentId: docId, taxYear: 2025, expectedRevision: 1 }));
    expect(startErr.isError).toBe(true);
    expect(String(startErr.payload.error)).toContain("expectedRevision requires workspace");

    const started = parseResult(await staged.dispatch({ action: "start", documentId: docId, taxYear: 2025 }));
    expect(started.isError).toBe(false);
    const token = String(started.payload.token);
    expect(
      parseResult(await staged.dispatch({ action: "append", token, documents: [makeLotPage(docId, 1, "Lot No WS", "100.00", "50.00")] }))
        .isError,
    ).toBe(false);

    const finErr = parseResult(await staged.dispatch({ action: "finalize", token, expectedRevision: 1 }));
    expect(finErr.isError).toBe(true);
    expect(String(finErr.payload.error)).toContain("expectedRevision requires workspace");

    const retryOk = parseResult(await staged.dispatch({ action: "finalize", token }));
    expect(retryOk.isError).toBe(false);
    expect(retryOk.payload.appliedCount).toBe(1);
  });

  it("holds withFileLockAsync across async awaits and releases on completion or error", async () => {
    const root = tempDir();
    const lockPath = join(root, ".async-test.lock");

    const value = await withFileLockAsync(lockPath, async () => {
      expect(existsSync(lockPath)).toBe(true);
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
      expect(existsSync(lockPath)).toBe(true);
      return "ok";
    });
    expect(value).toBe("ok");
    expect(existsSync(lockPath)).toBe(false);

    await expect(
      withFileLockAsync(lockPath, async () => {
        expect(existsSync(lockPath)).toBe(true);
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(existsSync(lockPath)).toBe(false);

    let releaseHolder: (() => void) | undefined;
    const holderReady = new Promise<void>((resolveReady) => {
      releaseHolder = resolveReady;
    });
    const held = withFileLockAsync(lockPath, async () => {
      await holderReady;
    });
    await expect(withFileLockAsync(lockPath, async () => "contender")).rejects.toThrow(WorkspaceBusyError);
    releaseHolder?.();
    await held;
    expect(existsSync(lockPath)).toBe(false);
  });

  it("blocks discard with busy error while async batch lock is held and preserves batch for finalize", async () => {
    const root = tempDir();
    const staged = createStagedSubmit({ root });
    const docId = makeDocumentId(1, "discard-while-locked");
    const opened = await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      { workspace: "ws-discard-lock", taxYear: 2025, filingStatus: "single", state: "CA" },
      { root },
    );
    expect(opened.isError).toBeFalsy();

    const started = parseResult(await staged.dispatch({ action: "start", documentId: docId, workspace: "ws-discard-lock" }));
    expect(started.isError).toBe(false);
    const token = String(started.payload.token);
    expect(
      parseResult(await staged.dispatch({ action: "append", token, documents: [makeLotPage(docId, 1, "Locked Lot", "120.00", "70.00")] }))
        .isError,
    ).toBe(false);

    const batchesDir = join(root, STAGED_BATCHES_DIR);
    let releaseLock: (() => void) | undefined;
    const lockGate = new Promise<void>((resolveGate) => {
      releaseLock = resolveGate;
    });
    const holder = withBatchLockAsync(batchesDir, token, async () => {
      await lockGate;
    });

    const discardWhileLocked = parseResult(await staged.dispatch({ action: "discard", token }));
    expect(discardWhileLocked.isError).toBe(true);
    expect(discardWhileLocked.payload.busy).toBe(true);
    expect(existsSync(join(batchesDir, `${token}.json`))).toBe(true);

    releaseLock?.();
    await holder;

    const finalized = parseResult(await staged.dispatch({ action: "finalize", token }));
    expect(finalized.isError).toBe(false);
    expect(finalized.payload.workspace).toBe("ws-discard-lock");
    expect(finalized.payload.revision).toBe(2);
  });

  it("commits workspace revision across multi-process stdio servers and runs extraction only once under parallel finalize", {
    timeout: 30_000,
  }, async () => {
    const root = tempDir();
    const documentId = makeDocumentId(2, "parallel-stdio-finalize");
    const serverA = await startStdioServer(root);
    const serverB = await startStdioServer(root);
    try {
      const opened = await serverA.toolCall("taxharness_workspace_open", {
        workspace: "ws-parallel",
        input: {
          taxYear: 2025,
          filingStatus: "single",
          state: "CA",
          roundingMode: "cents",
          w2s: [{ id: "w2-p1", owner: "primary", employer: "Parallel Corp", box1WagesCents: 7_500_000, box2FedWithheldCents: 900_000 }],
        },
      });
      expect(opened.isError).toBe(false);
      expect(opened.payload.revision).toBe(1);

      const started = await serverA.batchCall({ action: "start", documentId, workspace: "ws-parallel", expectedRevision: 1 });
      expect(started.isError).toBe(false);
      const token = String(started.payload.token);

      const page1 = await serverA.batchCall({
        action: "append",
        token,
        documents: [makeSummaryPage(documentId, 1, 1, "200.00", "120.00")],
      });
      expect(page1.isError).toBe(false);

      const page2 = await serverB.batchCall({
        action: "append",
        token,
        documents: [makeLotPage(documentId, 2, "Parallel Lot", "200.00", "120.00")],
      });
      expect(page2.isError).toBe(false);

      const [finA, finB] = await Promise.all([
        serverA.batchCall({ action: "finalize", token }),
        serverB.batchCall({ action: "finalize", token }),
      ]);

      const winners = [finA, finB].filter((res) => !res.isError);
      const losers = [finA, finB].filter((res) => res.isError);
      expect(winners).toHaveLength(1);
      expect(losers).toHaveLength(1);

      expect(winners[0]?.payload.workspace).toBe("ws-parallel");
      expect(winners[0]?.payload.revision).toBe(2);
      expect(winners[0]?.payload.appliedCount).toBe(1);

      const loserPayload = losers[0]?.payload ?? {};
      const loserHandled = loserPayload.busy === true || String(loserPayload.error).includes("Batch already finalized");
      expect(loserHandled).toBe(true);

      const status = await serverB.toolCall("taxharness_workspace_status", { workspace: "ws-parallel", includeInput: true });
      expect(status.isError).toBe(false);
      expect(status.payload.revision).toBe(2);
      const statusInput = typeof status.payload.input === "object" && status.payload.input !== null ? status.payload.input : {};
      const lots = "capitalLots" in statusInput && Array.isArray(statusInput.capitalLots) ? statusInput.capitalLots : [];
      expect(lots).toHaveLength(1);
      const workspace = "ws-parallel";
      expect((await serverA.toolCall("taxharness_workspace_undo", { workspace })).payload.revision).toBe(1);
      const undone = await serverB.toolCall("taxharness_workspace_status", { workspace, includeInput: true });
      expect(undone.payload.input).toMatchObject({ w2s: [{ employer: "Parallel Corp" }] });
      expect(undone.payload.input).not.toHaveProperty("capitalLots.0");
      expect((await serverB.toolCall("taxharness_workspace_redo", { workspace })).payload.revision).toBe(2);
      const restored = await serverA.toolCall("taxharness_workspace_status", { workspace, includeInput: true });
      expect(restored.payload.input).toEqual(status.payload.input);
    } finally {
      await Promise.all([serverA.stopGraceful(), serverB.stopGraceful()]);
    }
  });
});
