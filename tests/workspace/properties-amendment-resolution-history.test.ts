import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { EXTRACTION_REVIEW_CODE } from "../../src/export/index.js";
import { exportWorkspaceSnapshot } from "../../src/mcp/workspace/export.js";
import {
  appendSidecarEntries,
  branchSidecarEntries,
  evaluateWorkpaperExtractionReviewGate,
  resolveSupersededSchemaValidationEntries,
} from "../../src/workspace/extraction-review.js";
import { readHubReturnInput } from "../../src/workspace/hub.js";
import { createHubAmendmentValidated, createHubReturnValidated, pendingHubExtractionReviews } from "../../src/workspace/hub-service.js";
import { appendRevisionUnlocked, readRevision } from "../../src/workspace/revisions.js";
import {
  type IngestWarningEntry,
  readWorkspaceSidecar,
  readWorkspaceSidecarUnlocked,
  withSidecarRollback,
  writeWorkspaceSidecarUnlocked,
} from "../../src/workspace/sidecar-store.js";
import { listRevisionNumbers, moveHead, readHead, type WorkspaceRef } from "../../src/workspace/store.js";

const NOW = "2026-04-01T00:00:00.000Z";
const roots: string[] = [];

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-amendment-resolutions-")));
  roots.push(root);
  return root;
}

function sampleInput(wagesCents: number, reviewed = false): Record<string, unknown> {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "cents",
    ...(reviewed ? { reviewedWarnings: [EXTRACTION_REVIEW_CODE] } : {}),
    w2s: [{ id: "w1", owner: "primary", employer: "Acme Corp", box1WagesCents: wagesCents, box2FedWithheldCents: 500_000 }],
  };
}

function digestFor(index: number): string {
  return index.toString(16).padStart(64, "0");
}

function createParentReturn(root: string, wagesCents = 5_000_000): { workspaceId: string; ref: WorkspaceRef } {
  const created = createHubReturnValidated(root, {
    householdLabel: "Home",
    taxYear: 2025,
    label: "2025 Original",
    input: sampleInput(wagesCents),
    now: NOW,
  });
  expect(created.ok).toBe(true);
  if (!created.ok) throw new Error(created.error);
  const loaded = readHubReturnInput(root, created.entry.workspaceId);
  expect(loaded.ok).toBe(true);
  if (!loaded.ok) throw new Error(loaded.error);
  return { workspaceId: created.entry.workspaceId, ref: loaded.value.ref };
}

function readBranch(ref: WorkspaceRef) {
  const head = readHead(ref);
  expect(head.ok).toBe(true);
  if (!head.ok) throw new Error(head.error);
  const record = readRevision(ref, head.value.head);
  expect(record.ok).toBe(true);
  if (!record.ok) throw new Error(record.error);
  return { ref, head: head.value, record: record.value };
}

function oracleAncestors(parents: ReadonlyMap<number, number | null>, head: number): Set<number> {
  const ancestors = new Set<number>();
  let current: number | null = head;
  while (current !== null && !ancestors.has(current)) {
    ancestors.add(current);
    current = parents.get(current) ?? null;
  }
  return ancestors;
}

type OracleInheritedFinding = {
  digest: string;
  page: number;
  synthetic: boolean;
  code: string;
  message: string;
  fileIndex?: number;
  formKey?: string;
  resolvedRevs: number[];
};

type AmendmentAction = { kind: "edit" } | { kind: "retry"; pick: number; matchFormKey: boolean } | { kind: "undo" } | { kind: "redo" };

function oracleActiveAmendmentFindings(
  parents: ReadonlyMap<number, number | null>,
  findings: readonly OracleInheritedFinding[],
  head: number,
): OracleInheritedFinding[] {
  const ancestors = oracleAncestors(parents, head);
  return findings.filter((finding) => !finding.resolvedRevs.some((rev) => ancestors.has(rev)));
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("Amendment inheritance strips revision-scoped resolution history", () => {
  it("minimal repro: undone parent resolution at rev 3 does not auto-resolve at amendment rev 3", () => {
    const root = tempRoot();
    const parent = createParentReturn(root);
    const digest = digestFor(1);

    const warning: IngestWarningEntry = {
      fileIndex: 0,
      code: `nr:${digest}:1:schema_validation`,
      message: "Check W-2 Box 1 extraction",
      revision: 2,
      formKey: "w2s",
    };
    const rev2 = withSidecarRollback(
      parent.ref,
      appendSidecarEntries({ schemaVersion: 1 }, [warning]),
      () => appendRevisionUnlocked(parent.ref, { parent: 1, op: "edit", changes: [], input: sampleInput(5_100_000), createdAt: NOW }),
      2,
    );
    expect(rev2.revision).toBe(2);

    const sidecarAt2 = readWorkspaceSidecar(parent.ref);
    expect(sidecarAt2.ok).toBe(true);
    if (!sidecarAt2.ok) return;
    const resolvedAt3 = resolveSupersededSchemaValidationEntries(sidecarAt2.value, [{ pathDigest: digest, pageNumber: 1 }], 3, {
      ref: parent.ref,
      head: { head: 2 },
      record: rev2,
    });
    const rev3 = withSidecarRollback(
      parent.ref,
      resolvedAt3,
      () => appendRevisionUnlocked(parent.ref, { parent: 2, op: "edit", changes: [], input: sampleInput(5_200_000), createdAt: NOW }),
      3,
    );
    expect(rev3.revision).toBe(3);

    moveHead(parent.ref, { head: 3, redo: [] }, { head: 2, redo: [3] });

    const amended = createHubAmendmentValidated(root, { workspaceId: parent.workspaceId, now: NOW });
    expect(amended.ok).toBe(true);
    if (!amended.ok) return;

    const amendRead1 = readHubReturnInput(root, amended.entry.workspaceId);
    expect(amendRead1.ok).toBe(true);
    if (!amendRead1.ok) return;

    expect(amendRead1.value.sidecar?.ingestWarnings).toEqual([
      { fileIndex: 0, code: warning.code, message: warning.message, formKey: "w2s", revision: 1 },
    ]);
    expect(amendRead1.value.sidecar?.ingestWarnings?.[0]?.resolvedAtRevision).toBeUndefined();
    expect(amendRead1.value.sidecar?.ingestWarnings?.[0]?.resolvedAtRevisions).toBeUndefined();

    const amendRev2 = appendRevisionUnlocked(amendRead1.value.ref, {
      parent: 1,
      op: "edit",
      changes: [],
      input: sampleInput(5_300_000),
      createdAt: NOW,
    });
    expect(amendRev2.revision).toBe(2);
    const amendRev3 = appendRevisionUnlocked(amendRead1.value.ref, {
      parent: 2,
      op: "edit",
      changes: [],
      input: sampleInput(5_400_000),
      createdAt: NOW,
    });
    expect(amendRev3.revision).toBe(3);
    const amendRev4 = appendRevisionUnlocked(amendRead1.value.ref, {
      parent: 3,
      op: "edit",
      changes: [],
      input: sampleInput(5_500_000),
      createdAt: NOW,
    });
    expect(amendRev4.revision).toBe(4);

    const amendRead4 = readHubReturnInput(root, amended.entry.workspaceId);
    expect(amendRead4.ok).toBe(true);
    if (!amendRead4.ok) return;

    const activeEntries = branchSidecarEntries(amendRead4.value.sidecar, readBranch(amendRead4.value.ref));
    expect(activeEntries.map((entry) => entry.code)).toEqual([warning.code]);

    const pending = pendingHubExtractionReviews(amendRead4.value);
    expect(pending).toHaveLength(1);
    expect(pending[0]?.code).toBe("schema_validation");

    const gate = evaluateWorkpaperExtractionReviewGate(amendRead4.value.input, pending);
    expect(gate.ok).toBe(false);
    if (!gate.ok) expect(gate.kind).toBe("blocked");

    appendRevisionUnlocked(amendRead4.value.ref, {
      parent: 4,
      op: "edit",
      changes: [],
      input: sampleInput(5_500_000, true),
      createdAt: NOW,
    });
    const reviewedRead = readHubReturnInput(root, amended.entry.workspaceId);
    expect(reviewedRead.ok).toBe(true);
    if (!reviewedRead.ok) return;
    const pendingAfterReview = pendingHubExtractionReviews(reviewedRead.value);
    expect(pendingAfterReview).toHaveLength(0);
    expect(evaluateWorkpaperExtractionReviewGate(reviewedRead.value.input, pendingAfterReview)).toEqual({ ok: true });
  });

  it("preserves formKey on inherited schema_validation warnings so retrying the document inside the amendment resolves them", () => {
    const root = tempRoot();
    const parent = createParentReturn(root);
    const digest = digestFor(2);

    const rev2 = appendRevisionUnlocked(parent.ref, { parent: 1, op: "edit", changes: [], input: sampleInput(5_100_000), createdAt: NOW });
    expect(rev2.revision).toBe(2);
    const rev3 = appendRevisionUnlocked(parent.ref, { parent: 2, op: "edit", changes: [], input: sampleInput(5_200_000), createdAt: NOW });
    expect(rev3.revision).toBe(3);
    moveHead(parent.ref, { head: 3, redo: [] }, { head: 2, redo: [3] });

    const warning: IngestWarningEntry = {
      fileIndex: 1,
      code: `nr:${digest}:s1:schema_validation`,
      message: "Synthetic page W-2 validation warning",
      revision: 2,
      resolvedAtRevision: 3,
      formKey: "w2s",
    };
    expect(writeWorkspaceSidecarUnlocked(parent.ref, { schemaVersion: 1, ingestWarnings: [warning] }).ok).toBe(true);

    const amended = createHubAmendmentValidated(root, { workspaceId: parent.workspaceId, now: NOW });
    expect(amended.ok).toBe(true);
    if (!amended.ok) return;

    const amendRead1 = readHubReturnInput(root, amended.entry.workspaceId);
    expect(amendRead1.ok).toBe(true);
    if (!amendRead1.ok) return;

    if (!amendRead1.value.sidecar) throw new Error("expected inherited sidecar on amended workspace");

    const wrongFormKey = resolveSupersededSchemaValidationEntries(
      amendRead1.value.sidecar,
      [{ pathDigest: digest, syntheticPage: true, recordCounts: { form1099Ints: 1 } }],
      2,
      readBranch(amendRead1.value.ref),
    );
    expect(branchSidecarEntries(wrongFormKey, readBranch(amendRead1.value.ref))).toHaveLength(1);

    const matchingRetry = resolveSupersededSchemaValidationEntries(
      amendRead1.value.sidecar,
      [{ pathDigest: digest, syntheticPage: true, recordCounts: { w2s: 1 } }],
      2,
      readBranch(amendRead1.value.ref),
    );
    const amendRev2 = withSidecarRollback(
      amendRead1.value.ref,
      matchingRetry,
      () =>
        appendRevisionUnlocked(amendRead1.value.ref, { parent: 1, op: "edit", changes: [], input: sampleInput(5_300_000), createdAt: NOW }),
      2,
    );
    expect(amendRev2.revision).toBe(2);

    const amendRead2 = readHubReturnInput(root, amended.entry.workspaceId);
    expect(amendRead2.ok).toBe(true);
    if (!amendRead2.ok) return;
    expect(branchSidecarEntries(amendRead2.value.sidecar, readBranch(amendRead2.value.ref))).toEqual([]);
    const pending = pendingHubExtractionReviews(amendRead2.value);
    expect(pending).toEqual([]);
    expect(evaluateWorkpaperExtractionReviewGate(amendRead2.value.input, pending)).toEqual({ ok: true });
  });

  it("omits revision and resolution fields when exporting a workspace snapshot with undone resolutions", async () => {
    const root = tempRoot();
    const parent = createParentReturn(root);
    const activeDigest = digestFor(3);
    const resolvedDigest = digestFor(4);

    appendRevisionUnlocked(parent.ref, { parent: 1, op: "edit", changes: [], input: sampleInput(5_100_000), createdAt: NOW });
    appendRevisionUnlocked(parent.ref, { parent: 2, op: "edit", changes: [], input: sampleInput(5_200_000), createdAt: NOW });
    moveHead(parent.ref, { head: 3, redo: [] }, { head: 2, redo: [3] });

    const sidecarWrite = writeWorkspaceSidecarUnlocked(parent.ref, {
      schemaVersion: 1,
      ingestWarnings: [
        {
          fileIndex: 0,
          code: `nr:${activeDigest}:1:schema_validation`,
          message: "Active warning with undone resolution",
          revision: 2,
          resolvedAtRevisions: [3],
          formKey: "w2s",
        },
        {
          fileIndex: 1,
          code: `nr:${resolvedDigest}:2:schema_validation`,
          message: "Resolved on active branch",
          revision: 1,
          resolvedAtRevision: 2,
          formKey: "w2s",
        },
      ],
    });
    expect(sidecarWrite.ok).toBe(true);

    const outPath = join(root, "snapshot.json");
    const exported = await exportWorkspaceSnapshot({ workspace: parent.workspaceId, outputPath: outPath }, root, () => NOW);
    expect(exported.isError).toBeUndefined();

    const parsed = JSON.parse(readFileSync(outPath, "utf8")) as { body: { ingestWarnings?: Array<Record<string, unknown>> } };
    expect(parsed.body.ingestWarnings).toEqual([
      { fileIndex: 0, code: `nr:${activeDigest}:1:schema_validation`, message: "Active warning with undone resolution" },
    ]);
  });

  it("matches an independent oracle across undone legacy/multi-entry parent resolutions and subsequent amendment edits", () => {
    const parentEntrySpecArb = fc.record({
      page: fc.integer({ min: 1, max: 5 }),
      synthetic: fc.boolean(),
      hasFileIndex: fc.boolean(),
      fileIndex: fc.integer({ min: 0, max: 4 }),
      formKey: fc.constantFrom("w2s", "form1099Ints", "capitalLots"),
      resolutionStyle: fc.constantFrom("none", "legacy", "single", "multi", "both"),
    });

    const amendmentActionArb: fc.Arbitrary<AmendmentAction> = fc.oneof(
      { weight: 5, arbitrary: fc.constant<AmendmentAction>({ kind: "edit" }) },
      {
        weight: 3,
        arbitrary: fc
          .record({ pick: fc.integer({ min: 0, max: 10 }), matchFormKey: fc.boolean() })
          .map((spec): AmendmentAction => ({ kind: "retry", ...spec })),
      },
      { weight: 2, arbitrary: fc.constant<AmendmentAction>({ kind: "undo" }) },
      { weight: 2, arbitrary: fc.constant<AmendmentAction>({ kind: "redo" }) },
    );

    fc.assert(
      fc.property(
        fc.array(parentEntrySpecArb, { minLength: 1, maxLength: 4 }),
        fc.integer({ min: 2, max: 6 }),
        fc.array(amendmentActionArb, { minLength: 6, maxLength: 14 }),
        (entrySpecs, extraEditsBeforeActions, actions) => {
          const root = tempRoot();
          const parent = createParentReturn(root);

          const rev2 = appendRevisionUnlocked(parent.ref, {
            parent: 1,
            op: "edit",
            changes: [],
            input: sampleInput(5_100_000),
            createdAt: NOW,
          });
          const rev3 = appendRevisionUnlocked(parent.ref, {
            parent: 2,
            op: "edit",
            changes: [],
            input: sampleInput(5_200_000),
            createdAt: NOW,
          });
          moveHead(parent.ref, { head: 3, redo: [] }, { head: 2, redo: [3] });
          const rev4 = appendRevisionUnlocked(parent.ref, {
            parent: 2,
            op: "edit",
            changes: [],
            input: sampleInput(5_300_000),
            createdAt: NOW,
          });
          moveHead(parent.ref, { head: 4, redo: [] }, { head: 2, redo: [4] });
          const rev5 = appendRevisionUnlocked(parent.ref, {
            parent: 2,
            op: "edit",
            changes: [],
            input: sampleInput(5_400_000),
            createdAt: NOW,
          });
          moveHead(parent.ref, { head: 5, redo: [] }, { head: 2, redo: [5] });
          expect([rev2.revision, rev3.revision, rev4.revision, rev5.revision]).toEqual([2, 3, 4, 5]);

          const parentWarnings: IngestWarningEntry[] = [];
          const oracleFindings: OracleInheritedFinding[] = [];
          entrySpecs.forEach((spec, idx) => {
            const digest = digestFor(100 + idx);
            const marker = spec.synthetic ? "s" : "";
            const code = `nr:${digest}:${marker}${spec.page}:schema_validation`;
            const message = `Inherited finding ${idx}`;
            const base: IngestWarningEntry = {
              ...(spec.hasFileIndex ? { fileIndex: spec.fileIndex } : {}),
              code,
              message,
              revision: 2,
              formKey: spec.formKey,
            };
            if (spec.resolutionStyle === "legacy") {
              parentWarnings.push({ ...base, resolvedAtRevision: 3 });
            } else if (spec.resolutionStyle === "single") {
              parentWarnings.push({ ...base, resolvedAtRevisions: [3] });
            } else if (spec.resolutionStyle === "multi") {
              parentWarnings.push({ ...base, resolvedAtRevisions: [3, 4, 5] });
            } else if (spec.resolutionStyle === "both") {
              parentWarnings.push({ ...base, resolvedAtRevision: 3, resolvedAtRevisions: [4, 5] });
            } else {
              parentWarnings.push(base);
            }
            oracleFindings.push({
              digest,
              page: spec.page,
              synthetic: spec.synthetic,
              code,
              message,
              ...(spec.hasFileIndex ? { fileIndex: spec.fileIndex } : {}),
              formKey: spec.formKey,
              resolvedRevs: [],
            });
          });

          parentWarnings.push({
            code: `nr:${digestFor(999)}:1:schema_validation`,
            message: "Off-branch finding should not be inherited",
            revision: 3,
          });
          parentWarnings.push({
            code: `nr:${digestFor(998)}:1:schema_validation`,
            message: "Resolved on-branch finding should not be inherited",
            revision: 1,
            resolvedAtRevisions: [2],
          });

          expect(writeWorkspaceSidecarUnlocked(parent.ref, { schemaVersion: 1, ingestWarnings: parentWarnings }).ok).toBe(true);

          const amended = createHubAmendmentValidated(root, { workspaceId: parent.workspaceId, now: NOW });
          expect(amended.ok).toBe(true);
          if (!amended.ok) return;

          const initialAmend = readHubReturnInput(root, amended.entry.workspaceId);
          expect(initialAmend.ok).toBe(true);
          if (!initialAmend.ok) return;

          const storedWarnings = initialAmend.value.sidecar?.ingestWarnings ?? [];
          expect(storedWarnings).toHaveLength(oracleFindings.length);
          for (let i = 0; i < oracleFindings.length; i++) {
            const actual = storedWarnings[i];
            const expected = oracleFindings[i];
            expect(actual?.revision).toBe(1);
            expect(actual?.resolvedAtRevision).toBeUndefined();
            expect(actual?.resolvedAtRevisions).toBeUndefined();
            expect(actual?.code).toBe(expected?.code);
            expect(actual?.message).toBe(expected?.message);
            expect(actual?.fileIndex).toBe(expected?.fileIndex);
            expect(actual?.formKey).toBe(expected?.formKey);
          }

          const amendRef = initialAmend.value.ref;
          const parents = new Map<number, number | null>([[1, null]]);
          let wages = 6_000_000;

          for (let i = 0; i < extraEditsBeforeActions; i++) {
            const headRes = readHead(amendRef);
            expect(headRes.ok).toBe(true);
            if (!headRes.ok) return;
            wages += 100;
            const rec = appendRevisionUnlocked(amendRef, {
              parent: headRes.value.head,
              op: "edit",
              changes: [],
              input: sampleInput(wages),
              createdAt: NOW,
            });
            parents.set(rec.revision, headRes.value.head);
          }

          const checkOracle = () => {
            const read = readHubReturnInput(root, amended.entry.workspaceId);
            expect(read.ok).toBe(true);
            if (!read.ok) return;
            const branch = readBranch(amendRef);
            const expectedCodes = oracleActiveAmendmentFindings(parents, oracleFindings, branch.head.head)
              .map((finding) => finding.code)
              .sort();
            const actualEntries = branchSidecarEntries(read.value.sidecar, branch);
            expect(actualEntries.map((entry) => entry.code ?? "").sort()).toEqual(expectedCodes);
            const pending = pendingHubExtractionReviews(read.value);
            expect(pending).toHaveLength(expectedCodes.length);
            const gate = evaluateWorkpaperExtractionReviewGate(read.value.input, pending);
            if (expectedCodes.length === 0) {
              expect(gate).toEqual({ ok: true });
            } else {
              expect(gate.ok).toBe(false);
              if (!gate.ok) expect(gate.kind).toBe("blocked");
            }
          };

          checkOracle();

          for (const action of actions) {
            const branch = readBranch(amendRef);
            if (action.kind === "undo") {
              if (branch.record.parent !== null) {
                moveHead(amendRef, branch.head, { head: branch.record.parent, redo: [...branch.head.redo, branch.head.head] });
              }
            } else if (action.kind === "redo") {
              const target = branch.head.redo.at(-1);
              if (target !== undefined) {
                moveHead(amendRef, branch.head, { head: target, redo: branch.head.redo.slice(0, -1) });
              }
            } else if (action.kind === "edit") {
              wages += 100;
              const rec = appendRevisionUnlocked(amendRef, {
                parent: branch.head.head,
                op: "edit",
                changes: [],
                input: sampleInput(wages),
                createdAt: NOW,
              });
              parents.set(rec.revision, branch.head.head);
            } else if (action.kind === "retry") {
              const active = oracleActiveAmendmentFindings(parents, oracleFindings, branch.head.head);
              if (active.length > 0) {
                const chosen = active[action.pick % active.length];
                if (chosen) {
                  wages += 100;
                  const nextRev = (listRevisionNumbers(amendRef).at(-1) ?? 0) + 1;
                  const sidecarRes = readWorkspaceSidecarUnlocked(amendRef);
                  expect(sidecarRes.ok).toBe(true);
                  if (!sidecarRes.ok) return;
                  const otherFormKey = chosen.formKey === "w2s" ? "form1099Ints" : "w2s";
                  const recordCountsKey = action.matchFormKey ? (chosen.formKey ?? "w2s") : otherFormKey;
                  const target = chosen.synthetic
                    ? { pathDigest: chosen.digest, syntheticPage: true, recordCounts: { [recordCountsKey]: 1 } }
                    : { pathDigest: chosen.digest, pageNumber: chosen.page };
                  const nextSidecar = resolveSupersededSchemaValidationEntries(sidecarRes.value, [target], nextRev, branch);
                  const rec = withSidecarRollback(
                    amendRef,
                    nextSidecar,
                    () =>
                      appendRevisionUnlocked(amendRef, {
                        parent: branch.head.head,
                        op: "edit",
                        changes: [],
                        input: sampleInput(wages),
                        createdAt: NOW,
                      }),
                    nextRev,
                  );
                  parents.set(rec.revision, branch.head.head);
                  if (!chosen.synthetic || action.matchFormKey) {
                    chosen.resolvedRevs.push(rec.revision);
                  }
                }
              }
            }
            checkOracle();
          }
        },
      ),
      { numRuns: 15 },
    );
  });
});
