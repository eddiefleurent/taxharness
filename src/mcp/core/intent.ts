import type { McpToolCallResult } from "./protocol.js";
import { toolResult } from "./result.js";
export const INTENT_SCHEMA_PROPERTY = { type: "string", maxLength: 200 } as const;

export function validateIntent(rawArgs: unknown): { ok: true; intent?: string } | { ok: false; result: McpToolCallResult } {
  if (typeof rawArgs !== "object" || rawArgs === null || Array.isArray(rawArgs)) return { ok: true };
  const record = rawArgs;
  if (!("intent" in record) || record.intent === undefined) return { ok: true };
  if (typeof record.intent !== "string" || record.intent.length > 200) {
    return { ok: false, result: toolResult({ error: "Invalid intent: must be a string of at most 200 characters." }, true) };
  }
  const trimmed = record.intent.trim();
  return { ok: true, intent: trimmed.length > 0 ? trimmed : undefined };
}
