import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  HUB_COMMIT_JOURNAL_FILE,
  readPersistedHubCommitId,
  recoverWorkspaceOnLock,
  stageHubCommitJournal,
  stageWorkspaceCommitJournal,
  WORKSPACE_COMMIT_JOURNAL_FILE,
} from "../../src/workspace/commit-journal.js";
import {
  appendSidecarEntries,
  branchSidecarEntries,
  evaluateWorkpaperExtractionReviewGate,
  pendingWorkspaceExtractionReviews,
  resolveSupersededSchemaValidationEntries,
} from "../../src/workspace/extraction-review.js";
import { syncDir, writeAtomicExclusive } from "../../src/workspace/fs-safe.js";
import {
  createHousehold,
  createHubReturn,
  deleteHubReturn,
  hubWorkspaceRef,
  patchHubReturn,
  readHubIndexAt,
} from "../../src/workspace/hub.js";
import { readHubIndex } from "../../src/workspace/hub-index.js";
import { appendRevisionUnlocked, readRevision } from "../../src/workspace/revisions.js";
import { beginDeferredPrune, endDeferredPrune, type IngestWarningEntry } from "../../src/workspace/sidecar-io.js";
import { readWorkspaceSidecarUnlocked, withSidecarRollback, writeWorkspaceSidecarUnlocked } from "../../src/workspace/sidecar-store.js";
import {
  listRevisionNumbers,
  pruneRevisionsWith,
  readHead,
  type WorkspaceRef,
  withWorkspaceLock,
  writeHead,
} from "../../src/workspace/store.js";
import {
  crashAt,
  type DurabilityAction,
  type DurabilityFault,
  durabilityFaults,
  exploreDurability,
  initialDurabilityState,
  MAX_DURABILITY_REVISIONS,
  oracleActiveReviewIds,
  stepDurability,
} from "../helpers/workspace-durability-model.js";

const BASE_NOW = "2026-04-01T00:00:00.000Z";
const roots: string[] = [];

function resolveDeadPid(): number {
  const res = spawnSync(process.execPath, ["-e", "process.exit(0)"]);
  return typeof res.pid === "number" && res.pid > 0 && res.pid !== process.pid ? res.pid : 999_999;
}

const DEAD_PID = resolveDeadPid();

function tempRoot(): string {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-durability-model-")));
  roots.push(base);
  return join(base, "workspaces");
}

function sampleInput(wagesCents: number): Record<string, unknown> {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "cents",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme Corp", box1WagesCents: wagesCents, box2FedWithheldCents: 500_000 }],
  };
}

const digestFor = (id: number): string => id.toString(16).padStart(64, "0");
const codeForReview = (id: number): string => `nr:${digestFor(id)}:${id}:schema_validation`;
const labelForMeta = (metaRev: number): string => `Return v${metaRev}`;
const stepIso = (step: number): string => `2026-04-01T00:00:${String(step).padStart(2, "0")}.000Z`;
const trashDirsOf = (root: string): string[] =>
  readdirSync(root)
    .filter((name) => name.startsWith(".trash-"))
    .sort();

function reviewEntry(id: number, revision: number): IngestWarningEntry {
  return { code: codeForReview(id), message: `Review finding ${id} at rev ${revision}`, revision };
}

function reviewIdFromCode(code: string | undefined): number {
  const match = /^nr:([0-9a-f]{64}):(\d+):schema_validation$/.exec(code ?? "");
  if (!match?.[2]) throw new Error(`Unexpected review code: ${String(code)}`);
  return Number(match[2]);
}

function diskSnapshot(root: string, ref: WorkspaceRef) {
  const index = readHubIndex(root);
  const wsExists = existsSync(ref.dir);
  const head = wsExists ? readHead(ref) : null;
  const sidecar = wsExists ? readWorkspaceSidecarUnlocked(ref) : null;
  const revs = wsExists ? listRevisionNumbers(ref) : [];
  return {
    index: index.ok ? index.value : index.error,
    wsExists,
    head,
    lastHubCommitId: wsExists ? readPersistedHubCommitId(ref.dir) : undefined,
    sidecar,
    revs,
    hasWsJournal: wsExists && existsSync(join(ref.dir, WORKSPACE_COMMIT_JOURNAL_FILE)),
    hasHubJournal: existsSync(join(root, HUB_COMMIT_JOURNAL_FILE)),
    trash: trashDirsOf(root),
  };
}

class SimulatedCrash extends Error {}

function mustOk<T>(res: { ok: true; value: T } | { ok: false; error: string }): T {
  if (!res.ok) throw new Error(res.error);
  return res.value;
}

function appendEdit(ref: WorkspaceRef, parent: number, wages: number, now: string, maxRevs = MAX_DURABILITY_REVISIONS) {
  return appendRevisionUnlocked(ref, { parent, op: "edit", changes: [], input: sampleInput(wages), createdAt: now }, maxRevs);
}

function pickActiveReviewId(
  ref: WorkspaceRef,
  head: { head: number },
  record: { revision: number; parent: number | null },
  sidecar: ReturnType<typeof appendSidecarEntries>,
): number | undefined {
  return branchSidecarEntries(sidecar, { ref, head, record })
    .map((e) => reviewIdFromCode(e.code))
    .sort((a, b) => a - b)[0];
}

function assertDeleteSkipsWorkspaceRecovery(root: string, ref: WorkspaceRef, wsId: string, expectedRevision: number): void {
  if (!existsSync(ref.dir)) return;
  const journalPath = join(ref.dir, WORKSPACE_COMMIT_JOURNAL_FILE);
  const hasWsJournal = existsSync(journalPath);
  const head = readHead(ref);
  const maxCommitted = head.ok ? Math.max(head.value.head, ...head.value.redo) : undefined;
  const orphanRevs = maxCommitted === undefined ? [] : listRevisionNumbers(ref).filter((rev) => rev > maxCommitted);
  if (!hasWsJournal && orphanRevs.length === 0) return;

  const probeRoot = tempRoot();
  cpSync(root, probeRoot, { recursive: true });
  const probeRef = hubWorkspaceRef(probeRoot, wsId);
  if (hasWsJournal) {
    const probeJournal = join(probeRef.dir, WORKSPACE_COMMIT_JOURNAL_FILE);
    unlinkSync(probeJournal);
    mkdirSync(probeJournal);
  }
  for (const rev of orphanRevs) {
    const probeOrphan = join(probeRef.dir, "revisions", `${String(rev).padStart(6, "0")}.json`);
    unlinkSync(probeOrphan);
    mkdirSync(probeOrphan);
  }
  deleteHubReturn(probeRoot, wsId, expectedRevision);
  expect(existsSync(probeRef.dir)).toBe(false);
  expect(trashDirsOf(probeRoot)).toEqual([]);
  expect(readHubIndexAt(probeRoot).returns.some((r) => r.workspaceId === wsId)).toBe(false);
}

function replayDurabilityTrace(trace: readonly DurabilityAction[]): { root: string; ref: WorkspaceRef; wsId: string } {
  const root = tempRoot();
  const household = createHousehold(root, "Home", BASE_NOW);
  let wages = 5_000_000;
  const nextWages = () => {
    wages += 100;
    return wages;
  };
  const created = createHubReturn(root, {
    householdId: household.id,
    taxYear: 2025,
    label: labelForMeta(0),
    input: sampleInput(wages),
    now: BASE_NOW,
  });
  const wsId = created.workspaceId;
  const ref = hubWorkspaceRef(root, wsId);
  expect(writeWorkspaceSidecarUnlocked(ref, { schemaVersion: 1, ingestWarnings: [reviewEntry(1, 1)] }).ok).toBe(true);

  let s = initialDurabilityState;
  const commitIds = new Map<number, string>();
  const wsLockedActions = new Set<DurabilityAction>([
    "recoverWorkspace",
    "edit",
    "submitReview",
    "resolveReview",
    "undo",
    "redo",
    "hubPatch",
  ]);

  for (let idx = 0; idx < trace.length; idx += 1) {
    const action = trace[idx];
    if (!action) continue;
    const t = stepDurability(s, action);
    const now = stepIso(idx + 1);

    if (action === "recoverWorkspace") {
      if (!s.deleted && s.workspaceDirPresent) {
        withWorkspaceLock(ref, () => undefined);
        const snap1 = diskSnapshot(root, ref);
        withWorkspaceLock(ref, () => undefined);
        expect(diskSnapshot(root, ref)).toEqual(snap1);
      }
    } else if (action === "recoverHub") {
      readHubIndexAt(root);
      const snap1 = diskSnapshot(root, ref);
      readHubIndexAt(root);
      expect(diskSnapshot(root, ref)).toEqual(snap1);
    } else if (action === "edit" || action === "submitReview" || action === "resolveReview" || action === "undo" || action === "redo") {
      if (!s.deleted && s.workspaceDirPresent) {
        withWorkspaceLock(ref, () => {
          const head = mustOk(readHead(ref));
          const rec = mustOk(readRevision(ref, head.head));
          if (action === "undo") {
            if (rec.parent !== null) writeHead(ref, { head: rec.parent, redo: [...head.redo, head.head] });
            return;
          }
          if (action === "redo") {
            const target = head.redo.at(-1);
            if (target !== undefined && readRevision(ref, target).ok) writeHead(ref, { head: target, redo: head.redo.slice(0, -1) });
            return;
          }
          const nextRev = (listRevisionNumbers(ref).at(-1) ?? 0) + 1;
          if (nextRev > 4) return;
          if (action === "edit") {
            appendEdit(ref, head.head, nextWages(), now);
            return;
          }
          const sidecar = mustOk(readWorkspaceSidecarUnlocked(ref));
          if (action === "submitReview") {
            if (s.oracleReviews.length >= 2) return;
            const nextSidecar = appendSidecarEntries(sidecar, [reviewEntry(s.nextReviewId, nextRev)]);
            withSidecarRollback(ref, nextSidecar, () => appendEdit(ref, head.head, nextWages(), now), nextRev);
            return;
          }
          const targetId = pickActiveReviewId(ref, head, rec, sidecar);
          if (targetId === undefined) return;
          const nextSidecar = resolveSupersededSchemaValidationEntries(
            sidecar,
            [{ pathDigest: digestFor(targetId), pageNumber: targetId }],
            nextRev,
            { ref, head, record: rec },
          );
          withSidecarRollback(ref, nextSidecar, () => appendEdit(ref, head.head, nextWages(), now), nextRev);
        });
      }
    } else if (action === "hubPatch") {
      if (t.hubIndexMetaRev !== s.hubIndexMetaRev && !t.deleted) {
        const entry = readHubIndexAt(root).returns.find((r) => r.workspaceId === wsId);
        if (!entry) throw new Error("Missing return before hubPatch");
        const headBefore = withWorkspaceLock(ref, () => mustOk(readHead(ref)));
        const patched = patchHubReturn(root, wsId, {
          expectedRevision: entry.revision,
          patch: { label: labelForMeta(t.hubIndexMetaRev) },
          input: { expectedHead: headBefore.head, value: sampleInput(nextWages()) },
          now,
        });
        pruneRevisionsWith(ref, { head: patched.head, redo: [] }, MAX_DURABILITY_REVISIONS);
        const persisted = readPersistedHubCommitId(ref.dir);
        expect(typeof persisted).toBe("string");
        if (persisted) commitIds.set(t.oracleCommittedHubMeta, persisted);
      } else if (s.trashPresent || s.hubJournal !== null) {
        readHubIndexAt(root);
      }
    } else if (action === "hubDelete") {
      if (!s.deleted) {
        const entry = readHubIndexAt(root).returns.find((r) => r.workspaceId === wsId);
        if (entry) {
          assertDeleteSkipsWorkspaceRecovery(root, ref, wsId, entry.revision);
          deleteHubReturn(root, wsId, entry.revision);
        }
      }
    } else if (action === "crashAt:preHead") {
      if (t.hubJournal !== null && s.hubJournal === null) {
        const entry = mustOk(readHubIndex(root)).returns.find((r) => r.workspaceId === wsId);
        const head = mustOk(readHead(ref));
        if (!entry) throw new Error("Missing return before preHead crash");
        const targetHead = t.hubJournal.targetHead;
        const commitId = `prehead-${t.hubJournal.metaRev}-${idx}`;
        stageHubCommitJournal(
          root,
          wsId,
          targetHead,
          { ...entry, label: labelForMeta(t.hubJournal.metaRev), updatedAt: now, revision: entry.revision + 1 },
          commitId,
        );
        const orphan = {
          schemaVersion: 1,
          revision: targetHead,
          parent: head.head,
          op: "edit",
          createdAt: now,
          changes: [],
          input: sampleInput(nextWages()),
          hubCommitId: commitId,
        };
        writeAtomicExclusive(join(ref.dir, "revisions", `${String(targetHead).padStart(6, "0")}.json`), `${JSON.stringify(orphan)}\n`);
      }
    } else if (action === "crashAt:postHeadPreSidecar") {
      if (t.wsJournal !== null && s.wsJournal === null) {
        withWorkspaceLock(ref, () => {
          const head = mustOk(readHead(ref));
          const rec = mustOk(readRevision(ref, head.head));
          const sidecar = mustOk(readWorkspaceSidecarUnlocked(ref));
          const nextRev = t.wsJournal?.targetHead ?? (listRevisionNumbers(ref).at(-1) ?? 0) + 1;
          let stagedSidecar = sidecar;
          if (s.oracleReviews.length < 2) {
            stagedSidecar = appendSidecarEntries(sidecar, [reviewEntry(s.nextReviewId, nextRev)]);
          } else {
            const targetId = pickActiveReviewId(ref, head, rec, sidecar);
            if (targetId === undefined) return;
            stagedSidecar = resolveSupersededSchemaValidationEntries(
              sidecar,
              [{ pathDigest: digestFor(targetId), pageNumber: targetId }],
              nextRev,
              { ref, head, record: rec },
            );
          }
          stageWorkspaceCommitJournal(ref.dir, nextRev, stagedSidecar);
          beginDeferredPrune(ref.dir);
          try {
            appendEdit(ref, head.head, nextWages(), now);
          } finally {
            endDeferredPrune(ref.dir);
          }
        });
      }
    } else if (action === "crashAt:postHeadPreIndex") {
      if (t.hubJournal !== null && s.hubJournal === null) {
        const entry = mustOk(readHubIndex(root)).returns.find((r) => r.workspaceId === wsId);
        const head = mustOk(readHead(ref));
        if (!entry) throw new Error("Missing return before postHeadPreIndex");
        let crashed = false;
        try {
          patchHubReturn(root, wsId, {
            expectedRevision: entry.revision,
            patch: { label: labelForMeta(t.hubJournal.metaRev) },
            input: { expectedHead: head.head, value: sampleInput(nextWages()) },
            now,
            beforeIndexWrite: () => {
              throw new SimulatedCrash("crash before hub-index.json write");
            },
          });
        } catch (err) {
          if (err instanceof SimulatedCrash) crashed = true;
          else throw err;
        }
        expect(crashed).toBe(true);
        pruneRevisionsWith(ref, { head: t.head, redo: [] }, MAX_DURABILITY_REVISIONS);
        const persisted = readPersistedHubCommitId(ref.dir);
        expect(typeof persisted).toBe("string");
        if (persisted) commitIds.set(t.oracleCommittedHubMeta, persisted);
      }
    } else if (action === "crashAt:postTrashPreIndex") {
      if (t.trashPresent && !s.trashPresent) {
        if (s.hubJournal !== null) readHubIndexAt(root);
        const trashDir = join(root, `.trash-${DEAD_PID}-${randomUUID()}.${wsId}`);
        withWorkspaceLock(
          ref,
          () => {
            renameSync(ref.dir, trashDir);
            syncDir(root);
          },
          { recover: false },
        );
        if (s.wsJournal !== null) {
          expect(existsSync(join(trashDir, WORKSPACE_COMMIT_JOURNAL_FILE))).toBe(true);
        }
      }
    }

    expect(existsSync(ref.dir)).toBe(t.workspaceDirPresent);
    expect(trashDirsOf(root).length > 0).toBe(t.trashPresent);
    expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(t.hubJournal !== null);

    if (t.workspaceDirPresent) {
      expect(existsSync(join(ref.dir, WORKSPACE_COMMIT_JOURNAL_FILE))).toBe(t.wsJournal !== null);
      const headNow = readHead(ref);
      expect(headNow).toEqual({ ok: true, value: { head: t.head, redo: t.redo } });
      const onDiskRevs = listRevisionNumbers(ref);
      expect(onDiskRevs).toEqual(t.onDiskRevs.map((r) => r.rev).sort((a, b) => a - b));
      expect(readPersistedHubCommitId(ref.dir)).toBe(t.lastHubCommitId === null ? undefined : commitIds.get(t.lastHubCommitId));

      if (wsLockedActions.has(action)) {
        const maxCommitted = Math.max(t.head, ...t.redo);
        expect(onDiskRevs.every((rev) => rev <= maxCommitted)).toBe(true);
      }

      if (t.wsJournal === null && headNow.ok) {
        const recNow = readRevision(ref, headNow.value.head);
        const sidecarNow = readWorkspaceSidecarUnlocked(ref);
        expect(recNow.ok).toBe(true);
        expect(sidecarNow.ok).toBe(true);
        if (recNow.ok && sidecarNow.ok) {
          const loaded = { ref, head: headNow.value, record: recNow.value };
          const expectedCodes = oracleActiveReviewIds(t).map(codeForReview).sort();
          const actualCodes = branchSidecarEntries(sidecarNow.value, loaded)
            .map((e) => e.code ?? "")
            .sort();
          expect(actualCodes).toEqual(expectedCodes);
          const pending = pendingWorkspaceExtractionReviews(sidecarNow.value, loaded, recNow.value.input);
          expect(pending).toHaveLength(expectedCodes.length);
          expect(evaluateWorkpaperExtractionReviewGate(recNow.value.input, pending).ok).toBe(expectedCodes.length === 0);
        }
      }
    }

    if (!t.deleted && t.workspaceDirPresent && t.hubJournal === null) {
      const idxNow = readHubIndex(root);
      expect(idxNow.ok).toBe(true);
      if (idxNow.ok) {
        const entryNow = idxNow.value.returns.find((r) => r.workspaceId === wsId);
        expect(entryNow?.revision).toBe(1 + t.oracleCommittedHubMeta);
        expect(entryNow?.label).toBe(labelForMeta(t.oracleCommittedHubMeta));
      }
    }

    if (t.deleted) {
      expect(existsSync(ref.dir)).toBe(false);
      expect(trashDirsOf(root)).toEqual([]);
      const idxNow = readHubIndex(root);
      expect(idxNow.ok).toBe(true);
      if (idxNow.ok) expect(idxNow.value.returns.some((r) => r.workspaceId === wsId)).toBe(false);
    }

    s = t;
  }

  return { root, ref, wsId };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("Bounded workspace crash-prune-hub-sidecar state-machine verifier", () => {
  it("exhaustively verifies all reachable crash, prune, hub-journal, and sidecar states", () => {
    const result = exploreDurability();
    expect(result.failure).toBeNull();
    expect(result.states).toBe(4560);
    expect(result.edges).toBe(59280);
    expect(result.crashStates).toBe(3186);
  });

  const faultExpectations: Record<DurabilityFault, RegExp> = {
    deleteRunsWorkspaceRecovery: /^invariant3: deleteHubReturn ran workspace recovery$/,
    pruneSkipsSidecarReconcile: /^invariant1: active reviews mismatch/,
    noOrphanSweepTrustsRevFile: /^invariant3: orphan revision above max\(head, \.\.\.redo\) after lock recovery$/,
    hubRecoveryRequiresExactHead: /^invariant2: hub-index meta=/,
  };

  for (const fault of durabilityFaults) {
    it(`kills retro-mutant ${fault} and replays its minimal counterexample on real temp-dir FS`, () => {
      const result = exploreDurability(fault);
      expect(result.failure).not.toBeNull();
      if (!result.failure) return;
      expect(result.failure.error).toMatch(faultExpectations[fault]);
      expect(result.failure.trace.length).toBeGreaterThanOrEqual(2);
      replayDurabilityTrace(result.failure.trace);
    });
  }

  const realFsTraces: [string, DurabilityAction[]][] = [
    ["fail-closed review preservation across undone off-branch resolution and pruning (#887)", ["resolveReview", "undo", "edit", "edit"]],
    [
      "hub/workspace atomicity when undo moves head before hub recovery (#762)",
      [crashAt("postHeadPreIndex"), "undo", "recoverHub", "redo"],
    ],
    [
      "hub/workspace atomicity when later edits prune targetHead before hub recovery (#762/#875)",
      [crashAt("postHeadPreIndex"), "edit", "edit", "recoverHub"],
    ],
    [
      "aborted preHead commit swept on lock recovery and discarded by hub recovery (#875)",
      [crashAt("preHead"), "recoverWorkspace", "recoverHub"],
    ],
    [
      "postHeadPreSidecar rolls forward review and preserves it across subsequent pruning",
      [crashAt("postHeadPreSidecar"), "recoverWorkspace", "edit", "edit"],
    ],
    [
      "simultaneous hub and workspace crash journals recover atomically and idempotently",
      [crashAt("postHeadPreIndex"), crashAt("postHeadPreSidecar"), "recoverHub", "recoverWorkspace"],
    ],
    [
      "postTrashPreIndex preserves pending wsJournal without running workspace recovery (#1088)",
      [crashAt("postHeadPreSidecar"), crashAt("postTrashPreIndex"), "recoverHub", "recoverWorkspace"],
    ],
    ["deleteHubReturn after preHead orphan deletes cleanly without running workspace recovery (#1088)", [crashAt("preHead"), "hubDelete"]],
    [
      "deleteHubReturn after pending crash journal deletes cleanly and recoverHub never revives (#1088)",
      [crashAt("postHeadPreSidecar"), "hubDelete", "recoverHub"],
    ],
  ];

  for (const [name, trace] of realFsTraces) {
    it(`replays real-FS trace: ${name}`, () => {
      replayDurabilityTrace(trace);
    });
  }

  it("verifies idempotent recovery from all four crash points on real temp-dir FS", () => {
    const crashTraces: DurabilityAction[][] = [
      [crashAt("preHead")],
      [crashAt("postHeadPreSidecar")],
      [crashAt("postHeadPreIndex"), "undo"],
      [crashAt("postHeadPreSidecar"), crashAt("postTrashPreIndex")],
    ];
    for (const prefix of crashTraces) {
      const { root, ref } = replayDurabilityTrace(prefix);
      readHubIndexAt(root);
      if (existsSync(ref.dir)) recoverWorkspaceOnLock(ref.dir);
      const afterFirst = diskSnapshot(root, ref);
      readHubIndexAt(root);
      if (existsSync(ref.dir)) recoverWorkspaceOnLock(ref.dir);
      expect(diskSnapshot(root, ref)).toEqual(afterFirst);
    }
  });

  it("preserves unresolved legacy-pruned ancestor findings and sweeps dead-PID post-delete trash without revival", () => {
    const root = tempRoot();
    const household = createHousehold(root, "Legacy", BASE_NOW);
    const created = createHubReturn(root, {
      householdId: household.id,
      taxYear: 2025,
      label: labelForMeta(0),
      input: sampleInput(5_000_000),
      now: BASE_NOW,
    });
    const ref = hubWorkspaceRef(root, created.workspaceId);
    appendRevisionUnlocked(ref, { parent: 1, op: "edit", changes: [], input: sampleInput(5_000_100), createdAt: stepIso(1) }, 10);
    appendRevisionUnlocked(ref, { parent: 2, op: "edit", changes: [], input: sampleInput(5_000_200), createdAt: stepIso(2) }, 10);
    expect(writeWorkspaceSidecarUnlocked(ref, { schemaVersion: 1, ingestWarnings: [reviewEntry(1, 1)] }).ok).toBe(true);

    unlinkSync(join(ref.dir, "revisions", "000001.json"));
    const rev2Path = join(ref.dir, "revisions", "000002.json");
    writeFileSync(rev2Path, `${JSON.stringify({ ...JSON.parse(readFileSync(rev2Path, "utf8")), parent: null })}\n`);

    appendRevisionUnlocked(
      ref,
      { parent: 3, op: "edit", changes: [], input: sampleInput(5_000_300), createdAt: stepIso(3) },
      MAX_DURABILITY_REVISIONS,
    );
    recoverWorkspaceOnLock(ref.dir);

    const head = readHead(ref);
    const rec = readRevision(ref, 4);
    const sidecar = readWorkspaceSidecarUnlocked(ref);
    expect(head.ok && rec.ok && sidecar.ok).toBe(true);
    if (head.ok && rec.ok && sidecar.ok) {
      const pending = pendingWorkspaceExtractionReviews(sidecar.value, { ref, head: head.value, record: rec.value }, rec.value.input);
      expect(pending.map((r) => r.code)).toEqual(["schema_validation"]);
      expect(evaluateWorkpaperExtractionReviewGate(rec.value.input, pending).ok).toBe(false);
    }

    const backupDir = join(root, "..", "deleted-backup");
    cpSync(ref.dir, backupDir, { recursive: true });
    deleteHubReturn(root, created.workspaceId, 1);
    expect(existsSync(ref.dir)).toBe(false);
    expect(readHubIndexAt(root).returns).toEqual([]);

    const postDeleteTrash = join(root, `.trash-${DEAD_PID}-${randomUUID()}.${created.workspaceId}`);
    renameSync(backupDir, postDeleteTrash);
    expect(trashDirsOf(root)).toHaveLength(1);
    expect(readHubIndexAt(root).returns).toEqual([]);
    expect(existsSync(postDeleteTrash)).toBe(false);
    expect(existsSync(ref.dir)).toBe(false);
    expect(trashDirsOf(root)).toEqual([]);
  });
});
