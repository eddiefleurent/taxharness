import type { QuickJSContext, QuickJSHandle } from "quickjs-emscripten-core";

export const MAX_SERIALIZE_DEPTH = 64;
export const MAX_ERROR_CHARS = 500;
const MAX_ERROR_DETAILS_BYTES = 16 * 1024;
const MAX_LOG_DEPTH = 32;

export interface GuestBridge {
  serializeJson: QuickJSHandle;
  formatLog: QuickJSHandle;
  extractError: QuickJSHandle;
}

type GuestSerializeFailure = "limit" | "cycle" | "depth" | "invalid" | "vm";
type GuestSerializeResult = { ok: true; value: unknown } | { ok: false; reason: GuestSerializeFailure };

const GUEST_BRIDGE_SOURCE = `(() => {
  const isArray = Array.isArray;
  const isView = ArrayBuffer.isView;
  const objectKeys = Object.keys;
  const isFiniteNumber = Number.isFinite;
  const toStr = String;
  const stringifyPrimitive = JSON.stringify;
  const SetCtor = Set;
  const call = Function.prototype.call;
  const setHas = call.bind(Set.prototype.has);
  const setAdd = call.bind(Set.prototype.add);
  const setDelete = call.bind(Set.prototype.delete);
  const charCodeAt = call.bind(String.prototype.charCodeAt);
  const slice = call.bind(String.prototype.slice);
  const LIMIT = 1;
  const CYCLE = 2;
  const DEPTH = 3;
  const INVALID = 4;

  const utf8Bytes = (str) => {
    let bytes = 0;
    for (let i = 0; i < str.length; i++) {
      const code = charCodeAt(str, i);
      if (code < 0x80) bytes += 1;
      else if (code < 0x800) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
        const next = charCodeAt(str, i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          bytes += 4;
          i += 1;
        } else bytes += 3;
      } else bytes += 3;
    }
    return bytes;
  };

  const serializeJson = (value, maxBytes, maxDepth) => {
    if (value === undefined) return "0null";
    let remaining = maxBytes;
    let out = "";
    const active = new SetCtor();
    const emitAscii = (token) => {
      remaining -= token.length;
      if (remaining < 0) throw LIMIT;
      out += token;
    };
    const emitString = (str) => {
      if (str.length + 2 > remaining) throw LIMIT;
      const escaped = stringifyPrimitive(str);
      remaining -= utf8Bytes(escaped);
      if (remaining < 0) throw LIMIT;
      out += escaped;
    };
    const visit = (val, depth, inArray) => {
      if (val === null) { emitAscii("null"); return; }
      const kind = typeof val;
      if (kind === "boolean") { emitAscii(val ? "true" : "false"); return; }
      if (kind === "number") { emitAscii(isFiniteNumber(val) ? toStr(val) : "null"); return; }
      if (kind === "string") { emitString(val); return; }
      if (kind === "bigint") throw INVALID;
      if (kind === "undefined" || kind === "function" || kind === "symbol") {
        if (inArray) { emitAscii("null"); return; }
        throw INVALID;
      }
      if (setHas(active, val)) throw CYCLE;
      if (depth >= maxDepth) throw DEPTH;
      setAdd(active, val);
      try {
        if (isArray(val)) {
          const len = val.length;
          if (len > 0 && len * 2 + 1 > remaining) throw LIMIT;
          emitAscii("[");
          for (let i = 0; i < len; i++) {
            if (i > 0) emitAscii(",");
            visit(val[i], depth + 1, true);
          }
          emitAscii("]");
          return;
        }
        if (isView(val) && val.byteLength > remaining) throw LIMIT;
        emitAscii("{");
        const keys = objectKeys(val);
        let first = true;
        for (let i = 0; i < keys.length; i++) {
          const key = keys[i];
          const prop = val[key];
          const propKind = typeof prop;
          if (propKind === "undefined" || propKind === "function" || propKind === "symbol") continue;
          if (!first) emitAscii(",");
          first = false;
          emitString(key);
          emitAscii(":");
          visit(prop, depth + 1, false);
        }
        emitAscii("}");
      } finally {
        setDelete(active, val);
      }
    };
    try {
      visit(value, 0, false);
      return "0" + out;
    } catch (err) {
      if (err === LIMIT) return "1";
      if (err === CYCLE) return "2";
      if (err === DEPTH) return "3";
      return "4";
    }
  };

  const formatLog = (maxChars, ...args) => {
    if (maxChars <= 0) return "";
    let remaining = maxChars;
    let out = "";
    const active = new SetCtor();
    const append = (text) => {
      if (remaining <= 0 || text.length === 0) return;
      if (text.length >= remaining) {
        out += slice(text, 0, remaining);
        remaining = 0;
        return;
      }
      out += text;
      remaining -= text.length;
    };
    const appendJsonString = (str) => {
      const bounded = str.length > remaining ? slice(str, 0, remaining) : str;
      append(stringifyPrimitive(bounded));
    };
    const visit = (val, depth, inArray) => {
      if (remaining <= 0) return;
      if (val === null) { append("null"); return; }
      const kind = typeof val;
      if (kind === "boolean") { append(val ? "true" : "false"); return; }
      if (kind === "number") { append(isFiniteNumber(val) ? toStr(val) : "null"); return; }
      if (kind === "string") { appendJsonString(val); return; }
      if (kind === "bigint") { append(slice(toStr(val), 0, remaining)); return; }
      if (kind === "undefined" || kind === "function" || kind === "symbol") {
        append(inArray ? "null" : kind === "undefined" ? "undefined" : kind === "symbol" ? "Symbol()" : "[Function]");
        return;
      }
      if (setHas(active, val)) { append('"[Circular]"'); return; }
      if (depth >= ${MAX_LOG_DEPTH}) { append('"[MaxDepth]"'); return; }
      setAdd(active, val);
      try {
        if (isArray(val)) {
          append("[");
          const len = val.length;
          for (let i = 0; i < len && remaining > 0; i++) {
            if (i > 0) append(",");
            visit(val[i], depth + 1, true);
          }
          append("]");
          return;
        }
        append("{");
        if (isView(val) && val.byteLength > remaining) {
          append('"[TypedArray]"');
        } else {
          const keys = objectKeys(val);
          let first = true;
          for (let i = 0; i < keys.length && remaining > 0; i++) {
            const key = keys[i];
            const prop = val[key];
            const propKind = typeof prop;
            if (propKind === "undefined" || propKind === "function" || propKind === "symbol") continue;
            if (!first) append(",");
            first = false;
            appendJsonString(key);
            append(":");
            visit(prop, depth + 1, false);
          }
        }
        append("}");
      } catch {
        append('"[Unserializable]"');
      } finally {
        setDelete(active, val);
      }
    };
    for (let i = 0; i < args.length && remaining > 0; i++) {
      if (i > 0) append(" ");
      const arg = args[i];
      if (typeof arg === "string") append(arg);
      else visit(arg, 0, false);
    }
    return out;
  };

  const extractError = (value, maxChars, maxDetailsBytes, maxDetailsDepth) => {
    if (typeof value === "string") return '["Error",' + stringifyPrimitive(slice(value, 0, maxChars)) + "]";
    if (value !== null && typeof value === "object") {
      const readProp = (key, fallback) => {
        try {
          const raw = value[key];
          return typeof raw === "string" ? slice(raw, 0, maxChars) : fallback;
        } catch {
          return fallback;
        }
      };
      let detailsJson = "";
      try {
        const rawDetails = value.details;
        if (rawDetails !== null && typeof rawDetails === "object") {
          const serialized = serializeJson(rawDetails, maxDetailsBytes, maxDetailsDepth);
          if (charCodeAt(serialized, 0) === 48) detailsJson = "," + slice(serialized, 1);
        }
      } catch {
        detailsJson = "";
      }
      return "[" + stringifyPrimitive(readProp("name", "Error")) + "," + stringifyPrimitive(readProp("message", "")) + detailsJson + "]";
    }
    return '["Error",""]';
  };

  return { serializeJson, formatLog, extractError };
})();`;

export function installGuestBridge(ctx: QuickJSContext): GuestBridge {
  const bridgeHandle = ctx.unwrapResult(ctx.evalCode(GUEST_BRIDGE_SOURCE, "taxharness-bridge.js"));
  try {
    return {
      serializeJson: ctx.getProp(bridgeHandle, "serializeJson"),
      formatLog: ctx.getProp(bridgeHandle, "formatLog"),
      extractError: ctx.getProp(bridgeHandle, "extractError"),
    };
  } finally {
    bridgeHandle.dispose();
  }
}

export function serializeErrorMessage(label: string, reason: GuestSerializeFailure, maxBytes: number): string {
  if (reason === "limit") return `${label} exceeds the ${maxBytes}-byte size limit.`;
  if (reason === "cycle") return `${label} contains a circular reference.`;
  if (reason === "depth") return `${label} exceeds the maximum nesting depth.`;
  return `${label} must be JSON-serializable.`;
}

export function serializeFromGuest(
  ctx: QuickJSContext,
  bridge: GuestBridge | undefined,
  handle: QuickJSHandle,
  maxBytes: number,
  maxDepth: number,
): GuestSerializeResult {
  if (!bridge) return { ok: false, reason: "vm" };
  const maxBytesHandle = ctx.newNumber(maxBytes);
  const maxDepthHandle = ctx.newNumber(maxDepth);
  let callResult: ReturnType<QuickJSContext["callFunction"]>;
  try {
    callResult = ctx.callFunction(bridge.serializeJson, ctx.undefined, handle, maxBytesHandle, maxDepthHandle);
  } finally {
    maxBytesHandle.dispose();
    maxDepthHandle.dispose();
  }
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
    return { ok: false, reason: "invalid" };
  } catch {
    return { ok: false, reason: "invalid" };
  } finally {
    outputHandle.dispose();
  }
}

export function newGuestError(ctx: QuickJSContext, parse: QuickJSHandle, message: string, details: unknown): QuickJSHandle {
  const error = ctx.newError(message);
  if (details === undefined) return error;
  let text: QuickJSHandle | undefined;
  let detailsHandle: QuickJSHandle | undefined;
  try {
    const serialized = JSON.stringify(details);
    if (serialized === undefined || Buffer.byteLength(serialized) > MAX_ERROR_DETAILS_BYTES) return error;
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

export function extractGuestErrorParts(
  ctx: QuickJSContext,
  bridge: GuestBridge | undefined,
  errorHandle: QuickJSHandle,
): { ok: true; name: string; message: string; details?: unknown } | { ok: false } {
  if (!bridge) return { ok: false };
  const maxCharsHandle = ctx.newNumber(MAX_ERROR_CHARS);
  const maxDetailsBytesHandle = ctx.newNumber(MAX_ERROR_DETAILS_BYTES);
  const maxDetailsDepthHandle = ctx.newNumber(MAX_SERIALIZE_DEPTH);
  let callResult: ReturnType<QuickJSContext["callFunction"]>;
  try {
    callResult = ctx.callFunction(
      bridge.extractError,
      ctx.undefined,
      errorHandle,
      maxCharsHandle,
      maxDetailsBytesHandle,
      maxDetailsDepthHandle,
    );
  } finally {
    maxCharsHandle.dispose();
    maxDetailsBytesHandle.dispose();
    maxDetailsDepthHandle.dispose();
  }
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
    return { ok: false };
  } finally {
    outputHandle.dispose();
  }
}

export function formatGuestLog(ctx: QuickJSContext, bridge: GuestBridge | undefined, handles: QuickJSHandle[], maxChars: number): string {
  if (!bridge || maxChars <= 0) return "";
  const maxCharsHandle = ctx.newNumber(maxChars);
  let callResult: ReturnType<QuickJSContext["callFunction"]>;
  try {
    callResult = ctx.callFunction(bridge.formatLog, ctx.undefined, maxCharsHandle, ...handles.slice(0, maxChars));
  } finally {
    maxCharsHandle.dispose();
  }
  if (callResult.error) {
    callResult.error.dispose();
    return "";
  }
  const outputHandle = callResult.value;
  try {
    return ctx.typeof(outputHandle) === "string" ? ctx.getString(outputHandle).slice(0, maxChars) : "";
  } finally {
    outputHandle.dispose();
  }
}
