import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { HUB_COMMIT_JOURNAL_FILE, recoverHubCommitJournal, stageHubCommitJournal } from "../../src/workspace/commit-journal.js";
import { writeAtomicExclusive, writeAtomicReplace } from "../../src/workspace/fs-safe.js";
import {
  createHousehold,
  createHubReturn,
  hubWorkspaceRef,
  listHub,
  patchHubReturn,
  readHubIndexAt,
  updateHubReturn,
} from "../../src/workspace/hub.js";
import { type HubIndex, parseHubReturn, readHubIndex } from "../../src/workspace/hub-index.js";
import { appendRevisionUnlocked, appendWorkspaceEdit, readRevision } from "../../src/workspace/revisions.js";
import { listRevisionNumbers, moveHead, readHead, resolveWorkspaceRef } from "../../src/workspace/store.js";

const NOW = "2026-04-01T00:00:00.000Z";
const CRASH_NOW = "2026-04-02T12:00:00.000Z";
const LATER_NOW = "2026-04-03T12:00:00.000Z";
const EVEN_LATER_NOW = "2026-04-04T12:00:00.000Z";

const roots: string[] = [];

function tempRoot(): string {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-hub-head-move-")));
  roots.push(base);
  return join(base, "workspaces");
}

function sampleInput(wagesCents: number): Record<string, unknown> {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "TX",
    roundingMode: "cents",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
  };
}

function labelArb(): fc.Arbitrary<string> {
  return fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9 _-]{1,22}$/).map((value) => value.trim());
}

function statusArb(): fc.Arbitrary<"draft" | "ready" | "filed" | "amended"> {
  return fc.constantFrom("draft", "ready", "filed", "amended");
}

function crashPatchHubReturn(
  root: string,
  workspaceId: string,
  patch: { label: string; status: "draft" | "ready" | "filed" | "amended"; archived: boolean },
  nextWages: number,
  expectedRevision = 1,
  expectedHead = 1,
): void {
  const boom = new Error("simulated crash before hub index write");
  expect(() =>
    patchHubReturn(root, workspaceId, {
      expectedRevision,
      patch,
      input: { expectedHead, value: sampleInput(nextWages) },
      now: CRASH_NOW,
      beforeIndexWrite: () => {
        throw boom;
      },
    }),
  ).toThrow(boom);
}

function runDirectRecovery(root: string): void {
  recoverHubCommitJournal(root, {
    readIndex: () => {
      const read = readHubIndex(root);
      if (!read.ok) throw new Error(read.error);
      return read.value;
    },
    writeIndex: (next: HubIndex) => {
      writeAtomicReplace(join(root, "hub-index.json"), `${JSON.stringify(next, null, 2)}\n`);
    },
    resolveWorkspaceDir: (id: string) => {
      const ref = resolveWorkspaceRef(id, root);
      return ref.ok ? ref.value.dir : null;
    },
    parseEntry: parseHubReturn,
  });
}

async function runWorkspaceOps(
  root: string,
  workspaceId: string,
  ops: readonly ("edit" | "undo" | "redo")[],
  startWages: number,
): Promise<boolean> {
  const ref = hubWorkspaceRef(root, workspaceId);
  let editWages = startWages;
  let workspaceLocked = false;
  for (const op of ops) {
    const current = readHead(ref);
    if (!current.ok) throw new Error(current.error);
    if (op === "edit") {
      editWages += 100_000;
      const previous = readRevision(ref, current.value.head);
      if (!previous.ok) throw new Error(previous.error);
      appendWorkspaceEdit(ref, current.value.head, previous.value, {
        parent: current.value.head,
        op: "patch",
        changes: [],
        input: sampleInput(editWages),
        createdAt: LATER_NOW,
      });
      workspaceLocked = true;
    } else if (op === "undo") {
      const previous = readRevision(ref, current.value.head);
      if (!previous.ok) throw new Error(previous.error);
      const res = await dispatchWorkspaceTool("taxharness_workspace_undo", { workspace: workspaceId }, { root });
      expect(res.isError).toBe(previous.value.parent === null ? true : undefined);
      if (!res.isError) workspaceLocked = true;
    } else {
      const res = await dispatchWorkspaceTool("taxharness_workspace_redo", { workspace: workspaceId }, { root });
      expect(res.isError).toBe(current.value.redo.length === 0 ? true : undefined);
      if (!res.isError) workspaceLocked = true;
    }
  }
  return workspaceLocked;
}

function assertNoOrphanRevisions(root: string, workspaceId: string, abortedCommitId: string): void {
  const ref = hubWorkspaceRef(root, workspaceId);
  for (const rev of listRevisionNumbers(ref)) {
    const record = readRevision(ref, rev);
    if (!record.ok) throw new Error(record.error);
    expect(record.value.hubCommitId).not.toBe(abortedCommitId);
  }
}

function createSeededReturn(now = NOW) {
  const root = tempRoot();
  const household = createHousehold(root, "Home", NOW);
  const created = createHubReturn(root, {
    householdId: household.id,
    taxYear: 2025,
    label: "Initial 2025",
    input: sampleInput(5_000_000),
    now,
  });
  return { root, created, ref: hubWorkspaceRef(root, created.workspaceId) };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("Returns Hub commit journal recovery when workspace head moves", () => {
  it("replays committed status, label, and archive metadata when workspace head matches exactly", () => {
    fc.assert(
      fc.property(labelArb(), statusArb(), fc.boolean(), fc.integer({ min: 100_000, max: 9_000_000 }), (label, status, archived, wages) => {
        const { root, created } = createSeededReturn();
        const indexRevBefore = readHubIndexAt(root).revision;

        crashPatchHubReturn(root, created.workspaceId, { label, status, archived }, wages);
        expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(true);
        expect(readHead(hubWorkspaceRef(root, created.workspaceId))).toEqual({ ok: true, value: { head: 2, redo: [] } });

        runDirectRecovery(root);
        expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(false);

        const after = readHubIndexAt(root);
        expect(after.revision).toBe(indexRevBefore + 1);
        expect(after.returns.find((entry) => entry.workspaceId === created.workspaceId)).toEqual({
          ...created,
          label,
          status,
          updatedAt: CRASH_NOW,
          revision: 2,
          ...(archived ? { archivedAt: CRASH_NOW } : {}),
        });
      }),
      { numRuns: 15 },
    );
  });

  it("preserves committed metadata after subsequent workspace edit(s) or undo(s) move the revision head", async () => {
    await fc.assert(
      fc.asyncProperty(
        labelArb(),
        statusArb(),
        fc.boolean(),
        fc.integer({ min: 100_000, max: 4_000_000 }),
        fc.array(fc.constantFrom("edit" as const, "undo" as const, "redo" as const), { minLength: 1, maxLength: 4 }),
        fc.constantFrom("direct" as const, "nextWrite" as const, "read" as const),
        async (label, status, archived, crashWages, ops, trigger) => {
          const root = tempRoot();
          const household = createHousehold(root, "Home", NOW);
          const created = createHubReturn(root, {
            householdId: household.id,
            taxYear: 2025,
            label: "Initial 2025",
            input: sampleInput(5_000_000),
            now: NOW,
          });
          const ref = hubWorkspaceRef(root, created.workspaceId);
          const indexRevBefore = readHubIndexAt(root).revision;

          crashPatchHubReturn(root, created.workspaceId, { label, status, archived }, crashWages);
          expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(true);

          await runWorkspaceOps(root, created.workspaceId, ops, crashWages);

          expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(true);
          if (trigger === "direct") {
            runDirectRecovery(root);
          } else if (trigger === "nextWrite") {
            createHousehold(root, "Second Home", LATER_NOW);
          } else {
            readHubIndexAt(root);
          }

          expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(false);
          const expectedIndexRev = trigger === "nextWrite" ? indexRevBefore + 2 : indexRevBefore + 1;
          const after = readHubIndexAt(root);
          expect(after.revision).toBe(expectedIndexRev);
          expect(after.returns.find((entry) => entry.workspaceId === created.workspaceId)).toEqual({
            ...created,
            label,
            status,
            updatedAt: CRASH_NOW,
            revision: 2,
            ...(archived ? { archivedAt: CRASH_NOW } : {}),
          });

          const headAfter = readHead(ref);
          expect(headAfter.ok).toBe(true);
        },
      ),
      { numRuns: 20 },
    );
  });

  it("replays legacy journals without commitId only when head matches targetHead exactly", () => {
    fc.assert(
      fc.property(
        labelArb(),
        statusArb(),
        fc.boolean(),
        fc.constantFrom("exact" as const, "edit" as const, "undo" as const, "undo_then_edit" as const, "undo_edit_undo" as const),
        (label, status, archived, move) => {
          const root = tempRoot();
          const household = createHousehold(root, "Home", NOW);
          const created = createHubReturn(root, {
            householdId: household.id,
            taxYear: 2025,
            label: "Initial 2025",
            input: sampleInput(5_000_000),
            now: NOW,
          });
          const ref = hubWorkspaceRef(root, created.workspaceId);
          const staged = { ...created, label, status, updatedAt: CRASH_NOW, revision: 2, ...(archived ? { archivedAt: CRASH_NOW } : {}) };
          stageHubCommitJournal(root, created.workspaceId, 2, staged);
          appendRevisionUnlocked(ref, { parent: 1, op: "edit", changes: [], input: sampleInput(6_000_000), createdAt: CRASH_NOW });

          if (move === "edit") {
            appendRevisionUnlocked(ref, { parent: 2, op: "patch", changes: [], input: sampleInput(7_000_000), createdAt: LATER_NOW });
          } else if (move === "undo") {
            moveHead(ref, { head: 2, redo: [] }, { head: 1, redo: [2] });
          } else if (move === "undo_then_edit") {
            moveHead(ref, { head: 2, redo: [] }, { head: 1, redo: [2] });
            appendRevisionUnlocked(ref, { parent: 1, op: "patch", changes: [], input: sampleInput(7_500_000), createdAt: LATER_NOW });
          } else if (move === "undo_edit_undo") {
            moveHead(ref, { head: 2, redo: [] }, { head: 1, redo: [2] });
            appendRevisionUnlocked(ref, { parent: 1, op: "patch", changes: [], input: sampleInput(7_500_000), createdAt: LATER_NOW });
            moveHead(ref, { head: 3, redo: [] }, { head: 1, redo: [3] });
          }

          runDirectRecovery(root);
          expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(false);
          expect(readHubIndexAt(root).returns.find((entry) => entry.workspaceId === created.workspaceId)).toEqual(
            move === "exact" ? staged : created,
          );
        },
      ),
      { numRuns: 15 },
    );
  });

  it("discards a legacy journal without commitId after unrelated edit takes targetHead and is undone", async () => {
    const root = tempRoot();
    const household = createHousehold(root, "Home", NOW);
    const created = createHubReturn(root, {
      householdId: household.id,
      taxYear: 2025,
      label: "Initial 2025",
      input: sampleInput(5_000_000),
      now: NOW,
    });
    const staged = {
      ...created,
      label: "Uncommitted Legacy",
      status: "filed" as const,
      archivedAt: CRASH_NOW,
      updatedAt: CRASH_NOW,
      revision: 2,
    };
    stageHubCommitJournal(root, created.workspaceId, 2, staged);
    const ref = hubWorkspaceRef(root, created.workspaceId);
    const rev1 = readRevision(ref, 1);
    if (!rev1.ok) throw new Error(rev1.error);
    appendWorkspaceEdit(ref, 1, rev1.value, { parent: 1, op: "patch", changes: [], input: sampleInput(6_100_000), createdAt: LATER_NOW });
    const undoRes = await dispatchWorkspaceTool("taxharness_workspace_undo", { workspace: created.workspaceId }, { root });
    expect(undoRes.isError).toBeUndefined();
    expect(readHead(ref)).toEqual({ ok: true, value: { head: 1, redo: [2] } });
    runDirectRecovery(root);
    expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(false);
    expect(readHubIndexAt(root).returns.find((entry) => entry.workspaceId === created.workspaceId)).toEqual(created);
  });

  it("is idempotent across repeated recovery calls and preserves newer hub revisions", () => {
    fc.assert(
      fc.property(labelArb(), labelArb(), statusArb(), statusArb(), (staleLabel, newerLabel, staleStatus, newerStatus) => {
        const root = tempRoot();
        const household = createHousehold(root, "Home", NOW);
        const created = createHubReturn(root, {
          householdId: household.id,
          taxYear: 2025,
          label: "Initial 2025",
          input: sampleInput(5_000_000),
          now: NOW,
        });
        const ref = hubWorkspaceRef(root, created.workspaceId);

        crashPatchHubReturn(root, created.workspaceId, { label: staleLabel, status: staleStatus, archived: true }, 6_000_000);
        appendRevisionUnlocked(ref, { parent: 2, op: "patch", changes: [], input: sampleInput(6_500_000), createdAt: LATER_NOW });

        runDirectRecovery(root);
        const revAfterFirst = readHubIndexAt(root).revision;
        const entryAfterFirst = readHubIndexAt(root).returns.find((entry) => entry.workspaceId === created.workspaceId);
        expect(entryAfterFirst).toEqual({
          ...created,
          label: staleLabel,
          status: staleStatus,
          archivedAt: CRASH_NOW,
          updatedAt: CRASH_NOW,
          revision: 2,
        });

        runDirectRecovery(root);
        expect(readHubIndexAt(root).revision).toBe(revAfterFirst);
        expect(readHubIndexAt(root).returns.find((entry) => entry.workspaceId === created.workspaceId)).toEqual(entryAfterFirst);

        const newer = updateHubReturn(
          root,
          created.workspaceId,
          2,
          { label: newerLabel, status: newerStatus, archived: false },
          EVEN_LATER_NOW,
        );
        const revAfterNewer = readHubIndexAt(root).revision;

        stageHubCommitJournal(root, created.workspaceId, 2, {
          ...created,
          label: staleLabel,
          status: staleStatus,
          archivedAt: CRASH_NOW,
          updatedAt: CRASH_NOW,
          revision: 2,
        });
        runDirectRecovery(root);

        expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(false);
        expect(readHubIndexAt(root).revision).toBe(revAfterNewer);
        expect(readHubIndexAt(root).returns.find((entry) => entry.workspaceId === created.workspaceId)).toEqual(newer);
      }),
      { numRuns: 10 },
    );
  });

  it("replays committed metadata when later edits prune the target revision file", () => {
    const root = tempRoot();
    const household = createHousehold(root, "Home", NOW);
    const created = createHubReturn(root, {
      householdId: household.id,
      taxYear: 2025,
      label: "Initial 2025",
      input: sampleInput(5_000_000),
      now: NOW,
    });
    const ref = hubWorkspaceRef(root, created.workspaceId);
    crashPatchHubReturn(root, created.workspaceId, { label: "Filed 2025", status: "filed", archived: true }, 5_500_000);
    for (let i = 0; i < 205; i += 1) {
      const head = readHead(ref);
      if (!head.ok) throw new Error(head.error);
      appendRevisionUnlocked(ref, {
        parent: head.value.head,
        op: "patch",
        changes: [],
        input: sampleInput(5_500_000 + i * 1_000),
        createdAt: LATER_NOW,
      });
    }
    expect(existsSync(join(ref.dir, "revisions", "000002.json"))).toBe(false);
    runDirectRecovery(root);
    expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(false);
    expect(readHubIndexAt(root).returns.find((entry) => entry.workspaceId === created.workspaceId)).toEqual({
      ...created,
      label: "Filed 2025",
      status: "filed",
      archivedAt: CRASH_NOW,
      updatedAt: CRASH_NOW,
      revision: 2,
    });
  });

  it("discards an uncommitted journal with commitId even if later edits reuse and prune targetHead", () => {
    const root = tempRoot();
    const household = createHousehold(root, "Home", NOW);
    const created = createHubReturn(root, {
      householdId: household.id,
      taxYear: 2025,
      label: "Initial 2025",
      input: sampleInput(5_000_000),
      now: NOW,
    });
    const ref = hubWorkspaceRef(root, created.workspaceId);
    const prior = patchHubReturn(root, created.workspaceId, {
      expectedRevision: 1,
      patch: { label: "Committed Save", status: "ready" },
      input: { expectedHead: 1, value: sampleInput(5_200_000) },
      now: NOW,
    });
    const staged = {
      ...prior.entry,
      label: "Never Committed",
      status: "filed" as const,
      archivedAt: CRASH_NOW,
      updatedAt: CRASH_NOW,
      revision: prior.entry.revision + 1,
    };
    stageHubCommitJournal(root, created.workspaceId, 3, staged, "uncommitted-after-prior-save");
    for (let i = 0; i < 205; i += 1) {
      const head = readHead(ref);
      if (!head.ok) throw new Error(head.error);
      appendRevisionUnlocked(ref, {
        parent: head.value.head,
        op: "patch",
        changes: [],
        input: sampleInput(5_300_000 + i * 1_000),
        createdAt: LATER_NOW,
      });
    }
    expect(existsSync(join(ref.dir, "revisions", "000003.json"))).toBe(false);
    runDirectRecovery(root);
    expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(false);
    expect(readHubIndexAt(root).returns.find((entry) => entry.workspaceId === created.workspaceId)).toEqual(prior.entry);
  });

  it("discards an uncommitted journal with commitId even if a later workspace edit claims targetHead", async () => {
    const root = tempRoot();
    const household = createHousehold(root, "Home", NOW);
    const created = createHubReturn(root, {
      householdId: household.id,
      taxYear: 2025,
      label: "Initial 2025",
      input: sampleInput(5_000_000),
      now: NOW,
    });
    const staged = {
      ...created,
      label: "Never Committed",
      status: "filed" as const,
      archivedAt: CRASH_NOW,
      updatedAt: CRASH_NOW,
      revision: 2,
    };
    stageHubCommitJournal(root, created.workspaceId, 2, staged, "uncommitted-commit-id");
    const ref = hubWorkspaceRef(root, created.workspaceId);
    const rev1 = readRevision(ref, 1);
    if (!rev1.ok) throw new Error(rev1.error);
    appendWorkspaceEdit(ref, 1, rev1.value, { parent: 1, op: "patch", changes: [], input: sampleInput(6_200_000), createdAt: LATER_NOW });
    expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(true);
    expect(readHead(ref)).toEqual({ ok: true, value: { head: 2, redo: [] } });
    runDirectRecovery(root);
    expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(false);
    expect(readHubIndexAt(root).returns.find((entry) => entry.workspaceId === created.workspaceId)).toEqual(created);
  });

  it("preserves newer same-revision updatedAt against an older stale journal", () => {
    const { root, created, ref } = createSeededReturn(EVEN_LATER_NOW);
    appendRevisionUnlocked(ref, { parent: 1, op: "edit", changes: [], input: sampleInput(6_000_000), createdAt: CRASH_NOW });
    stageHubCommitJournal(root, created.workspaceId, 2, { ...created, updatedAt: CRASH_NOW });
    runDirectRecovery(root);
    expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(false);
    expect(readHubIndexAt(root).returns.find((entry) => entry.workspaceId === created.workspaceId)).toEqual(created);
  });

  it("discards aborted hub commits between writeAtomicExclusive and writeHead and sweeps orphan revisions", async () => {
    await fc.assert(
      fc.asyncProperty(
        labelArb(),
        fc.boolean(),
        fc.boolean(),
        fc.integer({ min: 100_000, max: 4_000_000 }),
        fc.array(fc.constantFrom("edit" as const, "undo" as const, "redo" as const), { minLength: 0, maxLength: 4 }),
        fc.constantFrom("read" as const, "list" as const, "nextWrite" as const, "autosave" as const),
        async (abortedLabel, archived, hadPriorCommit, abortedWages, ops, trigger) => {
          const { root, created, ref } = createSeededReturn();
          const baseline = hadPriorCommit
            ? patchHubReturn(root, created.workspaceId, {
                expectedRevision: 1,
                patch: { label: "Saved Draft", status: "ready" },
                input: { expectedHead: 1, value: sampleInput(5_100_000) },
                now: NOW,
              }).entry
            : created;
          const headBeforeCrash = readHead(ref);
          if (!headBeforeCrash.ok) throw new Error(headBeforeCrash.error);
          const targetHead = headBeforeCrash.value.head + 1;
          const abortedCommitId = `aborted-${targetHead}-${abortedWages}`;
          const indexRevBefore = readHubIndexAt(root).revision;

          stageHubCommitJournal(
            root,
            created.workspaceId,
            targetHead,
            {
              ...baseline,
              label: abortedLabel,
              status: "filed",
              updatedAt: CRASH_NOW,
              revision: baseline.revision + 1,
              ...(archived ? { archivedAt: CRASH_NOW } : {}),
            },
            abortedCommitId,
          );
          const orphanPath = join(ref.dir, "revisions", `${String(targetHead).padStart(6, "0")}.json`);
          writeAtomicExclusive(
            orphanPath,
            `${JSON.stringify({
              schemaVersion: 1,
              revision: targetHead,
              parent: headBeforeCrash.value.head,
              op: "edit",
              createdAt: CRASH_NOW,
              changes: [],
              input: sampleInput(abortedWages),
              hubCommitId: abortedCommitId,
            })}\n`,
          );

          const workspaceLocked = await runWorkspaceOps(root, created.workspaceId, ops, 6_000_000);
          if (workspaceLocked) assertNoOrphanRevisions(root, created.workspaceId, abortedCommitId);

          if (trigger === "read") {
            readHubIndexAt(root);
          } else if (trigger === "list") {
            listHub(root);
          } else if (trigger === "nextWrite") {
            createHousehold(root, "Second Home", LATER_NOW);
          } else {
            const headForAutosave = readHead(ref);
            if (!headForAutosave.ok) throw new Error(headForAutosave.error);
            patchHubReturn(root, created.workspaceId, {
              input: { expectedHead: headForAutosave.value.head, automatic: true, value: sampleInput(7_500_000) },
              now: EVEN_LATER_NOW,
            });
          }

          expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(false);
          const after = readHubIndexAt(root);
          const expectedIndexRev = trigger === "nextWrite" || trigger === "autosave" ? indexRevBefore + 1 : indexRevBefore;
          expect(after.revision).toBe(expectedIndexRev);
          const expectedEntry = trigger === "autosave" ? { ...baseline, updatedAt: EVEN_LATER_NOW } : baseline;
          expect(after.returns.find((entry) => entry.workspaceId === created.workspaceId)).toEqual(expectedEntry);

          const visibleIds = listHub(root).households.flatMap((h) => h.returns.map((r) => r.workspaceId));
          expect(visibleIds).toContain(created.workspaceId);

          const headBeforeFinalAutosave = readHead(ref);
          if (!headBeforeFinalAutosave.ok) throw new Error(headBeforeFinalAutosave.error);
          const autosaved = patchHubReturn(root, created.workspaceId, {
            input: { expectedHead: headBeforeFinalAutosave.value.head, automatic: true, value: sampleInput(8_000_000) },
            now: EVEN_LATER_NOW,
          });
          expect(autosaved.entry.status).toBe(baseline.status);
          expect(autosaved.entry.label).toBe(baseline.label);
          expect(autosaved.entry.archivedAt).toBeUndefined();
          assertNoOrphanRevisions(root, created.workspaceId, abortedCommitId);
        },
      ),
      { numRuns: 25 },
    );
  });
});
