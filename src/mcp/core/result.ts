import { isRecord } from "../../tax/core/guards.js";
import type { McpToolCallResult, McpToolDefinition } from "./protocol.js";

export { isRecord };

export function toolResult(payload: unknown, isError = false): McpToolCallResult {
  const result: McpToolCallResult = { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
  if (!isError && isRecord(payload)) result.structuredContent = payload;
  if (isError) result.isError = true;
  return result;
}

export function unexpectedArgument(tool: McpToolDefinition, args: Record<string, unknown>): McpToolCallResult | null {
  const properties = isRecord(tool.inputSchema.properties) ? tool.inputSchema.properties : {};
  if (Object.keys(args).every((key) => Object.hasOwn(properties, key))) return null;
  const allowed = Object.keys(properties);
  const detail = allowed.length === 0 ? ": this tool takes no arguments." : `. Allowed arguments: ${allowed.join(", ")}.`;
  return toolResult({ error: `Unexpected tool argument for ${tool.name}${detail}` }, true);
}
