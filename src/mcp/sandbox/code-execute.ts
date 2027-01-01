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
  formatGuestLog,
  type GuestBridge,
  installGuestBridge,
  MAX_SERIALIZE_DEPTH,
  newGuestError,
  serializeErrorMessage,
  serializeFromGuest,
} from "./guest-bridge.js";
import {
  disposeSessionResources,
  isMemoryExhaustionError,
  isMemoryNearLimit,
  isWasmMemoryTrap,
  MEMORY_LIMIT_ERROR,
  readGuestError,
  SCRIPT_FAILED_ERROR,
  ScriptLimitError,
  safeDispose,
} from "./sandbox-guards.js";

export const CODE_LIMITS = {
  memoryBytes: 128 * 1024 * 1024,
  initialMemoryBytes: 16 * 1024 * 1024,
  stackBytes: 128 * 1024,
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
const MAX_SEARCH_ARG_BYTES = 2048;

export function resolveCodeLimits(env: Readonly<Record<string, string | undefined>>): CodeLimits {
  const raw = env.TAXHARNESS_MCP_CODE_TIMEOUT_MS;
  const timeoutMs = raw !== undefined && /^\d+$/.test(raw) ? Number(raw) : CODE_LIMITS.timeoutMs;
  return { ...CODE_LIMITS, timeoutMs: Math.min(CODE_LIMITS.timeoutMs, Math.max(MIN_TIMEOUT_MS, timeoutMs)) };
}

export type HostOutcome = { ok: true; data: unknown } | { ok: false; error: string; details?: unknown };

export interface CodeHost {
  call(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<HostOutcome>;
  search(query: unknown, category: unknown, signal?: AbortSignal): Promise<HostOutcome>;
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
      if (typeof key !== "string" || key === "then" || key === "catch" || key === "finally") return undefined;
      const name = key.startsWith("taxharness_") ? key : "taxharness_" + key;
      return (args = {}) => target.call(name, args);
    },
  });
  globalThis.console = Object.freeze({ log: host.log, info: host.log, warn: host.log, error: host.log });
})();`;

const WASM_PAGE_BYTES = 65_536;

interface Session {
  memory: WebAssembly.Memory;
  memoryBytes: number;
  memoryExhausted: boolean;
  deadline: number;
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
  abort: (error: ScriptLimitError) => void;
  fatal: Promise<never>;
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
    let parsed: ReturnType<QuickJSContext["callFunction"]>;
    try {
      parsed = ctx.callFunction(parse, ctx.undefined, text);
    } finally {
      safeDispose(text);
    }
    return ctx.unwrapResult(parsed);
  };
  const deferred = (start: (settle: (outcome: HostOutcome) => void) => void): QuickJSHandle => {
    const promise = ctx.newPromise();
    session.pending.add(promise);
    start((outcome) => {
      if (session.finished || !promise.alive) return;
      let value: QuickJSHandle | undefined;
      let error: QuickJSHandle | undefined;
      try {
        try {
          value = outcome.ok ? toGuest(outcome.data) : undefined;
        } catch (err) {
          if (isWasmMemoryTrap(err) || memoryFull(session)) {
            session.memoryExhausted = true;
            throw err;
          }
          value = undefined;
        }
        if (value) {
          promise.resolve(value);
          safeDispose(value);
          value = undefined;
        } else {
          error = outcome.ok
            ? ctx.newError("Tool result is too large for the sandbox.")
            : newGuestError(ctx, parse, outcome.error, outcome.details);
          promise.reject(error);
          safeDispose(error);
          error = undefined;
        }
        session.pending.delete(promise);
        safeDispose(promise);
        safeDispose(session.runtime.executePendingJobs());
      } catch (err) {
        safeDispose(value);
        safeDispose(error);
        session.pending.delete(promise);
        safeDispose(promise);
        if (isMemoryExhaustionError(err)) session.memoryExhausted = true;
        const message = memoryFull(session)
          ? MEMORY_LIMIT_ERROR
          : Date.now() > session.deadline
            ? "Script stopped at the time limit."
            : SCRIPT_FAILED_ERROR;
        session.abort(new ScriptLimitError(message));
      }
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

function memoryFull(session: Session): boolean {
  return session.memoryExhausted || isMemoryNearLimit(session.memory.buffer.byteLength, session.memoryBytes);
}

async function runScript(session: Session, code: string, limits: CodeLimits, deadline: number): Promise<unknown> {
  const { ctx } = session;
  const evaluated = ctx.evalCode(`(async () => {\n${code}\n})()`, "taxharness-code.js");
  if (evaluated.error) {
    const guestError = readGuestError(ctx, session.bridge, evaluated.error, deadline, memoryFull(session));
    safeDispose(evaluated.error);
    throw new ScriptLimitError(guestError.message, guestError.details);
  }
  const promise = evaluated.value;
  const settled = ctx.resolvePromise(promise);
  safeDispose(promise);
  safeDispose(session.runtime.executePendingJobs());
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ScriptLimitError("Script stopped at the time limit.")), Math.max(0, deadline - Date.now()));
  });
  try {
    const result = await Promise.race([settled, timeout, session.fatal]);
    if (result.error) {
      const guestError = readGuestError(ctx, session.bridge, result.error, deadline, memoryFull(session));
      safeDispose(result.error);
      throw new ScriptLimitError(guestError.message, guestError.details);
    }
    const serialized = serializeFromGuest(ctx, session.bridge, result.value, limits.maxResultBytes, MAX_SERIALIZE_DEPTH);
    safeDispose(result.value);
    if (!serialized.ok) {
      if (serialized.reason === "limit") {
        throw new ScriptLimitError(`Result is larger than ${limits.maxResultBytes} bytes; return a smaller, filtered value.`);
      }
      if (serialized.reason === "cycle") throw new ScriptLimitError("Result contains a circular reference.");
      if (serialized.reason === "depth") throw new ScriptLimitError("Result exceeds maximum nesting depth.");
      if (serialized.reason === "promise") {
        throw new ScriptLimitError("Result contains an unawaited Promise; await async calls before returning.");
      }
      if (serialized.reason === "vm") {
        if (Date.now() > deadline) throw new ScriptLimitError("Script stopped at the time limit.");
        if (memoryFull(session)) throw new ScriptLimitError(MEMORY_LIMIT_ERROR);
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
  isCancelled: () => boolean = () => false,
): Promise<McpToolCallResult> {
  const memory = new WebAssembly.Memory({
    initial: Math.floor(limits.initialMemoryBytes / WASM_PAGE_BYTES),
    maximum: Math.floor(limits.memoryBytes / WASM_PAGE_BYTES),
  });
  const module = await newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmMemory: memory }));
  const runtime = module.newRuntime();
  runtime.setMemoryLimit(limits.memoryBytes);
  runtime.setMaxStackSize(limits.stackBytes);
  let rejectFatal: (error: ScriptLimitError) => void = () => undefined;
  const fatal = new Promise<never>((_, reject) => {
    rejectFatal = reject;
  });
  void fatal.catch(() => undefined);
  const session: Session = {
    memory,
    memoryBytes: limits.memoryBytes,
    memoryExhausted: false,
    deadline: Number.POSITIVE_INFINITY,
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
    abort(error) {
      if (session.finished) return;
      session.finished = true;
      rejectFatal(error);
    },
    fatal,
  };
  const report = () => ({
    logs: session.droppedLogs > 0 ? [...session.logs, `(${session.droppedLogs} more log lines dropped)`] : session.logs,
    calls: session.calls,
  });
  let outcome: { ok: true; result: unknown } | { ok: false; error: string; details?: unknown };
  try {
    installHost(session, host, limits);
    onStart();
    session.deadline = Date.now() + limits.timeoutMs;
    runtime.setInterruptHandler(() => Date.now() > session.deadline || isCancelled());
    const result = await runScript(session, code, limits, session.deadline);
    outcome = { ok: true, result };
  } catch (error) {
    if (isMemoryExhaustionError(error)) session.memoryExhausted = true;
    const fallback = memoryFull(session)
      ? MEMORY_LIMIT_ERROR
      : Date.now() > session.deadline
        ? "Script stopped at the time limit."
        : SCRIPT_FAILED_ERROR;
    const message = error instanceof ScriptLimitError ? error.message : fallback;
    const details = error instanceof ScriptLimitError ? error.details : undefined;
    outcome = details !== undefined ? { ok: false, error: message, details } : { ok: false, error: message };
  } finally {
    disposeSessionResources(session);
    if (session.active.size > 0) {
      await Promise.allSettled([...session.active]);
    }
  }
  return outcome.ok
    ? toolResult({ result: outcome.result, ...report() })
    : toolResult({ error: outcome.error, ...(outcome.details !== undefined ? { details: outcome.details } : {}), ...report() }, true);
}
