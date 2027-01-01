import { type ChildProcess, spawn } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { writeBytesExclusive, writePdfExclusive } from "../../src/mcp/io/local-fs.js";
import { planSidecarReconciliation } from "../../src/mcp/workspace/sidecar.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { createApp } from "../../src/server/app.js";
import { isRecord } from "../../src/workspace/fs-safe.js";
import { createHousehold, createHubReturn, deleteHubReturn, hubWorkspaceRef, readHubIndexAt } from "../../src/workspace/hub.js";
import { WorkspaceBusyError } from "../../src/workspace/lock.js";
import { appendRevision, readRevision } from "../../src/workspace/revisions.js";
import { readWorkspaceSidecar, SIDECAR_FILE, writeWorkspaceSidecarUnlocked } from "../../src/workspace/sidecar-store.js";
import { readHead, withWorkspaceLock } from "../../src/workspace/store.js";

const app = createApp();
const LOOPBACK = { host: "127.0.0.1:8787", "x-taxharness-request": "1" };
const NOW = "2026-03-01T12:00:00.000Z";
const DIGEST = "a".repeat(64);
const CONTENT_HASH = "b".repeat(64);

const roots: string[] = [];
const children: ChildProcess[] = [];

function tempRoot(): string {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-commit-prim-")));
  roots.push(base);
  return join(base, "workspaces");
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  child.kill("SIGKILL");
  await closed;
}

async function spawnSleeper(): Promise<{ child: ChildProcess; pid: number }> {
  const child = spawn(process.execPath, ["-e", 'process.stdout.write("READY"); setInterval(() => {}, 10_000);'], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  await new Promise<void>((resolve, reject) => {
    child.stdout?.once("data", () => resolve());
    child.once("error", reject);
    child.once("exit", (code) => reject(new Error(`sleeper exited early: ${String(code)}`)));
  });
  if (typeof child.pid !== "number") throw new Error("Child missing pid");
  return { child, pid: child.pid };
}

async function deadPid(): Promise<number> {
  const { child, pid } = await spawnSleeper();
  await stopChild(child);
  return pid;
}

afterEach(async () => {
  await Promise.all(children.map((child) => stopChild(child)));
  children.length = 0;
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.length = 0;
});

async function callApi(root: string, method: string, path: string, body?: unknown) {
  const init: RequestInit = {
    method,
    headers: { ...LOOPBACK, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  };
  const response = await app.request(path, init, { TAXHARNESS_HUB_ROOT: root });
  const payload: unknown = await response.json();
  if (!isRecord(payload)) throw new Error("Expected JSON object");
  return { status: response.status, payload };
}

const controlCharArb = fc.oneof(
  fc.integer({ min: 0x00, max: 0x1f }).map((code) => String.fromCharCode(code)),
  fc.constant("\u007f"),
);

const sampleInput = (wagesCents: number, withScheduleA = true): Record<string, unknown> => ({
  taxYear: 2025,
  filingStatus: "single",
  state: "TX",
  w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
  ...(withScheduleA ? { scheduleA: { mortgageInterestCents: 1_200_000 } } : {}),
});

describe("Unified workspace commit primitives and validate-before-mutate", () => {
  it("preserves resolvedUnreadPages confirmations, submittedProvenance, and runs sidecar cleanup on handleHubPatch", async () => {
    const root = tempRoot();
    const initialInput = { ...sampleInput(5_000_000, true), unreadPages: [{ document: 0, page: 2, reason: "timeout" }] };
    const created = await callApi(root, "POST", "/api/hub/workspaces", {
      householdLabel: "Shared Home",
      taxYear: 2025,
      label: "2025",
      input: initialInput,
    });
    expect(created.status).toBe(201);
    if (!isRecord(created.payload.entry)) throw new Error("Expected return entry");
    const workspaceId = String(created.payload.entry.workspaceId);
    const ref = hubWorkspaceRef(root, workspaceId);

    const confirmed = await dispatchWorkspaceTool(
      "taxharness_workspace_confirm",
      { workspace: workspaceId, resolveUnreadPageIndices: [0] },
      { root, now: () => NOW },
    );
    expect(confirmed.isError).not.toBe(true);

    const headAfterConfirm = readHead(ref);
    expect(headAfterConfirm.ok).toBe(true);
    if (!headAfterConfirm.ok) return;
    const revAfterConfirm = readRevision(ref, headAfterConfirm.value.head);
    expect(revAfterConfirm.ok).toBe(true);
    if (!revAfterConfirm.ok) return;
    const provenance = [{ pathDigest: DIGEST, formKind: "form1098" as const, contentHash: CONTENT_HASH }];
    const revWithProvenance = appendRevision(ref, headAfterConfirm.value.head, {
      parent: headAfterConfirm.value.head,
      op: "edit",
      changes: [],
      input: revAfterConfirm.value.input,
      ...(revAfterConfirm.value.confirmations ? { confirmations: revAfterConfirm.value.confirmations } : {}),
      submittedProvenance: provenance,
      createdAt: NOW,
    });
    const sidecarWritten = writeWorkspaceSidecarUnlocked(ref, {
      schemaVersion: 1,
      confirmations: { resolvedUnreadPages: [], confirmedW2Owners: {}, reviewedWarnings: ["AMT_FORM_6251_TRIGGERED"] },
      submittedPathDigests: [DIGEST],
    });
    expect(sidecarWritten.ok).toBe(true);

    const patched = await callApi(root, "PATCH", `/api/hub/workspaces/${workspaceId}`, {
      expectedRevision: 1,
      input: { expectedHead: revWithProvenance.revision, value: sampleInput(6_500_000, true) },
    });
    expect(patched.status).toBe(200);
    const newHead = Number(patched.payload.head);
    expect(newHead).toBe(revWithProvenance.revision + 1);

    const nextRev = readRevision(ref, newHead);
    expect(nextRev.ok).toBe(true);
    if (!nextRev.ok) return;
    expect(nextRev.value.confirmations?.resolvedUnreadPages).toEqual(["rev:1|0:2:timeout"]);
    expect(nextRev.value.submittedProvenance).toEqual(provenance);

    const sidecarAfterWageEdit = readWorkspaceSidecar(ref);
    expect(sidecarAfterWageEdit.ok).toBe(true);
    if (!sidecarAfterWageEdit.ok) return;
    expect(sidecarAfterWageEdit.value.confirmations?.reviewedWarnings).toBeUndefined();
    expect(sidecarAfterWageEdit.value.submittedPathDigests).toEqual([DIGEST]);

    const clearedScheduleA = await callApi(root, "PATCH", `/api/hub/workspaces/${workspaceId}`, {
      expectedRevision: 1,
      input: { expectedHead: newHead, value: sampleInput(6_500_000, false) },
    });
    expect(clearedScheduleA.status).toBe(200);
    const revAfterClear = readRevision(ref, Number(clearedScheduleA.payload.head));
    expect(revAfterClear.ok).toBe(true);
    if (!revAfterClear.ok) return;
    expect(revAfterClear.value.submittedProvenance).toBeUndefined();
    expect(revAfterClear.value.confirmations?.resolvedUnreadPages).toEqual(["rev:1|0:2:timeout"]);

    const sidecarAfterClear = readWorkspaceSidecar(ref);
    expect(sidecarAfterClear.ok).toBe(true);
    if (!sidecarAfterClear.ok) return;
    expect(sidecarAfterClear.value.submittedPathDigests).toBeUndefined();
  });

  it("rejects PATCH with valid input and any control-character label with 422 without advancing workspace head", async () => {
    const root = tempRoot();
    const created = await callApi(root, "POST", "/api/hub/workspaces", {
      householdLabel: "Home",
      taxYear: 2025,
      label: "2025",
      input: sampleInput(5_000_000),
    });
    expect(created.status).toBe(201);
    if (!isRecord(created.payload.entry)) throw new Error("Expected return entry");
    const workspaceId = String(created.payload.entry.workspaceId);
    const ref = hubWorkspaceRef(root, workspaceId);
    const indexRevisionBefore = readHubIndexAt(root).revision;

    await fc.assert(
      fc.asyncProperty(controlCharArb, async (ctrl) => {
        const res = await callApi(root, "PATCH", `/api/hub/workspaces/${workspaceId}`, {
          expectedRevision: 1,
          label: `bad${ctrl}label`,
          input: { expectedHead: 1, value: sampleInput(9_999_999) },
        });
        expect(res.status).toBe(422);
        const head = readHead(ref);
        expect(head.ok).toBe(true);
        if (head.ok) expect(head.value.head).toBe(1);
        expect(readHubIndexAt(root).revision).toBe(indexRevisionBefore);
        expect(readHubIndexAt(root).returns[0]?.label).toBe("2025");
      }),
      { numRuns: 12 },
    );
  });

  it("rejects POST with new household label and any control-character return label with 422 and zero orphaned households", async () => {
    await fc.assert(
      fc.asyncProperty(controlCharArb, async (ctrl) => {
        const root = tempRoot();
        const res = await callApi(root, "POST", "/api/hub/workspaces", {
          householdLabel: "Valid Household",
          taxYear: 2025,
          label: `bad${ctrl}return`,
          input: sampleInput(5_000_000),
        });
        expect(res.status).toBe(422);
        const index = readHubIndexAt(root);
        expect(index.households).toEqual([]);
        expect(index.returns).toEqual([]);
        expect(index.revision).toBe(0);
      }),
      { numRuns: 12 },
    );
  });

  it("leaves head.json and sidecar.json unchanged when stepWorkspace target validation fails and plans reconciliation in memory", async () => {
    const root = tempRoot();
    const household = createHousehold(root, "Home", NOW);
    const entry = createHubReturn(root, {
      householdId: household.id,
      taxYear: 2025,
      label: "2025",
      input: { taxYear: 2025, filingStatus: "not-a-status" },
      now: NOW,
    });
    const ref = hubWorkspaceRef(root, entry.workspaceId);
    appendRevision(ref, 1, { parent: 1, op: "edit", changes: [], input: sampleInput(5_000_000, false), createdAt: NOW });

    const sidecarBefore: Record<string, unknown> = {
      schemaVersion: 1,
      confirmations: { resolvedUnreadPages: [], confirmedW2Owners: { w1: "spouse" }, reviewedWarnings: ["AMT_FORM_6251_TRIGGERED"] },
      submittedPathDigests: [DIGEST],
    };
    const sidecarPath = join(ref.dir, SIDECAR_FILE);
    const sidecarRaw = `${JSON.stringify(sidecarBefore, null, 2)}\n`;
    writeFileSync(sidecarPath, sidecarRaw);
    const headRawBefore = readFileSync(join(ref.dir, "head.json"), "utf8");

    const rev1 = readRevision(ref, 1);
    expect(rev1.ok).toBe(true);
    if (!rev1.ok) return;
    const plan = planSidecarReconciliation(ref, rev1.value);
    expect(plan.changed).toBe(true);
    expect(readFileSync(sidecarPath, "utf8")).toBe(sidecarRaw);

    const undoResult = await dispatchWorkspaceTool("taxharness_workspace_undo", { workspace: entry.workspaceId }, { root, now: () => NOW });
    expect(undoResult.isError).toBe(true);
    expect(readFileSync(join(ref.dir, "head.json"), "utf8")).toBe(headRawBefore);
    expect(readFileSync(sidecarPath, "utf8")).toBe(sidecarRaw);
  });

  it("refuses deleteHubReturn while workspace .lock is held and sweeps stale dead-PID .trash-* dirs on subsequent mutations", async () => {
    const root = tempRoot();
    const household = createHousehold(root, "Home", NOW);
    const entry = createHubReturn(root, {
      householdId: household.id,
      taxYear: 2025,
      label: "2025",
      input: sampleInput(5_000_000, false),
      now: NOW,
    });
    const ref = hubWorkspaceRef(root, entry.workspaceId);

    withWorkspaceLock(ref, () => {
      expect(() => deleteHubReturn(root, entry.workspaceId, 1)).toThrow(WorkspaceBusyError);
    });
    expect(lstatSync(ref.dir).isDirectory()).toBe(true);
    expect(readHubIndexAt(root).returns.map((r) => r.workspaceId)).toEqual([entry.workspaceId]);

    const exitedPid = await deadPid();
    const { pid: livePid } = await spawnSleeper();
    const deadTrash = join(root, `.trash-${exitedPid}-00000000-0000-4000-8000-000000000001.r2025-abcdef123456`);
    const liveTrash = join(root, `.trash-${livePid}-00000000-0000-4000-8000-000000000002.r2025-abcdef123456`);
    const outsideTarget = join(root, "..", "outside-keep");
    const symlinkTrash = join(root, `.trash-${exitedPid}-00000000-0000-4000-8000-000000000003.r2025-abcdef123456`);

    mkdirSync(deadTrash, { recursive: true });
    writeFileSync(join(deadTrash, "leftover.json"), "{}");
    mkdirSync(liveTrash, { recursive: true });
    mkdirSync(outsideTarget, { recursive: true });
    symlinkSync(outsideTarget, symlinkTrash);

    const interrupted = join(root, `.trash-${exitedPid}-00000000-0000-4000-8000-000000000004.${entry.workspaceId}`);
    const before = readRevision(ref, 1);
    renameSync(ref.dir, interrupted);
    createHousehold(root, "Trigger Sweep", NOW);
    expect(readRevision(ref, 1)).toEqual(before);
    expect(() => lstatSync(interrupted)).toThrow();

    expect(() => lstatSync(deadTrash)).toThrow();
    expect(lstatSync(liveTrash).isDirectory()).toBe(true);
    expect(lstatSync(outsideTarget).isDirectory()).toBe(true);
    expect(lstatSync(symlinkTrash).isSymbolicLink()).toBe(true);
  });

  it("writes exports atomically via writeBytesExclusive and writePdfExclusive without leaving temp files or overwriting symlinks", () => {
    const dir = tempRoot();
    mkdirSync(dir, { recursive: true });

    const outBytes = join(dir, "export.json");
    const payload = new TextEncoder().encode('{"ok":true}\n');
    writeBytesExclusive(outBytes, payload);
    expect(readFileSync(outBytes)).toEqual(Buffer.from(payload));
    expect(statSync(outBytes).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir).filter((name) => name.startsWith(".tmp-"))).toEqual([]);

    expect(() => writeBytesExclusive(outBytes, new Uint8Array([1, 2, 3]))).toThrow();
    expect(readFileSync(outBytes)).toEqual(Buffer.from(payload));
    expect(readdirSync(dir).filter((name) => name.startsWith(".tmp-"))).toEqual([]);

    const symlinkTarget = join(dir, "dangling-link.pdf");
    symlinkSync(join(dir, "nonexistent-target.pdf"), symlinkTarget);
    const writtenFiles: Parameters<typeof writePdfExclusive>[2] = [];
    expect(() => writePdfExclusive(symlinkTarget, new Uint8Array([37, 80, 68, 70]), writtenFiles)).toThrow();
    expect(writtenFiles).toEqual([]);
    expect(lstatSync(symlinkTarget).isSymbolicLink()).toBe(true);
    expect(readdirSync(dir).filter((name) => name.startsWith(".tmp-"))).toEqual([]);

    const outPdf = join(dir, "packet.pdf");
    const pdfBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]);
    writePdfExclusive(outPdf, pdfBytes, writtenFiles);
    expect(writtenFiles).toEqual([{ path: outPdf }]);
    expect(readFileSync(outPdf)).toEqual(Buffer.from(pdfBytes));
    expect(statSync(outPdf).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir).filter((name) => name.startsWith(".tmp-"))).toEqual([]);
  });
});
