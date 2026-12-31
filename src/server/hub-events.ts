import { type FSWatcher, statSync, watch } from "node:fs";
import { dirname, join } from "node:path";
import { HUB_INDEX_FILE, type HubStatus, hubWorkspaceRef, readHubIndexAt } from "../workspace/hub.js";
import { SIDECAR_FILE, storedReviewSnapshot } from "../workspace/hub-service.js";
import {
  CHECKOFF_FILE,
  HEAD_FILE,
  readHead,
  readRunnerCheckoffs,
  tryWithWorkspaceReadRecovery,
  type WorkspaceRef,
  withWorkspaceReadRecovery,
} from "../workspace/store.js";
import { deleteHubIndexCache, type MetadataRead, readMetadataSafe } from "./hub-events-metadata.js";

interface HubRevisionEvent {
  type: "workspace_changed";
  workspaceId: string;
  revision: number;
  updatedAt: string;
  hubRevision?: number;
  status?: HubStatus;
  archived?: boolean;
}

type RevisionRead = HubRevisionEvent | "busy" | null;

interface Subscriber {
  send(frame: Uint8Array, onlyIfReady?: boolean): void;
  close(): void;
}

interface SharedWorkspaceWatcher {
  readonly subscribers: Set<Subscriber>;
  readonly rootDir: string;
  lastRevision: RevisionRead;
  lastMetadata: MetadataRead;
  isClosed(): boolean;
  hasWatcher(): boolean;
  activeTimers(): number;
  checkRevision(): void;
  close(): void;
}

const POLL_MS = 1_000;
const HEARTBEAT_MS = 5_000;
const MAX_TOTAL_SSE_CONNECTIONS = 16;
const MAX_WORKSPACE_SSE_CONNECTIONS = 4;
const MAX_SUBSCRIBER_BACKLOG = 64;

const encoder = new TextEncoder();
const KEEP_ALIVE_FRAME = encoder.encode(": keep-alive\n\n");
const watchers = new Map<string, SharedWorkspaceWatcher>();
let activeConnections = 0;

function revisionEventOf(ref: WorkspaceRef, workspaceId: string, head: ReturnType<typeof readHead>): HubRevisionEvent | null {
  if (!head.ok) return null;
  const modified = statSync(join(ref.dir, HEAD_FILE), { throwIfNoEntry: false });
  if (!modified) return null;
  return { type: "workspace_changed", workspaceId, revision: head.value.head, updatedAt: modified.mtime.toISOString() };
}

export function hubRevisionEvent(root: string, workspaceId: string): HubRevisionEvent | null {
  const ref = hubWorkspaceRef(root, workspaceId);
  return revisionEventOf(
    ref,
    workspaceId,
    withWorkspaceReadRecovery(ref, () => readHead(ref)),
  );
}

function watcherKey(ref: WorkspaceRef, workspaceId: string): string {
  return `${ref.dir}\0${workspaceId}`;
}

function encodeDataFrame(payload: unknown): Uint8Array {
  return encoder.encode(`data: ${JSON.stringify(payload)}\n\n`);
}

function safeCloseWatcher(watcher: FSWatcher | null): void {
  if (watcher === null) return;
  try {
    watcher.close();
  } catch {
    return;
  }
}

function readRevisionSafe(root: string, workspaceId: string): RevisionRead {
  try {
    const ref = hubWorkspaceRef(root, workspaceId);
    const attempt = tryWithWorkspaceReadRecovery(ref, () => readHead(ref));
    return attempt.acquired ? revisionEventOf(ref, workspaceId, attempt.value) : "busy";
  } catch {
    return null;
  }
}

function pruneHubIndexCache(rootDir: string): void {
  for (const active of watchers.values()) {
    if (!active.isClosed() && active.rootDir === rootDir) return;
  }
  deleteHubIndexCache(rootDir);
}

function readCheckoffsSafe(ref: WorkspaceRef): string | null {
  try {
    if (!statSync(ref.dir, { throwIfNoEntry: false })?.isDirectory()) return null;
    return JSON.stringify(readRunnerCheckoffs(ref));
  } catch {
    return null;
  }
}

function openWorkspaceWatcher(dir: string, onChange: Readonly<Record<string, () => void>>, onError: () => void): FSWatcher | null {
  try {
    const watcher = watch(dir, (_event, filename) => {
      if (!filename) {
        for (const check of Object.values(onChange)) check();
        return;
      }
      if (Object.hasOwn(onChange, filename)) onChange[filename]?.();
    });
    watcher.on("error", () => {
      safeCloseWatcher(watcher);
      onError();
    });
    return watcher;
  } catch {
    return null;
  }
}

function openHubIndexWatcher(rootDir: string, onMetadataChange: () => void, onError: () => void): FSWatcher | null {
  try {
    const watcher = watch(rootDir, (_event, filename) => {
      if (!filename || filename === HUB_INDEX_FILE) onMetadataChange();
    });
    watcher.on("error", () => {
      safeCloseWatcher(watcher);
      onError();
    });
    return watcher;
  } catch {
    return null;
  }
}

function createSharedWatcher(key: string, root: string, workspaceId: string, ref: WorkspaceRef): SharedWorkspaceWatcher {
  const subscribers = new Set<Subscriber>();
  const rootDir = dirname(ref.dir);
  const checkoffFrame = encodeDataFrame({ type: "checkoffs_changed", workspaceId });
  const reviewFrame = encodeDataFrame({ type: "reviews_changed", workspaceId });
  let lastRevision = readRevisionSafe(root, workspaceId);
  let lastMetadata = readMetadataSafe(rootDir, workspaceId);
  let lastCheckoffs = readCheckoffsSafe(ref);
  let lastReviews = storedReviewSnapshot(ref, null);
  let closed = false;
  let watcher: FSWatcher | null = null;
  let hubWatcher: FSWatcher | null = null;
  let poll: ReturnType<typeof setInterval> | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;

  const close = () => {
    if (closed) return;
    closed = true;
    if (watchers.get(key) === entry) watchers.delete(key);
    pruneHubIndexCache(rootDir);
    clearInterval(poll);
    clearInterval(heartbeat);
    poll = undefined;
    heartbeat = undefined;
    const currentWatcher = watcher;
    const currentHubWatcher = hubWatcher;
    watcher = null;
    hubWatcher = null;
    safeCloseWatcher(currentWatcher);
    safeCloseWatcher(currentHubWatcher);
    for (const subscriber of [...subscribers]) subscriber.close();
  };

  const broadcast = (frame: Uint8Array, onlyIfReady = false) => {
    if (closed) return;
    for (const subscriber of [...subscribers]) subscriber.send(frame, onlyIfReady);
  };

  const checkRevision = () => {
    if (closed) return;
    const event = readRevisionSafe(root, workspaceId);
    if (event === "busy") return;
    if (event === null) {
      close();
      return;
    }
    if (lastRevision !== "busy" && event.revision === lastRevision?.revision) return;
    lastRevision = event;
    entry.lastRevision = event;
    broadcast(encodeDataFrame(event));
  };

  const checkMetadata = () => {
    if (closed) return;
    const next = readMetadataSafe(rootDir, workspaceId);
    if (next === "busy") return;
    if (next === null) {
      close();
      return;
    }
    if (lastMetadata !== "busy" && next.signature === lastMetadata?.signature) return;
    lastMetadata = next;
    entry.lastMetadata = next;
    broadcast(encodeDataFrame(next.event));
  };

  const checkCheckoffs = () => {
    if (closed) return;
    const next = readCheckoffsSafe(ref);
    if (next === null || next === lastCheckoffs) return;
    lastCheckoffs = next;
    broadcast(checkoffFrame);
  };

  const checkReviews = () => {
    if (closed) return;
    const next = storedReviewSnapshot(ref, lastReviews);
    const changed = next?.reviews !== lastReviews?.reviews;
    lastReviews = next;
    if (changed) broadcast(reviewFrame);
  };

  const checkUpdates = () => {
    checkRevision();
    checkMetadata();
  };

  const entry: SharedWorkspaceWatcher = {
    subscribers,
    rootDir,
    lastRevision,
    lastMetadata,
    isClosed: () => closed,
    hasWatcher: () => watcher !== null || hubWatcher !== null,
    activeTimers: () => (poll !== undefined ? 1 : 0) + (heartbeat !== undefined ? 1 : 0),
    checkRevision: checkUpdates,
    close,
  };

  const onFileChange = { [HEAD_FILE]: checkRevision, [CHECKOFF_FILE]: checkCheckoffs, [SIDECAR_FILE]: checkReviews };
  poll = setInterval(() => {
    checkRevision();
    checkMetadata();
    checkCheckoffs();
    checkReviews();
  }, POLL_MS);
  heartbeat = setInterval(() => {
    broadcast(KEEP_ALIVE_FRAME, true);
  }, HEARTBEAT_MS);
  watcher = openWorkspaceWatcher(ref.dir, onFileChange, () => {
    watcher = null;
    checkRevision();
  });
  hubWatcher = openHubIndexWatcher(rootDir, checkMetadata, () => {
    hubWatcher = null;
    checkMetadata();
  });

  return entry;
}

export function hubReturnExists(root: string, workspaceId: string): boolean {
  return readHubIndexAt(root).returns.some((entry) => entry.workspaceId === workspaceId) && hubRevisionEvent(root, workspaceId) !== null;
}

export function hubEventWatcherSnapshot(
  root: string,
  workspaceId: string,
): { active: boolean; subscribers: number; hasWatcher: boolean; activeTimers: number } {
  let key: string;
  try {
    key = watcherKey(hubWorkspaceRef(root, workspaceId), workspaceId);
  } catch {
    return { active: false, subscribers: 0, hasWatcher: false, activeTimers: 0 };
  }
  const existing = watchers.get(key);
  if (existing === undefined || existing.isClosed()) {
    return { active: false, subscribers: 0, hasWatcher: false, activeTimers: 0 };
  }
  return { active: true, subscribers: existing.subscribers.size, hasWatcher: existing.hasWatcher(), activeTimers: existing.activeTimers() };
}

export function closeHubEventStreams(root: string, workspaceId: string): void {
  let ref: WorkspaceRef;
  try {
    ref = hubWorkspaceRef(root, workspaceId);
  } catch {
    return;
  }
  const existing = watchers.get(watcherKey(ref, workspaceId));
  if (existing !== undefined) existing.close();
}

export function hubEventStream(root: string, workspaceId: string, signal: AbortSignal): ReadableStream<Uint8Array> | null {
  if (signal.aborted) {
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    });
  }
  const ref = hubWorkspaceRef(root, workspaceId);
  const key = watcherKey(ref, workspaceId);
  const existing = watchers.get(key);
  if (activeConnections >= MAX_TOTAL_SSE_CONNECTIONS) return null;
  if (existing !== undefined && existing.subscribers.size >= MAX_WORKSPACE_SSE_CONNECTIONS) return null;
  if (existing !== undefined) existing.checkRevision();

  let stop: (() => void) | undefined;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      let shared = watchers.get(key);
      if (shared === undefined || shared.isClosed()) {
        shared = createSharedWatcher(key, root, workspaceId, ref);
        watchers.set(key, shared);
      }
      const entry = shared;
      let closed = false;
      const closeController = () => {
        try {
          controller.close();
        } catch {
          return;
        }
      };
      const closeSubscriber = () => {
        stop?.();
        closeController();
      };
      const subscriber: Subscriber = {
        send(frame, onlyIfReady = false) {
          if (closed) return;
          const desiredSize = controller.desiredSize;
          if (desiredSize === null) {
            closeSubscriber();
            return;
          }
          if (onlyIfReady && desiredSize <= 0) return;
          if (!onlyIfReady && desiredSize <= -MAX_SUBSCRIBER_BACKLOG) {
            closeSubscriber();
            return;
          }
          try {
            controller.enqueue(frame);
          } catch {
            closeSubscriber();
          }
        },
        close: closeSubscriber,
      };
      stop = () => {
        if (closed) return;
        closed = true;
        signal.removeEventListener("abort", closeSubscriber);
        if (entry.subscribers.delete(subscriber)) activeConnections = Math.max(0, activeConnections - 1);
        if (entry.subscribers.size === 0 && !entry.isClosed()) entry.close();
      };
      entry.subscribers.add(subscriber);
      activeConnections += 1;
      signal.addEventListener("abort", closeSubscriber, { once: true });
      if (signal.aborted) {
        closeSubscriber();
        return;
      }
      if (entry.lastRevision === null) {
        entry.close();
        return;
      }
      if (entry.lastRevision !== "busy") {
        const initialEvent: HubRevisionEvent =
          entry.lastMetadata !== null && entry.lastMetadata !== "busy"
            ? {
                ...entry.lastRevision,
                hubRevision: entry.lastMetadata.event.revision,
                status: entry.lastMetadata.event.status,
                archived: entry.lastMetadata.event.archived,
              }
            : entry.lastRevision;
        subscriber.send(encodeDataFrame(initialEvent));
      }
    },
    cancel() {
      stop?.();
    },
  });
}
