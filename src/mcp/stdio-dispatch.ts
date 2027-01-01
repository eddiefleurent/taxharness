import { LOCAL_COMPLEXITY_LIMITS } from "../workspace/local-limits.js";
import { sanitizeStoreError, storeErrorFlags, WorkspaceBusyError, WorkspaceConflictError } from "../workspace/lock.js";
import { dispatchUiBridgeTool, UI_BRIDGE_TOOL_NAMES } from "./bridge/tools.js";
import { INTERNAL_ERROR, type JsonRpcError, type McpToolDefinition } from "./core/protocol.js";
import { handleMcpRequest } from "./core/server.js";
import { unknownTaxharnessToolError } from "./core/unknown-tool.js";
import { dispatchLocalIngestFiles, LOCAL_INGEST_TOOL } from "./ingest/tool.js";
import { validateStdioToolArgs } from "./io/stdio-envelope.js";
import { dispatchLocalFilingPacket, LOCAL_FILING_PACKET_TOOL } from "./packet/filing-packet.js";
import { dispatchLocalTxfWithOutputPath } from "./packet/txf-output.js";
import { dispatchLocalReasoningTool, REASONING_TOOL_NAMES } from "./reasoning/reasoning.js";
import { createStagedSubmit } from "./submit/batch.js";
import { dispatchLocalSubmitExtraction, LOCAL_SUBMIT_EXTRACTION_TOOL } from "./submit/extraction.js";
import { dispatchLocalInterview, dispatchWorkspaceTool, resolveLocalToolArgs, WORKSPACE_TOOL_NAMES } from "./workspace/tools.js";

export type StdioToolOutcome = { kind: "result"; result: unknown } | { kind: "error"; error: JsonRpcError };
export type StdioToolDispatcher = (
  name: string,
  rawArgs: Record<string, unknown>,
  requestParams?: Record<string, unknown>,
  signal?: AbortSignal,
) => Promise<StdioToolOutcome>;

function toolFailure(error: string, extra?: Record<string, unknown>) {
  return { content: [{ type: "text" as const, text: JSON.stringify({ error, ...extra }) }], isError: true };
}

export function translateStdioStoreError(err: unknown, fallback: string) {
  if (err instanceof WorkspaceBusyError || err instanceof WorkspaceConflictError) {
    return toolFailure(sanitizeStoreError(err), storeErrorFlags(err));
  }
  return toolFailure(fallback);
}

const done = (result: unknown): StdioToolOutcome => ({ kind: "result", result });

const LOCAL_FILE_TOOLS = new Set([LOCAL_FILING_PACKET_TOOL.name, LOCAL_INGEST_TOOL.name, LOCAL_SUBMIT_EXTRACTION_TOOL.name]);

export function createStdioToolDispatcher(headless: boolean, tools: ReadonlyMap<string, McpToolDefinition>): StdioToolDispatcher {
  const stagedSubmit = createStagedSubmit();
  const viaCore = (name: string, args: Record<string, unknown>, requestParams?: Record<string, unknown>): StdioToolOutcome => {
    const response = handleMcpRequest(
      { jsonrpc: "2.0", id: 0, method: "tools/call", params: { ...requestParams, name, arguments: args } },
      { complexityLimits: LOCAL_COMPLEXITY_LIMITS, localStdio: true, headless },
    );
    if (response === null) return { kind: "error", error: { code: INTERNAL_ERROR, message: "Internal error." } };
    return "error" in response ? { kind: "error", error: response.error } : done(response.result);
  };

  const localFileTool = async (toolName: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> => {
    try {
      if (signal?.aborted) return toolFailure("Tool call aborted.");
      const resolved = await resolveLocalToolArgs(toolName, args);
      if (!resolved.ok) return toolFailure(resolved.error);
      if (signal?.aborted) return toolFailure("Tool call aborted.");
      if (toolName === LOCAL_INGEST_TOOL.name) return await dispatchLocalIngestFiles(resolved.args, signal ? { signal } : {});
      if (toolName === LOCAL_SUBMIT_EXTRACTION_TOOL.name) {
        if (resolved.args.batch === undefined) return await dispatchLocalSubmitExtraction(resolved.args);
        const { batch, includeInput, ...rest } = resolved.args;
        if (Object.keys(rest).length > 0) return toolFailure("Provide batch as the only argument.");
        if (includeInput !== undefined && typeof includeInput !== "boolean") return toolFailure("Invalid includeInput: must be a boolean.");
        return await stagedSubmit.dispatch(batch, includeInput === undefined ? undefined : { includeInput });
      }
      return await dispatchLocalFilingPacket(resolved.args, LOCAL_COMPLEXITY_LIMITS);
    } catch (err) {
      return translateStdioStoreError(
        err,
        toolName === LOCAL_INGEST_TOOL.name
          ? "Local ingest tool failed."
          : toolName === LOCAL_SUBMIT_EXTRACTION_TOOL.name
            ? "Local submit extraction tool failed."
            : "Local filing packet tool failed.",
      );
    }
  };

  const localTool = async (toolName: string, args: Record<string, unknown>): Promise<unknown> => {
    try {
      if (WORKSPACE_TOOL_NAMES.has(toolName)) return await dispatchWorkspaceTool(toolName, args);
      if (UI_BRIDGE_TOOL_NAMES.has(toolName)) return await dispatchUiBridgeTool(toolName, args);
      return await dispatchLocalReasoningTool(toolName, args);
    } catch (err) {
      return translateStdioStoreError(err, "Local tool failed.");
    }
  };

  const registeredNames = [...tools.keys()];
  return async (name, rawArgs, requestParams, signal) => {
    if (signal?.aborted) return done(toolFailure("Tool call aborted."));
    if (headless && UI_BRIDGE_TOOL_NAMES.has(name)) return done(toolFailure("UI bridge tools are disabled in headless mode."));
    const tool = tools.get(name);
    if (!tool) return done(unknownTaxharnessToolError(name, registeredNames, "Use tools/list to find exact tool names."));
    const envelope = validateStdioToolArgs(tool, rawArgs);
    if (!envelope.ok) return done(envelope.result);
    const { args } = envelope;
    if (name === "taxharness_interview") {
      try {
        return done(await dispatchLocalInterview(args));
      } catch (err) {
        return done(translateStdioStoreError(err, "Local interview tool failed."));
      }
    }
    if (WORKSPACE_TOOL_NAMES.has(name) || REASONING_TOOL_NAMES.has(name) || UI_BRIDGE_TOOL_NAMES.has(name)) {
      return done(await localTool(name, args));
    }
    if (LOCAL_FILE_TOOLS.has(name)) return done(await localFileTool(name, args, signal));
    let resolved: Awaited<ReturnType<typeof resolveLocalToolArgs>>;
    try {
      resolved = await resolveLocalToolArgs(name, args);
    } catch (err) {
      return done(translateStdioStoreError(err, "Could not read the local input."));
    }
    if (!resolved.ok) return done(toolFailure(resolved.error));
    if (name === "taxharness_txf" && resolved.args.outputPath !== undefined) return done(dispatchLocalTxfWithOutputPath(resolved.args));
    return viaCore(name, resolved.args, requestParams);
  };
}
