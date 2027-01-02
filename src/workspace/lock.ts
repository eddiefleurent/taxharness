import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, linkSync, lstatSync, openSync, writeFileSync } from "node:fs";
import { uptime } from "node:os";
import { errorCode } from "./fs-safe.js";
import { createDeferredUnlockQueue, matchesHeldInode, readLockContents, unlinkIfPresent } from "./lock-cleanup.js";
import { DEFAULT_LOCK_OPTIONS, type LockOptions, normalizeLockHost, type ResolvedLockOptions, resolveLockOptions } from "./lock-options.js";

export { type LockOptions, normalizeLockHost };

export class WorkspaceConflictError extends Error {}
export class WorkspaceBusyError extends Error {}

export function storeErrorFlags(err: unknown): { conflict: boolean; busy: boolean; storage: boolean } {
  const conflict = err instanceof WorkspaceConflictError;
  const busy = err instanceof WorkspaceBusyError;
  return { conflict, busy, storage: !conflict && !busy };
}

export function sanitizeStoreError(err: unknown): string {
  if (err instanceof WorkspaceConflictError) return "Workspace changed concurrently; read status and retry.";
  if (err instanceof WorkspaceBusyError) return "Workspace is busy with another write; retry shortly.";
  const code = errorCode(err);
  if (code === "EACCES" || code === "EPERM") return "Permission denied writing the workspace.";
  if (code === "EROFS") return "Workspace storage is read-only.";
  if (code === "ELOOP") return "Symlink rejected inside the workspace.";
  if (code === "ENOSPC") return "Disk full while writing the workspace.";
  return "Workspace storage failed.";
}

const LIVE_LOCK_STALE_MS = 10 * 60_000;
const LOCK_PATTERN = /^(\S{1,64}) (\d{1,10}) (\d{1,12}) ([0-9a-f-]{36})$/;
const STARTED = Math.round(Date.now() / 1000 - process.uptime());
const START_SLACK_S = 2;
const BACKOFF_MS = [15, 30, 60, 120] as const;
const GATE_ATTEMPTS = 4;
const GATE_BACKOFF_MS = [5, 10, 20] as const;
const RELEASE_GATE_BACKOFF_MS = [10, 20, 40, 80, 150] as const;
const MAX_GATE_DEPTH = 3;
const WAIT_WORD = new Int32Array(new SharedArrayBuffer(4));
const ACTIVE_TOKENS_KEY = Symbol.for("taxharness.workspace.lock.activeTokens");

const activeTokens = (() => {
  const store: typeof globalThis & { [ACTIVE_TOKENS_KEY]?: Set<string> } = globalThis;
  const existing = store[ACTIVE_TOKENS_KEY];
  if (existing instanceof Set) return existing;
  const created = new Set<string>();
  store[ACTIVE_TOKENS_KEY] = created;
  return created;
})();

type Held = { fd: number; contents: string; token: string };
type Observed = { contents: string; ageMs: number } | null;
type AcquireAttempt = { status: "acquired"; held: Held } | { status: "busy" };

function observe(path: string): Observed {
  let ageMs: number;
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw Object.assign(new Error(`Workspace lock is a symbolic link: ${path}`), { code: "ELOOP" });
    ageMs = Date.now() - stat.mtimeMs;
  } catch (err) {
    if (errorCode(err) === "ENOENT") return null;
    throw err;
  }
  const contents = readLockContents(path);
  if (contents === null) return null;
  return { contents, ageMs };
}

function processAlive(pid: number, started: number): boolean {
  if (pid === process.pid) return Math.abs(started - STARTED) <= START_SLACK_S;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return errorCode(err) !== "ESRCH";
  }
}

function isStale(lock: { contents: string; ageMs: number }, opts: ResolvedLockOptions = DEFAULT_LOCK_OPTIONS): boolean {
  const match = LOCK_PATTERN.exec(lock.contents);
  if (!match) return lock.ageMs >= opts.unreadableLockStaleMs;
  if (match[1] !== opts.host) return lock.ageMs >= LIVE_LOCK_STALE_MS;
  const pid = Number(match[2]);
  const started = Number(match[3]);
  const token = match[4] ?? "";
  if (pid === process.pid) return !processAlive(pid, started) || !activeTokens.has(token);
  if (lock.ageMs >= LIVE_LOCK_STALE_MS) return true;
  const hostBootS = Math.round(Date.now() / 1000 - uptime());
  if (started + START_SLACK_S < hostBootS) return true;
  return !processAlive(pid, started);
}

function openExclusive(path: string): number {
  return openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0), 0o600);
}

function sleepSync(ms: number): void {
  Atomics.wait(WAIT_WORD, 0, 0, ms);
}

function sleepAsync(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createLockRaw(path: string, host = DEFAULT_LOCK_OPTIONS.host): Held {
  const token = randomUUID();
  const staging = `${path}.${token}`;
  const contents = `${host} ${process.pid} ${STARTED} ${token}`;
  const fd = openExclusive(staging);
  try {
    writeFileSync(fd, contents);
    linkSync(staging, path);
  } catch (err) {
    closeSync(fd);
    throw err;
  } finally {
    unlinkIfPresent(staging);
  }
  return { fd, contents, token };
}

function breakStaleLock(path: string, contents: string, opts: ResolvedLockOptions = DEFAULT_LOCK_OPTIONS): void {
  const current = observe(path);
  if (current && current.contents === contents && isStale(current, opts)) unlinkIfPresent(path);
}

function releaseLockRaw(path: string, held: Held): void {
  try {
    const heldStat = fstatSync(held.fd, { bigint: true });
    if (matchesHeldInode(path, heldStat.dev, heldStat.ino)) unlinkIfPresent(path);
  } finally {
    closeSync(held.fd);
  }
}

function acquireGate(gatePath: string, depth = 0, maxAttempts?: number, opts: ResolvedLockOptions = DEFAULT_LOCK_OPTIONS): Held {
  const attempts = maxAttempts ?? (depth === 0 ? GATE_ATTEMPTS : 1);
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return createLockRaw(gatePath, opts.host);
    } catch (err) {
      if (errorCode(err) !== "EEXIST") throw err;
      const existing = observe(gatePath);
      if (existing === null) continue;
      if (isStale(existing, opts)) {
        if (depth >= MAX_GATE_DEPTH) throw new WorkspaceBusyError("Workspace is busy.");
        try {
          withGate(gatePath, () => breakStaleLock(gatePath, existing.contents, opts), depth + 1, undefined, opts);
          continue;
        } catch (breakErr) {
          if (!(breakErr instanceof WorkspaceBusyError) || attempt + 1 >= attempts) throw breakErr;
          sleepSync(GATE_BACKOFF_MS[attempt] ?? 20);
          continue;
        }
      }
      if (attempt + 1 >= attempts) throw new WorkspaceBusyError("Workspace is busy.");
      sleepSync(GATE_BACKOFF_MS[attempt] ?? 20);
    }
  }
  return tryCreateLockRaw(gatePath, opts.host);
}

function withGate<T>(path: string, fn: () => T, depth = 0, gateAttempts?: number, opts: ResolvedLockOptions = DEFAULT_LOCK_OPTIONS): T {
  const gatePath = `${path}.break`;
  const gateHeld = acquireGate(gatePath, depth, gateAttempts, opts);
  try {
    return fn();
  } finally {
    releaseLockRaw(gatePath, gateHeld);
  }
}

function tryCreateLockRaw(path: string, host = DEFAULT_LOCK_OPTIONS.host): Held {
  try {
    return createLockRaw(path, host);
  } catch (err) {
    if (errorCode(err) === "EEXIST") throw new WorkspaceBusyError("Workspace is busy.");
    throw err;
  }
}

function tryAcquireGate(gatePath: string, depth = 0, opts: ResolvedLockOptions = DEFAULT_LOCK_OPTIONS): Held {
  try {
    return createLockRaw(gatePath, opts.host);
  } catch (err) {
    if (errorCode(err) !== "EEXIST") throw err;
  }
  const existing = observe(gatePath);
  if (existing === null) return tryCreateLockRaw(gatePath, opts.host);
  if (!isStale(existing, opts)) throw new WorkspaceBusyError("Workspace is busy.");
  if (depth >= MAX_GATE_DEPTH) throw new WorkspaceBusyError("Workspace is busy.");
  tryWithGate(gatePath, () => breakStaleLock(gatePath, existing.contents, opts), depth + 1, opts);
  return tryCreateLockRaw(gatePath, opts.host);
}

function tryWithGate<T>(path: string, fn: () => T, depth = 0, opts: ResolvedLockOptions = DEFAULT_LOCK_OPTIONS): T {
  const gatePath = `${path}.break`;
  const gateHeld = tryAcquireGate(gatePath, depth, opts);
  try {
    return fn();
  } finally {
    releaseLockRaw(gatePath, gateHeld);
  }
}

function createOrBusy(path: string, host = DEFAULT_LOCK_OPTIONS.host): AcquireAttempt {
  try {
    return { status: "acquired", held: createLockRaw(path, host) };
  } catch (err) {
    if (errorCode(err) === "EEXIST") return { status: "busy" };
    throw err;
  }
}

function attemptAcquireLocked(path: string, opts: ResolvedLockOptions = DEFAULT_LOCK_OPTIONS): AcquireAttempt {
  try {
    return { status: "acquired", held: createLockRaw(path, opts.host) };
  } catch (err) {
    if (errorCode(err) !== "EEXIST") throw err;
  }
  const existing = observe(path);
  if (existing === null) return createOrBusy(path, opts.host);
  if (!isStale(existing, opts)) return { status: "busy" };
  unlinkIfPresent(path);
  return createOrBusy(path, opts.host);
}

function tryAcquireUnderGate(path: string, opts: ResolvedLockOptions = DEFAULT_LOCK_OPTIONS): AcquireAttempt {
  return withGate(path, () => attemptAcquireLocked(path, opts), 0, undefined, opts);
}

function tryAcquireUnderGateOnce(path: string, opts: ResolvedLockOptions = DEFAULT_LOCK_OPTIONS): AcquireAttempt {
  return tryWithGate(path, () => attemptAcquireLocked(path, opts), 0, opts);
}

function tryAcquireTracked(path: string, opts: ResolvedLockOptions = DEFAULT_LOCK_OPTIONS): Held | null {
  const result = tryAcquireUnderGate(path, opts);
  if (result.status !== "acquired") return null;
  activeTokens.add(result.held.token);
  return result.held;
}

function acquireLock(path: string, opts: ResolvedLockOptions, shouldAcquire: () => boolean): Held | null {
  for (let attempt = 0; attempt < opts.acquireAttempts; attempt += 1) {
    if (!shouldAcquire()) return null;
    try {
      const held = tryAcquireTracked(path, opts);
      if (held) return held;
    } catch (err) {
      if (!(err instanceof WorkspaceBusyError)) throw err;
    }
    if (attempt + 1 >= opts.acquireAttempts) break;
    sleepSync(BACKOFF_MS[attempt] ?? 120);
  }
  if (!shouldAcquire()) return null;
  throw new WorkspaceBusyError("Workspace is busy.");
}

async function acquireLockAsync(path: string, opts: ResolvedLockOptions = DEFAULT_LOCK_OPTIONS): Promise<Held> {
  for (let attempt = 0; attempt < opts.acquireAttempts; attempt += 1) {
    try {
      const held = tryAcquireTracked(path, opts);
      if (held) return held;
    } catch (err) {
      if (!(err instanceof WorkspaceBusyError)) throw err;
    }
    if (attempt + 1 >= opts.acquireAttempts) throw new WorkspaceBusyError("Workspace is busy.");
    await sleepAsync(BACKOFF_MS[attempt] ?? 120);
  }
  throw new WorkspaceBusyError("Workspace is busy.");
}

const deferredUnlockQueue = createDeferredUnlockQueue({
  runUnderGate: (path, fn) => withGate(path, fn, 0, 1),
  isBusyError: (err) => err instanceof WorkspaceBusyError,
});

function tryUnlinkHeldUnderGate(path: string, heldDev: bigint, heldIno: bigint, opts: ResolvedLockOptions): boolean {
  try {
    withGate(path, () => matchesHeldInode(path, heldDev, heldIno) && unlinkIfPresent(path), 0, 1, opts);
    return true;
  } catch (err) {
    if (!(err instanceof WorkspaceBusyError)) throw err;
    return !matchesHeldInode(path, heldDev, heldIno);
  }
}

function releaseLock(path: string, held: Held, opts: ResolvedLockOptions = DEFAULT_LOCK_OPTIONS): void {
  let deferred: { dev: bigint; ino: bigint } | null = null;
  try {
    const heldStat = fstatSync(held.fd, { bigint: true });
    if (!matchesHeldInode(path, heldStat.dev, heldStat.ino)) return;
    const deadline = Date.now() + opts.releaseGateSyncBudgetMs;
    for (let attempt = 0; ; attempt += 1) {
      if (tryUnlinkHeldUnderGate(path, heldStat.dev, heldStat.ino, opts)) return;
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        deferred = { dev: heldStat.dev, ino: heldStat.ino };
        break;
      }
      sleepSync(Math.min(RELEASE_GATE_BACKOFF_MS[attempt] ?? 150, remaining));
    }
  } finally {
    activeTokens.delete(held.token);
    closeSync(held.fd);
  }
  if (deferred) deferredUnlockQueue.enqueue({ path, dev: deferred.dev, ino: deferred.ino, contents: held.contents });
}

async function releaseLockAsync(path: string, held: Held, opts: ResolvedLockOptions = DEFAULT_LOCK_OPTIONS): Promise<void> {
  let deferred: { dev: bigint; ino: bigint } | null = null;
  try {
    const heldStat = fstatSync(held.fd, { bigint: true });
    if (!matchesHeldInode(path, heldStat.dev, heldStat.ino)) return;
    const deadline = Date.now() + opts.releaseGateBudgetMs;
    for (let attempt = 0; ; attempt += 1) {
      if (tryUnlinkHeldUnderGate(path, heldStat.dev, heldStat.ino, opts)) return;
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        deferred = { dev: heldStat.dev, ino: heldStat.ino };
        break;
      }
      await sleepAsync(Math.min(RELEASE_GATE_BACKOFF_MS[attempt] ?? 150, remaining));
    }
  } finally {
    activeTokens.delete(held.token);
    closeSync(held.fd);
  }
  if (deferred) deferredUnlockQueue.enqueue({ path, dev: deferred.dev, ino: deferred.ino, contents: held.contents });
}

export type TryLockResult<T> = { acquired: true; value: T } | { acquired: false };

export function tryWithFileLock<T>(path: string, fn: () => T, options?: LockOptions): TryLockResult<T> {
  const opts = resolveLockOptions(options);
  let result: AcquireAttempt;
  try {
    result = tryAcquireUnderGateOnce(path, opts);
  } catch (err) {
    if (err instanceof WorkspaceBusyError) return { acquired: false };
    throw err;
  }
  if (result.status !== "acquired") return { acquired: false };
  activeTokens.add(result.held.token);
  try {
    return { acquired: true, value: fn() };
  } finally {
    releaseLock(path, result.held, opts);
  }
}

export function withFileLock<T>(path: string, fn: () => T, options?: LockOptions): T {
  return withFileLockIf(path, () => true, fn, fn, options);
}

export function withFileLockIf<T>(
  path: string,
  shouldAcquire: () => boolean,
  onAcquired: () => T,
  onUnneeded: () => T,
  options?: LockOptions,
): T {
  const opts = resolveLockOptions(options);
  const held = acquireLock(path, opts, shouldAcquire);
  if (!held) return onUnneeded();
  try {
    return shouldAcquire() ? onAcquired() : onUnneeded();
  } finally {
    releaseLock(path, held, opts);
  }
}

export async function withFileLockAsync<T>(path: string, fn: () => Promise<T>, options?: LockOptions): Promise<T> {
  const opts = resolveLockOptions(options);
  const held = await acquireLockAsync(path, opts);
  try {
    return await fn();
  } finally {
    await releaseLockAsync(path, held, opts);
  }
}
