import { parseReturnJson } from "../../security/json-guard.js";
import { isRecord } from "../../tax/core/guards.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../tax/core/schemas.js";
import { canonicalJson } from "../../workspace/return-snapshot.js";
import { mergeInputs } from "../../workspace/three-way-merge.js";
import { BRIDGE_FRAGMENT_KEY } from "./bridge-link-storage.js";

const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost"]);
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const MAX_FRAGMENT_LENGTH = 2048;
export const MAX_KEEPALIVE_BODY_BYTES = 60_000;

function serializedByteLength(body: string): number {
  return new TextEncoder().encode(body).byteLength;
}

interface BridgeConfig {
  url: string;
  token: string;
  workspace: string;
}

type BridgeRead = { changed: false; revision: number } | { changed: true; revision: number; input: TaxReturnInputDraft };
type BridgeEdit =
  | { ok: true; revision: number; input: TaxReturnInputDraft }
  | {
      ok: false;
      conflict: boolean;
      clash: boolean;
      busy: boolean;
      rejected?: boolean;
      retryable?: boolean;
      unauthorized?: boolean;
      status?: number;
      error: string;
      revision?: number;
    };

function isDraft(value: unknown): value is TaxReturnInputDraft {
  return isRecord(value) && TaxReturnInputSchema.safeParse(value).success;
}

function bridgeOrigin(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" || !LOOPBACK_HOSTNAMES.has(url.hostname) || !url.port) return null;
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function decodeBase64Url(value: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const padded = value
      .replace(/-/g, "+")
      .replace(/_/g, "/")
      .padEnd(Math.ceil(value.length / 4) * 4, "=");
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(atob(padded), (char) => char.charCodeAt(0)));
  } catch {
    return null;
  }
}

function isWorkspaceLabel(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 1 || value.length > 64) return false;
  return [...value].every((char) => {
    const code = char.charCodeAt(0);
    return code >= 32 && code !== 127;
  });
}

export function parseBridgeFragment(hash: string): BridgeConfig | null {
  if (hash.length > MAX_FRAGMENT_LENGTH) return null;
  const params = new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash);
  const encoded = params.get(BRIDGE_FRAGMENT_KEY);
  if (!encoded) return null;
  const decoded = decodeBase64Url(encoded);
  if (decoded === null) return null;
  let parsed: unknown;
  try {
    parsed = parseReturnJson(decoded);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const url = bridgeOrigin(parsed.url);
  const { token, workspace } = parsed;
  if (!url || typeof token !== "string" || !TOKEN_PATTERN.test(token)) return null;
  if (!isWorkspaceLabel(workspace)) return null;
  return { url, token, workspace };
}

export function createBridgeClient(config: BridgeConfig) {
  const request = async (path: string, init: { method: "GET" | "POST"; body?: unknown }) => {
    const response = await fetch(`${config.url}${path}`, {
      method: init.method,
      headers: { Authorization: `Bearer ${config.token}`, ...(init.body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      mode: "cors",
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
    });
    const body: unknown = await response.json().catch(() => null);
    return { status: response.status, body: isRecord(body) ? body : {} };
  };
  return {
    async read(after?: number): Promise<BridgeRead> {
      const { status, body } = await request(after === undefined ? "/v1/workspace" : `/v1/workspace?after=${after}`, { method: "GET" });
      const revision = typeof body.revision === "number" && Number.isInteger(body.revision) ? body.revision : undefined;
      if (status !== 200 || revision === undefined) throw new Error("The local workspace bridge did not answer.");
      if (body.changed === false) return { changed: false, revision };
      if (!isDraft(body.input)) throw new Error("The local workspace bridge sent no valid return.");
      return { changed: true, revision, input: body.input };
    },
    async edit(baseRevision: number, input: TaxReturnInputDraft): Promise<BridgeEdit> {
      const { status, body } = await request("/v1/workspace/edit", { method: "POST", body: { baseRevision, input } });
      const revision = typeof body.revision === "number" && Number.isInteger(body.revision) ? body.revision : undefined;
      if (status === 200 && revision !== undefined && isDraft(body.input)) return { ok: true, revision, input: body.input };
      const error = typeof body.error === "string" ? body.error : "The local workspace bridge rejected the edit.";
      return {
        ok: false,
        conflict: status === 409,
        clash: status === 409 && Array.isArray(body.conflicts),
        busy: status === 503,
        rejected: status === 400,
        retryable: status >= 500,
        unauthorized: status === 401,
        status,
        error,
        ...(revision === undefined ? {} : { revision }),
      };
    },
    editKeepalive(baseRevision: number, input: TaxReturnInputDraft): boolean {
      const body = JSON.stringify({ baseRevision, input });
      if (serializedByteLength(body) > MAX_KEEPALIVE_BODY_BYTES) return false;
      void fetch(`${config.url}/v1/workspace/edit`, {
        method: "POST",
        headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
        body,
        keepalive: true,
        signal: AbortSignal.timeout(5_000),
        mode: "cors",
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
      }).catch(() => undefined);
      return true;
    },
  };
}

export type BridgeClient = ReturnType<typeof createBridgeClient>;

interface BridgeSyncHandlers {
  onRemote: (input: TaxReturnInputDraft, revision: number, first: boolean) => void;
  onError: (message: string) => void;
  onNotice?: (message: string | null) => void;
  onLost?: () => void;
}

const MAX_FAILURES = 3;

export const BRIDGE_CLASH_NOTICE = "Your edit clashed with a newer change in the local workspace, so the latest version is shown.";
export const BRIDGE_HELD_NOTICE =
  "The local workspace has a newer change. Your edit here doesn't calculate yet, so it hasn't synced; fix it to merge both, or undo it to see the newer version.";

export function createBridgeSync(
  client: Pick<BridgeClient, "read" | "edit"> & Partial<Pick<BridgeClient, "editKeepalive">>,
  handlers: BridgeSyncHandlers,
) {
  let revision: number | null = null;
  let synced: string | null = null;
  let local: { input: TaxReturnInputDraft; json: string; valid: boolean } | null = null;
  let inFlight: string | null = null;
  let rejected: string | null = null;
  let flushed: { revision: number; json: string } | null = null;
  let stopped = false;
  let failures = 0;
  let shown: string | null = null;
  let generation = 0;
  let remoteSeen: number | null = null;
  let polling = false;
  const notify = (message: string | null) => {
    if (message === shown) return;
    shown = message;
    handlers.onNotice?.(message);
  };
  const lose = () => {
    if (stopped) return;
    stopped = true;
    handlers.onLost?.();
  };
  let chain: Promise<void> = Promise.resolve();
  const enqueue = (task: () => Promise<void>) => {
    chain = chain
      .then(async () => {
        if (stopped) return;
        await task();
        if (!stopped) failures = 0;
      })
      .catch(() => {
        failures += 1;
        if (stopped || failures < MAX_FAILURES) return;
        lose();
      });
    return chain;
  };
  const accept = (input: TaxReturnInputDraft, next: number) => {
    const first = revision === null;
    generation += 1;
    revision = next;
    remoteSeen = next;
    synced = canonicalJson(input);
    local = null;
    rejected = null;
    flushed = null;
    handlers.onRemote(input, next, first);
  };
  const dirty = () => revision !== null && local !== null && local.json !== synced;
  const pushable = () => dirty() && local?.valid === true && local.json !== rejected;
  const readRemote = async (allowOverwrite: boolean) => {
    const read = await client.read(allowOverwrite ? undefined : (revision ?? undefined));
    const overwritable = allowOverwrite || !dirty() || (local !== null && local.json === rejected);
    if (stopped || !read.changed || !overwritable) return;
    if (!allowOverwrite) notify(null);
    accept(read.input, read.revision);
  };
  const rebase = (sent: { input: TaxReturnInputDraft }, merged: TaxReturnInputDraft, next: number) => {
    const typed = local;
    if (typed === null) return;
    const rebased = mergeInputs(sent.input, merged, typed.input);
    if (!rebased.ok) {
      notify(BRIDGE_CLASH_NOTICE);
      return accept(merged, next);
    }
    generation += 1;
    local = { input: rebased.input, json: canonicalJson(rebased.input), valid: isDraft(rebased.input) };
    handlers.onRemote(rebased.input, next, false);
  };
  const push = async () => {
    if (stopped || revision === null || local === null || !pushable()) return;
    const sent = local;
    inFlight = sent.json;
    let edit: Awaited<ReturnType<BridgeClient["edit"]>>;
    try {
      edit = await client.edit(revision, sent.input);
    } finally {
      inFlight = null;
    }
    if (stopped) return;
    if (edit.ok) {
      const merged = canonicalJson(edit.input);
      notify(null);
      flushed = null;
      if (local?.json === sent.json) {
        if (merged !== sent.json) return accept(edit.input, edit.revision);
        revision = edit.revision;
        synced = sent.json;
        return;
      }
      revision = edit.revision;
      synced = merged;
      if (merged !== sent.json) rebase(sent, edit.input, edit.revision);
      return;
    }
    if (edit.conflict && !edit.clash) return;
    if (edit.conflict) {
      notify(BRIDGE_CLASH_NOTICE);
      return readRemote(true);
    }
    if (edit.unauthorized === true) {
      lose();
      return;
    }
    if (edit.rejected === true) {
      if (local?.json === sent.json) rejected = sent.json;
      handlers.onError(edit.error);
      return;
    }
    throw new Error(edit.error);
  };
  return {
    noteLocal(input: TaxReturnInputDraft, valid: boolean, seen = generation): void {
      if (seen !== generation) return;
      const json = canonicalJson(input);
      if (flushed !== null && flushed.json !== json) flushed = null;
      local = { input, json, valid };
    },
    poll(): Promise<void> {
      if (polling) return chain;
      polling = true;
      return enqueue(async () => {
        try {
          if (pushable()) return await push();
          const heldEdit = dirty() && local !== null && local.json !== rejected;
          if (!heldEdit) return await readRemote(false);
          const read = await client.read(Math.max(remoteSeen ?? 0, revision ?? 0) || undefined);
          if (stopped || !read.changed) return;
          remoteSeen = read.revision;
          notify(BRIDGE_HELD_NOTICE);
        } finally {
          polling = false;
        }
      });
    },
    pushLocal(input: TaxReturnInputDraft, seen = generation): Promise<void> {
      if (seen !== generation) return chain;
      const json = canonicalJson(input);
      if (flushed !== null && flushed.json !== json) flushed = null;
      local = { input, json, valid: true };
      return enqueue(push);
    },
    flushUnload(): boolean {
      if (stopped || !pushable() || revision === null || local === null) return false;
      if (flushed !== null && flushed.revision === revision && flushed.json === local.json) return true;
      if (!client.editKeepalive) return false;
      const sent = client.editKeepalive(revision, local.input);
      if (sent) flushed = { revision, json: local.json };
      return sent;
    },
    needsUnloadWarning(): boolean {
      if (!stopped && inFlight !== null && inFlight !== local?.json) return true;
      if (stopped || !dirty() || revision === null || local === null) return false;
      if (!local.valid || local.json === rejected) return true;
      if (!client.editKeepalive) return true;
      return serializedByteLength(JSON.stringify({ baseRevision: revision, input: local.input })) > MAX_KEEPALIVE_BODY_BYTES;
    },
    generation: () => generation,
    revision: () => revision,
    stop() {
      stopped = true;
    },
  };
}
