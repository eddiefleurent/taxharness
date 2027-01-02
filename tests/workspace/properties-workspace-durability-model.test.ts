import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  HUB_COMMIT_JOURNAL_FILE,
  readPersistedHubCommitId,
  stageHubCommitJournal,
  stageWorkspaceCommitJournal,
  WORKSPACE_COMMIT_JOURNAL_FILE,
} from "../../src/workspace/commit-journal.js";
import {
  appendSidecarEntries,
  pendingWorkspaceExtractionReviews,
  resolveSupersededSchemaValidationEntries,
} from "../../src/workspace/extraction-review.js";
import { isPidDead, type StoreResult, syncDir, writeAtomicExclusive, writeAtomicReplace } from "../../src/workspace/fs-safe.js";
import {
  createHousehold,
  createHubReturn,
  deleteHubReturn,
  hubWorkspaceRef,
  patchHubReturn,
  readHubIndexAt,
} from "../../src/workspace/hub.js";
import { HUB_INDEX_FILE, type HubReturn, readHubIndex } from "../../src/workspace/hub-index.js";
import { appendRevisionUnlocked, type RevisionEntry, readRevision } from "../../src/workspace/revisions.js";
import { readWorkspaceSidecarUnlocked, writeWorkspaceSidecarUnlocked } from "../../src/workspace/sidecar-io.js";
import { withSidecarRollback } from "../../src/workspace/sidecar-store.js";
import { listRevisionNumbers, moveHead, pruneRevisionsWith, readHead, withWorkspaceLock, writeHead } from "../../src/workspace/store.js";
import {
  type DurabilityAction,
  type DurabilityFault,
  type DurabilityState,
  type DurabilityTrace,
  exploreDurability,
  initialDurability,
  logicalReviews,
  maxRevisions,
  moveDurability,
  storedReviews,
} from "../helpers/workspace-durability-model.js";

const now = "2026-04-01T00:00:00.000Z";
const deadPid = 2_147_483_647;
const roots: string[] = [];
const invalidJournal = "Invalid workspace commit journal: path is not a regular file.";

function input(revision: number): Record<string, unknown> {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "TX",
    roundingMode: "cents",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 5_000_000 + revision * 100, box2FedWithheldCents: 0 }],
  };
}

function seeded(damagedJournal: boolean) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-durability-")));
  roots.push(base);
  const root = join(base, "workspaces");
  const household = createHousehold(root, "Home", now);
  const created = createHubReturn(root, { householdId: household.id, taxYear: 2025, label: "Return", input: input(1), now });
  const id = created.workspaceId;
  const ref = hubWorkspaceRef(root, id);
  if (damagedJournal) mkdirSync(join(ref.dir, WORKSPACE_COMMIT_JOURNAL_FILE));
  return {
    root,
    id,
    ref,
    trash: join(root, `.trash-${deadPid}-${randomUUID()}.${id}`),
    receipts: new Map<string, number>(),
    entries: new Map<number, HubReturn>([[0, created]]),
    submissions: 0,
  };
}

type Replay = ReturnType<typeof seeded>;

function value<T>(result: StoreResult<T>): T {
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

function present<T>(item: T | null | undefined): T {
  if (item == null) throw new Error("Expected an enabled durability transition");
  return item;
}

function diskSnapshot(root: string) {
  return readdirSync(root, { recursive: true, encoding: "utf8" })
    .sort()
    .map((name) => {
      const path = join(root, name);
      return [name, lstatSync(path).isDirectory() ? null : readFileSync(path, "utf8")];
    });
}

function inspect(fs: Replay, state: DurabilityState): void {
  const { root, ref, trash, entries, receipts } = fs;
  expect(existsSync(ref.dir), "deletion must not inspect or revive the workspace").toBe(state.location === "workspace");
  const index = value(readHubIndex(root));
  expect(index.households).toHaveLength(1);
  expect(index.returns, "hub metadata differs from the last landed commit").toEqual(
    state.index === null ? [] : [present(entries.get(state.index))],
  );
  expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(state.hubJournal !== null);
  expect(readdirSync(root).filter((name) => name.startsWith(".trash-"))).toEqual(state.location === "trash" ? [basename(trash)] : []);
  if (state.location === "deleted") return;

  const where = state.location === "trash" ? { ...ref, dir: trash } : ref;
  const head = value(readHead(where));
  expect(head).toEqual({ head: state.head, redo: state.redo });
  const marker = readPersistedHubCommitId(where.dir);
  expect(marker === undefined ? 0 : receipts.get(marker)).toBe(state.landed);
  expect(listRevisionNumbers(where), "orphan revision after workspace recovery").toEqual(state.files);
  expect(existsSync(join(where.dir, WORKSPACE_COMMIT_JOURNAL_FILE))).toBe(state.damagedJournal || state.workspaceJournal !== null);
  const record = value(readRevision(where, head.head));
  const sidecar = value(readWorkspaceSidecarUnlocked(where));
  const pending = pendingWorkspaceExtractionReviews(sidecar, { ref: where, head, record }, record.input);
  expect(
    pending.map((review) => Number.parseInt(present(review.pathDigest), 16)),
    "active reviews differ from unpruned branch history",
  ).toEqual(state.workspaceJournal ? storedReviews(state) : logicalReviews(state));
}

function writeUnpublishedRevision({ ref }: Replay, target: number, entry: RevisionEntry): void {
  writeAtomicExclusive(
    join(ref.dir, "revisions", `${String(target).padStart(6, "0")}.json`),
    JSON.stringify({ ...entry, schemaVersion: 1, revision: target }),
  );
}

function patchHub(fs: Replay, action: "hubPatch" | "crashAt(preHead)" | "crashAt(postHeadPreIndex)"): void {
  const { root, id, ref, receipts } = fs;
  const current = present(readHubIndexAt(root).returns[0]);
  const { head, redo } = value(readHead(ref));
  const target = Math.max(head, ...redo) + 1;
  const entry = {
    ...current,
    label: `Commit ${target}`,
    status: "ready" as const,
    archivedAt: now,
    updatedAt: now,
    revision: current.revision + 1,
  };
  fs.entries.set(target, entry);
  if (action === "crashAt(preHead)") {
    withWorkspaceLock(ref, () => {
      const commitId = randomUUID();
      stageHubCommitJournal(root, id, target, entry, commitId);
      writeUnpublishedRevision(fs, target, {
        parent: head,
        op: "edit",
        changes: [],
        input: input(target),
        createdAt: now,
        hubCommitId: commitId,
      });
    });
    return;
  }

  const crash = new Error("stopped after head.json, before hub-index.json");
  const patch = () =>
    patchHubReturn(root, id, {
      expectedRevision: current.revision,
      patch: { label: entry.label, status: entry.status, archived: true },
      input: { expectedHead: head, value: input(target) },
      now,
      beforeIndexWrite: () => {
        const pointer = value(readHead(ref));
        receipts.set(present(value(readRevision(ref, pointer.head)).hubCommitId), target);
        withWorkspaceLock(ref, () => pruneRevisionsWith(ref, pointer, maxRevisions));
        if (action === "crashAt(postHeadPreIndex)") throw crash;
      },
    });
  if (action === "crashAt(postHeadPreIndex)") expect(patch).toThrow(crash);
  else patch();
}

function deleteHub(
  fs: Replay,
  action: "hubDelete" | "crashAt(postTrashPreIndex)" | "crashAt(postTrashPostIndex)",
  fault?: DurabilityFault,
): void {
  const { root, ref, id, trash } = fs;
  const index = readHubIndexAt(root);
  const current = present(index.returns[0]);
  if (action === "hubDelete") {
    if (fault === "#1088") {
      expect(() => withWorkspaceLock(ref, () => undefined)).toThrow(invalidJournal);
      return;
    }
    deleteHubReturn(root, id, current.revision);
    return;
  }
  expect(isPidDead(deadPid)).toBe(true);
  renameSync(ref.dir, trash);
  syncDir(root);
  if (action === "crashAt(postTrashPostIndex)") {
    writeAtomicReplace(join(root, HUB_INDEX_FILE), JSON.stringify({ ...index, revision: index.revision + 1, returns: [] }));
  }
}

function workspaceAction(fs: Replay, action: DurabilityAction, fault?: DurabilityFault): void {
  const { ref } = fs;
  if (action === "recoverWorkspace") {
    if (!existsSync(ref.dir)) return;
    const journalPath = join(ref.dir, WORKSPACE_COMMIT_JOURNAL_FILE);
    const recover = () => withWorkspaceLock(ref, () => undefined, { recover: fault !== "#875" || existsSync(journalPath) });
    if (lstatSync(journalPath, { throwIfNoEntry: false })?.isDirectory()) expect(recover).toThrow(invalidJournal);
    else recover();
    return;
  }
  const head = value(readHead(ref));
  const record = value(readRevision(ref, head.head));
  if (action === "undo" || action === "redo") {
    const target = present(action === "undo" ? record.parent : head.redo.at(-1));
    moveHead(ref, head, { head: target, redo: action === "undo" ? [...head.redo, head.head] : head.redo.slice(0, -1) });
    return;
  }

  withWorkspaceLock(ref, () => {
    const current = value(readWorkspaceSidecarUnlocked(ref));
    if (action === "submitReview") {
      const id = ++fs.submissions;
      const digest = id.toString(16).padStart(64, "0");
      const next = appendSidecarEntries(current, [
        { code: `nr:${digest}:${id}:schema_validation`, message: `Review ${id}`, revision: head.head },
      ]);
      withSidecarRollback(ref, next, () => undefined, head.head);
      return;
    }
    const target = (listRevisionNumbers(ref).at(-1) ?? 0) + 1;
    const revision: RevisionEntry = { parent: head.head, op: "edit", changes: [], input: input(target), createdAt: now };
    if (action === "edit") {
      appendRevisionUnlocked(ref, revision, maxRevisions);
      if (fault === "#887") value(writeWorkspaceSidecarUnlocked(ref, current));
      return;
    }
    const loaded = { ref, head, record };
    const review = present(pendingWorkspaceExtractionReviews(current, loaded, record.input)[0]);
    const next = resolveSupersededSchemaValidationEntries(
      current,
      [{ pathDigest: present(review.pathDigest), pageNumber: present(review.pageNumber) }],
      target,
      loaded,
    );
    if (action === "crashAt(postHeadPreSidecar)") {
      stageWorkspaceCommitJournal(ref.dir, target, next);
      writeUnpublishedRevision(fs, target, revision);
      writeHead(ref, { head: target, redo: [] });
      return;
    }
    withSidecarRollback(ref, next, () => appendRevisionUnlocked(ref, revision, maxRevisions), target);
  });
}

function execute(fs: Replay, action: DurabilityAction, fault?: DurabilityFault): void {
  if (action === "hubPatch" || action === "crashAt(preHead)" || action === "crashAt(postHeadPreIndex)") patchHub(fs, action);
  else if (action === "hubDelete" || action === "crashAt(postTrashPreIndex)" || action === "crashAt(postTrashPostIndex)")
    deleteHub(fs, action, fault);
  else if (action === "recoverHub") {
    if (fault === "#762") {
      const journal = JSON.parse(readFileSync(join(fs.root, HUB_COMMIT_JOURNAL_FILE), "utf8"));
      stageHubCommitJournal(fs.root, fs.id, journal.targetHead, journal.entry);
    }
    readHubIndexAt(fs.root);
  } else workspaceAction(fs, action, fault);
}

function replay(trace: DurabilityTrace, damagedJournal = false, fault?: DurabilityFault): void {
  const fs = seeded(damagedJournal);
  let state = initialDurability(damagedJournal);
  inspect(fs, state);
  for (const [index, action] of trace.entries()) {
    try {
      state = present(moveDurability(state, action));
      execute(fs, action, fault);
      inspect(fs, state);
      if (!fault && (action === "recoverHub" || action === "recoverWorkspace")) {
        const once = diskSnapshot(fs.root);
        execute(fs, action);
        expect(diskSnapshot(fs.root), "recovery is not idempotent").toEqual(once);
      }
      if (state.location === "deleted") {
        const once = diskSnapshot(fs.root);
        expect(() => deleteHubReturn(fs.root, fs.id, 1)).toThrow("Return not found.");
        expect(diskSnapshot(fs.root)).toEqual(once);
      }
    } catch (err) {
      throw new Error(`${trace.slice(0, index + 1).join(" -> ")}: ${String(err)}`, { cause: err });
    }
  }
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("bounded workspace durability model", () => {
  it("exhausts the bounded graph and replays its shortest coverage schedules on disk", () => {
    const normal = exploreDurability();
    expect(normal.failure).toBeNull();
    expect(normal.states).toBeGreaterThan(10_000);
    expect(normal.transitions).toBeGreaterThan(40_000);
    expect([...normal.coverage.keys()]).toEqual(
      expect.arrayContaining([
        "pruneActiveReview",
        "twoReviews",
        "undoResolution",
        "redoResolution",
        "recoverCommittedSidecar",
        "recoverHub:true:false",
        "recoverHub:false:true",
        "restoreTrash:workspace",
        "restoreTrash:deleted",
      ]),
    );
    const traces = [
      ...normal.coverage.values(),
      ["crashAt(postHeadPreIndex)", "undo", "redo", "undo", "recoverHub", "redo"],
      ["submitReview", "edit", "crashAt(postHeadPreSidecar)", "recoverWorkspace", "edit"],
    ] satisfies DurabilityTrace[];
    for (const trace of traces) {
      if (!traces.some((other) => other.length > trace.length && trace.every((action, i) => action === other[i]))) replay(trace);
    }
  });

  const witnesses = [
    ["#1088", 1, "deletion must not inspect or revive the workspace"],
    ["#887", 5, "active reviews differ from unpruned branch history"],
    ["#875", 2, "orphan revision after workspace recovery"],
    ["#762", 3, "hub metadata differs from the last landed commit"],
  ] as const;

  it.each(witnesses)("kills historical fault %s with its shortest real-filesystem trace", (fault, length, error) => {
    const found = present(exploreDurability(fault).failure);
    expect(found.error).toBe(error);
    expect(found.trace).toHaveLength(length);
    replay(found.trace, found.damagedJournal);
    expect(() => replay(found.trace, found.damagedJournal, fault)).toThrow(error);
  });
});
