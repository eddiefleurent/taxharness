import { lstatSync, unlinkSync } from "node:fs";
import { clearTimeout, setTimeout } from "node:timers";
import { errorCode, readFileRegularNoFollow } from "./fs-safe.js";

const MAX_LOCK_BYTES = 256;
const INITIAL_DELAY_MS = 25;
const MAX_DELAY_MS = 250;
const MAX_ATTEMPTS = 120;
const MAX_AGE_MS = 30_000;
const MAX_QUEUE_SIZE = 256;

interface DeferredUnlockEntry {
  path: string;
  dev: bigint;
  ino: bigint;
  contents: string;
}

interface QueuedUnlock extends DeferredUnlockEntry {
  attempts: number;
  delayMs: number;
  enqueuedAt: number;
  nextRunAt: number;
}

interface DeferredUnlockQueueOptions {
  runUnderGate: (path: string, fn: () => void) => void;
  isBusyError: (err: unknown) => boolean;
}

interface DeferredUnlockQueue {
  enqueue: (entry: DeferredUnlockEntry) => void;
}

export function readLockContents(path: string): string | null {
  const read = readFileRegularNoFollow(path, MAX_LOCK_BYTES, "workspace lock");
  if (read.ok) return new TextDecoder().decode(read.bytes);
  return read.code === "ENOENT" ? null : "";
}

export function unlinkIfPresent(path: string): void {
  try {
    unlinkSync(path);
  } catch (err) {
    if (errorCode(err) !== "ENOENT") throw err;
  }
}

export function matchesHeldInode(path: string, heldDev: bigint, heldIno: bigint): boolean {
  try {
    const stat = lstatSync(path, { bigint: true });
    return !stat.isSymbolicLink() && stat.dev === heldDev && stat.ino === heldIno;
  } catch (err) {
    if (errorCode(err) === "ENOENT") return false;
    throw err;
  }
}

function isTerminalFsError(err: unknown): boolean {
  const code = errorCode(err);
  return code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP";
}

function matchesLockIdentity(path: string, dev: bigint, ino: bigint, contents: string): boolean {
  try {
    const stat = lstatSync(path, { bigint: true });
    if (stat.isSymbolicLink() || stat.dev !== dev || stat.ino !== ino) return false;
  } catch (err) {
    if (isTerminalFsError(err)) return false;
    throw err;
  }
  const read = readFileRegularNoFollow(path, MAX_LOCK_BYTES, "workspace lock");
  if (!read.ok) {
    if (read.code === undefined || isTerminalFsError(read)) return false;
    throw Object.assign(new Error(read.error), { code: read.code });
  }
  return new TextDecoder().decode(read.bytes) === contents;
}

function safeMatchesIdentity(entry: QueuedUnlock): "match" | "mismatch" | "error" {
  try {
    return matchesLockIdentity(entry.path, entry.dev, entry.ino, entry.contents) ? "match" : "mismatch";
  } catch (err) {
    return isTerminalFsError(err) ? "mismatch" : "error";
  }
}

export function createDeferredUnlockQueue(options: DeferredUnlockQueueOptions): DeferredUnlockQueue {
  const jobs = new Map<string, QueuedUnlock>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let timerAt: number | null = null;

  function clearTimer(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
      timerAt = null;
    }
  }

  function scheduleNext(now: number): void {
    if (jobs.size === 0) {
      clearTimer();
      return;
    }
    let earliest = Number.POSITIVE_INFINITY;
    for (const entry of jobs.values()) {
      if (entry.nextRunAt < earliest) earliest = entry.nextRunAt;
    }
    if (timer !== null && timerAt !== null && timerAt <= earliest) return;
    clearTimer();
    timerAt = earliest;
    timer = setTimeout(flush, Math.max(0, earliest - now));
    timer.unref();
  }

  function rescheduleOrDrop(entry: QueuedUnlock, now: number): void {
    entry.attempts += 1;
    if (entry.attempts >= MAX_ATTEMPTS || now - entry.enqueuedAt >= MAX_AGE_MS) {
      jobs.delete(entry.path);
      return;
    }
    entry.delayMs = Math.min(entry.delayMs * 2, MAX_DELAY_MS);
    entry.nextRunAt = now + entry.delayMs;
  }

  function processJob(entry: QueuedUnlock, now: number): void {
    if (entry.attempts >= MAX_ATTEMPTS || now - entry.enqueuedAt >= MAX_AGE_MS) {
      jobs.delete(entry.path);
      return;
    }
    const precheck = safeMatchesIdentity(entry);
    if (precheck === "mismatch") {
      jobs.delete(entry.path);
      return;
    }
    if (precheck === "error") {
      rescheduleOrDrop(entry, Date.now());
      return;
    }
    try {
      options.runUnderGate(entry.path, () => {
        if (matchesLockIdentity(entry.path, entry.dev, entry.ino, entry.contents)) {
          unlinkIfPresent(entry.path);
        }
      });
      jobs.delete(entry.path);
    } catch (err) {
      if (!options.isBusyError(err) && isTerminalFsError(err)) {
        jobs.delete(entry.path);
        return;
      }
      if (safeMatchesIdentity(entry) === "mismatch") {
        jobs.delete(entry.path);
        return;
      }
      rescheduleOrDrop(entry, Date.now());
    }
  }

  function flush(): void {
    timer = null;
    timerAt = null;
    const now = Date.now();
    for (const entry of [...jobs.values()]) {
      if (entry.nextRunAt > now) continue;
      processJob(entry, now);
    }
    scheduleNext(Date.now());
  }

  function enqueue(entry: DeferredUnlockEntry): void {
    if (jobs.size >= MAX_QUEUE_SIZE && !jobs.has(entry.path)) {
      const oldest = jobs.keys().next().value;
      if (oldest !== undefined) jobs.delete(oldest);
    }
    const now = Date.now();
    jobs.set(entry.path, { ...entry, attempts: 0, delayMs: INITIAL_DELAY_MS, enqueuedAt: now, nextRunAt: now + INITIAL_DELAY_MS });
    scheduleNext(now);
  }

  return { enqueue };
}
