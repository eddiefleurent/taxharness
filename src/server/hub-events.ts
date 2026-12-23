import { type FSWatcher, statSync, watch } from "node:fs";
import { join } from "node:path";
import { hubWorkspaceRef, readHubIndexAt } from "../workspace/hub.js";
import { HEAD_FILE, readHead } from "../workspace/store.js";

interface HubRevisionEvent {
  type: "workspace_changed";
  workspaceId: string;
  revision: number;
  updatedAt: string;
}

const POLL_MS = 1_000;
const HEARTBEAT_MS = 5_000;

export function hubRevisionEvent(root: string, workspaceId: string): HubRevisionEvent | null {
  const ref = hubWorkspaceRef(root, workspaceId);
  const head = readHead(ref);
  if (!head.ok) return null;
  const modified = statSync(join(ref.dir, HEAD_FILE), { throwIfNoEntry: false });
  if (!modified) return null;
  return { type: "workspace_changed", workspaceId, revision: head.value.head, updatedAt: modified.mtime.toISOString() };
}

function openWatcher(dir: string, onHeadChange: () => void): FSWatcher | null {
  try {
    const watcher = watch(dir, (_event, filename) => {
      if (filename === null || filename === HEAD_FILE) onHeadChange();
    });
    watcher.on("error", () => watcher.close());
    return watcher;
  } catch {
    return null;
  }
}

function watchHubRevision(root: string, workspaceId: string, onEvent: (event: HubRevisionEvent) => void): () => void {
  let last: number | null = null;
  const read = () => {
    try {
      return hubRevisionEvent(root, workspaceId);
    } catch {
      return null;
    }
  };
  const check = () => {
    const event = read();
    if (event === null || event.revision === last) return;
    last = event.revision;
    onEvent(event);
  };
  const watcher = openWatcher(hubWorkspaceRef(root, workspaceId).dir, check);
  const poll = setInterval(check, POLL_MS);
  check();
  return () => {
    clearInterval(poll);
    watcher?.close();
  };
}

export function hubReturnExists(root: string, workspaceId: string): boolean {
  return readHubIndexAt(root).returns.some((entry) => entry.workspaceId === workspaceId) && hubRevisionEvent(root, workspaceId) !== null;
}

export function hubEventStream(root: string, workspaceId: string, signal: AbortSignal): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let stop: (() => void) | undefined;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (text: string) => controller.enqueue(encoder.encode(text));
      const unwatch = watchHubRevision(root, workspaceId, (event) => send(`data: ${JSON.stringify(event)}\n\n`));
      const heartbeat = setInterval(() => {
        if ((controller.desiredSize ?? 0) > 0) send(": keep-alive\n\n");
      }, HEARTBEAT_MS);
      const onAbort = () => {
        stop?.();
        controller.close();
      };
      stop = () => {
        clearInterval(heartbeat);
        unwatch();
        signal.removeEventListener("abort", onAbort);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) onAbort();
    },
    cancel() {
      stop?.();
    },
  });
}
