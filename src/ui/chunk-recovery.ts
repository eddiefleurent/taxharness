export const PRELOAD_RELOAD_KEY = "taxharness:preload-reload";

const POST_RELOAD_COOLDOWN_MS = 10_000;
const FAILED_SUFFIX = ":failed";

interface PreloadEventTarget {
  addEventListener: (type: string, listener: (event: { preventDefault: () => void }) => void) => void;
  removeEventListener: (type: string, listener: (event: { preventDefault: () => void }) => void) => void;
}

interface PreloadRecoveryOptions {
  target?: PreloadEventTarget;
  storage?: Storage | null;
  reload?: () => void;
  now?: () => number;
  scheduleTimeout?: (callback: () => void, delayMs: number) => unknown;
  cancelTimeout?: (timer: unknown) => void;
}

interface PreloadReloadGuard {
  attemptedAt: number;
  failed: boolean;
}

function getDefaultStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

function readPreloadReloadGuard(storage: Storage | null): PreloadReloadGuard | null {
  let raw: string | null;
  try {
    raw = storage?.getItem(PRELOAD_RELOAD_KEY) ?? null;
  } catch {
    return null;
  }
  if (!raw) return null;
  const failed = raw.endsWith(FAILED_SUFFIX);
  const attemptedAt = Number(failed ? raw.slice(0, -FAILED_SUFFIX.length) : raw);
  if (!Number.isFinite(attemptedAt)) return null;
  return { attemptedAt, failed };
}

function writePreloadReloadGuard(storage: Storage | null, guard: PreloadReloadGuard): boolean {
  if (!storage) return false;
  const value = guard.failed ? `${guard.attemptedAt}${FAILED_SUFFIX}` : `${guard.attemptedAt}`;
  try {
    storage.setItem(PRELOAD_RELOAD_KEY, value);
    return storage.getItem(PRELOAD_RELOAD_KEY) === value;
  } catch {
    return false;
  }
}

export function clearPreloadReloadGuard(storage: Storage | null = getDefaultStorage()): void {
  try {
    storage?.removeItem(PRELOAD_RELOAD_KEY);
  } catch {
    return;
  }
}

export function registerPreloadErrorRecovery(options: PreloadRecoveryOptions = {}): () => void {
  const target = options.target ?? (typeof window !== "undefined" ? window : null);
  if (!target) return () => undefined;
  const storage = options.storage === undefined ? getDefaultStorage() : options.storage;
  const reload = options.reload ?? (() => window.location.reload());
  const now = options.now ?? (() => Date.now());
  const scheduledTimers = new Set<ReturnType<typeof setTimeout>>();
  const scheduleTimeout =
    options.scheduleTimeout ??
    ((callback: () => void, delayMs: number) => {
      const id = setTimeout(callback, delayMs);
      scheduledTimers.add(id);
      return id;
    });
  const cancelTimeout =
    options.cancelTimeout ??
    ((timer: unknown) => {
      for (const id of scheduledTimers) {
        if (id === timer) {
          scheduledTimers.delete(id);
          clearTimeout(id);
          return;
        }
      }
    });
  const startedGuard = readPreloadReloadGuard(storage);
  const startedAt = now();
  let reloaded = false;
  let stableTimer: unknown = null;
  const cancelStableTimer = (): void => {
    if (stableTimer !== null) {
      cancelTimeout(stableTimer);
      stableTimer = null;
    }
  };

  if (
    startedGuard &&
    !startedGuard.failed &&
    startedAt - startedGuard.attemptedAt >= 0 &&
    startedAt - startedGuard.attemptedAt < POST_RELOAD_COOLDOWN_MS
  ) {
    stableTimer = scheduleTimeout(
      () => {
        stableTimer = null;
        const current = readPreloadReloadGuard(storage);
        if (current && !current.failed && current.attemptedAt === startedGuard.attemptedAt) {
          clearPreloadReloadGuard(storage);
        }
      },
      startedGuard.attemptedAt + POST_RELOAD_COOLDOWN_MS - startedAt,
    );
  }

  const onPreloadError = (event: { preventDefault: () => void }) => {
    if (reloaded) return;
    const guard = readPreloadReloadGuard(storage);
    if (guard?.failed) return;
    const at = now();
    if (guard && at - guard.attemptedAt < POST_RELOAD_COOLDOWN_MS) {
      cancelStableTimer();
      writePreloadReloadGuard(storage, { attemptedAt: guard.attemptedAt, failed: true });
      return;
    }
    if (!writePreloadReloadGuard(storage, { attemptedAt: at, failed: false })) return;
    reloaded = true;
    event.preventDefault();
    reload();
  };

  target.addEventListener("vite:preloadError", onPreloadError);
  return () => {
    target.removeEventListener("vite:preloadError", onPreloadError);
    cancelStableTimer();
  };
}
