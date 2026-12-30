import { hostname } from "node:os";

const UNREADABLE_LOCK_STALE_MS = 2_000;
const RELEASE_GATE_BUDGET_MS = UNREADABLE_LOCK_STALE_MS + 500;
const RELEASE_GATE_SYNC_BUDGET_MS = 120;
const MAX_HOST_BYTES = 64;
const HOST = normalizeLockHost(hostname());

export interface LockOptions {
  hostname?: () => string;
  unreadableLockStaleMs?: number;
  releaseGateBudgetMs?: number;
  releaseGateSyncBudgetMs?: number;
  acquireAttempts?: number;
}

export interface ResolvedLockOptions {
  host: string;
  unreadableLockStaleMs: number;
  releaseGateBudgetMs: number;
  releaseGateSyncBudgetMs: number;
  acquireAttempts: number;
}

export const DEFAULT_LOCK_OPTIONS: ResolvedLockOptions = {
  host: HOST,
  unreadableLockStaleMs: UNREADABLE_LOCK_STALE_MS,
  releaseGateBudgetMs: RELEASE_GATE_BUDGET_MS,
  releaseGateSyncBudgetMs: RELEASE_GATE_SYNC_BUDGET_MS,
  acquireAttempts: 5,
};

export function normalizeLockHost(raw: string): string {
  const sanitized = raw.replace(/\s/g, "_");
  let out = "";
  let bytes = 0;
  for (const ch of sanitized) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (bytes + chBytes > MAX_HOST_BYTES) break;
    out += ch;
    bytes += chBytes;
  }
  return out || "unknown-host";
}

export function resolveLockOptions(options?: LockOptions): ResolvedLockOptions {
  if (!options) return DEFAULT_LOCK_OPTIONS;
  return {
    host: options.hostname ? normalizeLockHost(options.hostname()) : HOST,
    unreadableLockStaleMs: options.unreadableLockStaleMs ?? UNREADABLE_LOCK_STALE_MS,
    releaseGateBudgetMs: options.releaseGateBudgetMs ?? RELEASE_GATE_BUDGET_MS,
    releaseGateSyncBudgetMs: options.releaseGateSyncBudgetMs ?? RELEASE_GATE_SYNC_BUDGET_MS,
    acquireAttempts: options.acquireAttempts ?? DEFAULT_LOCK_OPTIONS.acquireAttempts,
  };
}
