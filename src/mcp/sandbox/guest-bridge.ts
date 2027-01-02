import type { QuickJSContext, QuickJSHandle } from "quickjs-emscripten-core";
import { isRecord } from "../../tax/core/guards.js";
import { GUEST_BRIDGE_SOURCE, MAX_ERROR_CHARS, MAX_ERROR_DETAILS_BYTES } from "./guest-bridge-source.js";
import { jsonExceedsDepth, jsonForGuest } from "./json-depth-guard.js";
import {
  isHostStackOverflowError,
  MEMORY_LIMIT_ERROR,
  SCRIPT_FAILED_ERROR,
  ScriptLimitError,
  STACK_ERROR_PATTERN,
  STACK_LIMIT_ERROR,
} from "./sandbox-guards.js";
import { MAX_NATIVE_DEPTH } from "./source-depth-guard.js";

export const MAX_SERIALIZE_DEPTH = 64;

export interface GuestBridge {
  serializeJson: QuickJSHandle;
  formatLog: QuickJSHandle;
  extractError: QuickJSHandle;
  makeStackError: QuickJSHandle;
}

type GuestSerializeFailure = "limit" | "cycle" | "depth" | "invalid" | "promise" | "stack" | "vm";
type GuestSerializeResult = { ok: true; value: unknown } | { ok: false; reason: GuestSerializeFailure };

export function installGuestBridge(ctx: QuickJSContext): GuestBridge {
  const bridgeHandle = ctx.unwrapResult(ctx.evalCode(GUEST_BRIDGE_SOURCE, "taxharness-bridge.js"));
  try {
    return {
      serializeJson: ctx.getProp(bridgeHandle, "serializeJson"),
      formatLog: ctx.getProp(bridgeHandle, "formatLog"),
      extractError: ctx.getProp(bridgeHandle, "extractError"),
      makeStackError: ctx.getProp(bridgeHandle, "makeStackError"),
    };
  } finally {
    bridgeHandle.dispose();
  }
}

export function serializeErrorMessage(label: string, reason: GuestSerializeFailure, maxBytes: number): string {
  if (reason === "limit") return `${label} exceeds the ${maxBytes}-byte size limit.`;
  if (reason === "cycle") return `${label} contains a circular reference.`;
  if (reason === "depth") return `${label} exceeds the maximum nesting depth.`;
  if (reason === "promise") return `${label} contains an unawaited Promise; await async calls before passing them.`;
  return `${label} must be JSON-serializable.`;
}

export function serializeFromGuest(
  ctx: QuickJSContext,
  bridge: GuestBridge | undefined,
  handle: QuickJSHandle,
  maxBytes: number,
  maxDepth: number,
  isDiscarded: () => boolean,
): GuestSerializeResult {
  if (isDiscarded()) throw new ScriptLimitError(STACK_LIMIT_ERROR);
  if (!bridge) return { ok: false, reason: "vm" };
  const maxBytesHandle = ctx.newNumber(maxBytes);
  const maxDepthHandle = ctx.newNumber(maxDepth);
  let callResult: ReturnType<QuickJSContext["callFunction"]>;
  let hostStackOverflow = false;
  try {
    callResult = ctx.callFunction(bridge.serializeJson, ctx.undefined, handle, maxBytesHandle, maxDepthHandle);
  } catch (err) {
    hostStackOverflow = isHostStackOverflowError(err);
    if (isDiscarded()) throw new ScriptLimitError(STACK_LIMIT_ERROR);
    throw err;
  } finally {
    if (!hostStackOverflow && !isDiscarded()) {
      maxBytesHandle.dispose();
      maxDepthHandle.dispose();
    }
  }
  if (isDiscarded()) throw new ScriptLimitError(STACK_LIMIT_ERROR);
  if (callResult.error) {
    callResult.error.dispose();
    return { ok: false, reason: "vm" };
  }
  const outputHandle = callResult.value;
  try {
    if (ctx.typeof(outputHandle) !== "string") return { ok: false, reason: "invalid" };
    const tagged = ctx.getString(outputHandle);
    const tag = tagged[0];
    if (tag === "0") {
      const text = tagged.slice(1);
      if (Buffer.byteLength(text) > maxBytes) return { ok: false, reason: "limit" };
      return { ok: true, value: JSON.parse(text) };
    }
    if (tag === "1") return { ok: false, reason: "limit" };
    if (tag === "2") return { ok: false, reason: "cycle" };
    if (tag === "3") return { ok: false, reason: "depth" };
    if (tag === "5") return { ok: false, reason: "promise" };
    if (tag === "6") return { ok: false, reason: "stack" };
    return { ok: false, reason: "invalid" };
  } catch {
    if (isDiscarded()) throw new ScriptLimitError(STACK_LIMIT_ERROR);
    return { ok: false, reason: "invalid" };
  } finally {
    if (!isDiscarded()) outputHandle.dispose();
  }
}

export function newGuestError(ctx: QuickJSContext, parse: QuickJSHandle, message: string, details: unknown): QuickJSHandle {
  const error = ctx.newError(message);
  if (details === undefined) return error;
  let text: QuickJSHandle | undefined;
  let detailsHandle: QuickJSHandle | undefined;
  try {
    const serialized = jsonForGuest(details);
    if (
      serialized === undefined ||
      Buffer.byteLength(serialized) > MAX_ERROR_DETAILS_BYTES ||
      jsonExceedsDepth(serialized, MAX_NATIVE_DEPTH)
    ) {
      return error;
    }
    text = ctx.newString(serialized);
    const parsed = ctx.callFunction(parse, ctx.undefined, text);
    if (parsed.error) {
      parsed.error.dispose();
      return error;
    }
    detailsHandle = parsed.value;
    ctx.setProp(error, "details", detailsHandle);
  } catch {
    return error;
  } finally {
    text?.dispose();
    detailsHandle?.dispose();
  }
  return error;
}

function extractGuestErrorParts(
  ctx: QuickJSContext,
  bridge: GuestBridge | undefined,
  errorHandle: QuickJSHandle,
  isDiscarded: () => boolean,
): { ok: true; name: string; message: string; details?: unknown } | { ok: false } {
  if (isDiscarded()) throw new ScriptLimitError(STACK_LIMIT_ERROR);
  if (!bridge) return { ok: false };
  const maxCharsHandle = ctx.newNumber(MAX_ERROR_CHARS);
  const maxDetailsBytesHandle = ctx.newNumber(MAX_ERROR_DETAILS_BYTES);
  const maxDetailsDepthHandle = ctx.newNumber(MAX_SERIALIZE_DEPTH);
  let callResult: ReturnType<QuickJSContext["callFunction"]>;
  let hostStackOverflow = false;
  try {
    callResult = ctx.callFunction(
      bridge.extractError,
      ctx.undefined,
      errorHandle,
      maxCharsHandle,
      maxDetailsBytesHandle,
      maxDetailsDepthHandle,
    );
  } catch (err) {
    hostStackOverflow = isHostStackOverflowError(err);
    if (isDiscarded()) throw new ScriptLimitError(STACK_LIMIT_ERROR);
    throw err;
  } finally {
    if (!hostStackOverflow && !isDiscarded()) {
      maxCharsHandle.dispose();
      maxDetailsBytesHandle.dispose();
      maxDetailsDepthHandle.dispose();
    }
  }
  if (isDiscarded()) throw new ScriptLimitError(STACK_LIMIT_ERROR);
  if (callResult.error) {
    callResult.error.dispose();
    return { ok: false };
  }
  const outputHandle = callResult.value;
  try {
    if (ctx.typeof(outputHandle) !== "string") return { ok: false };
    const raw = ctx.getString(outputHandle);
    if (Buffer.byteLength(raw) > MAX_ERROR_CHARS * 12 + MAX_ERROR_DETAILS_BYTES + 64) return { ok: false };
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed) && typeof parsed[0] === "string" && typeof parsed[1] === "string") {
      return parsed.length >= 3 && parsed[2] !== undefined
        ? { ok: true, name: parsed[0], message: parsed[1], details: parsed[2] }
        : { ok: true, name: parsed[0], message: parsed[1] };
    }
    return { ok: false };
  } catch {
    if (isDiscarded()) throw new ScriptLimitError(STACK_LIMIT_ERROR);
    return { ok: false };
  } finally {
    if (!isDiscarded()) outputHandle.dispose();
  }
}

export function formatGuestLog(
  ctx: QuickJSContext,
  bridge: GuestBridge | undefined,
  handles: QuickJSHandle[],
  maxChars: number,
  isDiscarded: () => boolean,
): string {
  if (isDiscarded()) throw new ScriptLimitError(STACK_LIMIT_ERROR);
  if (!bridge || maxChars <= 0) return "";
  const maxCharsHandle = ctx.newNumber(maxChars);
  let callResult: ReturnType<QuickJSContext["callFunction"]>;
  let hostStackOverflow = false;
  try {
    callResult = ctx.callFunction(bridge.formatLog, ctx.undefined, maxCharsHandle, ...handles.slice(0, maxChars));
  } catch (err) {
    hostStackOverflow = isHostStackOverflowError(err);
    if (isDiscarded()) throw new ScriptLimitError(STACK_LIMIT_ERROR);
    throw err;
  } finally {
    if (!hostStackOverflow && !isDiscarded()) {
      maxCharsHandle.dispose();
    }
  }
  if (isDiscarded()) throw new ScriptLimitError(STACK_LIMIT_ERROR);
  if (callResult.error) {
    callResult.error.dispose();
    return "";
  }
  const outputHandle = callResult.value;
  try {
    if (ctx.typeof(outputHandle) !== "string") return "";
    const output = ctx.getString(outputHandle);
    if (output === "6") throw new ScriptLimitError(STACK_LIMIT_ERROR);
    return output.slice(1, maxChars + 1);
  } finally {
    if (!isDiscarded()) outputHandle.dispose();
  }
}

function guestErrorMessage(value: unknown, isMemoryFull: boolean): string {
  const raw = isRecord(value) && typeof value.message === "string" ? value.message : typeof value === "string" ? value : "";
  const name = isRecord(value) && typeof value.name === "string" ? value.name : "Error";
  if (/interrupted/i.test(raw)) return "Script stopped at the time limit.";
  if (/out of memory/i.test(raw) || (isMemoryFull && raw === "")) return MEMORY_LIMIT_ERROR;
  if (raw === "") return SCRIPT_FAILED_ERROR;
  const isStackOverflowType = name === "RangeError" || name === "InternalError";
  if (isStackOverflowType && STACK_ERROR_PATTERN.test(raw)) {
    return STACK_LIMIT_ERROR;
  }
  return `${name}: ${raw}`.slice(0, MAX_ERROR_CHARS);
}

export function readGuestError(
  ctx: QuickJSContext,
  bridge: GuestBridge | undefined,
  errorHandle: QuickJSHandle,
  deadline: number,
  isMemoryFull: boolean,
  isDiscarded: () => boolean,
): { message: string; details?: unknown } {
  if (isDiscarded()) throw new ScriptLimitError(STACK_LIMIT_ERROR);
  const extracted = extractGuestErrorParts(ctx, bridge, errorHandle, isDiscarded);
  if (isDiscarded()) throw new ScriptLimitError(STACK_LIMIT_ERROR);
  if (!extracted.ok) {
    if (Date.now() > deadline) return { message: "Script stopped at the time limit." };
    if (isMemoryFull) return { message: MEMORY_LIMIT_ERROR };
    return { message: SCRIPT_FAILED_ERROR };
  }
  const message = guestErrorMessage({ name: extracted.name, message: extracted.message }, isMemoryFull);
  return extracted.details !== undefined ? { message, details: extracted.details } : { message };
}
