import { type ChildProcess, spawn } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { HUB_COMMIT_JOURNAL_FILE, stageHubCommitJournal, WORKSPACE_COMMIT_JOURNAL_FILE } from "../../src/workspace/commit-journal.js";
import { syncDir } from "../../src/workspace/fs-safe.js";
import { createHousehold, createHubReturn, hubWorkspaceRef, readHubIndexAt } from "../../src/workspace/hub.js";
import { readHubIndex } from "../../src/workspace/hub-index.js";
import { initWorkspace, readRevision } from "../../src/workspace/revisions.js";
import { readWorkspaceSidecar, type WorkspaceSidecar, writeWorkspaceSidecarUnlocked } from "../../src/workspace/sidecar-store.js";
import { readHead, resolveWorkspaceRef, withWorkspaceLock } from "../../src/workspace/store.js";

const NOW = "2026-04-01T00:00:00.000Z";
const NEXT_NOW = "2026-04-02T12:30:00.000Z";
const BUN_BIN = process.versions.bun ? process.execPath : "bun";

const roots: string[] = [];
const children: ChildProcess[] = [];

function tempRoot(): string {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-crash-dur-")));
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

async function spawnAndSigkill(script: string, env: Record<string, string>): Promise<{ pid: number; signal: NodeJS.Signals | null }> {
  const child = spawn(BUN_BIN, ["-e", script], { cwd: process.cwd(), env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  await new Promise<void>((resolve, reject) => {
    let stdout = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
      if (stdout.includes("READY")) resolve();
    });
    child.once("error", reject);
    child.once("exit", (code, sig) => {
      if (!stdout.includes("READY")) {
        reject(new Error(`child exited before READY (code=${String(code)}, sig=${String(sig)}): ${stderr}`));
      }
    });
  });
  if (typeof child.pid !== "number") throw new Error("Child missing pid");
  const pid = child.pid;
  const signal = await new Promise<NodeJS.Signals | null>((resolve) => {
    child.once("close", (_code, sig) => resolve(sig));
    child.kill("SIGKILL");
  });
  return { pid, signal };
}

function sampleInput(wagesCents: number): Record<string, unknown> {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "TX",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
  };
}

afterEach(async () => {
  await Promise.all(children.map((child) => stopChild(child)));
  children.length = 0;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("Workspace write-ahead commit journal SIGKILL crash durability", () => {
  it("rolls back uncommitted journal, revision, and dead-PID temps when SIGKILL hits before head.json commit", async () => {
    const preCommitScript = `
      import { writeFileSync } from "node:fs";
      import { join } from "node:path";
      import { withSidecarRollback } from "./src/workspace/sidecar-store.ts";
      import { withWorkspaceLock } from "./src/workspace/store.ts";
      const ref = { id: "ws", dir: process.env.WS_DIR };
      const nextSidecar = JSON.parse(process.env.NEXT_SIDECAR);
      const revRecord = JSON.parse(process.env.UNCOMMITTED_REV);
      withWorkspaceLock(ref, () => {
        withSidecarRollback(ref, nextSidecar, () => {
          writeFileSync(join(ref.dir, "revisions", "000002.json"), JSON.stringify(revRecord) + "\\n");
          writeFileSync(join(ref.dir, \`.tmp-\${process.pid}-00000000-0000-4000-8000-000000000001\`), "orphan");
          writeFileSync(join(ref.dir, "revisions", \`.tmp-\${process.pid}-00000000-0000-4000-8000-000000000002\`), "orphan-rev");
          process.stdout.write("READY\\n");
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15000);
        }, 2);
      });
    `;

    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 100_000, max: 9_000_000 }),
        fc.integer({ min: 100_000, max: 9_000_000 }),
        fc.constantFrom("unknown", "rejected", "accepted"),
        async (initialWages, nextWages, nextFederalStatus) => {
          const root = tempRoot();
          const resolved = resolveWorkspaceRef("ws", root);
          if (!resolved.ok) throw new Error(resolved.error);
          const ref = resolved.value;
          initWorkspace(ref, sampleInput(initialWages), NOW);
          const initialSidecar: WorkspaceSidecar = { schemaVersion: 1, filingProgress: { federal: "pending" } };
          const nextSidecar: WorkspaceSidecar = { schemaVersion: 1, filingProgress: { federal: nextFederalStatus } };
          expect(writeWorkspaceSidecarUnlocked(ref, initialSidecar).ok).toBe(true);

          const uncommittedRev = {
            schemaVersion: 1,
            revision: 2,
            parent: 1,
            op: "edit",
            createdAt: NEXT_NOW,
            changes: [],
            input: sampleInput(nextWages),
          };
          const { signal } = await spawnAndSigkill(preCommitScript, {
            WS_DIR: ref.dir,
            NEXT_SIDECAR: JSON.stringify(nextSidecar),
            UNCOMMITTED_REV: JSON.stringify(uncommittedRev),
          });
          expect(signal).toBe("SIGKILL");
          expect(existsSync(join(ref.dir, WORKSPACE_COMMIT_JOURNAL_FILE))).toBe(true);
          expect(statSync(join(ref.dir, WORKSPACE_COMMIT_JOURNAL_FILE)).mode & 0o777).toBe(0o600);
          expect(existsSync(join(ref.dir, "revisions", "000002.json"))).toBe(true);

          const headAfterRecovery = withWorkspaceLock(ref, () => readHead(ref));
          expect(headAfterRecovery).toEqual({ ok: true, value: { head: 1, redo: [] } });
          expect(readWorkspaceSidecar(ref)).toEqual({ ok: true, value: initialSidecar });
          expect(existsSync(join(ref.dir, WORKSPACE_COMMIT_JOURNAL_FILE))).toBe(false);
          expect(existsSync(join(ref.dir, "revisions", "000002.json"))).toBe(false);
          expect(readdirSync(ref.dir).filter((name) => name.startsWith(".tmp-"))).toEqual([]);
          expect(readdirSync(join(ref.dir, "revisions")).filter((name) => name.startsWith(".tmp-"))).toEqual([]);
        },
      ),
      { numRuns: 3 },
    );
  });

  it("rolls forward sidecar.json and cleans journal and dead-PID temps when SIGKILL hits after head.json commit", async () => {
    const postCommitScript = `
      import { writeFileSync } from "node:fs";
      import { join } from "node:path";
      import { appendRevisionUnlocked } from "./src/workspace/revisions.ts";
      import { withSidecarRollback } from "./src/workspace/sidecar-store.ts";
      import { withWorkspaceLock } from "./src/workspace/store.ts";
      const ref = { id: "ws", dir: process.env.WS_DIR };
      const nextSidecar = JSON.parse(process.env.NEXT_SIDECAR);
      const entry = JSON.parse(process.env.NEXT_ENTRY);
      withWorkspaceLock(ref, () => {
        withSidecarRollback(ref, nextSidecar, () => {
          const rec = appendRevisionUnlocked(ref, entry);
          writeFileSync(join(ref.dir, \`.tmp-\${process.pid}-00000000-0000-4000-8000-000000000003\`), "orphan");
          process.stdout.write("READY\\n");
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15000);
          return rec;
        }, 2);
      });
    `;

    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 100_000, max: 9_000_000 }),
        fc.integer({ min: 100_000, max: 9_000_000 }),
        fc.constantFrom("rejected", "accepted"),
        async (initialWages, nextWages, nextFederalStatus) => {
          const root = tempRoot();
          const resolved = resolveWorkspaceRef("ws", root);
          if (!resolved.ok) throw new Error(resolved.error);
          const ref = resolved.value;
          initWorkspace(ref, sampleInput(initialWages), NOW);
          const initialSidecar: WorkspaceSidecar = { schemaVersion: 1, filingProgress: { federal: "pending" } };
          const nextSidecar: WorkspaceSidecar = { schemaVersion: 1, filingProgress: { federal: nextFederalStatus } };
          expect(writeWorkspaceSidecarUnlocked(ref, initialSidecar).ok).toBe(true);

          const entry = { parent: 1, op: "edit", changes: [], input: sampleInput(nextWages), createdAt: NEXT_NOW };
          const { signal } = await spawnAndSigkill(postCommitScript, {
            WS_DIR: ref.dir,
            NEXT_SIDECAR: JSON.stringify(nextSidecar),
            NEXT_ENTRY: JSON.stringify(entry),
          });
          expect(signal).toBe("SIGKILL");
          expect(readHead(ref)).toEqual({ ok: true, value: { head: 2, redo: [] } });
          expect(JSON.parse(readFileSync(join(ref.dir, "sidecar.json"), "utf8"))).toEqual(initialSidecar);
          expect(existsSync(join(ref.dir, WORKSPACE_COMMIT_JOURNAL_FILE))).toBe(true);

          expect(readWorkspaceSidecar(ref)).toEqual({ ok: true, value: nextSidecar });
          expect(readHead(ref)).toEqual({ ok: true, value: { head: 2, redo: [] } });
          expect(existsSync(join(ref.dir, WORKSPACE_COMMIT_JOURNAL_FILE))).toBe(false);
          expect(readdirSync(ref.dir).filter((name) => name.startsWith(".tmp-"))).toEqual([]);
          const rev2 = readRevision(ref, 2);
          expect(rev2.ok).toBe(true);
        },
      ),
      { numRuns: 3 },
    );
  });

  it("sweeps dead-PID .tmp-* files, preserves live-PID .tmp-* files, and rejects symlink journals with ELOOP", async () => {
    const root = tempRoot();
    const resolved = resolveWorkspaceRef("ws", root);
    if (!resolved.ok) throw new Error(resolved.error);
    const ref = resolved.value;
    initWorkspace(ref, sampleInput(5_000_000), NOW);
    syncDir(ref.dir);

    const { child: deadChild, pid: deadPid } = await spawnSleeper();
    await stopChild(deadChild);
    const { pid: livePid } = await spawnSleeper();

    const deadTemp = join(ref.dir, `.tmp-${deadPid}-00000000-0000-4000-8000-000000000010`);
    const liveTemp = join(ref.dir, `.tmp-${livePid}-00000000-0000-4000-8000-000000000011`);
    const symlinkTarget = join(root, "outside.txt");
    const symlinkTemp = join(ref.dir, `.tmp-${deadPid}-00000000-0000-4000-8000-000000000012`);

    writeFileSync(deadTemp, "dead");
    writeFileSync(liveTemp, "live");
    writeFileSync(symlinkTarget, "keep");
    symlinkSync(symlinkTarget, symlinkTemp);

    expect(withWorkspaceLock(ref, () => readHead(ref))).toEqual({ ok: true, value: { head: 1, redo: [] } });
    expect(existsSync(deadTemp)).toBe(false);
    expect(existsSync(liveTemp)).toBe(true);
    expect(lstatSync(symlinkTemp).isSymbolicLink()).toBe(true);
    expect(existsSync(symlinkTarget)).toBe(true);

    symlinkSync(symlinkTarget, join(ref.dir, WORKSPACE_COMMIT_JOURNAL_FILE));
    expect(() => withWorkspaceLock(ref, () => readHead(ref))).toThrow(/symlink/i);
  });
});

describe("Returns Hub patchHubReturn commit journal SIGKILL crash durability", () => {
  it("recovers exact patched hub metadata when SIGKILL hits between revision append and hub-index.json write", async () => {
    const hubCrashScript = `
      import { writeFileSync } from "node:fs";
      import { join } from "node:path";
      import { patchHubReturn } from "./src/workspace/hub.ts";
      const root = process.env.HUB_ROOT;
      const id = process.env.WS_ID;
      const patch = JSON.parse(process.env.HUB_PATCH);
      const value = JSON.parse(process.env.NEXT_INPUT);
      patchHubReturn(root, id, {
        expectedRevision: 1,
        patch,
        input: { expectedHead: 1, value },
        now: process.env.NEXT_NOW,
        beforeIndexWrite: () => {
          writeFileSync(join(root, \`.tmp-\${process.pid}-00000000-0000-4000-8000-000000000020\`), "hub-orphan");
          process.stdout.write("READY\\n");
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15000);
        },
      });
    `;

    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9 _-]{1,24}$/).map((s) => s.trim()),
        fc.constantFrom("draft", "ready", "filed", "amended"),
        fc.boolean(),
        fc.integer({ min: 100_000, max: 9_000_000 }),
        async (nextLabel, nextStatus, archived, nextWages) => {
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

          const { signal } = await spawnAndSigkill(hubCrashScript, {
            HUB_ROOT: root,
            WS_ID: created.workspaceId,
            HUB_PATCH: JSON.stringify({ label: nextLabel, status: nextStatus, archived }),
            NEXT_INPUT: JSON.stringify(sampleInput(nextWages)),
            NEXT_NOW,
          });
          expect(signal).toBe("SIGKILL");
          expect(readHead(ref)).toEqual({ ok: true, value: { head: 2, redo: [] } });
          expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(true);
          expect(statSync(join(root, HUB_COMMIT_JOURNAL_FILE)).mode & 0o777).toBe(0o600);
          expect(readHubIndex(root)).toMatchObject({ ok: true, value: { returns: [{ label: "Original 2025" }] } });

          const recovered = readHubIndexAt(root).returns.find((entry) => entry.workspaceId === created.workspaceId);
          expect(recovered).toEqual({
            ...created,
            label: nextLabel,
            status: nextStatus,
            updatedAt: NEXT_NOW,
            revision: 2,
            ...(archived ? { archivedAt: NEXT_NOW } : {}),
          });
          expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(false);
          expect(readdirSync(root).filter((name) => name.startsWith(".tmp-"))).toEqual([]);
        },
      ),
      { numRuns: 3 },
    );
  });

  it("discards an uncommitted hub journal when workspace head did not advance", () => {
    const root = tempRoot();
    const household = createHousehold(root, "Home", NOW);
    const created = createHubReturn(root, {
      householdId: household.id,
      taxYear: 2025,
      label: "Original 2025",
      input: sampleInput(5_000_000),
      now: NOW,
    });
    stageHubCommitJournal(root, created.workspaceId, 2, {
      ...created,
      label: "Uncommitted Label",
      status: "ready",
      updatedAt: NEXT_NOW,
      revision: 2,
    });
    expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(true);

    createHousehold(root, "Trigger Discard", NEXT_NOW);

    expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(false);
    expect(readHubIndexAt(root).returns.find((entry) => entry.workspaceId === created.workspaceId)).toEqual(created);
  });
});
