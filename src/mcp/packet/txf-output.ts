import { errorCode } from "../../workspace/fs-safe.js";
import { LOCAL_COMPLEXITY_LIMITS } from "../../workspace/local-limits.js";
import type { McpToolCallResult, McpToolDefinition } from "../core/protocol.js";
import { isRecord, toolResult } from "../core/result.js";
import { dispatchToolCall } from "../core/tools.js";
import { validateLocalFilePath, writeBytesExclusive } from "../io/local-fs.js";

export function withLocalOutputPathSchema(tool: McpToolDefinition): McpToolDefinition {
  if (tool.name !== "taxharness_txf") return tool;
  const schema = tool.inputSchema;
  const properties = isRecord(schema.properties) ? schema.properties : {};
  return {
    ...tool,
    description: `${tool.description}; absolute outputPath writes a local non-anonymized file and omits inline txf`,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    inputSchema: { ...schema, properties: { ...properties, outputPath: { type: "string" } } },
  };
}

function writeError(err: unknown): string {
  const code = errorCode(err);
  if (code === "EEXIST") return "Output file already exists at outputPath; refusing to overwrite.";
  if (code === "ENOENT") return "Parent directory does not exist for outputPath.";
  if (code === "ELOOP") return "Symlink rejected while writing TXF outputPath.";
  if (code === "EACCES" || code === "EPERM") return "Permission denied writing TXF outputPath.";
  return "Failed to write TXF outputPath.";
}

export function dispatchLocalTxfWithOutputPath(rawArgs: Record<string, unknown>): McpToolCallResult {
  const { outputPath, ...args } = rawArgs;
  const checked = validateLocalFilePath(outputPath, "outputPath");
  if (!checked.ok) return toolResult({ error: checked.error }, true);
  const result = dispatchToolCall("taxharness_txf", args, LOCAL_COMPLEXITY_LIMITS, { txfInput: "local-file" });
  if (result.isError || !isRecord(result.structuredContent)) return result;
  const txf = result.structuredContent.txf;
  if (typeof txf !== "string") return toolResult({ error: "TXF export did not produce a file body." }, true);
  const bytes = new TextEncoder().encode(txf);
  try {
    writeBytesExclusive(checked.path, bytes);
  } catch (err) {
    return toolResult({ error: writeError(err) }, true);
  }
  const responsePayload = { ...result.structuredContent };
  delete responsePayload.txf;
  return toolResult({ ...responsePayload, path: checked.path, bytes: bytes.byteLength });
}
