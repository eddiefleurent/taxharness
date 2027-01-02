import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { EXTRACTION_REVIEW_CODE } from "../../src/export/index.js";
import { repairWorkspaceSidecar } from "../../src/mcp/workspace/extraction-review.js";
import { readWorkspaceInput } from "../../src/mcp/workspace/tools.js";
import {
  hasPendingWorkspaceRecovery,
  recoverWorkspaceOnLock,
  stageWorkspaceCommitJournal,
  WORKSPACE_COMMIT_JOURNAL_FILE,
} from "../../src/workspace/commit-journal.js";
import { appendRevisionUnlocked, initWorkspace, readRevision } from "../../src/workspace/revisions.js";
import {
  type IngestWarningEntry,
  readWorkspaceSidecar,
  SIDECAR_FILE,
  type WorkspaceSidecar,
  withSidecarRollback,
  writeWorkspaceSidecarUnlocked,
} from "../../src/workspace/sidecar-store.js";
import {
  appendRevision,
  listRevisionNumbers,
  moveHead,
  readHead,
  resolveWorkspaceRef,
  type WorkspaceRef,
  withWorkspaceLock,
} from "../../src/workspace/store.js";

const NOW = "2026-04-01T00:00:00.000Z";
const roots: string[] = [];

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-repair-orphan-")));
  roots.push(root);
  return root;
}

function sampleInput(wagesCents: number, reviewedWarnings?: string[]): Record<string, unknown> {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "cents",
    ...(reviewedWarnings ? { reviewedWarnings } : {}),
    w2s: [{ id: "w1", owner: "primary", employer: "Acme Corp", box1WagesCents: wagesCents, box2FedWithheldCents: 500_000 }],
  };
}

function makeWorkspace(root: string, id: string, wagesCents = 5_000_000): WorkspaceRef {
  const resolved = resolveWorkspaceRef(id, root);
  expect(resolved.ok).toBe(true);
  if (!resolved.ok) throw new Error(resolved.error);
  initWorkspace(resolved.value, sampleInput(wagesCents), NOW);
  return resolved.value;
}

function digestFor(index: number): string {
  return index.toString(16).padStart(64, "0");
}

function reviewEntry(digest: string, page: number, revision: number, message: string): IngestWarningEntry {
  return { code: `nr:${digest}:${page}:schema_validation`, message, revision };
}

function writeUncommittedRevisionFile(ref: WorkspaceRef, revision: number, parent: number, wagesCents: number, op = "edit"): void {
  const record = { schemaVersion: 1, revision, parent, op, createdAt: NOW, changes: [], input: sampleInput(wagesCents) };
  writeFileSync(join(ref.dir, "revisions", `${String(revision).padStart(6, "0")}.json`), `${JSON.stringify(record)}\n`, "utf8");
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("Sidecar repair and deferred orphan-sweep recovery", () => {
  it("sweeps an aborted repair revision on retry and blocks reading it while recovery is deferred", () => {
    const root = tempRoot();
    const ws = "aborted-repair-retry";
    const ref = makeWorkspace(root, ws, 5_000_000);
    for (let rev = 2; rev <= 7; rev++) {
      const reviewed = rev === 7 ? [EXTRACTION_REVIEW_CODE] : undefined;
      appendRevision(
        ref,
        rev - 1,
        { parent: rev - 1, op: "edit", changes: [], input: sampleInput(5_000_000 + rev * 100, reviewed), createdAt: NOW },
        20,
      );
    }
    const dActive = digestFor(1);
    const dAborted = digestFor(2);
    const corruptPayload = JSON.stringify({
      schemaVersion: 1,
      corruptExtra: true,
      ingestWarnings: [
        { ...reviewEntry(dActive, 1, 2, "Active committed warning"), resolvedAtRevisions: [8] },
        reviewEntry(dAborted, 1, 8, "Aborted rev 8 warning"),
      ],
    });
    writeFileSync(join(ref.dir, SIDECAR_FILE), corruptPayload, "utf8");
    writeUncommittedRevisionFile(ref, 8, 7, 9_999_999);
    stageWorkspaceCommitJournal(ref.dir, 8, { schemaVersion: 1, ingestWarnings: [reviewEntry(dActive, 1, 2, "Active committed warning")] });

    withWorkspaceLock(ref, () => readHead(ref));
    expect(hasPendingWorkspaceRecovery(ref.dir)).toBe(true);
    expect(readRevision(ref, 8).ok).toBe(true);
    expect(readWorkspaceInput(ws, root, 8)).toEqual({ ok: false, error: "Workspace revision not found." });
    expect(readWorkspaceInput(ws, root, 7).ok).toBe(true);

    const repaired = repairWorkspaceSidecar(ref, () => NOW);
    expect(repaired.ok).toBe(true);
    expect(hasPendingWorkspaceRecovery(ref.dir)).toBe(false);
    expect(existsSync(join(ref.dir, WORKSPACE_COMMIT_JOURNAL_FILE))).toBe(false);

    const head = readHead(ref);
    expect(head.ok).toBe(true);
    if (!head.ok) return;
    expect(head.value).toEqual({ head: 9, redo: [] });
    expect(listRevisionNumbers(ref)).not.toContain(8);
    expect(listRevisionNumbers(ref)).toContain(9);
    expect(readWorkspaceInput(ws, root, 8)).toEqual({ ok: false, error: "Workspace revision not found." });
    expect(readRevision(ref, 8).ok).toBe(false);

    const sidecar = readWorkspaceSidecar(ref);
    expect(sidecar.ok).toBe(true);
    if (!sidecar.ok) return;
    expect(sidecar.value.ingestWarnings).toEqual([reviewEntry(dActive, 1, 2, "Active committed warning")]);

    const rev9 = readRevision(ref, 9);
    expect(rev9.ok).toBe(true);
    if (!rev9.ok) return;
    expect(rev9.value.input.reviewedWarnings).toBeUndefined();
    expect(rev9.value.input.w2s).toMatchObject([{ box1WagesCents: 5_000_700 }]);
  });

  it("retains and sweeps a journal-targeted uncommitted revision below a redo cutoff across corrupt-sidecar recovery and repair", () => {
    const root = tempRoot();
    const ws = "redo-cutoff-journal-orphan";
    const ref = makeWorkspace(root, ws, 5_000_000);
    appendRevision(
      ref,
      1,
      { parent: 1, op: "edit", changes: [], input: sampleInput(5_000_100, [EXTRACTION_REVIEW_CODE]), createdAt: NOW },
      20,
    );
    appendRevision(ref, 2, { parent: 2, op: "edit", changes: [], input: sampleInput(5_000_200), createdAt: NOW }, 20);
    moveHead(ref, { head: 3, redo: [] }, { head: 2, redo: [3] });
    appendRevision(ref, 2, { parent: 2, op: "edit", changes: [], input: sampleInput(5_000_400), createdAt: NOW }, 20);
    moveHead(ref, { head: 4, redo: [] }, { head: 2, redo: [4] });

    writeFileSync(join(ref.dir, SIDECAR_FILE), "{corrupt", "utf8");
    stageWorkspaceCommitJournal(ref.dir, 3, { schemaVersion: 1 });

    withWorkspaceLock(ref, () => readHead(ref));
    expect(hasPendingWorkspaceRecovery(ref.dir)).toBe(true);
    expect(readWorkspaceInput(ws, root, 3)).toEqual({ ok: false, error: "Workspace revision not found." });
    expect(readWorkspaceInput(ws, root, 4).ok).toBe(true);

    const repaired = repairWorkspaceSidecar(ref, () => NOW);
    expect(repaired.ok).toBe(true);
    expect(hasPendingWorkspaceRecovery(ref.dir)).toBe(false);
    expect(listRevisionNumbers(ref)).toEqual([1, 2, 4, 5]);
    expect(readWorkspaceInput(ws, root, 3)).toEqual({ ok: false, error: "Workspace revision not found." });
    expect(readRevision(ref, 3).ok).toBe(false);
  });

  it("finishes sweeping aborted revisions when crash occurs after moving head and before removing the journal", () => {
    const root = tempRoot();
    const ws = "crash-after-head-move";
    const ref = makeWorkspace(root, ws, 5_000_000);
    appendRevision(
      ref,
      1,
      { parent: 1, op: "edit", changes: [], input: sampleInput(5_000_100, [EXTRACTION_REVIEW_CODE]), createdAt: NOW },
      20,
    );
    writeUncommittedRevisionFile(ref, 3, 2, 9_999_999);
    const repairedSidecar: WorkspaceSidecar = { schemaVersion: 1 };
    stageWorkspaceCommitJournal(ref.dir, 4, repairedSidecar, [3]);
    writeFileSync(join(ref.dir, SIDECAR_FILE), "{corrupt", "utf8");

    appendRevisionUnlocked(
      ref,
      { parent: 2, op: "edit", changes: [{ op: "repair_sidecar" }], input: sampleInput(5_000_100), createdAt: NOW },
      20,
    );
    expect(readHead(ref)).toEqual({ ok: true, value: { head: 4, redo: [] } });

    recoverWorkspaceOnLock(ref.dir);
    expect(hasPendingWorkspaceRecovery(ref.dir)).toBe(false);
    expect(listRevisionNumbers(ref)).toEqual([1, 2, 4]);
    expect(readWorkspaceSidecar(ref)).toEqual({ ok: true, value: repairedSidecar });
    expect(readWorkspaceInput(ws, root, 3)).toEqual({ ok: false, error: "Workspace revision not found." });
  });

  it("preserves the commit journal with sweepRevisions when withSidecarRollback fails before committing", () => {
    const root = tempRoot();
    const ws = "rollback-throw-keeps-sweep";
    const ref = makeWorkspace(root, ws, 5_000_000);
    appendRevision(ref, 1, { parent: 1, op: "edit", changes: [], input: sampleInput(5_000_100), createdAt: NOW }, 20);
    moveHead(ref, { head: 2, redo: [] }, { head: 1, redo: [2] });
    appendRevision(ref, 1, { parent: 1, op: "edit", changes: [], input: sampleInput(5_000_300), createdAt: NOW }, 20);
    moveHead(ref, { head: 3, redo: [] }, { head: 1, redo: [3] });
    writeFileSync(join(ref.dir, SIDECAR_FILE), "{corrupt", "utf8");

    expect(() =>
      withSidecarRollback(
        ref,
        { schemaVersion: 1 },
        () => {
          throw new Error("simulated append failure");
        },
        4,
        { sweepRevisions: [2] },
      ),
    ).toThrow("simulated append failure");

    expect(hasPendingWorkspaceRecovery(ref.dir)).toBe(true);
    expect(readWorkspaceInput(ws, root, 2)).toEqual({ ok: false, error: "Workspace revision not found." });
    expect(readWorkspaceInput(ws, root, 3).ok).toBe(true);
  });

  it("retains the journal across a corrupt-head recovery failure until head is readable", () => {
    const root = tempRoot();
    const ws = "corrupt-head-keeps-journal";
    const ref = makeWorkspace(root, ws, 5_000_000);
    writeUncommittedRevisionFile(ref, 2, 1, 9_999_999);
    stageWorkspaceCommitJournal(ref.dir, 2, { schemaVersion: 1 });
    writeFileSync(join(ref.dir, "head.json"), "{corrupt", "utf8");

    recoverWorkspaceOnLock(ref.dir);
    expect(hasPendingWorkspaceRecovery(ref.dir)).toBe(true);
    expect(listRevisionNumbers(ref)).toEqual([1, 2]);

    writeFileSync(join(ref.dir, "head.json"), JSON.stringify({ head: 1, redo: [] }), "utf8");
    recoverWorkspaceOnLock(ref.dir);
    expect(hasPendingWorkspaceRecovery(ref.dir)).toBe(false);
    expect(listRevisionNumbers(ref)).toEqual([1]);
  });

  it("sweeps uncommitted revisions and clears journal on non-appending sidecar repair without losing legitimate revisions", () => {
    const root = tempRoot();
    const ws = "non-appending-repair";
    const ref = makeWorkspace(root, ws, 5_000_000);
    appendRevision(ref, 1, { parent: 1, op: "edit", changes: [], input: sampleInput(5_000_100), createdAt: NOW }, 20);
    const d1 = digestFor(10);
    const d3 = digestFor(13);
    writeUncommittedRevisionFile(ref, 3, 2, 8_888_888);
    stageWorkspaceCommitJournal(ref.dir, 3, { schemaVersion: 1 });
    writeFileSync(
      join(ref.dir, SIDECAR_FILE),
      JSON.stringify({
        schemaVersion: 1,
        corruptExtra: true,
        ingestWarnings: [reviewEntry(d1, 1, 2, "Committed warning"), reviewEntry(d3, 1, 3, "Orphan warning")],
      }),
      "utf8",
    );

    withWorkspaceLock(ref, () => readHead(ref));
    expect(hasPendingWorkspaceRecovery(ref.dir)).toBe(true);
    expect(readWorkspaceInput(ws, root, 3)).toEqual({ ok: false, error: "Workspace revision not found." });

    const repaired = repairWorkspaceSidecar(ref, () => NOW);
    expect(repaired.ok).toBe(true);
    expect(hasPendingWorkspaceRecovery(ref.dir)).toBe(false);
    expect(listRevisionNumbers(ref)).toEqual([1, 2]);
    expect(readWorkspaceInput(ws, root, 2).ok).toBe(true);
    expect(readWorkspaceInput(ws, root, 3)).toEqual({ ok: false, error: "Workspace revision not found." });
    expect(readWorkspaceSidecar(ref)).toEqual({
      ok: true,
      value: { schemaVersion: 1, ingestWarnings: [reviewEntry(d1, 1, 2, "Committed warning")] },
    });
  });

  it("preserves findings and resolution references for kept forked revisions below a redo cutoff during sidecar repair", () => {
    const root = tempRoot();
    const ws = "kept-fork-review-history";
    const ref = makeWorkspace(root, ws, 5_000_000);
    appendRevision(ref, 1, { parent: 1, op: "edit", changes: [], input: sampleInput(5_000_100), createdAt: NOW }, 20);
    appendRevision(ref, 2, { parent: 2, op: "edit", changes: [], input: sampleInput(5_000_200), createdAt: NOW }, 20);
    moveHead(ref, { head: 3, redo: [] }, { head: 2, redo: [3] });
    appendRevision(ref, 2, { parent: 2, op: "edit", changes: [], input: sampleInput(5_000_400), createdAt: NOW }, 20);
    moveHead(ref, { head: 4, redo: [] }, { head: 2, redo: [4] });

    const d2 = digestFor(20);
    const d3 = digestFor(21);
    const dLegacy = digestFor(22);
    const dList = digestFor(23);
    const dAborted = digestFor(24);
    const rev3Entry = reviewEntry(d3, 1, 3, "Forked rev 3 warning");
    const rev2WithLegacyResolution: IngestWarningEntry = {
      ...reviewEntry(dLegacy, 1, 2, "Legacy resolved at rev 3"),
      resolvedAtRevision: 3,
    };
    const rev2WithListResolution: IngestWarningEntry = {
      ...reviewEntry(dList, 1, 2, "List resolved at rev 3 and 5"),
      resolvedAtRevisions: [3, 5],
    };
    const rev2Entry = reviewEntry(d2, 1, 2, "Committed rev 2 warning");
    const abortedRev5Entry = reviewEntry(dAborted, 1, 5, "Aborted rev 5 warning");

    writeFileSync(
      join(ref.dir, SIDECAR_FILE),
      JSON.stringify({
        schemaVersion: 1,
        corruptExtra: true,
        ingestWarnings: [rev2Entry, rev3Entry, rev2WithLegacyResolution, rev2WithListResolution, abortedRev5Entry],
      }),
      "utf8",
    );

    const repaired = repairWorkspaceSidecar(ref, () => NOW);
    expect(repaired.ok).toBe(true);
    expect(listRevisionNumbers(ref)).toEqual([1, 2, 3, 4]);
    expect(readWorkspaceInput(ws, root, 3).ok).toBe(true);

    const sidecar = readWorkspaceSidecar(ref);
    expect(sidecar.ok).toBe(true);
    if (!sidecar.ok) return;
    expect(sidecar.value.ingestWarnings).toEqual(
      expect.arrayContaining([
        rev2Entry,
        rev3Entry,
        rev2WithLegacyResolution,
        { ...reviewEntry(dList, 1, 2, "List resolved at rev 3 and 5"), resolvedAtRevisions: [3] },
      ]),
    );
    expect(sidecar.value.ingestWarnings).not.toEqual(expect.arrayContaining([abortedRev5Entry]));
  });

  it("never leaves uncommitted orphan revisions readable or drops committed revisions across arbitrary repair crash sequences", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 4 }),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.integer({ min: 1, max: 3 }),
        (committedCount, withRedo, revokeReview, withJournal, orphanCount) => {
          const root = tempRoot();
          const ws = "prop-repair";
          const ref = makeWorkspace(root, ws, 5_000_000);
          for (let i = 1; i < committedCount; i++) {
            const reviewed = i === committedCount - 1 && revokeReview && !withRedo ? [EXTRACTION_REVIEW_CODE] : undefined;
            appendRevision(
              ref,
              i,
              { parent: i, op: "edit", changes: [], input: sampleInput(5_000_000 + i * 100, reviewed), createdAt: NOW },
              20,
            );
          }
          const committedRevs = new Set<number>(listRevisionNumbers(ref));
          const redoRev: number[] = [];
          if (withRedo) {
            const parentRev = committedCount;
            const rev = appendRevision(
              ref,
              parentRev,
              { parent: parentRev, op: "edit", changes: [], input: sampleInput(5_500_000), createdAt: NOW },
              20,
            );
            moveHead(ref, { head: rev.revision, redo: [] }, { head: parentRev, redo: [rev.revision] });
            committedRevs.add(rev.revision);
            redoRev.push(rev.revision);
          }
          const baseHead = readHead(ref);
          expect(baseHead.ok).toBe(true);
          if (!baseHead.ok) return;
          const activeHead = baseHead.value.head;
          expect(writeWorkspaceSidecarUnlocked(ref, { schemaVersion: 1 }).ok).toBe(true);

          const orphanRevs: number[] = [];
          const maxBefore = Math.max(activeHead, ...redoRev);
          for (let j = 1; j <= orphanCount; j++) {
            const orphan = maxBefore + j;
            writeUncommittedRevisionFile(ref, orphan, activeHead, 9_000_000 + j);
            orphanRevs.push(orphan);
          }
          writeFileSync(join(ref.dir, SIDECAR_FILE), "{corrupt", "utf8");
          if (withJournal) {
            stageWorkspaceCommitJournal(ref.dir, orphanRevs.at(-1) ?? maxBefore + 1, { schemaVersion: 1 });
          }

          withWorkspaceLock(ref, () => readHead(ref));
          for (const orphan of orphanRevs) {
            expect(readWorkspaceInput(ws, root, orphan)).toEqual({ ok: false, error: "Workspace revision not found." });
          }
          for (const committed of committedRevs) {
            expect(readWorkspaceInput(ws, root, committed).ok).toBe(true);
          }

          const repaired = repairWorkspaceSidecar(ref, () => NOW);
          expect(repaired.ok).toBe(true);
          expect(hasPendingWorkspaceRecovery(ref.dir)).toBe(false);

          const afterList = listRevisionNumbers(ref);
          for (const orphan of orphanRevs) {
            expect(afterList).not.toContain(orphan);
            expect(readWorkspaceInput(ws, root, orphan)).toEqual({ ok: false, error: "Workspace revision not found." });
          }
          for (const committed of committedRevs) {
            expect(afterList).toContain(committed);
            expect(readWorkspaceInput(ws, root, committed).ok).toBe(true);
          }
        },
      ),
      { numRuns: 24 },
    );
  });
});
