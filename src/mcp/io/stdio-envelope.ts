import { validateIntent } from "../core/intent.js";
import type { McpToolCallResult, McpToolDefinition } from "../core/protocol.js";
import { toolResult, unexpectedArgument } from "../core/result.js";
import { LEGACY_FILED_VALUE_KEYS } from "../packet/amend.js";

type StdioEnvelopeResult = { ok: true; args: Record<string, unknown> } | { ok: false; result: McpToolCallResult };

export function validateStdioToolArgs(tool: McpToolDefinition, rawArgs: Record<string, unknown>): StdioEnvelopeResult {
  const extraAllowed = tool.name === "taxharness_amend_return" ? LEGACY_FILED_VALUE_KEYS : undefined;
  const unexpected = unexpectedArgument(tool, rawArgs, extraAllowed);
  if (unexpected) {
    const result =
      tool.name === "taxharness_ingest_files"
        ? toolResult({ error: "Unexpected tool argument. Never send passwords in tool arguments." }, true)
        : unexpected;
    return { ok: false, result };
  }
  const intentCheck = validateIntent(rawArgs);
  if (!intentCheck.ok) return { ok: false, result: intentCheck.result };
  if (!("intent" in rawArgs)) {
    return { ok: true, args: rawArgs };
  }
  const { intent: _intent, ...rest } = rawArgs;
  return { ok: true, args: rest };
}
