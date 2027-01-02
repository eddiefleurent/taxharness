import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { stageWorkspaceCommitJournal } from "../../src/workspace/commit-journal.js";
import {
  appendSidecarEntries,
  branchSidecarEntries,
  evaluateWorkpaperExtractionReviewGate,
  pendingWorkspaceExtractionReviews,
  resolveSupersededSchemaValidationEntries,
} from "../../src/workspace/extraction-review.js";
import { sweepUncommittedRevisions } from "../../src/workspace/orphan-sweep.js";
import { appendRevisionUnlocked, initWorkspace, readRevision } from "../../src/workspace/revisions.js";
import {
  type IngestWarningEntry,
  readWorkspaceSidecar,
  readWorkspaceSidecarUnlocked,
  SIDECAR_FILE,
  type WorkspaceSidecar,
  withSidecarRollback,
  writeWorkspaceSidecarUnlocked,
} from "../../src/workspace/sidecar-store.js";
import {
  appendRevision,
  listRevisionNumbers,
  moveHead,
  pruneRevisionsWith,
  readHead,
  resolveWorkspaceRef,
  type WorkspaceRef,
  withWorkspaceLock,
} from "../../src/workspace/store.js";

const NOW = "2026-04-01T00:00:00.000Z";
const roots: string[] = [];

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-orphan-sweep-")));
  roots.push(root);
  return root;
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

function makeWorkspace(root: string, id: string): WorkspaceRef {
  const resolved = resolveWorkspaceRef(id, root);
  expect(resolved.ok).toBe(true);
  if (!resolved.ok) throw new Error(resolved.error);
  initWorkspace(resolved.value, sampleInput(5_000_000), NOW);
  return resolved.value;
}

function digestFor(index: number): string {
  return index.toString(16).padStart(64, "0");
}

function reviewEntry(digest: string, page: number, revision: number, message: string): IngestWarningEntry {
  return { code: `nr:${digest}:${page}:schema_validation`, message, revision };
}

function writeUncommittedRevisionFile(ref: WorkspaceRef, revision: number, parent: number, wagesCents: number): void {
  const record = { schemaVersion: 1, revision, parent, op: "edit", createdAt: NOW, changes: [], input: sampleInput(wagesCents) };
  writeFileSync(join(ref.dir, "revisions", `${String(revision).padStart(6, "0")}.json`), `${JSON.stringify(record)}\n`, "utf8");
}

type OracleFinding = { id: number; digest: string; page: number; code: string; createdRev: number; resolvedRevs: number[] };

type LockedAction =
  | { kind: "edit" }
  | { kind: "finding"; page: number }
  | { kind: "resolve"; pick: number }
  | { kind: "undo" }
  | { kind: "redo" }
  | { kind: "prune"; cap: number }
  | { kind: "crashUncommitted"; withJournal: boolean; legacyResolved: boolean };

function oracleAncestors(parents: ReadonlyMap<number, number | null>, head: number): Set<number> {
  const ancestors = new Set<number>();
  let current: number | null = head;
  while (current !== null && !ancestors.has(current)) {
    ancestors.add(current);
    current = parents.get(current) ?? null;
  }
  return ancestors;
}

function oraclePendingFindings(
  parents: ReadonlyMap<number, number | null>,
  findings: readonly OracleFinding[],
  head: number,
): OracleFinding[] {
  const ancestors = oracleAncestors(parents, head);
  return findings.filter(
    (finding) => ancestors.has(finding.createdRev) && !finding.resolvedRevs.some((resolvedRev) => ancestors.has(resolvedRev)),
  );
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("Lock-recovery orphan sweep scoping and sidecar reconciliation", () => {
  it("keeps F2 active visible and blocks export while keeping F3 abandoned hidden across undo, fork, undo, redo, and prune", () => {
    const root = tempRoot();
    const ref = makeWorkspace(root, "repro-f2-f3");
    const d2 = digestFor(2);
    const d3 = digestFor(3);

    const rev2 = withWorkspaceLock(ref, () =>
      withSidecarRollback(
        ref,
        appendSidecarEntries({ schemaVersion: 1 }, [reviewEntry(d2, 1, 2, "F2 active")]),
        () => appendRevisionUnlocked(ref, { parent: 1, op: "edit", changes: [], input: sampleInput(5_000_100), createdAt: NOW }, 10),
        2,
      ),
    );
    expect(rev2.revision).toBe(2);

    const rev3 = withWorkspaceLock(ref, () => {
      const sidecar = readWorkspaceSidecarUnlocked(ref);
      expect(sidecar.ok).toBe(true);
      if (!sidecar.ok) throw new Error(sidecar.error);
      const resolved = resolveSupersededSchemaValidationEntries(sidecar.value, [{ pathDigest: d2, pageNumber: 1 }], 3, {
        ref,
        head: { head: 2 },
        record: rev2,
      });
      const nextSidecar = appendSidecarEntries(resolved, [reviewEntry(d3, 2, 3, "F3 abandoned")]);
      return withSidecarRollback(
        ref,
        nextSidecar,
        () => appendRevisionUnlocked(ref, { parent: 2, op: "edit", changes: [], input: sampleInput(5_000_200), createdAt: NOW }, 10),
        3,
      );
    });
    expect(rev3.revision).toBe(3);

    moveHead(ref, { head: 3, redo: [] }, { head: 2, redo: [3] });
    const rev4 = appendRevision(ref, 2, { parent: 2, op: "edit", changes: [], input: sampleInput(5_000_300), createdAt: NOW }, 10);
    expect(rev4.revision).toBe(4);
    expect(listRevisionNumbers(ref)).toEqual([1, 2, 3, 4]);

    moveHead(ref, { head: 4, redo: [] }, { head: 2, redo: [4] });
    moveHead(ref, { head: 2, redo: [4] }, { head: 4, redo: [] });
    expect(listRevisionNumbers(ref)).toEqual([1, 2, 3, 4]);

    const rev5 = appendRevision(ref, 4, { parent: 4, op: "edit", changes: [], input: sampleInput(5_000_400), createdAt: NOW }, 10);
    expect(rev5.revision).toBe(5);
    const rev6 = appendRevision(ref, 5, { parent: 5, op: "edit", changes: [], input: sampleInput(5_000_500), createdAt: NOW }, 2);
    expect(rev6.revision).toBe(6);
    expect(listRevisionNumbers(ref)).toEqual([5, 6]);

    const head = readHead(ref);
    const record = readRevision(ref, 6);
    const sidecar = readWorkspaceSidecar(ref);
    expect(head.ok).toBe(true);
    expect(record.ok).toBe(true);
    expect(sidecar.ok).toBe(true);
    if (!head.ok || !record.ok || !sidecar.ok) return;

    const loaded = { ref, head: head.value, record: record.value };
    expect(branchSidecarEntries(sidecar.value, loaded).map((entry) => entry.message)).toEqual(["F2 active"]);

    const pending = pendingWorkspaceExtractionReviews(sidecar.value, loaded, record.value.input);
    expect(pending.map((review) => review.message)).toEqual(["F2 active"]);
    const gate = evaluateWorkpaperExtractionReviewGate(record.value.input, pending);
    expect(gate.ok).toBe(false);
    if (!gate.ok) expect(gate.kind).toBe("blocked");
  });

  it("matches an independent unpruned tree oracle across locked undo, fork, redo, recovery, and prune sequences", () => {
    const actionArb: fc.Arbitrary<LockedAction> = fc.oneof(
      { weight: 4, arbitrary: fc.constant<LockedAction>({ kind: "edit" }) },
      { weight: 3, arbitrary: fc.integer({ min: 1, max: 6 }).map((page): LockedAction => ({ kind: "finding", page })) },
      { weight: 3, arbitrary: fc.integer({ min: 0, max: 10 }).map((pick): LockedAction => ({ kind: "resolve", pick })) },
      { weight: 3, arbitrary: fc.constant<LockedAction>({ kind: "undo" }) },
      { weight: 2, arbitrary: fc.constant<LockedAction>({ kind: "redo" }) },
      { weight: 2, arbitrary: fc.integer({ min: 2, max: 4 }).map((cap): LockedAction => ({ kind: "prune", cap })) },
      {
        weight: 2,
        arbitrary: fc
          .tuple(fc.boolean(), fc.boolean())
          .map(([withJournal, legacyResolved]): LockedAction => ({ kind: "crashUncommitted", withJournal, legacyResolved })),
      },
    );

    fc.assert(
      fc.property(fc.integer({ min: 3, max: 6 }), fc.array(actionArb, { minLength: 10, maxLength: 24 }), (maxRevisions, actions) => {
        const root = tempRoot();
        const ref = makeWorkspace(root, "locked-oracle");
        const parents = new Map<number, number | null>([[1, null]]);
        const findings: OracleFinding[] = [];
        let nextFindingId = 1;
        let stepWages = 5_000_000;
        let lastGatePending: boolean | null = null;

        for (let stepIndex = 0; stepIndex < actions.length; stepIndex++) {
          const action = actions[stepIndex];
          if (!action) continue;
          const headRes = readHead(ref);
          expect(headRes.ok).toBe(true);
          if (!headRes.ok) return;
          const head = headRes.value;
          const currentRec = readRevision(ref, head.head);
          expect(currentRec.ok).toBe(true);
          if (!currentRec.ok) return;

          if (action.kind === "undo") {
            if (currentRec.value.parent !== null && readRevision(ref, currentRec.value.parent).ok) {
              moveHead(ref, head, { head: currentRec.value.parent, redo: [...head.redo, head.head] });
            }
          } else if (action.kind === "redo") {
            const target = head.redo.at(-1);
            if (target !== undefined && readRevision(ref, target).ok) {
              moveHead(ref, head, { head: target, redo: head.redo.slice(0, -1) });
            }
          } else if (action.kind === "edit") {
            stepWages += 100;
            const rec = appendRevision(
              ref,
              head.head,
              { parent: head.head, op: "edit", changes: [], input: sampleInput(stepWages), createdAt: NOW },
              maxRevisions,
            );
            parents.set(rec.revision, head.head);
          } else if (action.kind === "finding") {
            stepWages += 100;
            const digest = digestFor(nextFindingId);
            const rec = withWorkspaceLock(ref, () => {
              const nextRev = (listRevisionNumbers(ref).at(-1) ?? 0) + 1;
              const sidecarRes = readWorkspaceSidecarUnlocked(ref);
              expect(sidecarRes.ok).toBe(true);
              if (!sidecarRes.ok) throw new Error(sidecarRes.error);
              const entry = reviewEntry(digest, action.page, nextRev, `Finding ${nextFindingId} at rev ${nextRev}`);
              const nextSidecar = appendSidecarEntries(sidecarRes.value, [entry]);
              return withSidecarRollback(
                ref,
                nextSidecar,
                () =>
                  appendRevisionUnlocked(
                    ref,
                    { parent: head.head, op: "edit", changes: [], input: sampleInput(stepWages), createdAt: NOW },
                    maxRevisions,
                  ),
                nextRev,
              );
            });
            parents.set(rec.revision, head.head);
            findings.push({
              id: nextFindingId++,
              digest,
              page: action.page,
              code: `nr:${digest}:${action.page}:schema_validation`,
              createdRev: rec.revision,
              resolvedRevs: [],
            });
          } else if (action.kind === "resolve") {
            const pendingOracle = oraclePendingFindings(parents, findings, head.head);
            if (pendingOracle.length > 0) {
              const chosen = pendingOracle[action.pick % pendingOracle.length];
              if (chosen) {
                stepWages += 100;
                const rec = withWorkspaceLock(ref, () => {
                  const nextRev = (listRevisionNumbers(ref).at(-1) ?? 0) + 1;
                  const sidecarRes = readWorkspaceSidecarUnlocked(ref);
                  expect(sidecarRes.ok).toBe(true);
                  if (!sidecarRes.ok) throw new Error(sidecarRes.error);
                  const nextSidecar = resolveSupersededSchemaValidationEntries(
                    sidecarRes.value,
                    [{ pathDigest: chosen.digest, pageNumber: chosen.page }],
                    nextRev,
                    { ref, head, record: currentRec.value },
                  );
                  return withSidecarRollback(
                    ref,
                    nextSidecar,
                    () =>
                      appendRevisionUnlocked(
                        ref,
                        { parent: head.head, op: "edit", changes: [], input: sampleInput(stepWages), createdAt: NOW },
                        maxRevisions,
                      ),
                    nextRev,
                  );
                });
                parents.set(rec.revision, head.head);
                chosen.resolvedRevs.push(rec.revision);
              }
            }
          } else if (action.kind === "prune") {
            withWorkspaceLock(ref, () => {
              const lockedHead = readHead(ref);
              if (lockedHead.ok) pruneRevisionsWith(ref, lockedHead.value, action.cap);
            });
          } else if (action.kind === "crashUncommitted") {
            const orphanRev = Math.max(head.head, ...head.redo, ...(listRevisionNumbers(ref) ?? [0])) + 1;
            writeUncommittedRevisionFile(ref, orphanRev, head.head, stepWages + 50);
            const sidecarRes = readWorkspaceSidecarUnlocked(ref);
            expect(sidecarRes.ok).toBe(true);
            if (sidecarRes.ok) {
              const orphanDigest = digestFor(10_000 + stepIndex);
              const baseWarnings = (sidecarRes.value.ingestWarnings ?? []).map((entry, idx) => {
                if (idx !== 0) return entry;
                return action.legacyResolved
                  ? { ...entry, resolvedAtRevision: orphanRev }
                  : { ...entry, resolvedAtRevisions: [...(entry.resolvedAtRevisions ?? []), orphanRev] };
              });
              const contaminated: WorkspaceSidecar = {
                ...sidecarRes.value,
                ingestWarnings: [...baseWarnings, reviewEntry(orphanDigest, 1, orphanRev, `Orphan rev ${orphanRev}`)],
              };
              expect(writeWorkspaceSidecarUnlocked(ref, contaminated).ok).toBe(true);
              if (action.withJournal) {
                stageWorkspaceCommitJournal(ref.dir, orphanRev, contaminated);
              }
            }
            withWorkspaceLock(ref, () => readHead(ref));
            expect(listRevisionNumbers(ref).includes(orphanRev)).toBe(false);
          }

          const afterHead = readHead(ref);
          expect(afterHead.ok).toBe(true);
          if (!afterHead.ok) return;
          const afterRec = readRevision(ref, afterHead.value.head);
          expect(afterRec.ok).toBe(true);
          if (!afterRec.ok) return;
          const sidecar = readWorkspaceSidecar(ref);
          expect(sidecar.ok).toBe(true);
          if (!sidecar.ok) return;

          const loaded = { ref, head: afterHead.value, record: afterRec.value };
          const expectedCodes = oraclePendingFindings(parents, findings, afterHead.value.head)
            .map((finding) => finding.code)
            .sort();
          const actualCodes = branchSidecarEntries(sidecar.value, loaded)
            .map((entry) => entry.code ?? "")
            .sort();
          expect(actualCodes).toEqual(expectedCodes);

          const pending = pendingWorkspaceExtractionReviews(sidecar.value, loaded, afterRec.value.input);
          expect(pending.length).toBe(expectedCodes.length);

          const hasPending = expectedCodes.length > 0;
          if (
            action.kind === "prune" ||
            action.kind === "crashUncommitted" ||
            hasPending !== lastGatePending ||
            stepIndex === actions.length - 1
          ) {
            lastGatePending = hasPending;
            const gate = evaluateWorkpaperExtractionReviewGate(afterRec.value.input, pending);
            if (!hasPending) {
              expect(gate).toEqual({ ok: true });
            } else {
              expect(gate.ok).toBe(false);
              if (!gate.ok) expect(gate.kind).toBe("blocked");
            }
          }
        }
      }),
      { numRuns: 15 },
    );
  });

  it("strips swept revision, resolvedAtRevision, and resolvedAtRevisions references and respects explicit uncommitted journal targets", () => {
    const root = tempRoot();
    const ref = makeWorkspace(root, "strip-and-target");
    const d1 = digestFor(11);
    const d2 = digestFor(12);
    const d3 = digestFor(13);
    const d5 = digestFor(15);

    appendRevision(ref, 1, { parent: 1, op: "edit", changes: [], input: sampleInput(5_000_100), createdAt: NOW }, 10);
    appendRevision(ref, 2, { parent: 2, op: "edit", changes: [], input: sampleInput(5_000_200), createdAt: NOW }, 10);
    moveHead(ref, { head: 3, redo: [] }, { head: 2, redo: [3] });
    appendRevision(ref, 2, { parent: 2, op: "edit", changes: [], input: sampleInput(5_000_300), createdAt: NOW }, 10);
    moveHead(ref, { head: 4, redo: [] }, { head: 2, redo: [4] });

    writeUncommittedRevisionFile(ref, 5, 2, 5_000_500);
    const initialSidecar: WorkspaceSidecar = {
      schemaVersion: 1,
      ingestWarnings: [
        { ...reviewEntry(d1, 1, 2, "Active with legacy resolvedAtRevision"), resolvedAtRevision: 5 },
        { ...reviewEntry(d2, 2, 2, "Active with resolvedAtRevisions"), resolvedAtRevisions: [3, 5] },
        reviewEntry(d3, 3, 3, "Abandoned rev 3 finding"),
        reviewEntry(d5, 4, 5, "Uncommitted rev 5 finding"),
      ],
    };
    expect(writeWorkspaceSidecarUnlocked(ref, initialSidecar).ok).toBe(true);

    withWorkspaceLock(ref, () => readHead(ref));
    expect(listRevisionNumbers(ref)).toEqual([1, 2, 3, 4]);

    const afterHighWaterSweep = readWorkspaceSidecar(ref);
    expect(afterHighWaterSweep.ok).toBe(true);
    if (!afterHighWaterSweep.ok) return;
    expect(afterHighWaterSweep.value.ingestWarnings).toEqual([
      reviewEntry(d1, 1, 2, "Active with legacy resolvedAtRevision"),
      { ...reviewEntry(d2, 2, 2, "Active with resolvedAtRevisions"), resolvedAtRevisions: [3] },
      reviewEntry(d3, 3, 3, "Abandoned rev 3 finding"),
    ]);

    stageWorkspaceCommitJournal(ref.dir, 3, { schemaVersion: 1 });
    withWorkspaceLock(ref, () => readHead(ref));
    expect(listRevisionNumbers(ref)).toEqual([1, 2, 4]);

    const afterTargetedSweep = readWorkspaceSidecar(ref);
    expect(afterTargetedSweep.ok).toBe(true);
    if (!afterTargetedSweep.ok) return;
    expect(afterTargetedSweep.value.ingestWarnings).toEqual([
      reviewEntry(d1, 1, 2, "Active with legacy resolvedAtRevision"),
      reviewEntry(d2, 2, 2, "Active with resolvedAtRevisions"),
    ]);
  });

  it("skips unlinking swept revision files when sidecar reconciliation fails", () => {
    const root = tempRoot();
    const ref = makeWorkspace(root, "reconcile-fail");
    const d5 = digestFor(55);

    appendRevision(ref, 1, { parent: 1, op: "edit", changes: [], input: sampleInput(5_000_100), createdAt: NOW }, 10);
    writeUncommittedRevisionFile(ref, 3, 2, 5_000_300);
    const sidecar: WorkspaceSidecar = { schemaVersion: 1, ingestWarnings: [reviewEntry(d5, 1, 3, "Uncommitted rev 3 finding")] };
    expect(writeWorkspaceSidecarUnlocked(ref, sidecar).ok).toBe(true);

    expect(
      sweepUncommittedRevisions(ref.dir, { head: 2, redo: [] }, { writeSidecar: () => ({ ok: false, error: "simulated write failure" }) }),
    ).toEqual([]);
    expect(listRevisionNumbers(ref)).toEqual([1, 2, 3]);
    expect(readWorkspaceSidecarUnlocked(ref)).toEqual({ ok: true, value: sidecar });

    expect(
      sweepUncommittedRevisions(
        ref.dir,
        { head: 2, redo: [] },
        {
          writeSidecar: () => {
            throw new Error("simulated disk full");
          },
        },
      ),
    ).toEqual([]);
    expect(listRevisionNumbers(ref)).toEqual([1, 2, 3]);
    expect(readWorkspaceSidecarUnlocked(ref)).toEqual({ ok: true, value: sidecar });

    writeFileSync(join(ref.dir, SIDECAR_FILE), "{corrupt", "utf8");
    withWorkspaceLock(ref, () => readHead(ref));
    expect(listRevisionNumbers(ref)).toEqual([1, 2, 3]);
  });
});
