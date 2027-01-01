import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { parseReturnJson } from "../../security/json-guard.js";
import { isRecord } from "../../workspace/fs-safe.js";
import { LOCAL_STDIO_MAX_FILE_BYTES } from "../../workspace/local-limits.js";
import { sanitizeStoreError, WorkspaceBusyError } from "../../workspace/lock.js";
import { readHead, resolveWorkspaceRef, withWorkspaceReadRecovery } from "../../workspace/store.js";
import type { McpToolCallResult } from "../core/protocol.js";
import { editWorkspace } from "../workspace/merge.js";
import { dispatchWorkspaceTool, loadWorkspace } from "../workspace/tools.js";

const BRIDGE_HOST = "127.0.0.1";
const BRIDGE_FRAGMENT_KEY = "taxharness-bridge";
const DEFAULT_UI_ORIGINS = ["http://127.0.0.1:8787", "http://localhost:8787", "http://127.0.0.1:5173", "http://localhost:5173"];
const MAX_BODY_BYTES = LOCAL_STDIO_MAX_FILE_BYTES + 1024 * 1024;
const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);
const BASE_HEADERS: ReadonlyArray<readonly [string, string]> = [
  ["Cache-Control", "no-store"],
  ["X-Content-Type-Options", "nosniff"],
  ["Referrer-Policy", "no-referrer"],
  ["Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'"],
  ["Vary", "Origin"],
];

interface UiBridgeOptions {
  workspace: unknown;
  root: string;
  host?: unknown;
  port?: unknown;
  origins?: readonly string[];
  token?: string;
  now?: () => string;
  onError?: (error: Error) => void;
}

export interface UiBridge {
  workspace: string;
  dir: string;
  url: string;
  port: number;
  token: string;
  origins: readonly string[];
  close(): Promise<void>;
}

export function normalizeUiOrigin(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 200) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" || !LOOPBACK_HOSTNAMES.has(url.hostname) || url.username || url.password) return null;
  if (url.pathname !== "/" || url.search || url.hash || raw.replace(/\/$/, "") !== url.origin) return null;
  return url.origin;
}

export function configuredUiOrigins(extra: unknown = process.env.TAXHARNESS_UI_BRIDGE_ORIGINS): string[] {
  const listed = typeof extra === "string" ? extra.split(",").map((item) => item.trim()) : [];
  const origins = new Set(DEFAULT_UI_ORIGINS);
  for (const item of listed) {
    const origin = normalizeUiOrigin(item);
    if (origin) origins.add(origin);
  }
  return [...origins];
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  for (const [name, value] of BASE_HEADERS) res.setHeader(name, value);
  for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
  if (status === 204) {
    res.writeHead(204).end();
    return;
  }
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(body));
}

function withoutLocalPath(body: unknown): unknown {
  if (typeof body !== "object" || body === null || Array.isArray(body) || !("path" in body)) return body;
  const { path: _path, ...rest } = body;
  return rest;
}

function readBody(req: IncomingMessage): Promise<{ ok: true; value: unknown } | { ok: false; status: number; error: string }> {
  return new Promise((resolveBody) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (result: { ok: true; value: unknown } | { ok: false; status: number; error: string }) => {
      if (done) return;
      done = true;
      resolveBody(result);
    };
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        chunks.length = 0;
        req.pause();
        finish({ ok: false, status: 413, error: "Request body too large." });
        return;
      }
      chunks.push(chunk);
    });
    req.on("error", () => finish({ ok: false, status: 400, error: "Request body could not be read." }));
    req.on("close", () => {
      chunks.length = 0;
      finish({ ok: false, status: 400, error: "Request body was not completed." });
    });
    req.on("end", () => {
      try {
        finish({
          ok: true,
          value: parseReturnJson(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)), MAX_BODY_BYTES),
        });
      } catch {
        finish({ ok: false, status: 400, error: "Request body must be JSON." });
      }
    });
  });
}

function fromToolResult(result: McpToolCallResult): { status: number; body: Record<string, unknown> } {
  const text = result.content[0]?.type === "text" ? result.content[0].text : "{}";
  const body: unknown = JSON.parse(text);
  if (!isRecord(body)) throw new Error("Invalid workspace response.");
  if (!result.isError) return { status: 200, body };
  const status = body.conflict === true ? 409 : body.busy === true ? 503 : body.storage === true ? 500 : 400;
  return { status, body };
}

type Route = "read" | "edit" | "patch" | "undo" | "redo";
const ROUTES: Record<string, { method: "GET" | "POST"; route: Route }> = {
  "/v1/workspace": { method: "GET", route: "read" },
  "/v1/workspace/edit": { method: "POST", route: "edit" },
  "/v1/workspace/patch": { method: "POST", route: "patch" },
  "/v1/workspace/undo": { method: "POST", route: "undo" },
  "/v1/workspace/redo": { method: "POST", route: "redo" },
};

function hostAllowed(host: string | undefined, port: number): boolean {
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

async function runRoute(route: Route, url: URL, body: Record<string, unknown>, workspace: string, options: UiBridgeOptions) {
  const tool = {
    root: options.root,
    fullAccountIds: true,
    mutationResponse: "legacy" as const,
    ...(options.now ? { now: options.now } : {}),
  };
  if (route === "read") {
    const after = url.searchParams.get("after");
    if (after !== null) {
      const ref = resolveWorkspaceRef(workspace, options.root);
      const head = ref.ok ? withWorkspaceReadRecovery(ref.value, () => readHead(ref.value)) : null;
      if (ref.ok && head?.ok && Number(after) === head.value.head)
        return { status: 200, body: { workspace: ref.value.id, changed: false, revision: head.value.head } };
    }
    const status = fromToolResult(
      await dispatchWorkspaceTool("taxharness_workspace_status", { workspace, includeInput: true, historyLimit: 5 }, tool),
    );
    return status.status === 200 ? { status: 200, body: { changed: true, ...status.body } } : status;
  }
  if (route === "edit") return fromToolResult(editWorkspace(workspace, body, options.root, options.now));
  const name =
    route === "patch" ? "taxharness_workspace_patch" : route === "undo" ? "taxharness_workspace_undo" : "taxharness_workspace_redo";
  return fromToolResult(await dispatchWorkspaceTool(name, { ...body, workspace }, tool));
}

export async function startUiBridge(options: UiBridgeOptions): Promise<{ ok: true; bridge: UiBridge } | { ok: false; error: string }> {
  const host = options.host ?? BRIDGE_HOST;
  if (host !== BRIDGE_HOST) return { ok: false, error: "The UI bridge only binds 127.0.0.1." };
  const port = options.port ?? 0;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 0 || port > 65535 || port === 80)
    return { ok: false, error: "port must be 0 or an integer from 1 to 65535 other than 80." };
  const loaded = loadWorkspace(options.workspace, options.root);
  if (!loaded.ok) return { ok: false, error: loaded.error };
  const workspace = loaded.loaded.ref.dir;
  const origins = new Set((options.origins ?? configuredUiOrigins()).map(normalizeUiOrigin).filter((origin) => origin !== null));
  const token = options.token ?? randomBytes(32).toString("base64url");
  const tokenDigest = digest(`Bearer ${token}`);
  let boundPort = 0;
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    if (!hostAllowed(req.headers.host, boundPort)) return send(res, 403, { error: "Host not allowed." });
    const origin = req.headers.origin;
    const cors: Record<string, string> = {};
    if (origin !== undefined) {
      if (!origins.has(origin)) return send(res, 403, { error: "Origin not allowed." });
      cors["Access-Control-Allow-Origin"] = origin;
    }
    if (req.method === "OPTIONS") {
      if (origin === undefined) return send(res, 403, { error: "Origin required." });
      cors["Access-Control-Allow-Methods"] = "GET, POST";
      cors["Access-Control-Allow-Headers"] = "authorization, content-type";
      cors["Access-Control-Max-Age"] = "600";
      if (req.headers["access-control-request-private-network"] === "true") cors["Access-Control-Allow-Private-Network"] = "true";
      return send(res, 204, null, cors);
    }
    const auth = req.headers.authorization;
    if (typeof auth !== "string" || !timingSafeEqual(digest(auth), tokenDigest))
      return send(res, 401, { error: "Unauthorized." }, { ...cors, "WWW-Authenticate": "Bearer" });
    const url = new URL(req.url ?? "/", `http://${BRIDGE_HOST}`);
    const entry = ROUTES[url.pathname];
    if (!entry) return send(res, 404, { error: "Not found." }, cors);
    if (req.method !== entry.method) return send(res, 405, { error: "Method not allowed." }, { ...cors, Allow: entry.method });
    let body: Record<string, unknown> = {};
    if (entry.method === "POST") {
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? ""))
        return send(res, 415, { error: "Content-Type must be application/json." }, cors);
      const parsed = await readBody(req);
      if (!parsed.ok && parsed.status === 413) {
        res.once("finish", () => req.destroy());
        return send(res, 413, { error: parsed.error }, { ...cors, Connection: "close" });
      }
      if (!parsed.ok) return send(res, parsed.status, { error: parsed.error }, cors);
      if (!isRecord(parsed.value)) return send(res, 400, { error: "Request body must be a JSON object." }, cors);
      body = parsed.value;
    }
    const outcome = await runRoute(entry.route, url, body, workspace, options).catch((err: unknown) => ({
      status: err instanceof WorkspaceBusyError ? 503 : 500,
      body: { error: sanitizeStoreError(err) },
    }));
    return send(res, outcome.status, withoutLocalPath(outcome.body), outcome.status === 503 ? { ...cors, "Retry-After": "1" } : cors);
  };
  const server: Server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) send(res, 500, { error: "Bridge request failed." });
      else res.destroy();
    });
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 2_000;
  const listened = await new Promise<boolean>((resolveListen) => {
    server.once("error", () => resolveListen(false));
    server.listen({ host: BRIDGE_HOST, port, exclusive: true }, () => resolveListen(true));
  });
  const address = server.address();
  if (!listened || !address || typeof address === "string" || address.address !== BRIDGE_HOST) {
    if (listened) server.close(() => undefined);
    return { ok: false, error: "Could not bind the UI bridge on 127.0.0.1." };
  }
  boundPort = address.port;
  server.on("error", (error: Error) => {
    if (options.onError) {
      options.onError(error);
      return;
    }
    process.stderr.write("TaxHarness UI bridge server error.\n");
  });
  server.unref();
  server.on("connection", (socket) => socket.unref());
  const close = () =>
    new Promise<void>((resolveClose) => {
      server.closeAllConnections();
      server.close(() => resolveClose());
    });
  return {
    ok: true,
    bridge: {
      workspace: loaded.loaded.ref.id,
      dir: workspace,
      url: `http://${BRIDGE_HOST}:${boundPort}`,
      port: boundPort,
      token,
      origins: [...origins],
      close,
    },
  };
}

export function bridgeLaunchUrl(bridge: UiBridge, uiOrigin: string): string {
  const payload = Buffer.from(JSON.stringify({ url: bridge.url, token: bridge.token, workspace: bridge.workspace.slice(0, 64) })).toString(
    "base64url",
  );
  return `${uiOrigin}/#${BRIDGE_FRAGMENT_KEY}=${payload}`;
}
