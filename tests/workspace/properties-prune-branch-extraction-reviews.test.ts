import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { commitRevisionWithSidecar } from "../../src/mcp/workspace/binding.js";
import {
  appendSidecarEntries,
  branchExtractionReviews,
  branchSidecarEntries,
  evaluateWorkpaperExtractionReviewGate,
  pendingWorkspaceExtractionReviews,
  resolveSupersededSchemaValidationEntries,
} from "../../src/workspace/extraction-review.js";
import { DEFAULT_MAX_REVISIONS } from "../../src/workspace/retention.js";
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
  listRevisionNumbers,
  moveHead,
  pruneRevisionsWith,
  readHead,
  resolveWorkspaceRef,
  type WorkspaceRef,
} from "../../src/workspace/store.js";

const NOW = "2026-04-01T00:00:00.000Z";
const roots: string[] = [];

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-prune-reviews-")));
  roots.push(root);
  return root;
}

function makeWorkspace(root: string, id: string): WorkspaceRef {
  const resolved = resolveWorkspaceRef(id, root);
  expect(resolved.ok).toBe(true);
  if (!resolved.ok) throw new Error(resolved.error);
  initWorkspace(resolved.value, sampleInput(5_000_000), NOW);
  return resolved.value;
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

function digestFor(index: number): string {
  return index.toString(16).padStart(64, "0");
}

function schemaWarning(digest: string, page: number, revision: number): IngestWarningEntry {
  return { code: `nr:${digest}:${page}:schema_validation`, message: `Validation review for page ${page} at rev ${revision}`, revision };
}

type OracleFinding = { id: number; digest: string; page: number; code: string; createdRev: number; resolvedRevs: number[] };

type OracleAction =
  { kind: "edit" } | { kind: "finding"; page: number } | { kind: "resolve"; pick: number } | { kind: "undo" } | { kind: "redo" };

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

describe("Prune-time sidecar extraction review reconciliation", () => {
  it("matches an independent unpruned tree oracle across random edits, findings, resolutions, undos, redos, and prunes", () => {
    const actionArb: fc.Arbitrary<OracleAction> = fc.oneof(
      { weight: 5, arbitrary: fc.constant<OracleAction>({ kind: "edit" }) },
      { weight: 3, arbitrary: fc.integer({ min: 1, max: 6 }).map((page): OracleAction => ({ kind: "finding", page })) },
      { weight: 3, arbitrary: fc.integer({ min: 0, max: 10 }).map((pick): OracleAction => ({ kind: "resolve", pick })) },
      { weight: 3, arbitrary: fc.constant<OracleAction>({ kind: "undo" }) },
      { weight: 2, arbitrary: fc.constant<OracleAction>({ kind: "redo" }) },
    );

    fc.assert(
      fc.property(fc.integer({ min: 3, max: 5 }), fc.array(actionArb, { minLength: 8, maxLength: 20 }), (maxRevisions, actions) => {
        const root = tempRoot();
        const ref = makeWorkspace(root, "oracle-ws");
        const parents = new Map<number, number | null>([[1, null]]);
        const findings: OracleFinding[] = [];
        let nextFindingId = 1;
        let stepWages = 5_000_000;
        let lastGatePending: boolean | null = null;

        for (let stepIndex = 0; stepIndex < actions.length; stepIndex++) {
          const action = actions[stepIndex];
          if (!action) continue;
          const beforeCount = listRevisionNumbers(ref).length;
          const headRes = readHead(ref);
          expect(headRes.ok).toBe(true);
          if (!headRes.ok) return;
          const head = headRes.value;
          const currentRec = readRevision(ref, head.head);
          expect(currentRec.ok).toBe(true);
          if (!currentRec.ok) return;

          if (action.kind === "undo") {
            if (currentRec.value.parent !== null) {
              const parentRec = readRevision(ref, currentRec.value.parent);
              if (parentRec.ok) {
                moveHead(ref, head, { head: currentRec.value.parent, redo: [...head.redo, head.head] });
              }
            }
          } else if (action.kind === "redo") {
            const target = head.redo.at(-1);
            if (target !== undefined && readRevision(ref, target).ok) {
              moveHead(ref, head, { head: target, redo: head.redo.slice(0, -1) });
            }
          } else if (action.kind === "edit") {
            stepWages += 100;
            const rec = appendRevisionUnlocked(
              ref,
              { parent: head.head, op: "edit", changes: [], input: sampleInput(stepWages), createdAt: NOW },
              maxRevisions,
            );
            parents.set(rec.revision, head.head);
          } else if (action.kind === "finding") {
            stepWages += 100;
            const nextRev = (listRevisionNumbers(ref).at(-1) ?? 0) + 1;
            const sidecarRes = readWorkspaceSidecarUnlocked(ref);
            expect(sidecarRes.ok).toBe(true);
            if (!sidecarRes.ok) return;
            const digest = digestFor(nextFindingId);
            const entry = schemaWarning(digest, action.page, nextRev);
            const nextSidecar = appendSidecarEntries(sidecarRes.value, [entry]);
            const rec = withSidecarRollback(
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
            parents.set(rec.revision, head.head);
            findings.push({
              id: nextFindingId++,
              digest,
              page: action.page,
              code: entry.code ?? "",
              createdRev: rec.revision,
              resolvedRevs: [],
            });
          } else if (action.kind === "resolve") {
            const pendingOracle = oraclePendingFindings(parents, findings, head.head);
            if (pendingOracle.length > 0) {
              const chosen = pendingOracle[action.pick % pendingOracle.length];
              if (chosen) {
                stepWages += 100;
                const nextRev = (listRevisionNumbers(ref).at(-1) ?? 0) + 1;
                const sidecarRes = readWorkspaceSidecarUnlocked(ref);
                expect(sidecarRes.ok).toBe(true);
                if (!sidecarRes.ok) return;
                const nextSidecar = resolveSupersededSchemaValidationEntries(
                  sidecarRes.value,
                  [{ pathDigest: chosen.digest, pageNumber: chosen.page }],
                  nextRev,
                  { ref, head, record: currentRec.value },
                );
                const rec = withSidecarRollback(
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
                parents.set(rec.revision, head.head);
                chosen.resolvedRevs.push(rec.revision);
              }
            }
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
          const actualEntries = branchSidecarEntries(sidecar.value, loaded);
          const actualCodes = actualEntries.map((entry) => entry.code ?? "").sort();
          expect(actualCodes).toEqual(expectedCodes);

          const reviews = branchExtractionReviews(sidecar.value, loaded);
          expect(reviews.length).toBe(expectedCodes.length);

          const pending = pendingWorkspaceExtractionReviews(sidecar.value, loaded, afterRec.value.input);
          expect(pending.length).toBe(expectedCodes.length);

          const hasPending = expectedCodes.length > 0;
          const prunedThisStep = listRevisionNumbers(ref).length <= beforeCount && beforeCount >= maxRevisions;
          if (prunedThisStep || hasPending !== lastGatePending || stepIndex === actions.length - 1) {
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

  it("Scenario 1: keeps an active finding blocking export after rev 203 prunes an undone off-branch resolution", () => {
    const root = tempRoot();
    const ref = makeWorkspace(root, "scenario-1");
    const digest = digestFor(101);

    const rev2 = withSidecarRollback(
      ref,
      appendSidecarEntries({ schemaVersion: 1 }, [schemaWarning(digest, 1, 2)]),
      () => appendRevisionUnlocked(ref, { parent: 1, op: "edit", changes: [], input: sampleInput(5_000_100), createdAt: NOW }),
      2,
    );
    expect(rev2.revision).toBe(2);

    const sidecarAt2 = readWorkspaceSidecar(ref);
    expect(sidecarAt2.ok).toBe(true);
    if (!sidecarAt2.ok) return;
    const resolvedAt3 = resolveSupersededSchemaValidationEntries(sidecarAt2.value, [{ pathDigest: digest, pageNumber: 1 }], 3, {
      ref,
      head: { head: 2 },
      record: rev2,
    });
    const rev3 = withSidecarRollback(
      ref,
      resolvedAt3,
      () => appendRevisionUnlocked(ref, { parent: 2, op: "edit", changes: [], input: sampleInput(5_000_200), createdAt: NOW }),
      3,
    );
    expect(rev3.revision).toBe(3);

    moveHead(ref, { head: 3, redo: [] }, { head: 2, redo: [3] });

    let parent = 2;
    for (let i = 0; i < DEFAULT_MAX_REVISIONS; i++) {
      const next = appendRevisionUnlocked(ref, {
        parent,
        op: "edit",
        changes: [],
        input: sampleInput(5_001_000 + i * 100),
        createdAt: NOW,
      });
      parent = next.revision;
    }

    expect(parent).toBe(203);
    const revisions = listRevisionNumbers(ref);
    expect(revisions.includes(2)).toBe(false);
    expect(revisions.includes(3)).toBe(false);

    const head = readHead(ref);
    expect(head.ok).toBe(true);
    if (!head.ok) return;
    const record = readRevision(ref, head.value.head);
    expect(record.ok).toBe(true);
    if (!record.ok) return;
    const sidecar = readWorkspaceSidecar(ref);
    expect(sidecar.ok).toBe(true);
    if (!sidecar.ok) return;

    expect(sidecar.value.ingestWarnings).toHaveLength(1);
    expect(sidecar.value.ingestWarnings?.[0]?.revision).toBeUndefined();
    expect(sidecar.value.ingestWarnings?.[0]?.resolvedAtRevisions).toBeUndefined();
    expect(sidecar.value.ingestWarnings?.[0]?.resolvedAtRevision).toBeUndefined();

    const pending = pendingWorkspaceExtractionReviews(sidecar.value, { ref, head: head.value, record: record.value }, record.value.input);
    expect(pending).toHaveLength(1);
    const gate = evaluateWorkpaperExtractionReviewGate(record.value.input, pending);
    expect(gate.ok).toBe(false);
    if (!gate.ok) expect(gate.kind).toBe("blocked");
  });

  it("Scenario 2: deletes an abandoned-branch finding when rev 203 prunes rev 3 so it never resurrects", () => {
    const root = tempRoot();
    const ref = makeWorkspace(root, "scenario-2");
    const digest = digestFor(202);

    const rev2 = appendRevisionUnlocked(ref, { parent: 1, op: "edit", changes: [], input: sampleInput(5_000_100), createdAt: NOW });
    expect(rev2.revision).toBe(2);

    const rev3 = withSidecarRollback(
      ref,
      appendSidecarEntries({ schemaVersion: 1 }, [schemaWarning(digest, 2, 3)]),
      () => appendRevisionUnlocked(ref, { parent: 2, op: "edit", changes: [], input: sampleInput(5_000_200), createdAt: NOW }),
      3,
    );
    expect(rev3.revision).toBe(3);

    moveHead(ref, { head: 3, redo: [] }, { head: 2, redo: [3] });

    let parent = 2;
    for (let i = 0; i < DEFAULT_MAX_REVISIONS; i++) {
      const next = appendRevisionUnlocked(ref, {
        parent,
        op: "edit",
        changes: [],
        input: sampleInput(5_002_000 + i * 100),
        createdAt: NOW,
      });
      parent = next.revision;
    }

    expect(parent).toBe(203);
    expect(listRevisionNumbers(ref).includes(3)).toBe(false);

    const head = readHead(ref);
    expect(head.ok).toBe(true);
    if (!head.ok) return;
    const record = readRevision(ref, head.value.head);
    expect(record.ok).toBe(true);
    if (!record.ok) return;
    const sidecar = readWorkspaceSidecar(ref);
    expect(sidecar.ok).toBe(true);
    if (!sidecar.ok) return;

    expect(sidecar.value.ingestWarnings ?? []).toHaveLength(0);
    const pending = pendingWorkspaceExtractionReviews(sidecar.value, { ref, head: head.value, record: record.value }, record.value.input);
    expect(pending).toHaveLength(0);
    expect(evaluateWorkpaperExtractionReviewGate(record.value.input, pending)).toEqual({ ok: true });
  });

  it("preserves reconciled sidecar.json after withSidecarRollback finishes on a pruning append", () => {
    const root = tempRoot();
    const ref = makeWorkspace(root, "rollback-prune");
    const activeDigest = digestFor(301);
    const abandonedDigest = digestFor(302);
    const newDigest = digestFor(303);

    appendRevisionUnlocked(ref, { parent: 1, op: "edit", changes: [], input: sampleInput(5_000_100), createdAt: NOW }, 3);
    appendRevisionUnlocked(ref, { parent: 2, op: "edit", changes: [], input: sampleInput(5_000_200), createdAt: NOW }, 3);
    moveHead(ref, { head: 3, redo: [] }, { head: 2, redo: [3] });

    const prePruneSidecar: WorkspaceSidecar = {
      schemaVersion: 1,
      ingestWarnings: [{ ...schemaWarning(activeDigest, 1, 2), resolvedAtRevision: 3 }, schemaWarning(abandonedDigest, 2, 3)],
    };
    expect(writeWorkspaceSidecarUnlocked(ref, prePruneSidecar).ok).toBe(true);

    const nextSidecar = appendSidecarEntries(prePruneSidecar, [schemaWarning(newDigest, 3, 4)]);
    const rec = withSidecarRollback(
      ref,
      nextSidecar,
      () => appendRevisionUnlocked(ref, { parent: 2, op: "edit", changes: [], input: sampleInput(5_000_300), createdAt: NOW }, 2),
      4,
    );
    expect(rec.revision).toBe(4);
    expect(listRevisionNumbers(ref)).toEqual([2, 4]);

    const afterFirst = readWorkspaceSidecar(ref);
    expect(afterFirst.ok).toBe(true);
    if (!afterFirst.ok) return;
    expect(afterFirst.value.ingestWarnings?.map((entry) => entry.code)).toEqual([
      `nr:${activeDigest}:1:schema_validation`,
      `nr:${newDigest}:3:schema_validation`,
    ]);
    expect(afterFirst.value.ingestWarnings?.[0]?.revision).toBe(2);
    expect(afterFirst.value.ingestWarnings?.[0]?.resolvedAtRevision).toBeUndefined();

    const committed = commitRevisionWithSidecar(
      ref,
      4,
      { parent: 4, op: "edit", changes: [], input: sampleInput(5_000_400), createdAt: NOW },
      (current) => ({ ...current, filingProgress: { federal: "pending" } }),
    );
    expect(committed.ok).toBe(true);
  });

  it("aborts revision unlinking and parent-nulling when persisting reconciled sidecar.json fails", () => {
    const root = tempRoot();
    const ref = makeWorkspace(root, "write-fail");
    const activeDigest = digestFor(401);
    const abandonedDigest = digestFor(402);

    appendRevisionUnlocked(ref, { parent: 1, op: "edit", changes: [], input: sampleInput(5_000_100), createdAt: NOW }, 10);
    appendRevisionUnlocked(ref, { parent: 2, op: "edit", changes: [], input: sampleInput(5_000_200), createdAt: NOW }, 10);
    moveHead(ref, { head: 3, redo: [] }, { head: 2, redo: [3] });
    appendRevisionUnlocked(ref, { parent: 2, op: "edit", changes: [], input: sampleInput(5_000_300), createdAt: NOW }, 10);
    appendRevisionUnlocked(ref, { parent: 4, op: "edit", changes: [], input: sampleInput(5_000_400), createdAt: NOW }, 10);

    const sidecar: WorkspaceSidecar = {
      schemaVersion: 1,
      ingestWarnings: [schemaWarning(activeDigest, 1, 2), schemaWarning(abandonedDigest, 2, 3)],
    };
    expect(writeWorkspaceSidecarUnlocked(ref, sidecar).ok).toBe(true);

    const beforeRevisions = listRevisionNumbers(ref);
    expect(beforeRevisions).toEqual([1, 2, 3, 4, 5]);

    const resultFalse = pruneRevisionsWith(ref, { head: 5, redo: [] }, 2, () => ({ ok: false, error: "simulated write failure" }));
    expect(resultFalse).toBe(false);
    expect(listRevisionNumbers(ref)).toEqual([1, 2, 3, 4, 5]);
    const rev4AfterFalse = readRevision(ref, 4);
    expect(rev4AfterFalse.ok).toBe(true);
    if (rev4AfterFalse.ok) expect(rev4AfterFalse.value.parent).toBe(2);

    expect(() =>
      pruneRevisionsWith(ref, { head: 5, redo: [] }, 2, () => {
        throw new Error("simulated disk full");
      }),
    ).toThrow("simulated disk full");
    expect(listRevisionNumbers(ref)).toEqual([1, 2, 3, 4, 5]);
    const rev4AfterThrow = readRevision(ref, 4);
    expect(rev4AfterThrow.ok).toBe(true);
    if (rev4AfterThrow.ok) expect(rev4AfterThrow.value.parent).toBe(2);

    writeFileSync(join(ref.dir, SIDECAR_FILE), "{corrupt", "utf8");
    const rev6 = appendRevisionUnlocked(ref, { parent: 5, op: "edit", changes: [], input: sampleInput(5_000_500), createdAt: NOW }, 2);
    expect(rev6.revision).toBe(6);
    expect(listRevisionNumbers(ref)).toEqual([1, 2, 3, 4, 5, 6]);
    const rev5AfterCorrupt = readRevision(ref, 5);
    expect(rev5AfterCorrupt.ok).toBe(true);
    if (rev5AfterCorrupt.ok) expect(rev5AfterCorrupt.value.parent).toBe(4);
  });

  it("reconciles sidecar extraction reviews when lock recovery sweeps an abandoned revision above head", () => {
    const root = tempRoot();
    const ref = makeWorkspace(root, "lock-sweep-abandoned");
    const abandonedDigest = digestFor(501);
    const activeDigest = digestFor(502);

    const rev2 = withSidecarRollback(
      ref,
      appendSidecarEntries({ schemaVersion: 1 }, [schemaWarning(abandonedDigest, 1, 2)]),
      () => appendRevisionUnlocked(ref, { parent: 1, op: "edit", changes: [], input: sampleInput(5_000_100), createdAt: NOW }, 3),
      2,
    );
    expect(rev2.revision).toBe(2);
    moveHead(ref, { head: 2, redo: [] }, { head: 1, redo: [2] });

    const sidecarAt1 = readWorkspaceSidecar(ref);
    expect(sidecarAt1.ok).toBe(true);
    if (!sidecarAt1.ok) return;
    const rev3 = withSidecarRollback(
      ref,
      appendSidecarEntries(sidecarAt1.value, [schemaWarning(activeDigest, 1, 3)]),
      () => appendRevisionUnlocked(ref, { parent: 1, op: "edit", changes: [], input: sampleInput(5_000_200), createdAt: NOW }, 3),
      3,
    );
    expect(rev3.revision).toBe(3);
    moveHead(ref, { head: 3, redo: [] }, { head: 1, redo: [3] });
    moveHead(ref, { head: 1, redo: [3] }, { head: 3, redo: [] });
    moveHead(ref, { head: 3, redo: [] }, { head: 1, redo: [3] });

    appendRevisionUnlocked(ref, { parent: 1, op: "edit", changes: [], input: sampleInput(5_000_300), createdAt: NOW }, 3);
    appendRevisionUnlocked(ref, { parent: 4, op: "edit", changes: [], input: sampleInput(5_000_400), createdAt: NOW }, 3);
    appendRevisionUnlocked(ref, { parent: 5, op: "edit", changes: [], input: sampleInput(5_000_500), createdAt: NOW }, 3);

    const head = readHead(ref);
    expect(head.ok).toBe(true);
    if (!head.ok) return;
    const record = readRevision(ref, head.value.head);
    expect(record.ok).toBe(true);
    if (!record.ok) return;
    const sidecar = readWorkspaceSidecar(ref);
    expect(sidecar.ok).toBe(true);
    if (!sidecar.ok) return;

    expect(listRevisionNumbers(ref)).toEqual([4, 5, 6]);
    expect(branchSidecarEntries(sidecar.value, { ref, head: head.value, record: record.value })).toEqual([]);
    const pending = pendingWorkspaceExtractionReviews(sidecar.value, { ref, head: head.value, record: record.value }, record.value.input);
    expect(pending).toEqual([]);
    expect(evaluateWorkpaperExtractionReviewGate(record.value.input, pending)).toEqual({ ok: true });
  });
});
