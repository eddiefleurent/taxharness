import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { loadWorkspaceState } from "../../src/mcp/workspace/binding.js";
import { dispatchWorkspaceTool, resolveLocalToolArgs } from "../../src/mcp/workspace/tools.js";
import {
  HUB_COMMIT_JOURNAL_FILE,
  hasPendingHubRecovery,
  hasPendingWorkspaceRecovery,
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
import { appendRevisionUnlocked, initWorkspace } from "../../src/workspace/revisions.js";
import { readWorkspaceSidecar, type WorkspaceSidecar, writeWorkspaceSidecarUnlocked } from "../../src/workspace/sidecar-store.js";
import { resolveWorkspaceRef } from "../../src/workspace/store.js";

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

describe("Fast-path self-healing recovery on read", () => {
  it("recovers committed sidecar on taxharness_workspace_status and no-op taxharness_workspace_patch after mid-commit crash", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 100_000, max: 9_000_000 }),
        fc.integer({ min: 100_000, max: 9_000_000 }),
        fc.constantFrom("rejected" as const, "accepted" as const),
        fc.constantFrom("status" as const, "noop_patch" as const, "open" as const, "hydrate" as const),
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
            const content = res.structuredContent as { applied: number; revision: number; filingProgress: { stages: { federal: string } } };
            expect(content.applied).toBe(0);
            expect(content.revision).toBe(2);
            expect(content.filingProgress.stages.federal).toBe(nextFederalStatus);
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
          } else {
            const hydrated = await resolveLocalToolArgs("taxharness_calculate", { workspace: "ws" }, root);
            expect(hydrated.ok).toBe(true);
            expect(readWorkspaceSidecar(ref)).toEqual({ ok: true, value: nextSidecar });
          }

          expect(existsSync(join(ref.dir, WORKSPACE_COMMIT_JOURNAL_FILE))).toBe(false);
          expect(readWorkspaceSidecar(ref)).toEqual({ ok: true, value: nextSidecar });
        },
      ),
      { numRuns: 8 },
    );
  });

  it("recovers hub commit journal on listHub and taxharness_hub_list so subsequent updateHubReturn succeeds", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9 _-]{1,20}$/).map((s) => s.trim()),
        fc.constantFrom("listHub" as const, "mcpHubList" as const),
        async (nextLabel, mode) => {
          const root = tempRoot();
          const household = createHousehold(root, "Home", NOW);
          const created = createHubReturn(root, {
            householdId: household.id,
            taxYear: 2025,
            label: "Original 2025",
            input: sampleInput(5_000_000),
            now: NOW,
          });
          const ref = hubWorkspaceRef(root, created.workspaceId);
          const stagedEntry = { ...created, label: nextLabel, updatedAt: NEXT_NOW, revision: 2 };
          stageHubCommitJournal(root, created.workspaceId, 2, stagedEntry);
          appendRevisionUnlocked(ref, { parent: 1, op: "edit", changes: [], input: sampleInput(6_000_000), createdAt: NEXT_NOW });
          expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(true);

          let observedRevision: number | undefined;
          if (mode === "listHub") {
            const listing = listHub(root);
            const found = listing.households[0]?.returns[0];
            expect(found?.label).toBe(nextLabel);
            observedRevision = found?.revision;
          } else {
            const res = await dispatchWorkspaceTool("taxharness_hub_list", {}, { root });
            expect(res.isError).toBeUndefined();
            const content = res.structuredContent as { households: Array<{ returns: Array<{ label: string; revision: number }> }> };
            const found = content.households[0]?.returns[0];
            expect(found?.label).toBe(nextLabel);
            observedRevision = found?.revision;
          }

          expect(observedRevision).toBe(2);
          expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(false);

          const updated = updateHubReturn(root, created.workspaceId, observedRevision ?? 0, { status: "ready" }, NEXT_NOW);
          expect(updated.revision).toBe(3);
          expect(updated.status).toBe("ready");
        },
      ),
      { numRuns: 4 },
    );
  });

  it("restores dead-PID .trash-* directories on listHub and readHubReturnInput while ignoring live-PID .trash-* directories", async () => {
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
      expect(existsSync(ref.dir)).toBe(false);

      if (mode === "listHub") {
        const listing = listHub(root);
        expect(listing.households[0]?.returns[0]?.state).toBe("workspace");
        expect(existsSync(ref.dir)).toBe(true);
        expect(existsSync(trashDir)).toBe(false);
        const read = readHubReturnInput(root, created.workspaceId);
        expect(read.ok).toBe(true);
      } else {
        const read = readHubReturnInput(root, created.workspaceId);
        expect(read.ok).toBe(true);
        expect(existsSync(ref.dir)).toBe(true);
        expect(existsSync(trashDir)).toBe(false);
        expect(listHub(root).households[0]?.returns[0]?.state).toBe("workspace");
      }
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

  it("performs zero locks and zero writes on clean workspace and hub reads", async () => {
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

    const statusRes = await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: created.workspaceId }, { root });
    expect(statusRes.isError).toBeUndefined();
    const hubListRes = await dispatchWorkspaceTool("taxharness_hub_list", {}, { root });
    expect(hubListRes.isError).toBeUndefined();
    const lineageRes = await dispatchWorkspaceTool("taxharness_hub_lineage", { workspace: created.workspaceId }, { root });
    expect(lineageRes.isError).toBeUndefined();

    expect(existsSync(join(ref.dir, ".lock"))).toBe(false);
    expect(existsSync(join(root, ".hub-index.lock"))).toBe(false);
  });

  it("rejects symlinked workspace and hub commit journals with ELOOP on read paths", async () => {
    const root = tempRoot();
    const household = createHousehold(root, "Home", NOW);
    const created = createHubReturn(root, {
      householdId: household.id,
      taxYear: 2025,
      label: "Symlink 2025",
      input: sampleInput(5_000_000),
      now: NOW,
    });
    const ref = hubWorkspaceRef(root, created.workspaceId);
    const outside = join(root, "outside.json");
    writeFileSync(outside, "{}");

    symlinkSync(outside, join(ref.dir, WORKSPACE_COMMIT_JOURNAL_FILE));
    expect(() => readWorkspaceSidecar(ref)).toThrow(/symlink/i);
    expect(() => loadWorkspaceState(created.workspaceId, root)).toThrow(/symlink/i);
    const wsRes = await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: created.workspaceId }, { root });
    expect(wsRes.isError).toBe(true);
    rmSync(join(ref.dir, WORKSPACE_COMMIT_JOURNAL_FILE));

    symlinkSync(outside, join(root, HUB_COMMIT_JOURNAL_FILE));
    expect(() => listHub(root)).toThrow(/symlink/i);
    expect(() => readHubIndexAt(root)).toThrow(/symlink/i);
    expect(() => readHubReturnInput(root, created.workspaceId)).toThrow(/symlink/i);
    const hubRes = await dispatchWorkspaceTool("taxharness_hub_list", {}, { root });
    expect(hubRes.isError).toBe(true);
  });

  it("self-heals hub commit journal on taxharness_roll_forward before rolling forward", async () => {
    const root = tempRoot();
    const household = createHousehold(root, "Home", NOW);
    const created = createHubReturn(root, {
      householdId: household.id,
      taxYear: 2024,
      label: "Prior 2024",
      input: sampleInput(5_000_000, 2024),
      now: NOW,
    });
    const ref = hubWorkspaceRef(root, created.workspaceId);
    const stagedEntry = { ...created, label: "Recovered 2024", updatedAt: NEXT_NOW, revision: 2 };
    stageHubCommitJournal(root, created.workspaceId, 2, stagedEntry);
    appendRevisionUnlocked(ref, { parent: 1, op: "edit", changes: [], input: sampleInput(6_000_000, 2024), createdAt: NEXT_NOW });

    const res = await dispatchWorkspaceTool(
      "taxharness_roll_forward",
      { workspace: "Next 2025", rollForwardFrom: created.workspaceId },
      { root, now: () => NEXT_NOW },
    );
    expect(res.isError).toBeUndefined();
    expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(false);
    const parent = readHubIndexAt(root).returns.find((entry) => entry.workspaceId === created.workspaceId);
    expect(parent?.label).toBe("Recovered 2024");
    expect(parent?.revision).toBe(2);
  });

  it("waits for a concurrent writer holding the workspace lock while a journal is staged and reads committed state", async () => {
    const root = tempRoot();
    const resolved = resolveWorkspaceRef("ws", root);
    if (!resolved.ok) throw new Error(resolved.error);
    const ref = resolved.value;
    initWorkspace(ref, sampleInput(5_000_000), NOW);
    const initialSidecar: WorkspaceSidecar = { schemaVersion: 1, filingProgress: { federal: "pending" } };
    const nextSidecar: WorkspaceSidecar = { schemaVersion: 1, filingProgress: { federal: "accepted" } };
    expect(writeWorkspaceSidecarUnlocked(ref, initialSidecar).ok).toBe(true);

    const writerScript = `
      import { appendRevisionUnlocked } from "./src/workspace/revisions.ts";
      import { withSidecarRollback } from "./src/workspace/sidecar-store.ts";
      import { withWorkspaceLock } from "./src/workspace/store.ts";
      const ref = { id: "ws", dir: process.env.WS_DIR };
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
        WS_DIR: ref.dir,
        NEXT_SIDECAR: JSON.stringify(nextSidecar),
        NEXT_ENTRY: JSON.stringify({ parent: 1, op: "edit", changes: [], input: sampleInput(6_000_000), createdAt: NEXT_NOW }),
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

    const loaded = loadWorkspaceState("ws", root);
    expect(loaded.ok).toBe(true);
    if (loaded.ok) expect(loaded.loaded.head.head).toBe(2);
    expect(readWorkspaceSidecar(ref)).toEqual({ ok: true, value: nextSidecar });
    expect(existsSync(join(ref.dir, WORKSPACE_COMMIT_JOURNAL_FILE))).toBe(false);
  });
});
