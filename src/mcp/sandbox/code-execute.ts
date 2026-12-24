import variant from "@jitl/quickjs-ng-wasmfile-release-sync";
import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  type QuickJSContext,
  type QuickJSDeferredPromise,
  type QuickJSHandle,
  type QuickJSRuntime,
} from "quickjs-emscripten-core";
import { isRecord } from "../../tax/core/guards.js";
import type { McpToolCallResult } from "../core/protocol.js";
import { toolResult } from "../core/result.js";
import {
  extractGuestErrorParts,
  formatGuestLog,
  type GuestBridge,
  installGuestBridge,
  MAX_ERROR_CHARS,
  MAX_SERIALIZE_DEPTH,
  newGuestError,
  serializeErrorMessage,
  serializeFromGuest,
} from "./guest-bridge.js";

export const CODE_LIMITS = {
  memoryBytes: 128 * 1024 * 1024,
  initialMemoryBytes: 16 * 1024 * 1024,
  stackBytes: 512 * 1024,
  timeoutMs: 30_000,
  maxCalls: 100,
  maxResultBytes: 256 * 1024,
  maxLogs: 50,
  maxLogChars: 500,
} as const;
export type CodeLimits = { [K in keyof typeof CODE_LIMITS]: number };

const MIN_TIMEOUT_MS = 100;
const MAX_TOOL_NAME_BYTES = 256;
const MAX_CALL_ARGS_BYTES = CODE_LIMITS.maxResultBytes;
const MAX_SEARCH_ARG_BYTES = 4 * 1024;

export function resolveCodeLimits(env: Readonly<Record<string, string | undefined>>): CodeLimits {
  const raw = env.TAXHARNESS_MCP_CODE_TIMEOUT_MS;
  const timeoutMs = raw !== undefined && /^\d+$/.test(raw) ? Number(raw) : CODE_LIMITS.timeoutMs;
  return { ...CODE_LIMITS, timeoutMs: Math.min(CODE_LIMITS.timeoutMs, Math.max(MIN_TIMEOUT_MS, timeoutMs)) };
}

export type HostOutcome = { ok: true; data: unknown } | { ok: false; error: string; details?: unknown };

export interface CodeHost {
  call(name: string, args: Record<string, unknown>): Promise<HostOutcome>;
  search(query: unknown, category: unknown): Promise<HostOutcome>;
}

interface CallRecord {
  name: string;
  ok: boolean;
}

const PRELUDE = `(() => {
  const host = globalThis.__taxharness;
  delete globalThis.__taxharness;
  const base = Object.freeze({ call: host.call, search: host.search });
  globalThis.taxharness = new Proxy(base, {
    get(target, key) {
      if (key in target) return target[key];
      if (typeof key !== "string") return undefined;
      const name = key.startsWith("taxharness_") ? key : "taxharness_" + key;
      return (args = {}) => target.call(name, args);
    },
  });
  globalThis.console = Object.freeze({ log: host.log, info: host.log, warn: host.log, error: host.log });
})();`;

class ScriptLimitError extends Error {
  readonly details: unknown;
  constructor(message: string, details?: unknown) {
    super(message);
    this.details = details;
  }
}

const WASM_PAGE_BYTES = 65_536;

function guestErrorMessage(value: unknown, memoryFull: boolean): string {
  const raw = isRecord(value) && typeof value.message === "string" ? value.message : typeof value === "string" ? value : "";
  const name = isRecord(value) && typeof value.name === "string" ? value.name : "Error";
  if (/interrupted/i.test(raw)) return "Script stopped at the time limit.";
  if (/out of memory/i.test(raw) || (memoryFull && raw === "")) return "Script exceeded the memory limit.";
  if (raw === "") return "Script failed.";
  if (/stack overflow/i.test(raw)) return "Script exceeded the stack limit.";
  return `${name}: ${raw}`.slice(0, MAX_ERROR_CHARS);
}

interface Session {
  memory: WebAssembly.Memory;
  initialMemoryBytes: number;
  runtime: QuickJSRuntime;
  ctx: QuickJSContext;
  bridge: GuestBridge | undefined;
  pending: Set<QuickJSDeferredPromise>;
  active: Set<Promise<void>>;
  handles: QuickJSHandle[];
  logs: string[];
  calls: CallRecord[];
  finished: boolean;
  droppedLogs: number;
}

function readGuestError(session: Session, errorHandle: QuickJSHandle, deadline: number): { message: string; details?: unknown } {
  const extracted = extractGuestErrorParts(session.ctx, session.bridge, errorHandle);
  if (!extracted.ok) {
    if (Date.now() > deadline) return { message: "Script stopped at the time limit." };
    if (memoryFull(session)) return { message: "Script exceeded the memory limit." };
    return { message: "Script failed." };
  }
  const message = guestErrorMessage({ name: extracted.name, message: extracted.message }, memoryFull(session));
  return extracted.details !== undefined ? { message, details: extracted.details } : { message };
}

function installHost(session: Session, host: CodeHost, limits: CodeLimits): void {
  const { ctx } = session;
  const json = ctx.getProp(ctx.global, "JSON");
  const parse = ctx.getProp(json, "parse");
  json.dispose();
  session.handles.push(parse);
  const bridge = installGuestBridge(ctx);
  session.handles.push(bridge.serializeJson, bridge.formatLog, bridge.extractError);
  session.bridge = bridge;
  const toGuest = (value: unknown): QuickJSHandle => {
    const text = ctx.newString(JSON.stringify(value ?? null));
    const parsed = ctx.callFunction(parse, ctx.undefined, text);
    text.dispose();
    return ctx.unwrapResult(parsed);
  };
  const deferred = (start: (settle: (outcome: HostOutcome) => void) => void): QuickJSHandle => {
    const promise = ctx.newPromise();
    session.pending.add(promise);
    start((outcome) => {
      if (session.finished || !promise.alive) return;
      let value: QuickJSHandle | undefined;
      try {
        value = outcome.ok ? toGuest(outcome.data) : undefined;
      } catch {
        value = undefined;
      }
      if (value) {
        promise.resolve(value);
        value.dispose();
      } else {
        const error = outcome.ok
          ? ctx.newError("Tool result is too large for the sandbox.")
          : newGuestError(ctx, parse, outcome.error, outcome.details);
        promise.reject(error);
        error.dispose();
      }
      session.pending.delete(promise);
      promise.dispose();
      session.runtime.executePendingJobs().dispose();
    });
    return promise.handle;
  };
  const rejectAsync = (error: string): QuickJSHandle =>
    deferred((settle) => {
      queueMicrotask(() => settle({ ok: false, error }));
    });
  const call = ctx.newFunction("call", (nameHandle, argsHandle) => {
    if (session.calls.length >= limits.maxCalls) {
      return rejectAsync(`Tool-call limit of ${limits.maxCalls} reached.`);
    }
    if (nameHandle === undefined || ctx.typeof(nameHandle) !== "string") {
      return rejectAsync("taxharness.call needs a tool name and an arguments object.");
    }
    const nameResult = serializeFromGuest(ctx, session.bridge, nameHandle, MAX_TOOL_NAME_BYTES, 1);
    if (!nameResult.ok || typeof nameResult.value !== "string") {
      return rejectAsync(
        nameResult.ok ? "taxharness.call needs a tool name and an arguments object." : "Tool name exceeds the size limit.",
      );
    }
    let args: unknown = {};
    if (argsHandle !== undefined && ctx.typeof(argsHandle) !== "undefined") {
      if (ctx.typeof(argsHandle) !== "object") {
        return rejectAsync("taxharness.call needs a tool name and an arguments object.");
      }
      const argsResult = serializeFromGuest(ctx, session.bridge, argsHandle, MAX_CALL_ARGS_BYTES, MAX_SERIALIZE_DEPTH);
      if (!argsResult.ok) {
        return rejectAsync(serializeErrorMessage("Tool input", argsResult.reason, MAX_CALL_ARGS_BYTES));
      }
      args = argsResult.value;
    }
    if (!isRecord(args)) {
      return rejectAsync("taxharness.call needs a tool name and an arguments object.");
    }
    const name = nameResult.value;
    return deferred((settle) => {
      const record = { name, ok: false };
      session.calls.push(record);
      const task = Promise.resolve()
        .then(() => host.call(name, args))
        .then(
          (outcome) => {
            record.ok = outcome.ok;
            settle(outcome);
          },
          () => settle({ ok: false, error: "Tool call failed." }),
        )
        .finally(() => {
          session.active.delete(task);
        });
      session.active.add(task);
    });
  });
  const search = ctx.newFunction("search", (queryHandle, categoryHandle) => {
    if (session.calls.length >= limits.maxCalls) {
      return rejectAsync(`Tool-call limit of ${limits.maxCalls} reached.`);
    }
    let query: unknown;
    if (queryHandle !== undefined && ctx.typeof(queryHandle) !== "undefined") {
      const queryResult = serializeFromGuest(ctx, session.bridge, queryHandle, MAX_SEARCH_ARG_BYTES, MAX_SERIALIZE_DEPTH);
      if (!queryResult.ok) {
        return rejectAsync(serializeErrorMessage("Search query", queryResult.reason, MAX_SEARCH_ARG_BYTES));
      }
      query = queryResult.value;
    }
    let category: unknown;
    if (categoryHandle !== undefined && ctx.typeof(categoryHandle) !== "undefined") {
      const categoryResult = serializeFromGuest(ctx, session.bridge, categoryHandle, MAX_SEARCH_ARG_BYTES, MAX_SERIALIZE_DEPTH);
      if (!categoryResult.ok) {
        return rejectAsync(serializeErrorMessage("Search category", categoryResult.reason, MAX_SEARCH_ARG_BYTES));
      }
      category = categoryResult.value;
    }
    return deferred((settle) => {
      const record = { name: "taxharness_tool_search", ok: false };
      session.calls.push(record);
      const task = Promise.resolve()
        .then(() => host.search(query, category))
        .then(
          (outcome) => {
            record.ok = outcome.ok;
            settle(outcome);
          },
          () => settle({ ok: false, error: "Tool search failed." }),
        )
        .finally(() => {
          session.active.delete(task);
        });
      session.active.add(task);
    });
  });
  const log = ctx.newFunction("log", (...args) => {
    if (session.logs.length < limits.maxLogs) session.logs.push(formatGuestLog(ctx, session.bridge, args, limits.maxLogChars));
    else session.droppedLogs += 1;
  });
  const hostObject = ctx.newObject();
  ctx.setProp(hostObject, "call", call);
  ctx.setProp(hostObject, "search", search);
  ctx.setProp(hostObject, "log", log);
  ctx.setProp(ctx.global, "__taxharness", hostObject);
  for (const handle of [call, search, log, hostObject]) handle.dispose();
  ctx.unwrapResult(ctx.evalCode(PRELUDE, "taxharness-prelude.js")).dispose();
}

function close(session: Session): void {
  session.finished = true;
  for (const deferred of session.pending) if (deferred.alive) deferred.dispose();
  session.pending.clear();
  for (const handle of session.handles) if (handle.alive) handle.dispose();
  try {
    session.ctx.dispose();
    session.runtime.dispose();
  } catch {
    return;
  }
}

function memoryFull(session: Session): boolean {
  return session.memory.buffer.byteLength > session.initialMemoryBytes;
}

async function runScript(session: Session, code: string, limits: CodeLimits, deadline: number): Promise<unknown> {
  const { ctx } = session;
  const evaluated = ctx.evalCode(`(async () => {\n${code}\n})()`, "taxharness-code.js");
  if (evaluated.error) {
    const guestError = readGuestError(session, evaluated.error, deadline);
    evaluated.error.dispose();
    throw new ScriptLimitError(guestError.message, guestError.details);
  }
  const promise = evaluated.value;
  const settled = ctx.resolvePromise(promise);
  promise.dispose();
  session.runtime.executePendingJobs().dispose();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ScriptLimitError("Script stopped at the time limit.")), Math.max(0, deadline - Date.now()));
  });
  try {
    const result = await Promise.race([settled, timeout]);
    if (result.error) {
      const guestError = readGuestError(session, result.error, deadline);
      result.error.dispose();
      throw new ScriptLimitError(guestError.message, guestError.details);
    }
    const serialized = serializeFromGuest(ctx, session.bridge, result.value, limits.maxResultBytes, MAX_SERIALIZE_DEPTH);
    result.value.dispose();
    if (!serialized.ok) {
      if (serialized.reason === "limit") {
        throw new ScriptLimitError(`Result is larger than ${limits.maxResultBytes} bytes; return a smaller, filtered value.`);
      }
      if (serialized.reason === "cycle") throw new ScriptLimitError("Result contains a circular reference.");
      if (serialized.reason === "depth") throw new ScriptLimitError("Result exceeds maximum nesting depth.");
      if (serialized.reason === "vm") {
        if (Date.now() > deadline) throw new ScriptLimitError("Script stopped at the time limit.");
        if (memoryFull(session)) throw new ScriptLimitError("Script exceeded the memory limit.");
      }
      throw new ScriptLimitError("Result cannot be serialized as JSON.");
    }
    return serialized.value;
  } finally {
    clearTimeout(timer);
  }
}

export async function executeCode(
  code: string,
  host: CodeHost,
  limits: CodeLimits = CODE_LIMITS,
  onStart: () => void = () => undefined,
): Promise<McpToolCallResult> {
  const memory = new WebAssembly.Memory({
    initial: Math.floor(limits.initialMemoryBytes / WASM_PAGE_BYTES),
    maximum: Math.floor(limits.memoryBytes / WASM_PAGE_BYTES),
  });
  const module = await newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmMemory: memory }));
  const runtime = module.newRuntime();
  runtime.setMemoryLimit(limits.memoryBytes);
  runtime.setMaxStackSize(limits.stackBytes);
  onStart();
  const deadline = Date.now() + limits.timeoutMs;
  runtime.setInterruptHandler(() => Date.now() > deadline);
  const session: Session = {
    memory,
    initialMemoryBytes: limits.initialMemoryBytes,
    runtime,
    ctx: runtime.newContext(),
    bridge: undefined,
    pending: new Set(),
    active: new Set(),
    handles: [],
    logs: [],
    calls: [],
    finished: false,
    droppedLogs: 0,
  };
  const report = () => ({
    logs: session.droppedLogs > 0 ? [...session.logs, `(${session.droppedLogs} more log lines dropped)`] : session.logs,
    calls: session.calls,
  });
  let outcome: { ok: true; result: unknown } | { ok: false; error: string; details?: unknown };
  try {
    installHost(session, host, limits);
    const result = await runScript(session, code, limits, deadline);
    outcome = { ok: true, result };
  } catch (error) {
    const fallback = memoryFull(session) ? "Script exceeded the memory limit." : "Script failed.";
    const message = error instanceof ScriptLimitError ? error.message : fallback;
    const details = error instanceof ScriptLimitError ? error.details : undefined;
    outcome = details !== undefined ? { ok: false, error: message, details } : { ok: false, error: message };
  } finally {
    close(session);
    if (session.active.size > 0) {
      await Promise.allSettled([...session.active]);
    }
  }
  return outcome.ok
    ? toolResult({ result: outcome.result, ...report() })
    : toolResult({ error: outcome.error, ...(outcome.details !== undefined ? { details: outcome.details } : {}), ...report() }, true);
}
