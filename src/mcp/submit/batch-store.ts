import { randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { parseReturnJson } from "../../security/json-guard.js";
import { errorCode, isRecord, readFileRegularNoFollow, syncDir } from "../../workspace/fs-safe.js";
import { type TryLockResult, tryWithFileLock, WorkspaceBusyError, withFileLock, withFileLockAsync } from "../../workspace/lock.js";
import { realRoot } from "../../workspace/store.js";
import { ID, TOKEN_UUID } from "./batch-schema.js";

export const STAGED_BATCHES_DIR = ".staged-batches";
export const MAX_ACTIVE_BATCHES = 16;
export const FINALIZING_LEASE_MS = 2 * 60 * 1000;
const DIR_LOCK_FILE = ".dir.lock";
const MAX_BATCH_FILE_BYTES = 10_000_000;
const BATCH_FILE_PATTERN = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/i;
const STALE_TEMP_MS = 10 * 60 * 1000;
const PAGE_KEY_PATTERN = /^[1-9]\d{0,2}$/;

type PersistedPage = { complete: boolean; fragments: Record<string, unknown>[] };
type FinalizingLease = { id: string; expiresAt: number };

export type PersistedBatch = {
  schemaVersion: 1;
  token: string;
  documentId: string;
  pageCount: number;
  options: Record<string, unknown>;
  pages: Record<string, PersistedPage>;
  bytes: number;
  acknowledgments: Record<string, Record<string, unknown>>;
  expiresAt: number;
  finalizing?: FinalizingLease;
  output?: string;
};

export function isFinalizingActive(batch: PersistedBatch, nowMs: number): boolean {
  return batch.finalizing !== undefined && batch.finalizing.expiresAt > nowMs;
}

function stagedBatchesDirPath(root: string): string {
  return join(realRoot(root), STAGED_BATCHES_DIR);
}

function inspectDir(dir: string): "missing" | "dir" {
  try {
    const stat = lstatSync(dir);
    if (stat.isSymbolicLink()) throw Object.assign(new Error("Staged batch directory is a symbolic link."), { code: "ELOOP" });
    if (!stat.isDirectory()) throw Object.assign(new Error("Staged batch path is not a directory."), { code: "ENOTDIR" });
    return "dir";
  } catch (err) {
    if (errorCode(err) === "ENOENT") return "missing";
    throw err;
  }
}

export function ensureStagedBatchesDir(root: string): string {
  const dir = stagedBatchesDirPath(root);
  if (inspectDir(dir) === "missing") {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  if (process.platform === "win32") chmodSync(dir, 0o700);
  else {
    const fd = openSync(dir, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      fchmodSync(fd, 0o700);
    } finally {
      closeSync(fd);
    }
  }
  if (inspectDir(dir) !== "dir") throw Object.assign(new Error("Staged batch directory is invalid."), { code: "ENOTDIR" });
  return dir;
}

export function existingStagedBatchesDir(root: string): string | null {
  const dir = stagedBatchesDirPath(root);
  return inspectDir(dir) === "dir" ? dir : null;
}

function assertValidToken(token: string): string {
  if (!TOKEN_UUID.test(token)) throw new Error("Invalid batch token.");
  return token;
}

function batchFilePath(dir: string, token: string): string {
  return join(dir, `${assertValidToken(token)}.json`);
}

function batchLockPath(dir: string, token: string): string {
  return join(dir, `.${assertValidToken(token)}.lock`);
}

function unlinkIfPresent(path: string): void {
  try {
    unlinkSync(path);
  } catch (err) {
    if (errorCode(err) !== "ENOENT") throw err;
  }
}

export function deleteBatchFile(dir: string, token: string): void {
  unlinkIfPresent(batchFilePath(dir, token));
}

export function writeBatchAtomic(dir: string, batch: PersistedBatch): void {
  const target = batchFilePath(dir, batch.token);
  const bytes = JSON.stringify(batch);
  const temp = join(dir, `.tmp-${process.pid}-${randomUUID()}`);
  const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
  } catch (err) {
    closeSync(fd);
    unlinkIfPresent(temp);
    throw err;
  }
  closeSync(fd);
  try {
    renameSync(temp, target);
  } catch (err) {
    unlinkIfPresent(temp);
    throw err;
  }
  syncDir(dir);
}

function parsePersistedPages(raw: unknown): Record<string, PersistedPage> | null {
  if (!isRecord(raw)) return null;
  const pages: Record<string, PersistedPage> = Object.create(null);
  for (const [key, value] of Object.entries(raw)) {
    if (!PAGE_KEY_PATTERN.test(key) || !isRecord(value)) return null;
    if (typeof value.complete !== "boolean" || !Array.isArray(value.fragments)) return null;
    if (!value.fragments.every((fragment) => isRecord(fragment))) return null;
    pages[key] = { complete: value.complete, fragments: value.fragments };
  }
  return pages;
}

function parsePersistedAcks(raw: unknown): Record<string, Record<string, unknown>> | null {
  if (!isRecord(raw)) return null;
  const acks: Record<string, Record<string, unknown>> = Object.create(null);
  for (const [key, value] of Object.entries(raw)) {
    if (!isRecord(value)) return null;
    acks[key] = value;
  }
  return acks;
}

function parsePersistedFinalizing(raw: unknown): FinalizingLease | null | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== "string" || raw.id.length === 0 || raw.id.length > 128) return null;
  if (typeof raw.expiresAt !== "number" || !Number.isFinite(raw.expiresAt)) return null;
  return { id: raw.id, expiresAt: raw.expiresAt };
}

export function readBatch(dir: string, token: string): PersistedBatch | null {
  const path = batchFilePath(dir, token);
  const read = readFileRegularNoFollow(path, MAX_BATCH_FILE_BYTES, "staged batch");
  if (!read.ok) {
    if (read.code === "ENOENT") return null;
    if (read.code === "ELOOP") throw Object.assign(new Error(read.error), { code: "ELOOP" });
    throw Object.assign(new Error(read.error), { code: read.code ?? "EIO" });
  }
  let parsed: unknown;
  try {
    parsed = parseReturnJson(new TextDecoder("utf-8", { fatal: true }).decode(read.bytes), MAX_BATCH_FILE_BYTES);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const pages = parsePersistedPages(parsed.pages);
  const acknowledgments = parsePersistedAcks(parsed.acknowledgments);
  const finalizing = parsePersistedFinalizing(parsed.finalizing);
  if (
    parsed.schemaVersion !== 1 ||
    parsed.token !== token ||
    typeof parsed.documentId !== "string" ||
    !ID.test(parsed.documentId) ||
    typeof parsed.pageCount !== "number" ||
    !Number.isSafeInteger(parsed.pageCount) ||
    parsed.pageCount < 1 ||
    parsed.pageCount > 200 ||
    !isRecord(parsed.options) ||
    pages === null ||
    typeof parsed.bytes !== "number" ||
    !Number.isSafeInteger(parsed.bytes) ||
    parsed.bytes < 0 ||
    acknowledgments === null ||
    typeof parsed.expiresAt !== "number" ||
    !Number.isFinite(parsed.expiresAt) ||
    finalizing === null ||
    (parsed.output !== undefined && typeof parsed.output !== "string")
  ) {
    return null;
  }
  return {
    schemaVersion: 1,
    token: parsed.token,
    documentId: parsed.documentId,
    pageCount: parsed.pageCount,
    options: parsed.options,
    pages,
    bytes: parsed.bytes,
    acknowledgments,
    expiresAt: parsed.expiresAt,
    ...(finalizing !== undefined ? { finalizing } : {}),
    ...(parsed.output !== undefined ? { output: parsed.output } : {}),
  };
}

export function withStagedBatchesDirLock<T>(dir: string, fn: () => T): T {
  return withFileLock(join(dir, DIR_LOCK_FILE), fn);
}

export function tryWithBatchLock<T>(dir: string, token: string, fn: () => T): TryLockResult<T> {
  return tryWithFileLock(batchLockPath(dir, token), fn);
}

export function withBatchLock<T>(dir: string, token: string, fn: () => T): T {
  return withFileLock(batchLockPath(dir, token), fn);
}

export function withBatchLockAsync<T>(dir: string, token: string, fn: () => Promise<T>): Promise<T> {
  return withFileLockAsync(batchLockPath(dir, token), fn);
}

function removeStaleTemp(path: string, nowMs: number): void {
  try {
    const stat = lstatSync(path);
    if (!stat.isSymbolicLink() && nowMs - stat.mtimeMs < STALE_TEMP_MS) return;
    unlinkIfPresent(path);
  } catch (err) {
    if (errorCode(err) !== "ENOENT") return;
  }
}

interface SweepExpiredBatchesStats {
  lockAttempts: number;
  gateSkips: number;
  retries: number;
  sleeps: number;
}

function sweepExpiredBatchesWithCountsLocked(
  dir: string,
  nowMs: number,
  stats?: SweepExpiredBatchesStats,
): { active: number; removed: number } {
  let active = 0;
  let removed = 0;
  for (const name of readdirSync(dir)) {
    if (name.startsWith(".tmp-")) {
      removeStaleTemp(join(dir, name), nowMs);
      continue;
    }
    const match = BATCH_FILE_PATTERN.exec(name);
    if (!match?.[1]) continue;
    const token = match[1];
    if (stats) stats.lockAttempts += 1;
    try {
      const attempt = tryWithBatchLock(dir, token, () => {
        const batch = readBatch(dir, token);
        if (!batch || (batch.expiresAt <= nowMs && !isFinalizingActive(batch, nowMs))) {
          deleteBatchFile(dir, token);
          return false;
        }
        return true;
      });
      if (!attempt.acquired) {
        if (stats) stats.gateSkips += 1;
        active += 1;
      } else if (attempt.value) {
        active += 1;
      } else {
        removed += 1;
      }
    } catch (err) {
      if (err instanceof WorkspaceBusyError) {
        if (stats) stats.gateSkips += 1;
        active += 1;
      }
    }
  }
  return { active, removed };
}

export function sweepExpiredBatchesLocked(dir: string, nowMs: number, stats?: SweepExpiredBatchesStats): number {
  return sweepExpiredBatchesWithCountsLocked(dir, nowMs, stats).active;
}

export function sweepExpiredBatches(root: string, nowMs: number, stats?: SweepExpiredBatchesStats): number {
  const dir = existingStagedBatchesDir(root);
  if (dir === null) return 0;
  return withStagedBatchesDirLock(dir, () => sweepExpiredBatchesLocked(dir, nowMs, stats));
}

export function trySweepExpiredBatches(dir: string, nowMs: number): boolean {
  const attempt = tryWithFileLock(join(dir, DIR_LOCK_FILE), () => sweepExpiredBatchesWithCountsLocked(dir, nowMs).removed);
  return attempt.acquired;
}

export function purgeExpiredBatches(root: string, nowMs: number = Date.now()): number {
  const dir = existingStagedBatchesDir(root);
  if (dir === null) return 0;
  return withStagedBatchesDirLock(dir, () => sweepExpiredBatchesWithCountsLocked(dir, nowMs).removed);
}

export function purgeAllStagedBatches(root: string, nowMs: number = Date.now()): number {
  const dir = existingStagedBatchesDir(root);
  if (dir === null) return 0;
  return withStagedBatchesDirLock(dir, () => {
    let removed = 0;
    for (const name of readdirSync(dir)) {
      if (name.startsWith(".tmp-")) {
        removeStaleTemp(join(dir, name), nowMs);
        continue;
      }
      const match = BATCH_FILE_PATTERN.exec(name);
      if (!match?.[1]) continue;
      const token = match[1];
      try {
        const attempt = tryWithBatchLock(dir, token, () => {
          const batch = readBatch(dir, token);
          if (batch && isFinalizingActive(batch, nowMs)) return false;
          deleteBatchFile(dir, token);
          return true;
        });
        if (attempt.acquired && attempt.value) removed += 1;
      } catch (err) {
        if (err instanceof WorkspaceBusyError || errorCode(err) === "ELOOP") continue;
        throw err;
      }
    }
    return removed;
  });
}

export function sanitizeBatchStoreError(err: unknown): string {
  if (err instanceof WorkspaceBusyError) return "Staged batch is busy with another operation; retry shortly.";
  const code = errorCode(err);
  if (code === "ELOOP") return "Symlink rejected in staged batch storage.";
  if (code === "EACCES" || code === "EPERM") return "Permission denied accessing staged batch storage.";
  if (code === "ENOSPC") return "Disk full while writing staged batch.";
  return "Staged batch storage failed.";
}
