import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, describe, expect, it } from "vitest";
import { createStagedSubmit } from "../../src/mcp/submit/batch.js";
import { MAX_ACTIVE_BATCHES, STAGED_BATCHES_DIR } from "../../src/mcp/submit/batch-store.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { startHeadless } from "../helpers/mcp-headless-client.js";
import { MCP_LOCAL_SERVER } from "../helpers/mcp-server.js";

const dirs: string[] = [];

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-batch-persist-")));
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

async function startKillableServer(workspaceDir: string) {
  const child = spawn("bun", [MCP_LOCAL_SERVER, "--tool-mode=full"], {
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

  await request("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "batch-test", version: "1" } });

  async function batchCall(batch: Record<string, unknown>) {
    const res = await request("tools/call", { name: "taxharness_submit_extraction", arguments: { batch } });
    return { payload: JSON.parse(res.content[0].text) as Record<string, unknown>, isError: Boolean(res.isError) };
  }

  async function killHard() {
    child.kill("SIGKILL");
    await exited;
    lines.close();
  }

  async function stopGraceful() {
    child.stdin.end();
    await exited;
    lines.close();
  }

  return { batchCall, killHard, stopGraceful };
}

async function readAllBatchOutput(
  readPage: (offset: number) => Promise<{ payload: Record<string, unknown>; isError: boolean }>,
): Promise<Record<string, unknown>> {
  let offset: number | null = 0;
  let json = "";
  while (offset !== null) {
    const res = await readPage(offset);
    expect(res.isError).toBe(false);
    json += String(res.payload.json);
    offset = res.payload.nextOffset as number | null;
  }
  return JSON.parse(json) as Record<string, unknown>;
}

function parseResult(res: { content: Array<{ text: string }>; isError?: boolean }) {
  return { payload: JSON.parse(res.content[0]?.text ?? "null") as Record<string, unknown>, isError: Boolean(res.isError) };
}

describe("disk-backed staged batch persistence and workspace/draft binding", () => {
  it("recovers mid-batch append and post-finalize read across SIGKILL restarts", { timeout: 30_000 }, async () => {
    const root = tempDir();
    const documentId = makeDocumentId(2, "sigkill-recovery-pdf");

    const firstServer = await startKillableServer(root);
    let token = "";
    try {
      const started = await firstServer.batchCall({ action: "start", documentId, taxYear: 2025, filingStatus: "single", state: "CA" });
      expect(started.isError).toBe(false);
      token = String(started.payload.token);

      const page1 = await firstServer.batchCall({
        action: "append",
        token,
        documents: [makeSummaryPage(documentId, 1, 1, "100.00", "80.00")],
      });
      expect(page1.isError).toBe(false);
      expect(page1.payload).toEqual({ pagesReceived: 1, pagesComplete: 1 });
    } finally {
      await firstServer.killHard();
    }

    const secondServer = await startKillableServer(root);
    try {
      const retryPage1 = await secondServer.batchCall({
        action: "append",
        token,
        documents: [makeSummaryPage(documentId, 1, 1, "100.00", "80.00")],
      });
      expect(retryPage1.isError).toBe(false);
      expect(retryPage1.payload).toEqual({ pagesReceived: 1, pagesComplete: 1 });

      const page2 = await secondServer.batchCall({
        action: "append",
        token,
        documents: [makeLotPage(documentId, 2, "Lot A", "100.00", "80.00")],
      });
      expect(page2.isError).toBe(false);
      expect(page2.payload).toEqual({ pagesReceived: 2, pagesComplete: 2 });

      const finalized = await secondServer.batchCall({ action: "finalize", token });
      expect(finalized.isError).toBe(false);
      expect(finalized.payload).toEqual({ appliedCount: 1, reviewCount: 0, warningCount: 0, resultOffset: 0 });
    } finally {
      await secondServer.killHard();
    }

    const thirdServer = await startKillableServer(root);
    try {
      const merged = await readAllBatchOutput((offset) => thirdServer.batchCall({ action: "read", token, offset }));
      const draft = merged.draft as { state: string; filingStatus: string; capitalLots: Array<{ proceedsCents: number }> };
      expect(draft.state).toBe("CA");
      expect(draft.filingStatus).toBe("single");
      expect(draft.capitalLots).toHaveLength(1);
      expect(draft.capitalLots[0]?.proceedsCents).toBe(10_000);

      const discarded = await thirdServer.batchCall({ action: "discard", token });
      expect(discarded.isError).toBe(false);
      expect(discarded.payload).toEqual({ discarded: true });
      expect(existsSync(join(root, STAGED_BATCHES_DIR, `${token}.json`))).toBe(false);
    } finally {
      await thirdServer.stopGraceful();
    }
  });

  it("preserves batches across graceful stdin EOF disconnect", { timeout: 20_000 }, async () => {
    const root = tempDir();
    const documentId = makeDocumentId(1, "eof-disconnect-pdf");

    const firstServer = await startKillableServer(root);
    const started = await firstServer.batchCall({ action: "start", documentId, taxYear: 2025 });
    const token = String(started.payload.token);
    await firstServer.stopGraceful();

    const secondServer = await startKillableServer(root);
    try {
      const appended = await secondServer.batchCall({
        action: "append",
        token,
        documents: [makeLotPage(documentId, 1, "After EOF", "50.00", "40.00")],
      });
      expect(appended.isError).toBe(false);
      expect(appended.payload).toEqual({ pagesReceived: 1, pagesComplete: 1 });
      const discarded = await secondServer.batchCall({ action: "discard", token });
      expect(discarded.isError).toBe(false);
    } finally {
      await secondServer.stopGraceful();
    }
  });

  it("runs two concurrent staged batches independently without colliding", async () => {
    const root = tempDir();
    const staged = createStagedSubmit({ root });
    const docA = makeDocumentId(1, "concurrent-a");
    const docB = makeDocumentId(1, "concurrent-b");

    const startA = parseResult(await staged.dispatch({ action: "start", documentId: docA, taxYear: 2025, state: "NY" }));
    const startB = parseResult(await staged.dispatch({ action: "start", documentId: docB, taxYear: 2025, state: "TX" }));
    expect(startA.isError).toBe(false);
    expect(startB.isError).toBe(false);
    const tokenA = String(startA.payload.token);
    const tokenB = String(startB.payload.token);
    expect(tokenA).not.toBe(tokenB);

    expect(
      parseResult(
        await staged.dispatch({ action: "append", token: tokenA, documents: [makeLotPage(docA, 1, "Lot NY", "200.00", "100.00")] }),
      ).isError,
    ).toBe(false);
    expect(
      parseResult(
        await staged.dispatch({ action: "append", token: tokenB, documents: [makeLotPage(docB, 1, "Lot TX", "300.00", "150.00")] }),
      ).isError,
    ).toBe(false);

    expect(parseResult(await staged.dispatch({ action: "finalize", token: tokenA })).isError).toBe(false);
    expect(parseResult(await staged.dispatch({ action: "finalize", token: tokenB })).isError).toBe(false);

    const outA = await readAllBatchOutput(async (offset) => parseResult(await staged.dispatch({ action: "read", token: tokenA, offset })));
    const outB = await readAllBatchOutput(async (offset) => parseResult(await staged.dispatch({ action: "read", token: tokenB, offset })));

    expect((outA.draft as { state: string; capitalLots: Array<{ proceedsCents: number }> }).state).toBe("NY");
    expect((outA.draft as { capitalLots: Array<{ proceedsCents: number }> }).capitalLots[0]?.proceedsCents).toBe(20_000);
    expect((outB.draft as { state: string; capitalLots: Array<{ proceedsCents: number }> }).state).toBe("TX");
    expect((outB.draft as { capitalLots: Array<{ proceedsCents: number }> }).capitalLots[0]?.proceedsCents).toBe(30_000);

    expect(parseResult(await staged.dispatch({ action: "discard", token: tokenA })).payload).toEqual({ discarded: true });
    expect(parseResult(await staged.dispatch({ action: "read", token: tokenA, offset: 0 })).isError).toBe(true);
    expect(parseResult(await staged.dispatch({ action: "read", token: tokenB, offset: 0 })).isError).toBe(false);
  });

  it("merges workspace or inline draft on finalize and rejects supplying both", { timeout: 20_000 }, async () => {
    const dir = tempDir();
    const calls: string[] = [];
    const client = await startHeadless(dir, calls);
    const documentId = makeDocumentId(2, "workspace-merge-pdf");
    try {
      const opened = await client.call("taxharness_workspace_open", {
        workspace: "joint-return",
        input: {
          taxYear: 2025,
          filingStatus: "mfj",
          state: "CA",
          roundingMode: "cents",
          w2s: [
            { id: "w2-1", owner: "primary", employer: "Existing Employer", box1WagesCents: 90_000_00, box2FedWithheldCents: 12_000_00 },
          ],
        },
      });
      expect(opened.revision).toBe(1);

      const bothErr = await client.error("taxharness_submit_extraction", {
        batch: { action: "start", documentId, workspace: "joint-return", draft: { taxYear: 2025, filingStatus: "mfj", state: "CA" } },
      });
      expect(String(bothErr.error)).toContain("not both");

      const startedWs = await client.call("taxharness_submit_extraction", {
        batch: { action: "start", documentId, workspace: "joint-return", includeInput: true },
      });
      const wsToken = String(startedWs.token);

      await client.call("taxharness_submit_extraction", {
        batch: { action: "append", token: wsToken, documents: [makeSummaryPage(documentId, 1, 1, "150.00", "100.00")] },
      });
      await client.call("taxharness_submit_extraction", {
        batch: { action: "append", token: wsToken, documents: [makeLotPage(documentId, 2, "Broker Lot", "150.00", "100.00")] },
      });
      const finalizedWs = await client.call("taxharness_submit_extraction", { batch: { action: "finalize", token: wsToken } });
      expect(finalizedWs.appliedCount).toBe(1);
      expect(finalizedWs.workspace).toBe("joint-return");
      expect(finalizedWs.revision).toBe(2);

      const mergedWs = await readAllBatchOutput(async (offset) => ({
        payload: await client.call("taxharness_submit_extraction", { batch: { action: "read", token: wsToken, offset } }),
        isError: false,
      }));
      const wsDraft = mergedWs.draft as { w2s: unknown[]; capitalLots: unknown[]; state: string; filingStatus: string };
      expect(wsDraft.state).toBe("CA");
      expect(wsDraft.filingStatus).toBe("mfj");
      expect(wsDraft.w2s).toHaveLength(1);
      expect(wsDraft.capitalLots).toHaveLength(1);

      const statusAfter = await client.call("taxharness_workspace_status", { workspace: "joint-return", includeInput: true });
      expect(statusAfter.revision).toBe(2);
      const afterInput = typeof statusAfter.input === "object" && statusAfter.input !== null ? statusAfter.input : {};
      expect("capitalLots" in afterInput && Array.isArray(afterInput.capitalLots) ? afterInput.capitalLots : []).toHaveLength(1);

      const startedDraft = await client.call("taxharness_submit_extraction", {
        batch: {
          action: "start",
          documentId,
          draft: {
            taxYear: 2025,
            filingStatus: "single",
            state: "WA",
            roundingMode: "cents",
            w2s: [
              { id: "w2-inline", owner: "primary", employer: "Inline Employer", box1WagesCents: 60_000_00, box2FedWithheldCents: 8_000_00 },
            ],
          },
        },
      });
      const draftToken = String(startedDraft.token);
      await client.call("taxharness_submit_extraction", {
        batch: { action: "append", token: draftToken, documents: [makeSummaryPage(documentId, 1, 1, "250.00", "200.00")] },
      });
      await client.call("taxharness_submit_extraction", {
        batch: { action: "append", token: draftToken, documents: [makeLotPage(documentId, 2, "Inline Lot", "250.00", "200.00")] },
      });
      await client.call("taxharness_submit_extraction", { batch: { action: "finalize", token: draftToken } });
      const mergedInline = await readAllBatchOutput(async (offset) => ({
        payload: await client.call("taxharness_submit_extraction", { batch: { action: "read", token: draftToken, offset } }),
        isError: false,
      }));
      const inlineDraft = mergedInline.draft as { w2s: unknown[]; capitalLots: unknown[]; state: string };
      expect(inlineDraft.state).toBe("WA");
      expect(inlineDraft.w2s).toHaveLength(1);
      expect(inlineDraft.capitalLots).toHaveLength(1);
    } finally {
      await client.stop();
    }
  });

  it("sweeps expired batches after 30 minutes and enforces active batch cap", async () => {
    const root = tempDir();
    let nowMs = 1_700_000_000_000;
    const staged = createStagedSubmit({ root, now: () => nowMs });
    const docId = makeDocumentId(1, "ttl-and-cap");
    const tokens: string[] = [];

    for (let i = 0; i < MAX_ACTIVE_BATCHES; i += 1) {
      const started = parseResult(await staged.dispatch({ action: "start", documentId: docId, taxYear: 2025 }));
      expect(started.isError).toBe(false);
      tokens.push(String(started.payload.token));
    }

    const capped = parseResult(await staged.dispatch({ action: "start", documentId: docId, taxYear: 2025 }));
    expect(capped.isError).toBe(true);
    expect(String(capped.payload.error)).toContain("Too many active staged batches");

    nowMs += 30 * 60 * 1000 + 1;

    const expiredRead = parseResult(await staged.dispatch({ action: "discard", token: tokens[0] }));
    expect(expiredRead.isError).toBe(true);
    expect(String(expiredRead.payload.error)).toBe("Batch not found or expired.");

    const remainingAfterDiscard = readdirSync(join(root, STAGED_BATCHES_DIR)).filter((name) => name.endsWith(".json"));
    expect(remainingAfterDiscard).not.toContain(`${tokens[0]}.json`);
    expect(remainingAfterDiscard).toHaveLength(0);

    const afterExpiry = parseResult(await staged.dispatch({ action: "start", documentId: docId, taxYear: 2025 }));
    expect(afterExpiry.isError).toBe(false);

    const remainingAfterStart = readdirSync(join(root, STAGED_BATCHES_DIR)).filter((name) => name.endsWith(".json"));
    expect(remainingAfterStart).toEqual([`${String(afterExpiry.payload.token)}.json`]);
  });

  it("enforces directory and file permissions, rejects symlinks, and rejects traversal tokens", async () => {
    const root = tempDir();
    const staged = createStagedSubmit({ root });
    const docId = makeDocumentId(1, "security-checks");

    const started = parseResult(await staged.dispatch({ action: "start", documentId: docId, taxYear: 2025 }));
    expect(started.isError).toBe(false);
    const token = String(started.payload.token);
    const batchesDir = join(root, STAGED_BATCHES_DIR);
    const batchFile = join(batchesDir, `${token}.json`);

    expect(statSync(batchesDir).mode & 0o777).toBe(0o700);
    expect(statSync(batchFile).mode & 0o777).toBe(0o600);

    const traversal = parseResult(await staged.dispatch({ action: "discard", token: "../escape" }));
    expect(traversal.isError).toBe(true);

    const target = join(root, "outside.json");
    writeFileSync(target, "{}");
    const symToken = randomUUID();
    symlinkSync(target, join(batchesDir, `${symToken}.json`));
    const symRead = parseResult(await staged.dispatch({ action: "read", token: symToken, offset: 0 }));
    expect(symRead.isError).toBe(true);
    expect(String(symRead.payload.error)).toContain("Symlink rejected");

    const missingWs = parseResult(await staged.dispatch({ action: "start", documentId: docId, workspace: "does-not-exist" }));
    expect(missingWs.isError).toBe(false);
    const missingToken = String(missingWs.payload.token);
    await staged.dispatch({ action: "append", token: missingToken, documents: [makeLotPage(docId, 1, "Lot", "10.00", "5.00")] });
    const finalizeMissing = parseResult(await staged.dispatch({ action: "finalize", token: missingToken }));
    expect(finalizeMissing.isError).toBe(true);
    expect(String(finalizeMissing.payload.error)).toContain("Workspace not found");

    const opened = await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      { workspace: "ws-direct", taxYear: 2025, filingStatus: "single", state: "CO" },
      { root },
    );
    expect(opened.isError).toBeFalsy();
  });
});

describe("staged batch corruption cleanup", () => {
  it("removes corrupt batch files so they never linger or hold slots", async () => {
    const root = tempDir();
    const staged = createStagedSubmit({ root });
    const started = parseResult(await staged.dispatch({ action: "start", documentId: makeDocumentId(1, "corrupt-cleanup") }));
    expect(started.isError).toBe(false);
    const batchesDir = join(root, STAGED_BATCHES_DIR);
    const corruptToken = randomUUID();
    writeFileSync(join(batchesDir, `${corruptToken}.json`), "{not json", { mode: 0o600 });
    const next = parseResult(await staged.dispatch({ action: "start", documentId: makeDocumentId(1, "corrupt-cleanup-2") }));
    expect(next.isError).toBe(false);
    expect(existsSync(join(batchesDir, `${corruptToken}.json`))).toBe(false);
    expect(readdirSync(batchesDir).filter((name) => name.endsWith(".json"))).toHaveLength(2);
  });
});

describe("staged batch expectedRevision, finalizing lease, and concurrent start limits", () => {
  it("enforces expectedRevision on workspace-bound finalize and leaves workspace unchanged on conflict", async () => {
    const root = tempDir();
    const staged = createStagedSubmit({ root });
    const docId = makeDocumentId(1, "expected-rev-conflict");
    const opened = await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      {
        workspace: "ws-rev-guard",
        input: {
          taxYear: 2025,
          filingStatus: "single",
          state: "CA",
          roundingMode: "cents",
          w2s: [{ id: "w2-1", owner: "primary", employer: "Co", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 }],
        },
      },
      { root },
    );
    expect(opened.isError).toBeFalsy();

    const started = parseResult(
      await staged.dispatch({ action: "start", documentId: docId, workspace: "ws-rev-guard", expectedRevision: 1 }),
    );
    expect(started.isError).toBe(false);
    const token = String(started.payload.token);
    expect(
      parseResult(await staged.dispatch({ action: "append", token, documents: [makeLotPage(docId, 1, "Lot 1", "100.00", "50.00")] }))
        .isError,
    ).toBe(false);

    const patched = await dispatchWorkspaceTool(
      "taxharness_workspace_patch",
      {
        workspace: "ws-rev-guard",
        expectedRevision: 1,
        operations: [{ op: "update", collection: "w2s", id: "w2-1", changes: { box1WagesCents: 5_100_000 } }],
      },
      { root },
    );
    expect(patched.isError).toBeFalsy();

    const conflict = parseResult(await staged.dispatch({ action: "finalize", token }));
    expect(conflict.isError).toBe(true);
    expect(conflict.payload.conflict).toBe(true);
    expect(conflict.payload.revision).toBe(2);

    const retryOk = parseResult(await staged.dispatch({ action: "finalize", token, expectedRevision: 2 }));
    expect(retryOk.isError).toBe(false);
    expect(retryOk.payload.workspace).toBe("ws-rev-guard");
    expect(retryOk.payload.revision).toBe(3);
  });

  it("blocks concurrent finalize, append, and discard while finalizing lease is active and recovers after lease expiry", async () => {
    const root = tempDir();
    let nowMs = 1_700_000_000_000;
    const staged = createStagedSubmit({ root, now: () => nowMs });
    const docId = makeDocumentId(1, "finalizing-lease-test");
    const started = parseResult(await staged.dispatch({ action: "start", documentId: docId, taxYear: 2025, state: "CA" }));
    expect(started.isError).toBe(false);
    const token = String(started.payload.token);
    expect(
      parseResult(await staged.dispatch({ action: "append", token, documents: [makeLotPage(docId, 1, "Lot L", "100.00", "60.00")] }))
        .isError,
    ).toBe(false);

    const batchesDir = join(root, STAGED_BATCHES_DIR);
    const persisted: unknown = JSON.parse(readFileSync(join(batchesDir, `${token}.json`), "utf8"));
    if (typeof persisted !== "object" || persisted === null || Array.isArray(persisted)) throw new Error("Expected persisted batch object");
    writeFileSync(
      join(batchesDir, `${token}.json`),
      JSON.stringify({ ...persisted, finalizing: { id: "in-flight-lease", expiresAt: nowMs + 60_000 } }),
      { mode: 0o600 },
    );

    const finBusy = parseResult(await staged.dispatch({ action: "finalize", token }));
    expect(finBusy.isError).toBe(true);
    expect(finBusy.payload.busy).toBe(true);

    const discardBusy = parseResult(await staged.dispatch({ action: "discard", token }));
    expect(discardBusy.isError).toBe(true);
    expect(discardBusy.payload.busy).toBe(true);

    const appendBusy = parseResult(
      await staged.dispatch({ action: "append", token, documents: [makeLotPage(docId, 1, "Lot L", "100.00", "60.00")] }),
    );
    expect(appendBusy.isError).toBe(true);
    expect(appendBusy.payload.busy).toBe(true);

    nowMs += 60_001;
    const recovered = parseResult(await staged.dispatch({ action: "finalize", token }));
    expect(recovered.isError).toBe(false);
    expect(recovered.payload.appliedCount).toBe(1);
  });

  it("enforces MAX_ACTIVE_BATCHES strictly under concurrent start calls", async () => {
    const root = tempDir();
    const staged = createStagedSubmit({ root });
    const docId = makeDocumentId(1, "concurrent-start-cap");
    const attempts = await Promise.all(
      Array.from({ length: MAX_ACTIVE_BATCHES + 8 }, () =>
        staged.dispatch({ action: "start", documentId: docId, taxYear: 2025 }).then(parseResult),
      ),
    );
    const succeeded = attempts.filter((r) => !r.isError);
    const rejected = attempts.filter((r) => r.isError);
    expect(succeeded).toHaveLength(MAX_ACTIVE_BATCHES);
    expect(rejected).toHaveLength(8);
    const files = readdirSync(join(root, STAGED_BATCHES_DIR)).filter((name) => name.endsWith(".json"));
    expect(files).toHaveLength(MAX_ACTIVE_BATCHES);
  });
});

it("retains uncertainty from either fragment of a split broker page", async () => {
  for (const flagged of [-1, 0, 1]) {
    const { dispatch } = createStagedSubmit({ root: tempDir() });
    const documentId = makeDocumentId(1, "uncertain");
    const { token } = parseResult(await dispatch({ action: "start", documentId, taxYear: 2025 })).payload;
    for (const fragmentIndex of [0, 1]) {
      const doc = {
        ...makeLotPage(documentId, 1, `Lot ${fragmentIndex}`, "100", "80"),
        fragmentIndex,
        complete: fragmentIndex === 1,
        uncertainFields: fragmentIndex === flagged ? ["proceeds"] : [],
      };
      expect(parseResult(await dispatch({ action: "append", token, documents: [doc] })).isError).toBe(false);
    }
    const done = parseResult(await dispatch({ action: "finalize", token }));
    expect(done.payload.reviewCount).toBe(flagged === -1 ? 0 : 1);
  }
});
