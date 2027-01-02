import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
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
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadWorkspaceState } from "../../src/mcp/workspace/binding.js";
import { dispatchWorkspaceTool, resolveLocalToolArgs } from "../../src/mcp/workspace/tools.js";
import {
  HUB_COMMIT_JOURNAL_FILE,
  hasPendingHubRecovery,
  hasPendingWorkspaceRecovery,
  removeWorkspaceCommitJournal,
  stageHubCommitJournal,
  stageWorkspaceCommitJournal,
  WORKSPACE_COMMIT_JOURNAL_FILE,
} from "../../src/workspace/commit-journal.js";
import {
  createHousehold,
  createHubReturn,
  hubWorkspaceRef,
  listHub,
  readHubIndexAt,
  readHubReturnInput,
  updateHubReturn,
} from "../../src/workspace/hub.js";
import { withFileLock } from "../../src/workspace/lock.js";
import { appendRevisionUnlocked, initWorkspace } from "../../src/workspace/revisions.js";
import { readWorkspaceSidecar, type WorkspaceSidecar, writeWorkspaceSidecarUnlocked } from "../../src/workspace/sidecar-store.js";
import { readHead, resolveWorkspaceRef } from "../../src/workspace/store.js";

const NOW = "2026-04-01T00:00:00.000Z";
const NEXT_NOW = "2026-04-02T12:30:00.000Z";
const BUN_BIN = process.versions.bun ? process.execPath : "bun";

const roots: string[] = [];
const lockedDirs: string[] = [];
const children: ChildProcess[] = [];

function tempRoot(): string {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-read-rec-")));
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

function sampleInput(wagesCents: number, taxYear = 2025): Record<string, unknown> {
  return {
    taxYear,
    filingStatus: "single",
    state: "TX",
    roundingMode: "cents",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
  };
}

function stageMidCommitWorkspaceCrash(
  root: string,
  workspaceId: string,
  initialWages: number,
  nextWages: number,
  nextFederalStatus: "rejected" | "accepted",
) {
  const resolved = resolveWorkspaceRef(workspaceId, root);
  if (!resolved.ok) throw new Error(resolved.error);
  const ref = resolved.value;
  initWorkspace(ref, sampleInput(initialWages), NOW);
  const initialSidecar: WorkspaceSidecar = { schemaVersion: 1, filingProgress: { federal: "pending" } };
  const nextSidecar: WorkspaceSidecar = { schemaVersion: 1, filingProgress: { federal: nextFederalStatus } };
  expect(writeWorkspaceSidecarUnlocked(ref, initialSidecar).ok).toBe(true);
  stageWorkspaceCommitJournal(ref.dir, 2, nextSidecar);
  appendRevisionUnlocked(ref, { parent: 1, op: "edit", changes: [], input: sampleInput(nextWages), createdAt: NEXT_NOW });
  return { ref, initialSidecar, nextSidecar };
}

function openFdCount(): number | null {
  if (process.platform !== "linux" || !existsSync("/proc/self/fd")) return null;
  return readdirSync("/proc/self/fd").length;
}

afterEach(async () => {
  await Promise.all(children.map((child) => stopChild(child)));
  children.length = 0;
  for (const dir of lockedDirs.splice(0).reverse()) {
    try {
      chmodSync(dir, 0o700);
    } catch (err) {
      void err;
    }
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("Fast-path self-healing recovery on workspace and hub reads", () => {
  it("recovers committed sidecar on workspace read-only paths and stays idempotent on repeat reads", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 100_000, max: 9_000_000 }),
        fc.integer({ min: 100_000, max: 9_000_000 }),
        fc.constantFrom("rejected" as const, "accepted" as const),
        fc.constantFrom("status" as const, "noop_patch" as const, "open" as const, "hydrate" as const, "sidecar" as const),
        async (initialWages, nextWages, nextFederalStatus, mode) => {
          const root = tempRoot();
          const { ref, nextSidecar } = stageMidCommitWorkspaceCrash(root, "ws", initialWages, nextWages, nextFederalStatus);
          expect(existsSync(join(ref.dir, WORKSPACE_COMMIT_JOURNAL_FILE))).toBe(true);

          if (mode === "status") {
            const res = await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "ws" }, { root });
            expect(res.isError).toBeUndefined();
            const content = res.structuredContent as { revision: number; filingProgress: { stages: { federal: string } } };
            expect(content.revision).toBe(2);
            expect(content.filingProgress.stages.federal).toBe(nextFederalStatus);
          } else if (mode === "noop_patch") {
            const res = await dispatchWorkspaceTool(
              "taxharness_workspace_patch",
              { workspace: "ws", operations: [{ op: "set", field: "state", value: "TX" }] },
              { root },
            );
            expect(res.isError).toBeUndefined();
            const content = res.structuredContent as { applied: number; revision: number };
            expect(content.applied).toBe(0);
            expect(content.revision).toBe(2);
            const status = await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "ws" }, { root });
            const progress = status.structuredContent as { filingProgress: { stages: { federal: string } } };
            expect(progress.filingProgress.stages.federal).toBe(nextFederalStatus);
          } else if (mode === "open") {
            const res = await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "ws" }, { root });
            expect(res.isError).toBeUndefined();
            const content = res.structuredContent as {
              created: boolean;
              revision: number;
              filingProgress: { stages: { federal: string } };
            };
            expect(content.created).toBe(false);
            expect(content.revision).toBe(2);
            expect(content.filingProgress.stages.federal).toBe(nextFederalStatus);
          } else if (mode === "hydrate") {
            const hydrated = await resolveLocalToolArgs("taxharness_calculate", { workspace: "ws" }, root);
            expect(hydrated.ok).toBe(true);
            expect(readWorkspaceSidecar(ref)).toEqual({ ok: true, value: nextSidecar });
          } else {
            expect(readWorkspaceSidecar(ref)).toEqual({ ok: true, value: nextSidecar });
          }

          expect(existsSync(join(ref.dir, WORKSPACE_COMMIT_JOURNAL_FILE))).toBe(false);
          expect(hasPendingWorkspaceRecovery(ref.dir)).toBe(false);
          expect(readWorkspaceSidecar(ref)).toEqual({ ok: true, value: nextSidecar });
          expect(readHead(ref)).toEqual({ ok: true, value: { head: 2, redo: [] } });
        },
      ),
      { numRuns: 10 },
    );
  });

  it("rolls back uncommitted pre-commit revision and journal on read-only workspace access", async () => {
    const root = tempRoot();
    const resolved = resolveWorkspaceRef("ws", root);
    if (!resolved.ok) throw new Error(resolved.error);
    const ref = resolved.value;
    initWorkspace(ref, sampleInput(4_000_000), NOW);
    const initialSidecar: WorkspaceSidecar = { schemaVersion: 1, filingProgress: { federal: "pending" } };
    expect(writeWorkspaceSidecarUnlocked(ref, initialSidecar).ok).toBe(true);
    stageWorkspaceCommitJournal(ref.dir, 2, { schemaVersion: 1, filingProgress: { federal: "accepted" } });
    writeFileSync(
      join(ref.dir, "revisions", "000002.json"),
      `${JSON.stringify({ schemaVersion: 1, revision: 2, parent: 1, op: "edit", createdAt: NEXT_NOW, changes: [], input: sampleInput(9_000_000) })}\n`,
    );

    const status = await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "ws" }, { root });
    expect(status.isError).toBeUndefined();
    const content = status.structuredContent as { revision: number; filingProgress: { stages: { federal: string } } };
    expect(content.revision).toBe(1);
    expect(content.filingProgress.stages.federal).toBe("pending");
    expect(existsSync(join(ref.dir, WORKSPACE_COMMIT_JOURNAL_FILE))).toBe(false);
    expect(existsSync(join(ref.dir, "revisions", "000002.json"))).toBe(false);
    expect(readWorkspaceSidecar(ref)).toEqual({ ok: true, value: initialSidecar });
  });

  it("recovers hub commit journal on listHub, readHubIndexAt, taxharness_hub_list, and taxharness_roll_forward", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9 _-]{1,20}$/).map((s) => s.trim()),
        fc.constantFrom("listHub" as const, "mcpHubList" as const, "rollForward" as const),
        async (nextLabel, mode) => {
          const root = tempRoot();
          const household = createHousehold(root, "Home", NOW);
          const created = createHubReturn(root, {
            householdId: household.id,
            taxYear: 2024,
            label: "Original 2024",
            input: sampleInput(5_000_000, 2024),
            now: NOW,
          });
          const indexRevBefore = readHubIndexAt(root).revision;
          const ref = hubWorkspaceRef(root, created.workspaceId);
          stageHubCommitJournal(root, created.workspaceId, 2, { ...created, label: nextLabel, updatedAt: NEXT_NOW, revision: 2 });
          appendRevisionUnlocked(ref, { parent: 1, op: "edit", changes: [], input: sampleInput(6_000_000, 2024), createdAt: NEXT_NOW });

          if (mode === "listHub") {
            expect(listHub(root).households[0]?.returns[0]?.label).toBe(nextLabel);
          } else if (mode === "mcpHubList") {
            const res = await dispatchWorkspaceTool("taxharness_hub_list", {}, { root });
            expect(res.isError).toBeUndefined();
            const content = res.structuredContent as { households: Array<{ returns: Array<{ label: string; revision: number }> }> };
            expect(content.households[0]?.returns[0]?.label).toBe(nextLabel);
          } else {
            const res = await dispatchWorkspaceTool(
              "taxharness_roll_forward",
              { workspace: "Next 2025", rollForwardFrom: created.workspaceId },
              { root, now: () => NEXT_NOW },
            );
            expect(res.isError).toBeUndefined();
          }

          expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(false);
          const parent = readHubIndexAt(root).returns.find((entry) => entry.workspaceId === created.workspaceId);
          expect(parent?.label).toBe(nextLabel);
          expect(parent?.revision).toBe(2);
          const expectedIndexRev = mode === "rollForward" ? indexRevBefore + 2 : indexRevBefore + 1;
          expect(readHubIndexAt(root).revision).toBe(expectedIndexRev);

          const updated = updateHubReturn(root, created.workspaceId, 2, { status: "ready" }, NEXT_NOW);
          expect(updated.revision).toBe(3);
          expect(updated.status).toBe("ready");
        },
      ),
      { numRuns: 6 },
    );
  });

  it("restores dead-PID .trash-* directories on listHub and readHubReturnInput while ignoring live-PID .trash-*", async () => {
    const { child: deadChild, pid: deadPid } = await spawnSleeper();
    await stopChild(deadChild);
    const { pid: livePid } = await spawnSleeper();

    for (const mode of ["listHub", "readHubReturnInput"] as const) {
      const root = tempRoot();
      const household = createHousehold(root, "Home", NOW);
      const created = createHubReturn(root, {
        householdId: household.id,
        taxYear: 2025,
        label: "Return 2025",
        input: sampleInput(4_200_000),
        now: NOW,
      });
      const ref = hubWorkspaceRef(root, created.workspaceId);
      const trashDir = join(root, `.trash-${deadPid}-00000000-0000-4000-8000-000000000031.${created.workspaceId}`);
      renameSync(ref.dir, trashDir);

      if (mode === "listHub") expect(listHub(root).households[0]?.returns[0]?.state).toBe("workspace");
      else expect(readHubReturnInput(root, created.workspaceId).ok).toBe(true);
      expect(existsSync(ref.dir)).toBe(true);
      expect(existsSync(trashDir)).toBe(false);
    }

    const liveRoot = tempRoot();
    const household = createHousehold(liveRoot, "Home", NOW);
    const created = createHubReturn(liveRoot, {
      householdId: household.id,
      taxYear: 2025,
      label: "Live Delete 2025",
      input: sampleInput(4_200_000),
      now: NOW,
    });
    const liveRef = hubWorkspaceRef(liveRoot, created.workspaceId);
    const liveTrashDir = join(liveRoot, `.trash-${livePid}-00000000-0000-4000-8000-000000000032.${created.workspaceId}`);
    renameSync(liveRef.dir, liveTrashDir);

    expect(hasPendingHubRecovery(liveRoot)).toBe(false);
    expect(listHub(liveRoot).households[0]?.returns[0]?.state).toBe("missing");
    expect(existsSync(liveTrashDir)).toBe(true);
    expect(existsSync(join(liveRoot, ".hub-index.lock"))).toBe(false);
  });

  it("performs zero locks and zero writes on clean workspace, hub, and MCP reads", async () => {
    const root = tempRoot();
    const household = createHousehold(root, "Home", NOW);
    const created = createHubReturn(root, {
      householdId: household.id,
      taxYear: 2025,
      label: "Healthy 2025",
      input: sampleInput(5_000_000),
      now: NOW,
    });
    const ref = hubWorkspaceRef(root, created.workspaceId);
    expect(writeWorkspaceSidecarUnlocked(ref, { schemaVersion: 1, filingProgress: { federal: "pending" } }).ok).toBe(true);

    chmodSync(ref.dir, 0o500);
    chmodSync(root, 0o500);
    lockedDirs.push(ref.dir, root);

    expect(hasPendingWorkspaceRecovery(ref.dir)).toBe(false);
    expect(hasPendingHubRecovery(root)).toBe(false);
    expect(readWorkspaceSidecar(ref)).toEqual({ ok: true, value: { schemaVersion: 1, filingProgress: { federal: "pending" } } });
    expect(loadWorkspaceState(created.workspaceId, root).ok).toBe(true);
    expect(listHub(root).households[0]?.returns[0]?.state).toBe("workspace");
    expect(readHubIndexAt(root).returns).toHaveLength(1);
    expect(readHubReturnInput(root, created.workspaceId).ok).toBe(true);
    expect(
      (await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: created.workspaceId }, { root })).isError,
    ).toBeUndefined();
    expect((await dispatchWorkspaceTool("taxharness_hub_list", {}, { root })).isError).toBeUndefined();
    expect((await dispatchWorkspaceTool("taxharness_hub_lineage", { workspace: created.workspaceId }, { root })).isError).toBeUndefined();
    expect(existsSync(join(ref.dir, ".lock"))).toBe(false);
    expect(existsSync(join(root, ".hub-index.lock"))).toBe(false);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "fails closed on read-only directories when a pending journal exists without mutating permissions or leaking locks",
    async () => {
      const root = tempRoot();
      const household = createHousehold(root, "Home", NOW);
      const created = createHubReturn(root, {
        householdId: household.id,
        taxYear: 2025,
        label: "RO 2025",
        input: sampleInput(5_000_000),
        now: NOW,
      });
      const ref = hubWorkspaceRef(root, created.workspaceId);
      const nextSidecar: WorkspaceSidecar = { schemaVersion: 1, filingProgress: { federal: "accepted" } };
      stageWorkspaceCommitJournal(ref.dir, 2, nextSidecar);
      appendRevisionUnlocked(ref, { parent: 1, op: "edit", changes: [], input: sampleInput(6_000_000), createdAt: NEXT_NOW });

      chmodSync(ref.dir, 0o500);
      lockedDirs.push(ref.dir);
      expect(() => readWorkspaceSidecar(ref)).toThrow();
      expect(() => loadWorkspaceState(created.workspaceId, root)).toThrow();
      expect(() => readHubReturnInput(root, created.workspaceId)).toThrow();
      const wsMcp = await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: created.workspaceId }, { root });
      expect(wsMcp.isError).toBe(true);
      expect(JSON.parse(wsMcp.content[0]?.type === "text" ? wsMcp.content[0].text : "{}")).toMatchObject({
        error: "Permission denied writing the workspace.",
        storage: true,
      });
      expect(statSync(ref.dir).mode & 0o777).toBe(0o500);
      expect(existsSync(join(ref.dir, ".lock"))).toBe(false);

      chmodSync(ref.dir, 0o700);
      expect(readWorkspaceSidecar(ref)).toEqual({ ok: true, value: nextSidecar });

      stageHubCommitJournal(root, created.workspaceId, 2, { ...created, label: "RO Hub Update", updatedAt: NEXT_NOW, revision: 2 });
      chmodSync(root, 0o500);
      lockedDirs.push(root);
      expect(() => listHub(root)).toThrow();
      expect(() => readHubIndexAt(root)).toThrow();
      expect(() => readHubReturnInput(root, created.workspaceId)).toThrow();
      const hubMcp = await dispatchWorkspaceTool("taxharness_hub_list", {}, { root });
      expect(hubMcp.isError).toBe(true);
      expect(JSON.parse(hubMcp.content[0]?.type === "text" ? hubMcp.content[0].text : "{}")).toMatchObject({
        error: "Permission denied writing the workspace.",
        storage: true,
      });
      expect(statSync(root).mode & 0o777).toBe(0o500);
      expect(existsSync(join(root, ".hub-index.lock"))).toBe(false);
    },
  );

  it.skipIf(process.platform === "win32")(
    "rejects symlinked and POSIX FIFO commit journals immediately without blocking or leaking fds",
    async () => {
      const root = tempRoot();
      const household = createHousehold(root, "Home", NOW);
      const created = createHubReturn(root, {
        householdId: household.id,
        taxYear: 2025,
        label: "Safety 2025",
        input: sampleInput(5_000_000),
        now: NOW,
      });
      const ref = hubWorkspaceRef(root, created.workspaceId);
      const outside = join(root, "outside.json");
      writeFileSync(outside, "{}");

      symlinkSync(outside, join(ref.dir, WORKSPACE_COMMIT_JOURNAL_FILE));
      expect(() => readWorkspaceSidecar(ref)).toThrow(/symlink/i);
      expect(() => loadWorkspaceState(created.workspaceId, root)).toThrow(/symlink/i);
      expect((await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: created.workspaceId }, { root })).isError).toBe(true);
      rmSync(join(ref.dir, WORKSPACE_COMMIT_JOURNAL_FILE));

      symlinkSync(outside, join(root, HUB_COMMIT_JOURNAL_FILE));
      expect(() => listHub(root)).toThrow(/symlink/i);
      expect(() => readHubIndexAt(root)).toThrow(/symlink/i);
      expect(() => readHubReturnInput(root, created.workspaceId)).toThrow(/symlink/i);
      expect((await dispatchWorkspaceTool("taxharness_hub_list", {}, { root })).isError).toBe(true);
      rmSync(join(root, HUB_COMMIT_JOURNAL_FILE));

      const beforeFds = openFdCount();
      const started = performance.now();
      const wsFifo = join(ref.dir, WORKSPACE_COMMIT_JOURNAL_FILE);
      expect(spawnSync("mkfifo", [wsFifo], { encoding: "utf8" }).status).toBe(0);
      expect(() => readWorkspaceSidecar(ref)).toThrow(/not a regular file/i);
      expect(() => loadWorkspaceState(created.workspaceId, root)).toThrow(/not a regular file/i);
      rmSync(wsFifo);

      const hubFifo = join(root, HUB_COMMIT_JOURNAL_FILE);
      expect(spawnSync("mkfifo", [hubFifo], { encoding: "utf8" }).status).toBe(0);
      expect(() => listHub(root)).toThrow(/not a regular file/i);
      expect(() => readHubReturnInput(root, created.workspaceId)).toThrow(/not a regular file/i);
      rmSync(hubFifo);

      expect(performance.now() - started).toBeLessThan(2_000);
      const afterFds = openFdCount();
      if (beforeFds !== null && afterFds !== null) expect(afterFds).toBeLessThanOrEqual(beforeFds + 2);
    },
  );

  it("prevents torn reads on readHubReturnInput while a concurrent writer holds the workspace lock", async () => {
    const root = tempRoot();
    const household = createHousehold(root, "Home", NOW);
    const created = createHubReturn(root, {
      householdId: household.id,
      taxYear: 2025,
      label: "Concurrent 2025",
      input: sampleInput(5_000_000),
      now: NOW,
    });
    const ref = hubWorkspaceRef(root, created.workspaceId);
    const nextSidecar: WorkspaceSidecar = { schemaVersion: 1, filingProgress: { federal: "accepted" } };
    expect(writeWorkspaceSidecarUnlocked(ref, { schemaVersion: 1, filingProgress: { federal: "pending" } }).ok).toBe(true);

    const writerScript = `
      import { appendRevisionUnlocked } from "./src/workspace/revisions.ts";
      import { withSidecarRollback } from "./src/workspace/sidecar-store.ts";
      import { withWorkspaceLock } from "./src/workspace/store.ts";
      const ref = { id: process.env.WS_ID, dir: process.env.WS_DIR };
      const nextSidecar = JSON.parse(process.env.NEXT_SIDECAR);
      const entry = JSON.parse(process.env.NEXT_ENTRY);
      withWorkspaceLock(ref, () => {
        withSidecarRollback(ref, nextSidecar, () => {
          process.stdout.write("STAGED\\n");
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
          return appendRevisionUnlocked(ref, entry);
        }, 2);
      });
    `;

    const child = spawn(BUN_BIN, ["-e", writerScript], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        WS_ID: created.workspaceId,
        WS_DIR: ref.dir,
        NEXT_SIDECAR: JSON.stringify(nextSidecar),
        NEXT_ENTRY: JSON.stringify({ parent: 1, op: "edit", changes: [], input: sampleInput(6_250_000), createdAt: NEXT_NOW }),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(child);

    await new Promise<void>((resolve, reject) => {
      let stdout = "";
      child.stdout?.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
        if (stdout.includes("STAGED")) resolve();
      });
      child.once("error", reject);
      child.once("exit", (code) => {
        if (!stdout.includes("STAGED")) reject(new Error(`writer exited early: ${String(code)}`));
      });
    });

    const hubRead = readHubReturnInput(root, created.workspaceId);
    expect(hubRead.ok).toBe(true);
    if (hubRead.ok) {
      expect(hubRead.value.head).toBe(2);
      expect(hubRead.value.input).toMatchObject({ w2s: [{ box1WagesCents: 6_250_000 }] });
      expect(hubRead.value.sidecar).toEqual(nextSidecar);
    }
    expect(existsSync(join(ref.dir, WORKSPACE_COMMIT_JOURNAL_FILE))).toBe(false);
  });

  it("reads the published sidecar when recovery finishes while it waits and the lock is still held", () => {
    fc.assert(
      fc.property(fc.constantFrom("accepted", "rejected"), (federal) => {
        const root = tempRoot();
        const { ref } = stageMidCommitWorkspaceCrash(root, "ws", 5_000_000, 8_100_000, federal);
        const nextSidecar: WorkspaceSidecar = { schemaVersion: 1, filingProgress: { federal } };
        const lockPath = join(ref.dir, ".lock");
        withFileLock(lockPath, () => {
          const wait = vi.spyOn(Atomics, "wait").mockImplementationOnce(() => {
            expect(writeWorkspaceSidecarUnlocked(ref, nextSidecar).ok).toBe(true);
            removeWorkspaceCommitJournal(ref.dir);
            return "timed-out";
          });
          try {
            expect(readWorkspaceSidecar(ref)).toEqual({ ok: true, value: nextSidecar });
            expect(wait).toHaveBeenCalledTimes(1);
            expect(existsSync(lockPath)).toBe(true);
          } finally {
            wait.mockRestore();
          }
        });
        expect(existsSync(lockPath)).toBe(false);
      }),
      { numRuns: 2 },
    );
  });

  it("serializes concurrent readers recovering the same crashed hub and workspace with idempotent index revision", async () => {
    const root = tempRoot();
    const household = createHousehold(root, "Home", NOW);
    const created = createHubReturn(root, {
      householdId: household.id,
      taxYear: 2025,
      label: "Before Race",
      input: sampleInput(5_000_000),
      now: NOW,
    });
    const indexRevBefore = readHubIndexAt(root).revision;
    const ref = hubWorkspaceRef(root, created.workspaceId);
    const nextSidecar: WorkspaceSidecar = { schemaVersion: 1, filingProgress: { federal: "accepted" } };
    expect(writeWorkspaceSidecarUnlocked(ref, { schemaVersion: 1, filingProgress: { federal: "pending" } }).ok).toBe(true);
    stageHubCommitJournal(root, created.workspaceId, 2, { ...created, label: "Recovered Race", updatedAt: NEXT_NOW, revision: 2 });
    stageWorkspaceCommitJournal(ref.dir, 2, nextSidecar);
    appendRevisionUnlocked(ref, { parent: 1, op: "edit", changes: [], input: sampleInput(8_100_000), createdAt: NEXT_NOW });

    const readerScript = `
      import { readHubReturnInput } from "./src/workspace/hub.ts";
      const res = readHubReturnInput(process.env.HUB_ROOT, process.env.WS_ID);
      if (!res.ok) {
        process.stderr.write(res.error);
        process.exit(1);
      }
      process.stdout.write(JSON.stringify({
        label: res.value.entry.label,
        revision: res.value.entry.revision,
        head: res.value.head,
        federal: res.value.sidecar?.filingProgress?.federal ?? null,
      }));
    `;

    const outcomes = await Promise.all(
      Array.from({ length: 4 }, () => {
        const child = spawn(BUN_BIN, ["-e", readerScript], {
          cwd: process.cwd(),
          env: { ...process.env, HUB_ROOT: root, WS_ID: created.workspaceId },
          stdio: ["ignore", "pipe", "pipe"],
        });
        children.push(child);
        return new Promise<Record<string, unknown>>((resolve, reject) => {
          let stdout = "";
          let stderr = "";
          child.stdout?.on("data", (chunk: Buffer) => {
            stdout += chunk.toString("utf8");
          });
          child.stderr?.on("data", (chunk: Buffer) => {
            stderr += chunk.toString("utf8");
          });
          child.once("error", reject);
          child.once("close", (code) => {
            if (code !== 0) reject(new Error(`reader failed (${String(code)}): ${stderr}`));
            else resolve(JSON.parse(stdout));
          });
        });
      }),
    );

    for (const outcome of outcomes) {
      expect(outcome).toEqual({ label: "Recovered Race", revision: 2, head: 2, federal: "accepted" });
    }
    expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(false);
    expect(existsSync(join(ref.dir, WORKSPACE_COMMIT_JOURNAL_FILE))).toBe(false);
    expect(existsSync(join(root, ".hub-index.lock"))).toBe(false);
    expect(existsSync(join(ref.dir, ".lock"))).toBe(false);
    expect(readHubIndexAt(root).revision).toBe(indexRevBefore + 1);
  });
});
