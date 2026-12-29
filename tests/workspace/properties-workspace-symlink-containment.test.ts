import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import {
  hasPendingWorkspaceRecovery,
  inferNextTargetHead,
  recoverWorkspaceOnLock,
  removeWorkspaceCommitJournal,
  stageWorkspaceCommitJournal,
  WORKSPACE_COMMIT_JOURNAL_FILE,
} from "../../src/workspace/commit-journal.js";
import { errorCode, syncDir } from "../../src/workspace/fs-safe.js";
import { createHousehold, createHubReturn, listHub } from "../../src/workspace/hub.js";
import { sanitizeStoreError, withFileLock } from "../../src/workspace/lock.js";
import {
  readWorkspaceSidecar,
  readWorkspaceSidecarUnlocked,
  SIDECAR_FILE,
  withSidecarRollback,
  writeWorkspaceSidecarUnlocked,
} from "../../src/workspace/sidecar-store.js";
import {
  appendRevision,
  appendRevisionUnlocked,
  CHECKOFF_FILE,
  HEAD_FILE,
  initWorkspaceEntry,
  listRevisionNumbers,
  readHead,
  readRevisionBase,
  readRunnerCheckoffs,
  resolveWorkspaceRef,
  saveRunnerDelta,
  tryWithWorkspaceReadRecovery,
  type WorkspaceRef,
  withWorkspaceLock,
  withWorkspaceReadRecovery,
  workspaceState,
  writeHead,
} from "../../src/workspace/store.js";

const NOW = "2026-04-01T00:00:00.000Z";
const roots: string[] = [];

function tempBase(): string {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-symlink-containment-")));
  roots.push(base);
  return base;
}

function getDeadPid(): number {
  const res = spawnSync(process.execPath, ["-e", "process.exit(0)"]);
  if (typeof res.pid === "number" && res.pid > 0 && res.pid !== process.pid) return res.pid;
  return 999_999;
}

function snapshotTree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (current: string, prefix: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(current, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        out[rel] = "<dir>";
        walk(full, rel);
      } else {
        out[rel] = readFileSync(full, "utf8");
      }
    }
  };
  walk(dir, "");
  return out;
}

function expectEloop(fn: () => unknown): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(Error);
  expect(errorCode(caught)).toBe("ELOOP");
  expect(sanitizeStoreError(caught)).toBe("Symlink rejected inside the workspace.");
}

function revisionFileName(rev: number): string {
  return `${String(rev).padStart(6, "0")}.json`;
}

function sampleRevision(rev: number, parent: number | null, secretTag: string): string {
  return `${JSON.stringify({
    schemaVersion: 1,
    revision: rev,
    parent,
    op: rev === 1 ? "init" : "edit",
    createdAt: NOW,
    changes: [],
    input: { taxYear: 2025, filingStatus: "single", secretTag },
  })}\n`;
}

const workspaceIdArb = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9_-]{0,20}$/);

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("workspace directory symlink containment", () => {
  it.each(["file", "symlink"])("defers indexed trash recovery without locking while a %s blocks restoration", (mode) => {
    const deadPid = getDeadPid();
    fc.assert(
      fc.property(fc.uuid(), (uuid) => {
        const root = tempBase();
        const outside = tempBase();
        writeFileSync(join(outside, "sentinel"), uuid);
        const before = snapshotTree(outside);
        const household = createHousehold(root, "Home", NOW);
        const { workspaceId } = createHubReturn(root, {
          householdId: household.id,
          taxYear: 2025,
          label: "Return",
          input: { taxYear: 2025, filingStatus: "single", state: "TX", roundingMode: "cents" },
          now: NOW,
        });
        const live = join(root, workspaceId);
        const trash = `.trash-${deadPid}-${uuid}.${workspaceId}`;
        renameSync(live, join(root, trash));
        if (mode === "file") writeFileSync(live, uuid);
        else symlinkSync(outside, live);
        const state = () => listHub(root).households[0]?.returns[0]?.state;
        expect(state()).toBe("corrupt");
        withFileLock(join(root, ".hub-index.lock"), () => expect(state()).toBe("corrupt"));
        expect(snapshotTree(outside)).toEqual(before);
        rmSync(live);
        expect(state()).toBe("workspace");
        expect(readdirSync(root)).not.toContain(trash);
      }),
      { numRuns: 3 },
    );
  });

  it("rejects symlinked workspace IDs in resolveWorkspaceRef while allowing missing and real directories", () => {
    fc.assert(
      fc.property(workspaceIdArb, fc.boolean(), (id, dangling) => {
        const base = tempBase();
        const hubRoot = join(base, "hub");
        const outside = join(base, "outside");
        mkdirSync(hubRoot, { recursive: true });
        if (!dangling) mkdirSync(outside, { recursive: true });

        const missingRef = resolveWorkspaceRef(id, hubRoot);
        expect(missingRef.ok).toBe(true);
        if (missingRef.ok) {
          expect(missingRef.value.id).toBe(id);
          expect(workspaceState(missingRef.value)).toBe("missing");
        }

        symlinkSync(outside, join(hubRoot, id));
        const symRef = resolveWorkspaceRef(id, hubRoot);
        expect(symRef.ok).toBe(false);
        if (!symRef.ok) expect(symRef.error).toMatch(/symlink/i);
        expect(workspaceState({ id, dir: join(hubRoot, id) })).toBe("foreign");

        rmSync(join(hubRoot, id), { force: true });
        mkdirSync(join(hubRoot, id), { recursive: true });
        const realRef = resolveWorkspaceRef(id, hubRoot);
        expect(realRef.ok).toBe(true);
      }),
      { numRuns: 20 },
    );
  });

  it("reports corrupt in workspaceState when revisions is a symlink or non-directory", () => {
    fc.assert(
      fc.property(workspaceIdArb, fc.constantFrom("symlink", "file", "missing"), (id, mode) => {
        const base = tempBase();
        const hubRoot = join(base, "hub");
        const outside = join(base, "outside-revs");
        mkdirSync(hubRoot, { recursive: true });
        mkdirSync(outside, { recursive: true });

        const resolved = resolveWorkspaceRef(id, hubRoot);
        expect(resolved.ok).toBe(true);
        if (!resolved.ok) return;
        initWorkspaceEntry(resolved.value, { parent: null, op: "init", changes: [], input: { taxYear: 2025 }, createdAt: NOW });
        expect(workspaceState(resolved.value)).toBe("workspace");

        const revsPath = join(resolved.value.dir, "revisions");
        rmSync(revsPath, { recursive: true, force: true });
        if (mode === "symlink") symlinkSync(outside, revsPath);
        if (mode === "file") writeFileSync(revsPath, "not a directory\n");

        expect(workspaceState(resolved.value)).toBe("corrupt");
      }),
      { numRuns: 15 },
    );
  });

  it("blocks all operations when ref.dir is a symlink and leaves outside files untouched", () => {
    const deadPid = getDeadPid();
    fc.assert(
      fc.property(workspaceIdArb, fc.integer({ min: 1, max: 20 }), (id, rev) => {
        const base = tempBase();
        const hubRoot = join(base, "hub");
        const outside = join(base, "outside-ws");
        const outsideRevs = join(outside, "revisions");
        mkdirSync(hubRoot, { recursive: true });
        mkdirSync(outsideRevs, { recursive: true });

        writeFileSync(join(outside, HEAD_FILE), `${JSON.stringify({ head: rev, redo: [] })}\n`);
        writeFileSync(join(outside, SIDECAR_FILE), `${JSON.stringify({ schemaVersion: 1, answers: { states: "no" } })}\n`);
        writeFileSync(join(outside, CHECKOFF_FILE), `${JSON.stringify({ paper: { a1: "b2" } })}\n`);
        writeFileSync(
          join(outside, WORKSPACE_COMMIT_JOURNAL_FILE),
          `${JSON.stringify({ schemaVersion: 1, targetHead: rev + 1, sidecar: { schemaVersion: 1 } })}\n`,
        );
        writeFileSync(join(outside, `.tmp-${deadPid}-11111111-2222-4333-8444-555555555555`), "outside-temp");
        writeFileSync(join(outsideRevs, revisionFileName(rev)), sampleRevision(rev, rev > 1 ? rev - 1 : null, "outside-secret"));
        writeFileSync(join(outsideRevs, revisionFileName(rev + 1)), sampleRevision(rev + 1, rev, "outside-uncommitted"));
        writeFileSync(join(outsideRevs, `.tmp-${deadPid}-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee`), "outside-rev-temp");

        const linkDir = join(hubRoot, id);
        symlinkSync(outside, linkDir);
        const ref: WorkspaceRef = { id, dir: linkDir };
        const before = snapshotTree(outside);

        const headRes = readHead(ref);
        expect(headRes.ok).toBe(false);
        if (!headRes.ok) expect(headRes.error).toMatch(/symlink/i);

        const revRes = readRevisionBase(ref, rev);
        expect(revRes.ok).toBe(false);
        if (!revRes.ok) expect(revRes.error).toMatch(/symlink/i);

        const sidecarRes = readWorkspaceSidecarUnlocked(ref);
        expect(sidecarRes.ok).toBe(false);
        if (!sidecarRes.ok) expect(sidecarRes.error).toMatch(/symlink/i);

        expectEloop(() => writeHead(ref, { head: rev + 2, redo: [] }));
        expectEloop(() => listRevisionNumbers(ref));
        expectEloop(() => appendRevisionUnlocked(ref, { parent: rev, op: "edit", changes: [], input: { taxYear: 2025 }, createdAt: NOW }));
        expectEloop(() => appendRevision(ref, rev, { parent: rev, op: "edit", changes: [], input: { taxYear: 2025 }, createdAt: NOW }));
        expectEloop(() => withWorkspaceLock(ref, () => "should-not-run"));
        expectEloop(() => withWorkspaceReadRecovery(ref, () => "should-not-run"));
        expectEloop(() => tryWithWorkspaceReadRecovery(ref, () => "should-not-run"));
        expectEloop(() => readWorkspaceSidecar(ref));
        expectEloop(() => writeWorkspaceSidecarUnlocked(ref, { schemaVersion: 1 }));
        expectEloop(() => withSidecarRollback(ref, { schemaVersion: 1 }, () => "should-not-run"));
        expectEloop(() => readRunnerCheckoffs(ref));
        expectEloop(() => saveRunnerDelta(ref, { provider: "paper", set: { x1: "y2" }, remove: [] }));
        expectEloop(() => hasPendingWorkspaceRecovery(ref.dir));
        expectEloop(() => inferNextTargetHead(ref.dir));
        expectEloop(() => stageWorkspaceCommitJournal(ref.dir, rev + 1, { schemaVersion: 1 }));
        expectEloop(() => removeWorkspaceCommitJournal(ref.dir));
        expectEloop(() => recoverWorkspaceOnLock(ref.dir));
        expectEloop(() => syncDir(ref.dir));
        expectEloop(() => initWorkspaceEntry(ref, { parent: null, op: "init", changes: [], input: { taxYear: 2025 }, createdAt: NOW }));

        expect(snapshotTree(outside)).toEqual(before);
      }),
      { numRuns: 15 },
    );
  });

  it("blocks revision and recovery operations when revisions is a symlink and leaves outside files untouched", () => {
    const deadPid = getDeadPid();
    fc.assert(
      fc.property(workspaceIdArb, fc.integer({ min: 1, max: 20 }), (id, rev) => {
        const base = tempBase();
        const hubRoot = join(base, "hub");
        const outside = join(base, "outside-revs");
        mkdirSync(hubRoot, { recursive: true });
        mkdirSync(outside, { recursive: true });

        const resolved = resolveWorkspaceRef(id, hubRoot);
        expect(resolved.ok).toBe(true);
        if (!resolved.ok) return;
        const ref = resolved.value;
        initWorkspaceEntry(ref, { parent: null, op: "init", changes: [], input: { taxYear: 2025 }, createdAt: NOW });

        writeFileSync(join(outside, revisionFileName(1)), sampleRevision(1, null, "outside-rev-1"));
        writeFileSync(join(outside, revisionFileName(rev + 1)), sampleRevision(rev + 1, 1, "outside-above-head"));
        writeFileSync(join(outside, `.tmp-${deadPid}-12345678-1234-4123-8123-123456789abc`), "outside-rev-temp");

        const revsPath = join(ref.dir, "revisions");
        rmSync(revsPath, { recursive: true, force: true });
        symlinkSync(outside, revsPath);
        stageWorkspaceCommitJournal(ref.dir, rev + 5, { schemaVersion: 1 });

        const before = snapshotTree(outside);

        expect(workspaceState(ref)).toBe("corrupt");

        const revRes = readRevisionBase(ref, 1);
        expect(revRes.ok).toBe(false);
        if (!revRes.ok) expect(revRes.error).toMatch(/symlink/i);

        expectEloop(() => listRevisionNumbers(ref));
        expectEloop(() => appendRevisionUnlocked(ref, { parent: 1, op: "edit", changes: [], input: { taxYear: 2025 }, createdAt: NOW }));
        expectEloop(() => appendRevision(ref, 1, { parent: 1, op: "edit", changes: [], input: { taxYear: 2025 }, createdAt: NOW }));
        expectEloop(() => inferNextTargetHead(ref.dir));
        expectEloop(() => recoverWorkspaceOnLock(ref.dir));
        expectEloop(() => withWorkspaceLock(ref, () => "should-not-run"));
        expectEloop(() => syncDir(revsPath));

        expect(snapshotTree(outside)).toEqual(before);
      }),
      { numRuns: 15 },
    );
  });

  it("preserves normal workspace operations when directories are real", () => {
    const base = tempBase();
    const hubRoot = join(base, "hub");
    mkdirSync(hubRoot, { recursive: true });
    const resolved = resolveWorkspaceRef("normal-ws", hubRoot);
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    const ref = resolved.value;

    const r1 = initWorkspaceEntry(ref, { parent: null, op: "init", changes: [], input: { taxYear: 2025 }, createdAt: NOW });
    expect(r1.revision).toBe(1);
    expect(workspaceState(ref)).toBe("workspace");
    expect(listRevisionNumbers(ref)).toEqual([1]);

    const r2 = appendRevision(ref, 1, {
      parent: 1,
      op: "edit",
      changes: [],
      input: { taxYear: 2025, filingStatus: "single" },
      createdAt: NOW,
    });
    expect(r2.revision).toBe(2);
    expect(readHead(ref)).toEqual({ ok: true, value: { head: 2, redo: [] } });
    expect(readRevisionBase(ref, 2)).toMatchObject({ ok: true, value: { revision: 2, parent: 1 } });

    const sidecarWrite = writeWorkspaceSidecarUnlocked(ref, { schemaVersion: 1, answers: { states: "no" } });
    expect(sidecarWrite.ok).toBe(true);
    expect(readWorkspaceSidecar(ref)).toEqual({ ok: true, value: { schemaVersion: 1, answers: { states: "no" } } });

    const checkoffs = saveRunnerDelta(ref, { provider: "paper", set: { a1: "b2" }, remove: [] });
    expect(checkoffs).toEqual({ paper: { a1: "b2" } });
    expect(readRunnerCheckoffs(ref)).toEqual({ paper: { a1: "b2" } });

    stageWorkspaceCommitJournal(ref.dir, 2, { schemaVersion: 1, answers: { states: "yes" } });
    expect(hasPendingWorkspaceRecovery(ref.dir)).toBe(true);
    recoverWorkspaceOnLock(ref.dir);
    expect(hasPendingWorkspaceRecovery(ref.dir)).toBe(false);
    expect(readWorkspaceSidecar(ref)).toEqual({ ok: true, value: { schemaVersion: 1, answers: { states: "yes" } } });
  });
});
