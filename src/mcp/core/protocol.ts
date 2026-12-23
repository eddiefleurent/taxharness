export type JsonRpcId = string | number | null;
export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}
export interface JsonRpcSuccessResponse {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result: unknown;
}
export interface JsonRpcErrorResponse {
  jsonrpc: "2.0";
  id: JsonRpcId;
  error: JsonRpcError;
}
export type JsonRpcResponse = JsonRpcSuccessResponse | JsonRpcErrorResponse;

export const PARSE_ERROR = -32700;
export const INVALID_REQUEST = -32600;
export const METHOD_NOT_FOUND = -32601;
export const INVALID_PARAMS = -32602;
export const INTERNAL_ERROR = -32603;
export const INVALID_HEADER = -32020;
export const UNSUPPORTED_PROTOCOL_VERSION = -32022;

export const SUPPORTED_PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"] as const;
export type McpProtocolVersion = (typeof SUPPORTED_PROTOCOL_VERSIONS)[number];
export const DEFAULT_PROTOCOL_VERSION: McpProtocolVersion = "2025-11-25";
export const MCP_PROTOCOL_VERSION_META = "io.modelcontextprotocol/protocolVersion";
export const MCP_SERVER_INFO_META = "io.modelcontextprotocol/serverInfo";

export function isSupportedProtocolVersion(value: unknown): value is McpProtocolVersion {
  return typeof value === "string" && SUPPORTED_PROTOCOL_VERSIONS.some((version) => version === value);
}

interface McpIcon {
  src: string;
  mimeType?: string;
  sizes?: string[];
  theme?: "light" | "dark";
}

export interface McpServerInfo {
  name: string;
  title?: string;
  version: string;
  description?: string;
  websiteUrl?: string;
  icons?: McpIcon[];
}

export interface McpToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
  title?: string;
}

export interface McpToolDefinition {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations: McpToolAnnotations;
  icons?: McpIcon[];
}

export interface McpToolCallResult {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface McpResource {
  uri: string;
  name: string;
  title?: string;
  description?: string;
  mimeType: string;
  icons?: McpIcon[];
}

export interface McpResourceContent {
  uri: string;
  mimeType: string;
  text: string;
}

interface McpPromptArgument {
  name: string;
  description?: string;
  required?: boolean;
}

export interface McpPrompt {
  name: string;
  title?: string;
  description?: string;
  arguments?: McpPromptArgument[];
  icons?: McpIcon[];
}

export interface McpPromptMessage {
  role: "user" | "assistant";
  content: { type: "text"; text: string };
}
