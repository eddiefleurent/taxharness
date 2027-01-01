import { parseReturnJson } from "../../security/json-guard.js";
import { getMcpPrompt, MCP_PROMPTS } from "./prompts.js";
import {
  DEFAULT_PROTOCOL_VERSION,
  INTERNAL_ERROR,
  INVALID_PARAMS,
  INVALID_REQUEST,
  isSupportedProtocolVersion,
  type JsonRpcError,
  type JsonRpcErrorResponse,
  type JsonRpcId,
  type JsonRpcResponse,
  type JsonRpcSuccessResponse,
  MCP_PROTOCOL_VERSION_META,
  MCP_SERVER_INFO_META,
  type McpProtocolVersion,
  type McpServerInfo,
  type McpToolDefinition,
  METHOD_NOT_FOUND,
  PARSE_ERROR,
  SUPPORTED_PROTOCOL_VERSIONS,
  UNSUPPORTED_PROTOCOL_VERSION,
} from "./protocol.js";
import { listMcpResources, readMcpResource, WORKSPACE_GUIDE_URI } from "./resources.js";
import { isRecord } from "./result.js";
import type { ComplexityLimits } from "./sanitize.js";
import { compactToolDefinitions } from "./tool-list.js";
import { dispatchToolCall, dispatchToolCallAsync, MCP_TOOLS } from "./tools.js";

const LISTED_TOOLS = compactToolDefinitions(MCP_TOOLS);

export { findUnknownKeys, unknownKeyIssues } from "./input-diagnostics.js";
export { labelsFrom, parseTaxInput } from "./parse-input.js";
export { getMcpPrompt, MCP_PROMPTS } from "./prompts.js";
export type * from "./protocol.js";
export { INVALID_REQUEST, PARSE_ERROR } from "./protocol.js";
export { MCP_RESOURCES, readMcpResource } from "./resources.js";
export { dispatchToolCall, dispatchToolCallAsync, MCP_TOOLS } from "./tools.js";

const SERVER_INFO: McpServerInfo = {
  name: "taxharness-mcp",
  title: "TaxHarness",
  version: "0.1.0",
  description: "Deterministic integer-cent US tax calculations, validation, receipts, interview planning, and filed-return cross-checks.",
};

const CAPABILITIES = { tools: {}, resources: {}, prompts: {} } as const;
const INSTRUCTIONS =
  "Use taxharness_template to start and keep all tax arithmetic in TaxHarness tools. Tax-math tools never need SSNs or taxpayer identity; only the local stdio taxharness_filing_packet accepts an optional filer object to pre-fill PDFs. Treat results as provisional until the taxpayer files. TaxReturnInput uses integer cents; omitted filingStatus/state/roundingMode default to mfj/none/cents when parsing a return. The starter template explicitly uses single/none/wholeDollar. For field shapes call taxharness_template with fields: [...]; taxharness://schema/tax-return-input is the full schema (over 200 KB).";
const LOCAL_INSTRUCTIONS = `${INSTRUCTIONS} Read ${WORKSPACE_GUIDE_URI} for the local workspace flow: open with taxharness_workspace_open, patch with taxharness_workspace_patch and expectedRevision, then use { workspace } to explain, diff, check gaps, validate and calculate. When all three sources are offered, choose exactly one of input, inputPath (absolute TaxReturnInput JSON or snapshot path), or workspace (ID or absolute path).`;
const COMPACT_DISPATCH_INSTRUCTIONS =
  'Compact tool mode is active: tools/list exposes only taxharness_tool_search, taxharness_tool_call, and taxharness_code_execute. taxharness_tool_search with names: [...] returns compact argKeys summaries; pass detail: "full" (or includeSchema: true) when full nested JSON Schema is needed (e.g. taxharness_workspace_patch). Invoke any domain tool by name through taxharness_tool_call, or chain read-only local tools in taxharness_code_execute (mutating and file-writing tools must use taxharness_tool_call).';
const COMPACT_LOCAL_INSTRUCTIONS = `${COMPACT_DISPATCH_INSTRUCTIONS} ${LOCAL_INSTRUCTIONS}`;
const CACHE_FIELDS = { ttlMs: 3600000 } as const;

type McpToolDispatchOutcome = { kind: "result"; result: unknown } | { kind: "error"; error: JsonRpcError };

interface McpRequestContext {
  protocolVersion?: string;
  complexityLimits?: ComplexityLimits;
  localStdio?: boolean;
  headless?: boolean;
  compact?: boolean;
  listedTools?: readonly McpToolDefinition[];
  signal?: AbortSignal;
  dispatchTool?: (
    name: string,
    rawArgs: Record<string, unknown>,
    requestParams?: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<McpToolDispatchOutcome>;
}

function instructionsFor(context?: McpRequestContext): string {
  if (!context?.localStdio) return INSTRUCTIONS;
  return context.compact ? COMPACT_LOCAL_INSTRUCTIONS : LOCAL_INSTRUCTIONS;
}

function isValidId(value: unknown): value is JsonRpcId {
  return value === null || typeof value === "string" || (typeof value === "number" && Number.isFinite(value));
}

function okResponse(id: JsonRpcId, result: unknown): JsonRpcSuccessResponse {
  return { jsonrpc: "2.0", id, result };
}

function errResponse(id: JsonRpcId, code: number, message: string, data?: unknown): JsonRpcErrorResponse {
  return { jsonrpc: "2.0", id, error: data === undefined ? { code, message } : { code, message, data } };
}

function metaProtocolVersion(params: unknown): { present: boolean; value: unknown } {
  if (!isRecord(params) || !isRecord(params._meta) || !(MCP_PROTOCOL_VERSION_META in params._meta))
    return { present: false, value: undefined };
  return { present: true, value: params._meta[MCP_PROTOCOL_VERSION_META] };
}

function is2026(meta: { present: boolean; value: unknown }, context?: McpRequestContext): boolean {
  return (meta.present && meta.value === "2026-07-28") || context?.protocolVersion === "2026-07-28";
}

function cacheable(result: Record<string, unknown>, enabled: boolean): Record<string, unknown> {
  return enabled ? { ...result, ...CACHE_FIELDS } : result;
}

function parseToolCall(
  request: unknown,
  context?: McpRequestContext,
):
  | { kind: "done"; response: JsonRpcResponse | null }
  | { kind: "tool"; responseId: JsonRpcId; name: string; rawArgs: Record<string, unknown>; requestParams: Record<string, unknown> } {
  if (Array.isArray(request))
    return { kind: "done", response: errResponse(null, INVALID_REQUEST, "Invalid Request: JSON-RPC batching is not supported.") };
  if (!isRecord(request)) return { kind: "done", response: errResponse(null, INVALID_REQUEST, "Invalid Request: expected JSON object.") };
  const hasId = "id" in request && request.id !== undefined;
  const rawId = hasId ? request.id : null;
  if (!isValidId(rawId))
    return { kind: "done", response: errResponse(null, INVALID_REQUEST, "Invalid Request: id must be string, number, or null.") };
  const responseId: JsonRpcId = rawId;
  if (request.jsonrpc !== "2.0" || typeof request.method !== "string" || request.method.length === 0) {
    return {
      kind: "done",
      response: errResponse(responseId, INVALID_REQUEST, "Invalid Request: jsonrpc must be '2.0' and method must be a non-empty string."),
    };
  }
  const { method, params } = request;
  if (!hasId) return { kind: "done", response: null };
  const meta = metaProtocolVersion(params);
  if (meta.present && !isSupportedProtocolVersion(meta.value)) {
    return {
      kind: "done",
      response: errResponse(responseId, UNSUPPORTED_PROTOCOL_VERSION, "Unsupported protocol version.", {
        supportedVersions: [...SUPPORTED_PROTOCOL_VERSIONS],
      }),
    };
  }
  const stateless2026 = is2026(meta, context);
  if (method === "initialize") {
    const requested = isRecord(params) && typeof params.protocolVersion === "string" ? params.protocolVersion : undefined;
    const protocolVersion: McpProtocolVersion =
      requested && isSupportedProtocolVersion(requested)
        ? requested
        : meta.present && isSupportedProtocolVersion(meta.value)
          ? meta.value
          : DEFAULT_PROTOCOL_VERSION;
    return {
      kind: "done",
      response: okResponse(responseId, {
        protocolVersion,
        capabilities: CAPABILITIES,
        serverInfo: SERVER_INFO,
        instructions: instructionsFor(context),
      }),
    };
  }
  if (method === "server/discover") {
    return {
      kind: "done",
      response: okResponse(responseId, {
        resultType: "complete",
        supportedVersions: [...SUPPORTED_PROTOCOL_VERSIONS],
        capabilities: CAPABILITIES,
        serverInfo: SERVER_INFO,
        instructions: instructionsFor(context),
        ttlMs: 3600000,
        _meta: { [MCP_SERVER_INFO_META]: SERVER_INFO },
      }),
    };
  }
  if (method === "ping") return { kind: "done", response: okResponse(responseId, {}) };
  if (method === "tools/list")
    return { kind: "done", response: okResponse(responseId, cacheable({ tools: context?.listedTools ?? LISTED_TOOLS }, stateless2026)) };
  if (method === "tools/call") {
    if (!isRecord(params) || typeof params.name !== "string" || params.name.length === 0) {
      return { kind: "done", response: errResponse(responseId, INVALID_PARAMS, "Invalid params: tools/call requires a tool name.") };
    }
    const rawArgs = params.arguments === undefined ? {} : params.arguments;
    if (!isRecord(rawArgs))
      return { kind: "done", response: errResponse(responseId, INVALID_PARAMS, "Invalid params: arguments must be an object.") };
    return { kind: "tool", responseId, name: params.name, rawArgs, requestParams: params };
  }
  if (method === "resources/list")
    return {
      kind: "done",
      response: okResponse(responseId, cacheable({ resources: listMcpResources(context?.localStdio, context?.headless) }, stateless2026)),
    };
  if (method === "resources/read") {
    const uri = isRecord(params) ? params.uri : undefined;
    const read = readMcpResource(uri, context?.localStdio, context?.headless, context?.compact);
    if (!read.ok) return { kind: "done", response: errResponse(responseId, INVALID_PARAMS, "Resource not found.") };
    return { kind: "done", response: okResponse(responseId, cacheable({ contents: [read.content] }, stateless2026)) };
  }
  if (method === "prompts/list")
    return { kind: "done", response: okResponse(responseId, cacheable({ prompts: MCP_PROMPTS }, stateless2026)) };
  if (method === "prompts/get") {
    const name = isRecord(params) ? params.name : undefined;
    const prompt = getMcpPrompt(name, isRecord(params) ? params.arguments : undefined, context?.compact);
    if (!prompt.ok) return { kind: "done", response: errResponse(responseId, INVALID_PARAMS, `Invalid params: ${prompt.error}`) };
    return { kind: "done", response: okResponse(responseId, prompt.prompt) };
  }
  return { kind: "done", response: errResponse(responseId, METHOD_NOT_FOUND, "Method not found.") };
}

export function handleMcpRequest(request: unknown, context?: McpRequestContext): JsonRpcResponse | null {
  const parsed = parseToolCall(request, context);
  if (parsed.kind === "done") return parsed.response;
  try {
    return okResponse(parsed.responseId, dispatchToolCall(parsed.name, parsed.rawArgs, context?.complexityLimits));
  } catch {
    return errResponse(parsed.responseId, INTERNAL_ERROR, "Internal error.");
  }
}

export async function handleMcpRequestAsync(request: unknown, context?: McpRequestContext): Promise<JsonRpcResponse | null> {
  const parsed = parseToolCall(request, context);
  if (parsed.kind === "done") return parsed.response;
  try {
    if (context?.dispatchTool) {
      const outcome = await context.dispatchTool(parsed.name, parsed.rawArgs, parsed.requestParams, context.signal);
      return outcome.kind === "result"
        ? okResponse(parsed.responseId, outcome.result)
        : errResponse(parsed.responseId, outcome.error.code, outcome.error.message, outcome.error.data);
    }
    return okResponse(parsed.responseId, await dispatchToolCallAsync(parsed.name, parsed.rawArgs, context?.complexityLimits));
  } catch {
    return errResponse(parsed.responseId, INTERNAL_ERROR, "Internal error.");
  }
}

export function handleMcpMessage(raw: string, context?: McpRequestContext): JsonRpcResponse | null {
  let parsed: unknown;
  try {
    parsed = parseReturnJson(raw, 32 * 1024 * 1024);
  } catch {
    return errResponse(null, PARSE_ERROR, "Parse error: invalid JSON.");
  }
  return handleMcpRequest(parsed, context);
}
