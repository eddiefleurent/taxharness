import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readdirSync, renameSync, rmSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { hasPendingWorkspaceRecovery, readPersistedHubCommitId, recoverWorkspaceOnLock } from "./commit-journal.js";
import { assertNonSymlinkDir, assertWorkspaceRevisionsDir, checkNonSymlinkDir, checkWorkspaceRevisionsDir } from "./dir-guard.js";
import {
  entryKind,
  errorCode,
  isRecord,
  readJson,
  type StoreResult,
  syncDir,
  writeAtomicExclusive,
  writeAtomicReplace,
} from "./fs-safe.js";
import { type TryLockResult, tryWithFileLock, WorkspaceConflictError, withFileLock } from "./lock.js";
import { detachRetainedRoots, type RevisionWriter, unlinkPrunedRevisions } from "./prune-detach.js";
import { withSnapshotRecovery } from "./read-snapshot.js";
import { DEFAULT_MAX_REVISIONS, planRevisionPrune } from "./retention.js";
import { saveRunnerDeltaUnlocked } from "./runner-checkoffs.js";
import { deferPruneIfActive, reconcileWorkspaceSidecarForPrune, SIDECAR_FILE, type SidecarWriter } from "./sidecar-io.js";
import type { WorkspaceRef } from "./store-paths.js";

export { CHECKOFF_FILE, RUNNER_PROVIDER_IDS, RunnerDeltaSchema, readRunnerCheckoffs } from "./runner-checkoffs.js";
export {
  defaultWorkspaceRoot,
  realRoot,
  resolveDefaultWorkspaceRoot,
  resolveWorkspaceRef,
  resolveWorkspaceRoot,
  WORKSPACE_ID_PATTERN,
  type WorkspaceRef,
} from "./store-paths.js";

const WORKSPACE_SCHEMA_VERSION = 1;
export const WORKSPACE_KIND = "taxharness-workspace";
const META_FILE = "workspace.json";
export const HEAD_FILE = "head.json";
const REVISIONS_DIR = "revisions";
const REVISION_FILE_PATTERN = /^(\d{6,15})\.json$/;
const LOCK_FILE = ".lock";

export interface WorkspaceHead {
  head: number;
  redo: number[];
}
type RevisionOp = "init" | "patch" | "edit" | "confirm";
type RevisionEntryBase = { parent: number | null; op: RevisionOp; createdAt: string; changes: unknown[]; input: Record<string, unknown> };
export type RevisionEntryOf<Extras extends object> = RevisionEntryBase & Extras;
export type RevisionRecordOf<Extras extends object> = RevisionEntryBase & { schemaVersion: number; revision: number } & Extras;
type RevisionExtrasParser<Extras extends object> = (raw: Record<string, unknown>) => Extras | null;

function revisionPath(ref: WorkspaceRef, revision: number): string {
  return join(ref.dir, REVISIONS_DIR, `${String(revision).padStart(6, "0")}.json`);
}

export function workspaceState(ref: WorkspaceRef): "missing" | "workspace" | "empty" | "foreign" | "corrupt" {
  const kind = entryKind(ref.dir);
  if (kind === "missing") return "missing";
  if (kind !== "dir") return "foreign";
  const entries = readdirSync(ref.dir);
  if (entries.length === 0) return "empty";
  if (!entries.includes(META_FILE)) return entries.includes(HEAD_FILE) || entries.includes(REVISIONS_DIR) ? "corrupt" : "foreign";
  const meta = readJson(join(ref.dir, META_FILE), "workspace metadata");
  if (!meta.ok || meta.value.kind !== WORKSPACE_KIND) return "corrupt";
  return entryKind(join(ref.dir, REVISIONS_DIR)) === "dir" ? "workspace" : "corrupt";
}

function isIntactWorkspace(ref: WorkspaceRef): boolean {
  try {
    if (workspaceState(ref) !== "workspace") return false;
    const head = readHead(ref);
    return head.ok && readRevisionBase(ref, head.value.head).ok;
  } catch {
    return false;
  }
}

export function hubRestoreTarget(resolved: StoreResult<WorkspaceRef>): { dir: string; missing: boolean; intact: () => boolean } | null {
  if (!resolved.ok) return null;
  const ref = resolved.value;
  return { dir: ref.dir, missing: entryKind(ref.dir) === "missing", intact: () => isIntactWorkspace(ref) };
}

function writeMeta(ref: WorkspaceRef, createdAt: string): void {
  const meta = { schemaVersion: WORKSPACE_SCHEMA_VERSION, kind: WORKSPACE_KIND, id: ref.id, createdAt };
  writeAtomicExclusive(join(ref.dir, META_FILE), `${JSON.stringify(meta, null, 2)}\n`);
}

export function initWorkspaceEntry<Extras extends object>(
  ref: WorkspaceRef,
  entry: RevisionEntryOf<Extras>,
  beforePublish?: (target: WorkspaceRef) => void,
): RevisionRecordOf<Extras> {
  assertNonSymlinkDir(ref.dir, "workspace", { allowMissing: true });
  const parentDir = dirname(ref.dir);
  mkdirSync(parentDir, { recursive: true, mode: 0o700 });
  const staging: WorkspaceRef = { id: ref.id, dir: join(parentDir, `.tmp-ws-${process.pid}-${randomUUID()}`) };
  mkdirSync(staging.dir, { mode: 0o700 });
  try {
    mkdirSync(join(staging.dir, REVISIONS_DIR), { mode: 0o700 });
    chmodSync(staging.dir, 0o700);
    const record = appendRevisionUnlocked(staging, entry);
    beforePublish?.(staging);
    writeMeta(staging, entry.createdAt);
    syncDir(staging.dir);
    renameSync(staging.dir, ref.dir);
    syncDir(parentDir);
    return record;
  } catch (err) {
    rmSync(staging.dir, { recursive: true, force: true });
    if (["EEXIST", "ENOTEMPTY"].includes(errorCode(err) ?? "")) throw new WorkspaceConflictError("Workspace created concurrently.");
    throw err;
  }
}

export function listRevisionNumbers(ref: WorkspaceRef): number[] {
  assertWorkspaceRevisionsDir(ref.dir, REVISIONS_DIR);
  return readdirSync(join(ref.dir, REVISIONS_DIR))
    .map((name) => REVISION_FILE_PATTERN.exec(name)?.[1])
    .filter((value): value is string => value !== undefined)
    .map(Number)
    .sort((a, b) => a - b);
}

export function readHead(ref: WorkspaceRef): StoreResult<WorkspaceHead> {
  const checked = checkNonSymlinkDir(ref.dir, "workspace", { allowMissing: true });
  if (!checked.ok) return { ok: false, error: checked.error };
  const read = readJson(join(ref.dir, HEAD_FILE), "workspace head");
  if (!read.ok) return read;
  const { head, redo } = read.value;
  const validRedo = Array.isArray(redo) && redo.every((v: unknown): v is number => typeof v === "number" && Number.isInteger(v));
  if (typeof head !== "number" || !Number.isInteger(head) || !validRedo) {
    return { ok: false, error: "Invalid workspace head: corrupted pointer file." };
  }
  return { ok: true, value: { head, redo } };
}

export function writeHead(ref: WorkspaceRef, head: WorkspaceHead, hubCommitId?: string): void {
  assertNonSymlinkDir(ref.dir, "workspace");
  const lastHubCommitId = hubCommitId ?? readPersistedHubCommitId(ref.dir);
  writeAtomicReplace(join(ref.dir, HEAD_FILE), `${JSON.stringify(lastHubCommitId ? { ...head, lastHubCommitId } : head)}\n`);
}

const noExtras: RevisionExtrasParser<object> = () => ({});

type BaseRevision = RevisionRecordOf<object>;

function isRevisionOp(value: unknown): value is RevisionOp {
  return value === "init" || value === "edit" || value === "patch" || value === "confirm";
}

function readRawRevision(ref: WorkspaceRef, revision: number): StoreResult<{ raw: Record<string, unknown>; base: BaseRevision }> {
  const checked = checkWorkspaceRevisionsDir(ref.dir, REVISIONS_DIR, { allowMissing: true });
  if (!checked.ok) return { ok: false, error: checked.error };
  const read = readJson(revisionPath(ref, revision), "workspace revision");
  if (!read.ok) return read;
  const { schemaVersion, parent, op, createdAt, changes, input } = read.value;
  const validParent = parent === null || (typeof parent === "number" && Number.isSafeInteger(parent) && parent >= 1 && parent < revision);
  if (
    read.value.revision !== revision ||
    !isRecord(input) ||
    typeof schemaVersion !== "number" ||
    !validParent ||
    typeof createdAt !== "string" ||
    !isRevisionOp(op) ||
    !Array.isArray(changes)
  ) {
    return { ok: false, error: "Invalid workspace revision: corrupted revision file." };
  }
  return { ok: true, value: { raw: read.value, base: { schemaVersion, revision, parent, op, createdAt, changes, input } } };
}

export function readRevisionWith<Extras extends object>(
  ref: WorkspaceRef,
  revision: number,
  parseExtras: RevisionExtrasParser<Extras>,
): StoreResult<RevisionRecordOf<Extras>> {
  const read = readRawRevision(ref, revision);
  if (!read.ok) return read;
  const extras = parseExtras(read.value.raw);
  if (extras === null) return { ok: false, error: "Invalid workspace revision: corrupted revision file." };
  const value: RevisionRecordOf<Extras> = { ...extras, ...read.value.base };
  return { ok: true, value };
}

export function readRevisionBase(ref: WorkspaceRef, revision: number): StoreResult<BaseRevision> {
  return readRevisionWith(ref, revision, noExtras);
}

function parentOf(ref: WorkspaceRef, revision: number): number | null {
  const read = readRawRevision(ref, revision);
  return read.ok ? read.value.base.parent : null;
}

export function pruneRevisionsWith(
  ref: WorkspaceRef,
  head: WorkspaceHead,
  maxRevisions: number,
  writeSidecar?: SidecarWriter,
  writeRevision: RevisionWriter = writeAtomicReplace,
): boolean {
  assertWorkspaceRevisionsDir(ref.dir, REVISIONS_DIR);
  const all = listRevisionNumbers(ref);
  const plan = planRevisionPrune(all, head, (rev) => parentOf(ref, rev), maxRevisions);
  if (!plan) return false;
  const reconciled = reconcileWorkspaceSidecarForPrune(ref, plan, writeSidecar);
  if (!reconciled.ok) return false;
  const detachable = (rev: number) => {
    const read = readRawRevision(ref, rev);
    return read.ok ? { path: revisionPath(ref, rev), raw: read.value.raw, parent: read.value.base.parent } : null;
  };
  detachRetainedRoots(plan.keep, detachable, writeRevision, reconciled.value);
  unlinkPrunedRevisions(all, plan.keep, (rev) => revisionPath(ref, rev));
  return true;
}

export function appendRevisionUnlocked<Extras extends object>(
  ref: WorkspaceRef,
  entry: RevisionEntryOf<Extras>,
  maxRevisions = DEFAULT_MAX_REVISIONS,
): RevisionRecordOf<Extras> {
  assertWorkspaceRevisionsDir(ref.dir, REVISIONS_DIR);
  const existing = listRevisionNumbers(ref);
  const revision = (existing.at(-1) ?? 0) + 1;
  const record: RevisionRecordOf<Extras> = { ...entry, schemaVersion: WORKSPACE_SCHEMA_VERSION, revision };
  try {
    writeAtomicExclusive(revisionPath(ref, revision), `${JSON.stringify(record)}\n`);
  } catch (err) {
    if (errorCode(err) === "EEXIST") throw new WorkspaceConflictError("Workspace changed concurrently.");
    throw err;
  }
  const nextHead: WorkspaceHead = { head: revision, redo: [] };
  const hubCommitId =
    "hubCommitId" in entry && typeof entry.hubCommitId === "string" && entry.hubCommitId.length > 0 ? entry.hubCommitId : undefined;
  try {
    writeHead(ref, nextHead, hubCommitId);
  } catch (err) {
    unlinkSync(revisionPath(ref, revision));
    throw err;
  }
  const runPrune = () => {
    try {
      pruneRevisionsWith(ref, nextHead, maxRevisions);
    } catch {
      return;
    }
  };
  if (!deferPruneIfActive(ref.dir, runPrune)) runPrune();
  return record;
}

function sameHead(current: WorkspaceHead, expected: number | WorkspaceHead): boolean {
  if (typeof expected === "number") return current.head === expected;
  return current.head === expected.head && current.redo.join(",") === expected.redo.join(",");
}

function recoverThen<T>(ref: WorkspaceRef, fn: () => T): () => T {
  return () => {
    recoverWorkspaceOnLock(ref.dir);
    return fn();
  };
}

export function withWorkspaceLock<T>(ref: WorkspaceRef, fn: () => T, options: { recover?: boolean } = {}): T {
  assertNonSymlinkDir(ref.dir, "workspace");
  return withFileLock(join(ref.dir, LOCK_FILE), options.recover === false ? fn : recoverThen(ref, fn));
}

export function withWorkspaceReadRecovery<T>(ref: WorkspaceRef, fn: () => T): T {
  const pending = () => hasPendingWorkspaceRecovery(ref.dir);
  return withSnapshotRecovery(ref.dir, LOCK_FILE, [HEAD_FILE, SIDECAR_FILE], pending, recoverThen(ref, fn), fn);
}

export function tryWithWorkspaceReadRecovery<T>(ref: WorkspaceRef, fn: () => T): TryLockResult<T> {
  assertNonSymlinkDir(ref.dir, "workspace", { allowMissing: true });
  if (!hasPendingWorkspaceRecovery(ref.dir)) return { acquired: true, value: fn() };
  return tryWithFileLock(join(ref.dir, LOCK_FILE), recoverThen(ref, fn));
}

export function withLock<T>(ref: WorkspaceRef, expected: number | WorkspaceHead, fn: () => T): T {
  return withWorkspaceLock(ref, () => {
    const current = readHead(ref);
    if (!current.ok || !sameHead(current.value, expected)) throw new WorkspaceConflictError("Workspace changed concurrently.");
    return fn();
  });
}

export function appendRevision<Extras extends object>(
  ref: WorkspaceRef,
  expectedHead: number,
  entry: RevisionEntryOf<Extras>,
  maxRevisions = DEFAULT_MAX_REVISIONS,
): RevisionRecordOf<Extras> {
  return withLock(ref, expectedHead, () => appendRevisionUnlocked(ref, entry, maxRevisions));
}

export function moveHead(ref: WorkspaceRef, expected: WorkspaceHead, next: WorkspaceHead): void {
  withLock(ref, expected, () => writeHead(ref, next));
}

export function saveRunnerDelta(
  ref: WorkspaceRef,
  delta: Parameters<typeof saveRunnerDeltaUnlocked>[1],
): ReturnType<typeof saveRunnerDeltaUnlocked> {
  assertNonSymlinkDir(ref.dir, "workspace");
  return withWorkspaceLock(ref, () => saveRunnerDeltaUnlocked(ref, delta));
}
