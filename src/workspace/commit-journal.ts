import { lstatSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { parseReturnJson } from "../security/json-guard.js";
import { assertNonSymlinkDir, assertWorkspaceRevisionsDir } from "./dir-guard.js";
import { errorCode, isPidDead, isRecord, readFileRegularNoFollow, readJson, syncDir, writeAtomicReplace } from "./fs-safe.js";
import { type HubTrashSweepOps, hasPendingHubTrash, sweepStaleHubTrash } from "./hub-trash-sweep.js";
import { LOCAL_STDIO_MAX_FILE_BYTES } from "./local-limits.js";
import { sweepUncommittedRevisions, sweepUncommittedRevisionsWithStatus, unlinkRevisionNumbers } from "./orphan-sweep.js";

export { sweepStaleHubTrash };

export const WORKSPACE_COMMIT_JOURNAL_FILE = ".commit-journal.json";
export const HUB_COMMIT_JOURNAL_FILE = ".hub-commit-journal.json";

const HEAD_FILE_NAME = "head.json";
const SIDECAR_FILE_NAME = "sidecar.json";
const REVISIONS_DIR_NAME = "revisions";
const REVISION_FILE_PATTERN = /^(\d{6,15})\.json$/;
const DEAD_PID_TEMP_PATTERN = /^\.tmp-(\d+)-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function hasJournalFile(path: string, label: string): boolean {
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) {
      throw Object.assign(new Error(`Invalid ${label}: symlinks are not allowed in the path.`), { code: "ELOOP" });
    }
    if (!stat.isFile()) {
      throw new Error(`Invalid ${label}: path is not a regular file.`);
    }
    return true;
  } catch (err) {
    if (errorCode(err) === "ENOENT") return false;
    throw err;
  }
}

export function hasPendingWorkspaceRecovery(dir: string): boolean {
  assertNonSymlinkDir(dir, "workspace", { allowMissing: true });
  return hasJournalFile(join(dir, WORKSPACE_COMMIT_JOURNAL_FILE), "workspace commit journal");
}

export function hasPendingHubRecovery(root: string, ops?: HubTrashSweepOps): boolean {
  if (hasJournalFile(join(root, HUB_COMMIT_JOURNAL_FILE), "hub commit journal")) return true;
  return hasPendingHubTrash(root, ops);
}

function unlinkIfPresent(path: string): boolean {
  try {
    unlinkSync(path);
    return true;
  } catch (err) {
    if (errorCode(err) === "ENOENT") return false;
    throw err;
  }
}

function sweepDeadPidTemps(dir: string): void {
  assertNonSymlinkDir(dir, "workspace directory", { allowMissing: true });
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  let removed = false;
  for (const name of entries) {
    const match = DEAD_PID_TEMP_PATTERN.exec(name);
    if (!match?.[1] || !isPidDead(Number(match[1]))) continue;
    const candidate = join(dir, name);
    try {
      const stat = lstatSync(candidate);
      if (stat.isSymbolicLink() || !stat.isFile()) continue;
      if (unlinkIfPresent(candidate)) removed = true;
    } catch (err) {
      void err;
    }
  }
  if (removed) syncDir(dir);
}

export function inferNextTargetHead(dir: string): number {
  assertWorkspaceRevisionsDir(dir, REVISIONS_DIR_NAME, { allowMissing: true });
  let entries: string[];
  try {
    entries = readdirSync(join(dir, REVISIONS_DIR_NAME));
  } catch {
    return 0;
  }
  let maxRevision = 0;
  for (const name of entries) {
    const match = REVISION_FILE_PATTERN.exec(name);
    if (!match?.[1]) continue;
    const value = Number(match[1]);
    if (value > maxRevision) maxRevision = value;
  }
  return maxRevision + 1;
}

export function stageWorkspaceCommitJournal(
  dir: string,
  targetHead: number,
  sidecar: Record<string, unknown>,
  sweepRevisions?: readonly number[],
): void {
  assertNonSymlinkDir(dir, "workspace");
  const payload = {
    schemaVersion: 1,
    targetHead,
    sidecar,
    ...(sweepRevisions && sweepRevisions.length > 0 ? { sweepRevisions: [...sweepRevisions] } : {}),
  };
  writeAtomicReplace(join(dir, WORKSPACE_COMMIT_JOURNAL_FILE), `${JSON.stringify(payload, null, 2)}\n`);
}

export function removeWorkspaceCommitJournal(dir: string): void {
  assertNonSymlinkDir(dir, "workspace", { allowMissing: true });
  if (unlinkIfPresent(join(dir, WORKSPACE_COMMIT_JOURNAL_FILE))) syncDir(dir);
}

function readValidHead(dir: string): { head: number; redo: number[]; lastHubCommitId?: string } | null {
  const read = readJson(join(dir, HEAD_FILE_NAME), "workspace head");
  if (!read.ok) return null;
  const { head, redo, lastHubCommitId } = read.value;
  if (typeof head !== "number" || !Number.isInteger(head)) return null;
  if (!Array.isArray(redo) || !redo.every((v: unknown): v is number => typeof v === "number" && Number.isInteger(v))) return null;
  if (lastHubCommitId !== undefined && (typeof lastHubCommitId !== "string" || lastHubCommitId.length === 0)) return null;
  return { head, redo, ...(typeof lastHubCommitId === "string" ? { lastHubCommitId } : {}) };
}

export function readPersistedHubCommitId(dir: string): string | undefined {
  const read = readFileRegularNoFollow(join(dir, HEAD_FILE_NAME), LOCAL_STDIO_MAX_FILE_BYTES, "workspace head");
  if (!read.ok) {
    if (read.code === "ENOENT") return undefined;
    if (read.code === "ELOOP") throw Object.assign(new Error(read.error), { code: read.code });
    return undefined;
  }
  try {
    const parsed: unknown = parseReturnJson(new TextDecoder("utf-8", { fatal: true }).decode(read.bytes), LOCAL_STDIO_MAX_FILE_BYTES);
    const id = isRecord(parsed) ? parsed.lastHubCommitId : undefined;
    return typeof id === "string" && id.length > 0 ? id : undefined;
  } catch {
    return undefined;
  }
}

function parseWorkspaceJournal(
  bytes: Uint8Array,
): { targetHead: number; sidecar: Record<string, unknown>; sweepRevisions?: number[] } | null {
  let parsed: unknown;
  try {
    parsed = parseReturnJson(new TextDecoder("utf-8", { fatal: true }).decode(bytes), LOCAL_STDIO_MAX_FILE_BYTES);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.schemaVersion !== 1) return null;
  if (typeof parsed.targetHead !== "number" || !Number.isInteger(parsed.targetHead) || parsed.targetHead < 0) return null;
  if (!isRecord(parsed.sidecar) || parsed.sidecar.schemaVersion !== 1) return null;
  const sweepRevisions = parsed.sweepRevisions;
  if (
    sweepRevisions !== undefined &&
    (!Array.isArray(sweepRevisions) ||
      !sweepRevisions.every((v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 1))
  ) {
    return null;
  }
  return {
    targetHead: parsed.targetHead,
    sidecar: parsed.sidecar,
    ...(sweepRevisions && sweepRevisions.length > 0 ? { sweepRevisions } : {}),
  };
}

export function readPendingWorkspaceJournal(dir: string): { targetHead: number; sweepRevisions?: number[] } | undefined {
  const read = readFileRegularNoFollow(join(dir, WORKSPACE_COMMIT_JOURNAL_FILE), LOCAL_STDIO_MAX_FILE_BYTES, "workspace commit journal");
  if (!read.ok) return undefined;
  const journal = parseWorkspaceJournal(read.bytes);
  if (!journal) return undefined;
  return { targetHead: journal.targetHead, ...(journal.sweepRevisions ? { sweepRevisions: journal.sweepRevisions } : {}) };
}

export function finishWorkspaceSweep(dir: string, sweepRevisions?: readonly number[]): void {
  if (!sweepRevisions || sweepRevisions.length === 0) return;
  const currentHead = readValidHead(dir);
  if (currentHead) unlinkRevisionNumbers(dir, currentHead, sweepRevisions);
}

export function recoverWorkspaceOnLock(dir: string): void {
  assertNonSymlinkDir(dir, "workspace");
  assertNonSymlinkDir(join(dir, REVISIONS_DIR_NAME), "workspace revisions", { allowMissing: true });
  sweepDeadPidTemps(dir);
  sweepDeadPidTemps(join(dir, REVISIONS_DIR_NAME));
  const journalPath = join(dir, WORKSPACE_COMMIT_JOURNAL_FILE);
  const read = readFileRegularNoFollow(journalPath, LOCAL_STDIO_MAX_FILE_BYTES, "workspace commit journal");
  if (!read.ok) {
    if (read.code === "ENOENT") {
      const currentHead = readValidHead(dir);
      if (currentHead) sweepUncommittedRevisions(dir, currentHead);
      return;
    }
    throw read.code ? Object.assign(new Error(read.error), { code: read.code }) : new Error(read.error);
  }
  const currentHead = readValidHead(dir);
  const journal = parseWorkspaceJournal(read.bytes);
  if (!journal) {
    if (currentHead) sweepUncommittedRevisions(dir, currentHead);
    removeWorkspaceCommitJournal(dir);
    return;
  }
  if (!currentHead) return;
  if (currentHead.head === journal.targetHead) {
    writeAtomicReplace(join(dir, SIDECAR_FILE_NAME), `${JSON.stringify(journal.sidecar, null, 2)}\n`);
    if (journal.sweepRevisions?.length) unlinkRevisionNumbers(dir, currentHead, journal.sweepRevisions);
    removeWorkspaceCommitJournal(dir);
    return;
  }
  const sweep = sweepUncommittedRevisionsWithStatus(dir, currentHead, {
    uncommittedTargetHead: journal.targetHead,
    uncommittedTargets: journal.sweepRevisions,
  });
  if (!sweep.deferred) removeWorkspaceCommitJournal(dir);
}

export function stageHubCommitJournal<TReturn extends { workspaceId: string }>(
  root: string,
  workspaceId: string,
  targetHead: number,
  entry: TReturn,
  commitId?: string,
): void {
  const payload = { schemaVersion: 1, workspaceId, targetHead, entry, ...(commitId !== undefined ? { commitId } : {}) };
  writeAtomicReplace(join(root, HUB_COMMIT_JOURNAL_FILE), `${JSON.stringify(payload, null, 2)}\n`);
}

export function removeHubCommitJournal(root: string): void {
  if (unlinkIfPresent(join(root, HUB_COMMIT_JOURNAL_FILE))) syncDir(root);
}

interface HubJournalEntry {
  workspaceId: string;
  revision?: number;
  updatedAt?: string;
}

interface HubJournalRecoveryOps<TReturn extends HubJournalEntry, TIndex extends { revision: number; returns: TReturn[] }> {
  readIndex: () => TIndex;
  writeIndex: (next: TIndex) => void;
  resolveWorkspaceDir: (id: string) => string | null;
  parseEntry: (raw: unknown) => TReturn | null;
}

interface ParsedHubJournal<TReturn extends HubJournalEntry> {
  workspaceId: string;
  targetHead: number;
  entry: TReturn;
  commitId?: string;
}

function parseHubJournal<TReturn extends HubJournalEntry>(
  bytes: Uint8Array,
  parseEntry: (raw: unknown) => TReturn | null,
): ParsedHubJournal<TReturn> | null {
  let parsed: unknown;
  try {
    parsed = parseReturnJson(new TextDecoder("utf-8", { fatal: true }).decode(bytes), LOCAL_STDIO_MAX_FILE_BYTES);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.schemaVersion !== 1) return null;
  if (typeof parsed.workspaceId !== "string" || parsed.workspaceId.length === 0) return null;
  if (typeof parsed.targetHead !== "number" || !Number.isInteger(parsed.targetHead) || parsed.targetHead < 1) return null;
  if (parsed.commitId !== undefined && (typeof parsed.commitId !== "string" || parsed.commitId.length === 0)) return null;
  const entry = parseEntry(parsed.entry);
  if (!entry || entry.workspaceId !== parsed.workspaceId) return null;
  return {
    workspaceId: parsed.workspaceId,
    targetHead: parsed.targetHead,
    entry,
    ...(typeof parsed.commitId === "string" ? { commitId: parsed.commitId } : {}),
  };
}

export function readPendingHubJournalMeta(
  root: string,
  parseEntry: (raw: unknown) => HubJournalEntry | null,
): { state: "none" } | { state: "unreadable" } | { state: "pending"; workspaceId: string; legacy: boolean } {
  const read = readFileRegularNoFollow(join(root, HUB_COMMIT_JOURNAL_FILE), LOCAL_STDIO_MAX_FILE_BYTES, "hub commit journal");
  if (!read.ok) return read.code === "ENOENT" ? { state: "none" } : { state: "unreadable" };
  const journal = parseHubJournal(read.bytes, parseEntry);
  if (!journal) return { state: "none" };
  return { state: "pending", workspaceId: journal.workspaceId, legacy: journal.commitId === undefined };
}

function isHubJournalCommitted(wsDir: string | null, journal: Pick<ParsedHubJournal<HubJournalEntry>, "targetHead" | "commitId">): boolean {
  if (!wsDir) return false;
  const currentHead = readValidHead(wsDir);
  if (!currentHead) return false;
  if (journal.commitId === undefined) return currentHead.head === journal.targetHead;
  return currentHead.lastHubCommitId === journal.commitId;
}

function shouldReplayHubEntry<TReturn extends HubJournalEntry>(existing: TReturn, entry: TReturn): boolean {
  if (JSON.stringify(existing) === JSON.stringify(entry)) return false;
  if (typeof existing.revision === "number" && typeof entry.revision === "number") {
    if (entry.revision < existing.revision) return false;
    if (
      entry.revision === existing.revision &&
      typeof existing.updatedAt === "string" &&
      typeof entry.updatedAt === "string" &&
      entry.updatedAt < existing.updatedAt
    ) {
      return false;
    }
  }
  return true;
}

export function recoverHubCommitJournal<TReturn extends HubJournalEntry, TIndex extends { revision: number; returns: TReturn[] }>(
  root: string,
  ops: HubJournalRecoveryOps<TReturn, TIndex>,
): void {
  sweepDeadPidTemps(root);
  const journalPath = join(root, HUB_COMMIT_JOURNAL_FILE);
  const read = readFileRegularNoFollow(journalPath, LOCAL_STDIO_MAX_FILE_BYTES, "hub commit journal");
  if (!read.ok) {
    if (read.code === "ENOENT") return;
    throw read.code ? Object.assign(new Error(read.error), { code: read.code }) : new Error(read.error);
  }
  const journal = parseHubJournal(read.bytes, ops.parseEntry);
  if (!journal) {
    removeHubCommitJournal(root);
    return;
  }
  const wsDir = ops.resolveWorkspaceDir(journal.workspaceId);
  if (isHubJournalCommitted(wsDir, journal)) {
    const index = ops.readIndex();
    const existing = index.returns.find((candidate) => candidate.workspaceId === journal.workspaceId);
    if (existing && shouldReplayHubEntry(existing, journal.entry)) {
      const nextReturns = index.returns.map((candidate) => (candidate.workspaceId === journal.workspaceId ? journal.entry : candidate));
      ops.writeIndex({ ...index, revision: index.revision + 1, returns: nextReturns });
    }
  }
  removeHubCommitJournal(root);
}
