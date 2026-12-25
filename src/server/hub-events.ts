import { type FSWatcher, statSync, watch } from "node:fs";
import { join } from "node:path";
import { hubWorkspaceRef, readHubIndexAt } from "../workspace/hub.js";
import { CHECKOFF_FILE, HEAD_FILE, readHead, readRunnerCheckoffs, type WorkspaceRef } from "../workspace/store.js";

interface HubRevisionEvent {
  type: "workspace_changed";
  workspaceId: string;
  revision: number;
  updatedAt: string;
}

interface Subscriber {
  send(frame: Uint8Array, onlyIfReady?: boolean): void;
}

interface SharedWorkspaceWatcher {
  subscribers: Set<Subscriber>;
  lastRevision: HubRevisionEvent | null;
  checkRevision(): void;
  close(): void;
}

const POLL_MS = 1_000;
const HEARTBEAT_MS = 5_000;
const MAX_TOTAL_SSE_CONNECTIONS = 16;
const MAX_WORKSPACE_SSE_CONNECTIONS = 4;

const encoder = new TextEncoder();
const KEEP_ALIVE_FRAME = encoder.encode(": keep-alive\n\n");
const watchers = new Map<string, SharedWorkspaceWatcher>();
let activeConnections = 0;

export function hubRevisionEvent(root: string, workspaceId: string): HubRevisionEvent | null {
  const ref = hubWorkspaceRef(root, workspaceId);
  const head = readHead(ref);
  if (!head.ok) return null;
  const modified = statSync(join(ref.dir, HEAD_FILE), { throwIfNoEntry: false });
  if (!modified) return null;
  return { type: "workspace_changed", workspaceId, revision: head.value.head, updatedAt: modified.mtime.toISOString() };
}

function encodeDataFrame(payload: unknown): Uint8Array {
  return encoder.encode(`data: ${JSON.stringify(payload)}\n\n`);
}

function readRevisionSafe(root: string, workspaceId: string): HubRevisionEvent | null {
  try {
    return hubRevisionEvent(root, workspaceId);
  } catch {
    return null;
  }
}

function readCheckoffsSafe(ref: WorkspaceRef): string | null {
  try {
    return JSON.stringify(readRunnerCheckoffs(ref));
  } catch {
    return null;
  }
}

function openWorkspaceWatcher(dir: string, onHeadChange: () => void, onCheckoffChange: () => void): FSWatcher | null {
  try {
    const watcher = watch(dir, (_event, filename) => {
      if (filename === null) {
        onHeadChange();
        onCheckoffChange();
        return;
      }
      if (filename === HEAD_FILE) onHeadChange();
      else if (filename === CHECKOFF_FILE) onCheckoffChange();
    });
    watcher.on("error", () => watcher.close());
    return watcher;
  } catch {
    return null;
  }
}

function createSharedWatcher(root: string, workspaceId: string, ref: WorkspaceRef): SharedWorkspaceWatcher {
  const subscribers = new Set<Subscriber>();
  const checkoffFrame = encodeDataFrame({ type: "checkoffs_changed", workspaceId });
  let lastRevision = readRevisionSafe(root, workspaceId);
  let lastCheckoffs = readCheckoffsSafe(ref);

  const broadcast = (frame: Uint8Array, onlyIfReady = false) => {
    for (const subscriber of [...subscribers]) subscriber.send(frame, onlyIfReady);
  };

  const checkRevision = () => {
    const event = readRevisionSafe(root, workspaceId);
    if (event === null || event.revision === lastRevision?.revision) return;
    lastRevision = event;
    entry.lastRevision = event;
    broadcast(encodeDataFrame(event));
  };

  const checkCheckoffs = () => {
    const next = readCheckoffsSafe(ref);
    if (next === null || next === lastCheckoffs) return;
    lastCheckoffs = next;
    broadcast(checkoffFrame);
  };

  const watcher = openWorkspaceWatcher(ref.dir, checkRevision, checkCheckoffs);
  const poll = setInterval(() => {
    checkRevision();
    checkCheckoffs();
  }, POLL_MS);
  const heartbeat = setInterval(() => {
    broadcast(KEEP_ALIVE_FRAME, true);
  }, HEARTBEAT_MS);

  const entry: SharedWorkspaceWatcher = {
    subscribers,
    lastRevision,
    checkRevision,
    close() {
      clearInterval(poll);
      clearInterval(heartbeat);
      watcher?.close();
    },
  };
  return entry;
}

export function hubReturnExists(root: string, workspaceId: string): boolean {
  return readHubIndexAt(root).returns.some((entry) => entry.workspaceId === workspaceId) && hubRevisionEvent(root, workspaceId) !== null;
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
  const key = `${ref.dir}\0${workspaceId}`;
  const existing = watchers.get(key);
  if (activeConnections >= MAX_TOTAL_SSE_CONNECTIONS) return null;
  if (existing !== undefined && existing.subscribers.size >= MAX_WORKSPACE_SSE_CONNECTIONS) return null;

  let stop: (() => void) | undefined;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      let entry = watchers.get(key);
      if (entry === undefined) {
        entry = createSharedWatcher(root, workspaceId, ref);
        watchers.set(key, entry);
      } else {
        entry.checkRevision();
      }
      const shared = entry;
      let closed = false;
      const onAbort = () => {
        stop?.();
        try {
          controller.close();
        } catch {
          return;
        }
      };
      const subscriber: Subscriber = {
        send(frame, onlyIfReady = false) {
          if (closed) return;
          if (onlyIfReady && (controller.desiredSize ?? 0) <= 0) return;
          try {
            controller.enqueue(frame);
          } catch {
            stop?.();
          }
        },
      };
      stop = () => {
        if (closed) return;
        closed = true;
        signal.removeEventListener("abort", onAbort);
        if (shared.subscribers.delete(subscriber)) activeConnections = Math.max(0, activeConnections - 1);
        if (shared.subscribers.size === 0 && watchers.get(key) === shared) {
          watchers.delete(key);
          shared.close();
        }
      };
      shared.subscribers.add(subscriber);
      activeConnections += 1;
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) {
        onAbort();
        return;
      }
      if (shared.lastRevision !== null) subscriber.send(encodeDataFrame(shared.lastRevision));
    },
    cancel() {
      stop?.();
    },
  });
}
