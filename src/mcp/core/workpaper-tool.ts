import { verifyWorkpaperBundle } from "../../export/workpaper/workpaper-verify.js";
import { INTENT_SCHEMA_PROPERTY } from "./intent.js";
import type { McpToolCallResult, McpToolDefinition } from "./protocol.js";
import { isRecord, toolResult } from "./result.js";
import { READ_ONLY_ANNOTATIONS } from "./tool-schemas.js";

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

export const WORKPAPER_VERIFY_TOOL: McpToolDefinition = {
  name: "taxharness_workpaper_verify",
  title: "Verify workpapers",
  description: "Verify workpaper ZIP hashes and 0-cent totals",
  inputSchema: {
    type: "object",
    properties: { bundleBase64: { type: "string", description: "Workpaper ZIP, base64" }, intent: INTENT_SCHEMA_PROPERTY },
    required: ["bundleBase64"],
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    properties: { ok: { type: "boolean" }, artifacts: { type: "array" }, recomputation: { type: "object" } },
    additionalProperties: true,
  },
  annotations: READ_ONLY_ANNOTATIONS,
};

export function decodeBundleBase64(raw: unknown): Uint8Array | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length % 4 !== 0 || !BASE64.test(raw)) return null;
  try {
    return Uint8Array.from(atob(raw), (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

export function workpaperVerifyResult(bytes: Uint8Array): McpToolCallResult {
  const report = verifyWorkpaperBundle(bytes);
  return toolResult({ ...report }, !report.ok);
}

export function dispatchWorkpaperVerify(rawArgs: unknown): McpToolCallResult {
  const args = isRecord(rawArgs) ? rawArgs : {};
  const extra = Object.keys(args).filter((key) => key !== "bundleBase64" && key !== "intent");
  if (extra.length > 0) return toolResult({ error: "Pass only bundleBase64." }, true);
  const bytes = decodeBundleBase64(args.bundleBase64);
  if (!bytes) return toolResult({ error: "bundleBase64 must be a base64-encoded workpaper ZIP." }, true);
  return workpaperVerifyResult(bytes);
}
