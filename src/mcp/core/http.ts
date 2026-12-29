import { type Context, Hono } from "hono";
import { parseReturnJson } from "../../security/json-guard.js";
import { isRecord } from "../../tax/core/guards.js";
import {
  DEFAULT_PROTOCOL_VERSION,
  INVALID_HEADER,
  INVALID_REQUEST,
  isSupportedProtocolVersion,
  type JsonRpcId,
  type JsonRpcResponse,
  MCP_PROTOCOL_VERSION_META,
  PARSE_ERROR,
  SUPPORTED_PROTOCOL_VERSIONS,
  UNSUPPORTED_PROTOCOL_VERSION,
} from "./protocol.js";
import { handleMcpRequestAsync } from "./server.js";

const MCP_BODY_MAX_BYTES = 512 * 1024;

function normalizeOrigin(raw: string | undefined | null): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

function validatedOrigin(c: Context): { allowed: boolean; origin: string | null } {
  const raw = c.req.header("Origin") ?? c.req.raw.headers.get("origin");
  if (raw === null || raw === undefined) return { allowed: true, origin: null };
  const normalized = normalizeOrigin(raw);
  if (normalized === null || raw !== normalized) return { allowed: false, origin: null };
  return normalized === normalizeOrigin(c.req.url) ? { allowed: true, origin: normalized } : { allowed: false, origin: null };
}

function corsHeaders(origin: string | null): Record<string, string> {
  if (!origin) return {};
  return { "Access-Control-Allow-Origin": origin, Vary: "Origin", "Access-Control-Expose-Headers": "MCP-Protocol-Version" };
}

function jsonError(status: number, body: Record<string, unknown>, origin: string | null, extra: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { ...corsHeaders(origin), "Cache-Control": "no-store", ...extra } });
}

function acceptAllowsJson(accept: string | undefined): boolean {
  if (accept === undefined || accept.trim() === "") return true;
  return accept
    .split(",")
    .map((part) => (part.split(";")[0] ?? "").trim().toLowerCase())
    .some((media) => media === "application/json" || media === "application/*" || media === "*/*");
}

function mediaTypeEssence(contentType: string): string {
  return (contentType.split(";")[0] ?? "").trim().toLowerCase();
}

function hasNonUtf8Charset(contentType: string): boolean {
  for (const part of contentType.split(";").slice(1)) {
    const match = /^\s*charset\s*=\s*"?([^";]+)"?\s*$/i.exec(part);
    if (match) {
      const charset = (match[1] ?? "").trim().toLowerCase();
      if (charset !== "utf-8" && charset !== "utf8") return true;
    }
  }
  return false;
}

async function readBoundedBytes(req: Request, maxBytes: number): Promise<Uint8Array | null> {
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function jsonRpcError(status: number, id: JsonRpcId, code: number, message: string, origin: string | null, data?: unknown): Response {
  const error = data === undefined ? { code, message } : { code, message, data };
  return Response.json(
    { jsonrpc: "2.0", id, error },
    { status, headers: { ...corsHeaders(origin), "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8" } },
  );
}

function parsedId(parsed: unknown): JsonRpcId {
  return isRecord(parsed) && (typeof parsed.id === "string" || typeof parsed.id === "number" || parsed.id === null) ? parsed.id : null;
}

function metaVersion(parsed: unknown): unknown {
  if (!isRecord(parsed) || !isRecord(parsed.params) || !isRecord(parsed.params._meta)) return undefined;
  return parsed.params._meta[MCP_PROTOCOL_VERSION_META];
}

function responseProtocolVersion(c: Context, response: JsonRpcResponse, bodyVersion: unknown): string {
  if ("result" in response && isRecord(response.result) && typeof response.result.protocolVersion === "string") {
    return response.result.protocolVersion;
  }
  if (isSupportedProtocolVersion(bodyVersion)) return bodyVersion;
  const header = c.req.header("MCP-Protocol-Version");
  if (isSupportedProtocolVersion(header)) return header;
  return DEFAULT_PROTOCOL_VERSION;
}

export const mcpRoutes = new Hono();

mcpRoutes.options("/", (c) => {
  const check = validatedOrigin(c);
  if (!check.allowed) return jsonError(403, { error: "forbidden" }, null);
  return new Response(null, {
    status: 204,
    headers: {
      ...corsHeaders(check.origin),
      "Cache-Control": "no-store",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Accept, MCP-Protocol-Version, Mcp-Method, Mcp-Name",
      "Access-Control-Max-Age": "600",
    },
  });
});

mcpRoutes.post("/", async (c) => {
  const check = validatedOrigin(c);
  if (!check.allowed) return jsonError(403, { error: "forbidden" }, null);
  const declared = c.req.header("Content-Length");
  if (declared !== undefined && !/^\d+$/.test(declared.trim())) {
    return jsonError(400, { error: "invalid_content_length" }, check.origin);
  }
  if (declared !== undefined && Number(declared.trim()) > MCP_BODY_MAX_BYTES) {
    return jsonError(413, { error: "payload_too_large" }, check.origin);
  }
  const contentType = c.req.header("Content-Type") ?? "";
  if (mediaTypeEssence(contentType) !== "application/json") {
    return jsonError(415, { error: "unsupported_media_type" }, check.origin);
  }
  if (hasNonUtf8Charset(contentType)) {
    return jsonError(415, { error: "unsupported_media_type" }, check.origin);
  }
  if (!acceptAllowsJson(c.req.header("Accept"))) return jsonError(406, { error: "not_acceptable" }, check.origin);
  const headerVersion = c.req.header("MCP-Protocol-Version");
  if (headerVersion !== undefined && !isSupportedProtocolVersion(headerVersion)) {
    return jsonRpcError(400, null, UNSUPPORTED_PROTOCOL_VERSION, "Unsupported protocol version.", check.origin, {
      supportedVersions: [...SUPPORTED_PROTOCOL_VERSIONS],
    });
  }
  let bytes: Uint8Array | null;
  try {
    bytes = await readBoundedBytes(c.req.raw, MCP_BODY_MAX_BYTES);
  } catch {
    return jsonRpcError(400, null, PARSE_ERROR, "Parse error: incomplete request body.", check.origin);
  }
  if (bytes === null) return jsonError(413, { error: "payload_too_large" }, check.origin);
  let rawText: string;
  try {
    rawText = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return jsonRpcError(400, null, PARSE_ERROR, "Parse error: invalid UTF-8.", check.origin);
  }
  let parsed: unknown;
  try {
    parsed = parseReturnJson(rawText, MCP_BODY_MAX_BYTES);
  } catch {
    return jsonRpcError(400, null, PARSE_ERROR, "Parse error: invalid JSON.", check.origin);
  }
  const bodyVersion = metaVersion(parsed);
  const is2026Request = headerVersion === "2026-07-28" || bodyVersion === "2026-07-28";
  if (is2026Request) {
    if (headerVersion !== "2026-07-28" || (bodyVersion !== undefined && bodyVersion !== headerVersion)) {
      return jsonRpcError(400, parsedId(parsed), INVALID_HEADER, "Invalid header: protocol version header mismatch.", check.origin);
    }
    if (isRecord(parsed) && typeof parsed.method === "string") {
      const mcpMethod = c.req.header("Mcp-Method");
      if (mcpMethod !== parsed.method) {
        return jsonRpcError(400, parsedId(parsed), INVALID_HEADER, "Invalid header: Mcp-Method must match request method.", check.origin);
      }
      const mcpName = c.req.header("Mcp-Name");
      const paramName = isRecord(parsed.params) && typeof parsed.params.name === "string" ? parsed.params.name : undefined;
      if (mcpName !== undefined && mcpName !== paramName) {
        return jsonRpcError(400, parsedId(parsed), INVALID_HEADER, "Invalid header: Mcp-Name must match target name.", check.origin);
      }
    }
  } else if (headerVersion !== undefined && bodyVersion !== undefined && bodyVersion !== headerVersion) {
    return jsonRpcError(400, parsedId(parsed), INVALID_REQUEST, "Invalid Request: protocol version mismatch.", check.origin);
  }
  const response = await handleMcpRequestAsync(parsed, {
    ...(headerVersion !== undefined ? { protocolVersion: headerVersion } : {}),
    compact: false,
  });
  if (response === null) return new Response(null, { status: 202, headers: { ...corsHeaders(check.origin), "Cache-Control": "no-store" } });
  const status = "error" in response && (response.error.code === -32700 || response.error.code === INVALID_REQUEST) ? 400 : 200;
  return Response.json(response, {
    status,
    headers: {
      ...corsHeaders(check.origin),
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
      "MCP-Protocol-Version": responseProtocolVersion(c, response, bodyVersion),
    },
  });
});

mcpRoutes.all("/", (c) => {
  const check = validatedOrigin(c);
  if (!check.allowed) return jsonError(403, { error: "forbidden" }, null);
  return jsonError(405, { error: "method_not_allowed" }, check.origin, { Allow: "POST, OPTIONS" });
});
