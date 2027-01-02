import type { McpToolCallResult, McpToolDefinition } from "./core/protocol.js";
import { toolResult } from "./core/result.js";
import type { HostOutcome } from "./sandbox/code-execute.js";
import type { StdioToolOutcome } from "./stdio-dispatch.js";

export const fail = (error: string): McpToolCallResult => toolResult({ error }, true);

export function outcomeResult(outcome: StdioToolOutcome): unknown {
  return outcome.kind === "result" ? outcome.result : fail(outcome.error.message);
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function firstText(result: Record<string, unknown>): unknown {
  const first = Array.isArray(result.content) ? result.content[0] : undefined;
  if (!isPlainRecord(first) || typeof first.text !== "string") return null;
  try {
    return JSON.parse(first.text);
  } catch {
    return first.text;
  }
}

function firstIssueMessage(issues: unknown): string | undefined {
  if (!Array.isArray(issues)) return undefined;
  for (const issue of issues) {
    if (isPlainRecord(issue) && typeof issue.message === "string" && issue.message.length > 0) return issue.message;
  }
  return undefined;
}

function errorMessageFromPayload(payload: unknown): string {
  if (isPlainRecord(payload)) {
    if (typeof payload.error === "string" && payload.error.length > 0) return payload.error;
    return firstIssueMessage(payload.issues) ?? "Tool call failed.";
  }
  if (typeof payload === "string" && payload.length > 0) return payload;
  return "Tool call failed.";
}

export function hostOutcome(result: unknown): HostOutcome {
  if (!isPlainRecord(result)) return { ok: false, error: "Tool call failed." };
  if (result.isError === true) {
    const payload = result.structuredContent ?? firstText(result);
    const error = errorMessageFromPayload(payload);
    return typeof payload === "object" && payload !== null ? { ok: false, error, details: payload } : { ok: false, error };
  }
  return { ok: true, data: result.structuredContent ?? firstText(result) };
}

function isSandboxCallableTool(tool: McpToolDefinition, args: Record<string, unknown>): boolean {
  if (tool.annotations?.openWorldHint !== false) return false;
  if (tool.annotations?.readOnlyHint === true) return true;
  if (tool.name === "taxharness_check_gaps") {
    return (
      args.workspace === undefined || (args.priorSummary === undefined && args.prior1040Text === undefined && args.inventory === undefined)
    );
  }
  if (tool.name === "taxharness_interview") {
    return (
      args.workspace === undefined ||
      (args.answers === undefined &&
        args.inventory === undefined &&
        args.expected === undefined &&
        args.prior === undefined &&
        args.prior1040Text === undefined)
    );
  }
  if (tool.name === "taxharness_reconcile_equity_comp" || tool.name === "taxharness_fill_wallet_basis") {
    return args.apply !== true && args.expectedRevision === undefined;
  }
  if (tool.name === "taxharness_txf") {
    return args.outputPath === undefined;
  }
  return false;
}

function hasFileWriteArgs(args: Record<string, unknown>): boolean {
  return args.outputPath !== undefined || args.outputDir !== undefined;
}

export function sandboxCallError(tool: McpToolDefinition, target: string, args: Record<string, unknown>): string | undefined {
  if (!isSandboxCallableTool(tool, args)) {
    return `${target} is not allowed in taxharness_code_execute (read-only local tools only). Call mutating or network tools directly via taxharness_tool_call.`;
  }
  if (hasFileWriteArgs(args)) {
    return "File-writing arguments (outputPath, outputDir) are not allowed in taxharness_code_execute. Call the tool directly via taxharness_tool_call.";
  }
  return undefined;
}
