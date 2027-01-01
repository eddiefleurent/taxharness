import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, posix, resolve, win32 } from "node:path";
import { z } from "zod";
import { hasPendingWorkspaceRecovery, readPersistedHubCommitId, recoverWorkspaceOnLock } from "./commit-journal.js";
import { assertNonSymlinkDir, assertWorkspaceRevisionsDir, checkNonSymlinkDir, checkWorkspaceRevisionsDir } from "./dir-guard.js";
import {
  entryKind,
  errorCode,
  isRecord,
  readJson,
  type StoreResult,
  syncDir,
  validateOutputDir,
  writeAtomicExclusive,
  writeAtomicReplace,
} from "./fs-safe.js";
import { type TryLockResult, tryWithFileLock, WorkspaceConflictError, withFileLock } from "./lock.js";
import { detachRetainedRoots, type RevisionWriter, unlinkPrunedRevisions } from "./prune-detach.js";
import { DEFAULT_MAX_REVISIONS, planRevisionPrune } from "./retention.js";
import { deferPruneIfActive, reconcileWorkspaceSidecarForPrune, type SidecarWriter } from "./sidecar-io.js";

const WORKSPACE_SCHEMA_VERSION = 1;
export const WORKSPACE_KIND = "taxharness-workspace";
export const WORKSPACE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const META_FILE = "workspace.json";
export const HEAD_FILE = "head.json";
const REVISIONS_DIR = "revisions";
const REVISION_FILE_PATTERN = /^(\d{6,15})\.json$/;
const LOCK_FILE = ".lock";

export interface WorkspaceRef {
  id: string;
  dir: string;
}
export interface WorkspaceHead {
  head: number;
  redo: number[];
}
type RevisionOp = "init" | "patch" | "edit" | "confirm";
type RevisionEntryBase = { parent: number | null; op: RevisionOp; createdAt: string; changes: unknown[]; input: Record<string, unknown> };
export type RevisionEntryOf<Extras extends object> = RevisionEntryBase & Extras;
export type RevisionRecordOf<Extras extends object> = RevisionEntryBase & { schemaVersion: number; revision: number } & Extras;
type RevisionExtrasParser<Extras extends object> = (raw: Record<string, unknown>) => Extras | null;

export function resolveDefaultWorkspaceRoot(
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
  homeDir?: string,
): string {
  const configured = env.TAXHARNESS_WORKSPACE_DIR?.trim();
  if (configured) return resolve(configured);
  const absolute = (value: string | undefined) => {
    const path = value?.trim();
    if (!path) return undefined;
    if (platform === "win32") return win32.isAbsolute(path) && win32.parse(path).root.length > 1 ? path : undefined;
    return posix.isAbsolute(path) ? path : undefined;
  };
  function home(): string {
    const path = absolute(platform === "win32" ? env.USERPROFILE : env.HOME) ?? absolute(homeDir ?? homedir());
    if (!path) throw new Error("No absolute home directory available. Set TAXHARNESS_WORKSPACE_DIR.");
    return path;
  }
  if (platform === "darwin") {
    return posix.join(home(), "Library", "Application Support", "taxharness", "workspaces");
  }
  if (platform === "win32") {
    const appData = absolute(env.LOCALAPPDATA) ?? absolute(env.APPDATA) ?? win32.join(home(), "AppData", "Local");
    return win32.join(appData, "taxharness", "workspaces");
  }
  const base = absolute(env.XDG_DATA_HOME) ?? posix.join(home(), ".local", "share");
  return posix.join(base, "taxharness", "workspaces");
}

export function defaultWorkspaceRoot(): string {
  return resolveDefaultWorkspaceRoot();
}

export function realRoot(root: string): string {
  const missing: string[] = [];
  let current = resolve(root);
  for (;;) {
    try {
      return join(realpathSync(current), ...missing.reverse());
    } catch (err) {
      const parent = dirname(current);
      if (errorCode(err) !== "ENOENT" || parent === current) return resolve(root);
      missing.push(basename(current));
      current = parent;
    }
  }
}

export function resolveWorkspaceRoot(root: string): StoreResult<string> {
  const checkedRoot = validateOutputDir(realRoot(root));
  if (!checkedRoot.ok) return { ok: false, error: "Invalid workspace root directory." };
  return { ok: true, value: checkedRoot.dir };
}

export function resolveWorkspaceRef(raw: unknown, root: string): StoreResult<WorkspaceRef> {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return { ok: false, error: "Invalid workspace: pass a workspace id (letters, digits, - or _) or an absolute directory path." };
  }
  const trimmed = raw.trim();
  if (isAbsolute(trimmed)) {
    const checked = validateOutputDir(trimmed);
    if (!checked.ok) return { ok: false, error: checked.error.replace("outputDir", "workspace") };
    return { ok: true, value: { id: checked.dir.split(/[/\\]/).filter(Boolean).at(-1) ?? "workspace", dir: checked.dir } };
  }
  if (!WORKSPACE_ID_PATTERN.test(trimmed)) {
    return { ok: false, error: "Invalid workspace: ids use 1-64 letters, digits, - or _, or pass an absolute directory path." };
  }
  const checkedRoot = resolveWorkspaceRoot(root);
  if (!checkedRoot.ok) return checkedRoot;
  const checkedDir = validateOutputDir(join(checkedRoot.value, trimmed));
  if (!checkedDir.ok) return { ok: false, error: checkedDir.error.replaceAll("outputDir", "workspace") };
  return { ok: true, value: { id: trimmed, dir: checkedDir.dir } };
}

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

export function withWorkspaceLock<T>(ref: WorkspaceRef, fn: () => T): T {
  assertNonSymlinkDir(ref.dir, "workspace");
  return withFileLock(join(ref.dir, LOCK_FILE), recoverThen(ref, fn));
}

export function withWorkspaceReadRecovery<T>(ref: WorkspaceRef, fn: () => T): T {
  return hasPendingWorkspaceRecovery(ref.dir) ? withWorkspaceLock(ref, fn) : fn();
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

export const CHECKOFF_FILE = "runner-checkoffs.json";
const MAX_CHECKOFF_ROWS = 2_000;

const CheckoffHash = z.string().regex(/^[0-9a-z]{1,7}$/);
const CheckoffEntries = z.record(CheckoffHash, CheckoffHash);
export const RUNNER_PROVIDER_IDS = ["freetaxusa", "cashapp", "olt", "ffff", "paper"] as const;
export const RunnerDeltaSchema = z
  .object({ provider: z.enum(RUNNER_PROVIDER_IDS), set: CheckoffEntries, remove: z.array(CheckoffHash).max(MAX_CHECKOFF_ROWS) })
  .strict();
const RunnerCheckoffsSchema = z.partialRecord(z.enum(RUNNER_PROVIDER_IDS), CheckoffEntries);

export function readRunnerCheckoffs(ref: WorkspaceRef): z.infer<typeof RunnerCheckoffsSchema> {
  assertNonSymlinkDir(ref.dir, "workspace", { allowMissing: true });
  const read = readJson(join(ref.dir, CHECKOFF_FILE), "runner checkoffs");
  if (!read.ok) return {};
  const parsed = RunnerCheckoffsSchema.safeParse(read.value);
  return parsed.success ? parsed.data : {};
}

export function saveRunnerDelta(ref: WorkspaceRef, delta: z.infer<typeof RunnerDeltaSchema>): z.infer<typeof RunnerCheckoffsSchema> {
  assertNonSymlinkDir(ref.dir, "workspace");
  return withWorkspaceLock(ref, () => {
    const current = readRunnerCheckoffs(ref);
    const removed = new Set([...delta.remove, ...Object.keys(delta.set)]);
    const kept = Object.entries(current[delta.provider] ?? {}).filter(([id]) => !removed.has(id));
    const rows = [...kept, ...Object.entries(delta.set)].slice(-MAX_CHECKOFF_ROWS);
    const next = { ...current, [delta.provider]: Object.fromEntries(rows) };
    writeAtomicReplace(join(ref.dir, CHECKOFF_FILE), `${JSON.stringify(next)}\n`);
    return next;
  });
}
