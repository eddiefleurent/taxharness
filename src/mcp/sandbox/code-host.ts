import type { QuickJSContext, QuickJSDeferredPromise, QuickJSHandle, QuickJSRuntime } from "quickjs-emscripten-core";
import { isRecord } from "../../tax/core/guards.js";
import {
  formatGuestLog,
  type GuestBridge,
  installGuestBridge,
  MAX_SERIALIZE_DEPTH,
  newGuestError,
  serializeErrorMessage,
  serializeFromGuest,
} from "./guest-bridge.js";
import { GUEST_HARDENING_SOURCE } from "./guest-hardening-source.js";
import { jsonExceedsDepth, jsonForGuest } from "./json-depth-guard.js";
import {
  isHostStackOverflowError,
  isWasmMemoryTrap,
  memoryFull,
  type RuntimeState,
  runtimeFailure,
  ScriptLimitError,
  STACK_LIMIT_ERROR,
  safeDispose,
} from "./sandbox-guards.js";
import { MAX_NATIVE_DEPTH } from "./source-depth-guard.js";

const MAX_TOOL_NAME_BYTES = 256;
const MAX_SEARCH_ARG_BYTES = 2048;

export type HostOutcome = { ok: true; data: unknown } | { ok: false; error: string; details?: unknown };

export interface CodeHost {
  call(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<HostOutcome>;
  search(query: unknown, category: unknown, signal?: AbortSignal): Promise<HostOutcome>;
}

interface CallRecord {
  name: string;
  ok: boolean;
}

export interface SandboxSession extends RuntimeState {
  runtime: QuickJSRuntime;
  ctx: QuickJSContext;
  bridge: GuestBridge | undefined;
  pending: Set<QuickJSDeferredPromise>;
  active: Set<Promise<void>>;
  handles: QuickJSHandle[];
  logs: string[];
  calls: CallRecord[];
  finished: boolean;
  abortError?: ScriptLimitError;
  droppedLogs: number;
  abort: (error: ScriptLimitError) => void;
  fatal: Promise<never>;
}

interface HostBridgeLimits {
  maxCalls: number;
  maxLogs: number;
  maxLogChars: number;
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

export function installHost(session: SandboxSession, host: CodeHost, limits: HostBridgeLimits, maxCallArgsBytes: number): void {
  const { ctx } = session;
  const json = ctx.getProp(ctx.global, "JSON");
  const parse = ctx.getProp(json, "parse");
  json.dispose();
  session.handles.push(parse);
  const bridge = installGuestBridge(ctx);
  session.handles.push(bridge.serializeJson, bridge.formatLog, bridge.extractError, bridge.makeStackError);
  session.bridge = bridge;
  const isDiscarded = () => session.discardModule;
  const runHostBridge = <T>(fn: () => T): { ok: true; value: T } | { ok: false } => {
    if (session.finished) return { ok: false };
    try {
      const value = fn();
      return session.finished ? { ok: false } : { ok: true, value };
    } catch (err) {
      if (isHostStackOverflowError(err)) {
        session.abort(new ScriptLimitError(runtimeFailure(session, err)));
        return { ok: false };
      }
      if (err instanceof ScriptLimitError && err.message === STACK_LIMIT_ERROR) {
        session.abort(err);
        return { ok: false };
      }
      throw err;
    }
  };
  const toGuest = (value: unknown): QuickJSHandle => {
    const serialized = jsonForGuest(value ?? null);
    if (serialized === undefined) throw new TypeError("Tool result cannot be serialized.");
    if (jsonExceedsDepth(serialized, MAX_NATIVE_DEPTH)) throw new ScriptLimitError(STACK_LIMIT_ERROR);
    const text = ctx.newString(serialized);
    let parsed: ReturnType<QuickJSContext["callFunction"]>;
    let hostStackOverflow = false;
    try {
      parsed = ctx.callFunction(parse, ctx.undefined, text);
    } catch (err) {
      hostStackOverflow = isHostStackOverflowError(err);
      throw err;
    } finally {
      if (!hostStackOverflow) safeDispose(text);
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
      let exceedsDepth = false;
      try {
        try {
          value = outcome.ok ? toGuest(outcome.data) : undefined;
        } catch (err) {
          exceedsDepth = err instanceof ScriptLimitError && err.message === STACK_LIMIT_ERROR;
          if (isHostStackOverflowError(err)) throw err;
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
            ? exceedsDepth
              ? ctx.unwrapResult(ctx.callFunction(bridge.makeStackError, ctx.undefined))
              : ctx.newError("Tool result is too large for the sandbox.")
            : newGuestError(ctx, parse, outcome.error, outcome.details);
          promise.reject(error);
          safeDispose(error);
          error = undefined;
        }
        session.pending.delete(promise);
        safeDispose(promise);
        const jobs = session.runtime.executePendingJobs();
        if (session.discardModule) return;
        safeDispose(jobs);
      } catch (err) {
        session.abort(new ScriptLimitError(runtimeFailure(session, err)));
        if (session.discardModule) return;
        safeDispose(value);
        safeDispose(error);
        session.pending.delete(promise);
        safeDispose(promise);
      }
    });
    return promise.handle;
  };
  const rejectAsync = (error: string): QuickJSHandle =>
    deferred((settle) => {
      queueMicrotask(() => settle({ ok: false, error }));
    });
  const call = ctx.newFunction("call", (nameHandle, argsHandle) => {
    if (session.finished) return;
    if (session.calls.length >= limits.maxCalls) {
      return rejectAsync(`Tool-call limit of ${limits.maxCalls} reached.`);
    }
    if (nameHandle === undefined || ctx.typeof(nameHandle) !== "string") {
      return rejectAsync("taxharness.call needs a tool name and an arguments object.");
    }
    const nameBridge = runHostBridge(() => serializeFromGuest(ctx, session.bridge, nameHandle, MAX_TOOL_NAME_BYTES, 1, isDiscarded));
    if (!nameBridge.ok) return;
    const nameResult = nameBridge.value;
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
      const argsBridge = runHostBridge(() =>
        serializeFromGuest(ctx, session.bridge, argsHandle, maxCallArgsBytes, MAX_SERIALIZE_DEPTH, isDiscarded),
      );
      if (!argsBridge.ok) return;
      const argsResult = argsBridge.value;
      if (!argsResult.ok) {
        if (argsResult.reason === "stack") {
          session.abort(new ScriptLimitError(STACK_LIMIT_ERROR));
          return;
        }
        return rejectAsync(serializeErrorMessage("Tool input", argsResult.reason, maxCallArgsBytes));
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
    if (session.finished) return;
    if (session.calls.length >= limits.maxCalls) {
      return rejectAsync(`Tool-call limit of ${limits.maxCalls} reached.`);
    }
    let query: unknown;
    if (queryHandle !== undefined && ctx.typeof(queryHandle) !== "undefined") {
      const queryBridge = runHostBridge(() =>
        serializeFromGuest(ctx, session.bridge, queryHandle, MAX_SEARCH_ARG_BYTES, MAX_SERIALIZE_DEPTH, isDiscarded),
      );
      if (!queryBridge.ok) return;
      const queryResult = queryBridge.value;
      if (!queryResult.ok) {
        if (queryResult.reason === "stack") {
          session.abort(new ScriptLimitError(STACK_LIMIT_ERROR));
          return;
        }
        return rejectAsync(serializeErrorMessage("Search query", queryResult.reason, MAX_SEARCH_ARG_BYTES));
      }
      query = queryResult.value;
    }
    let category: unknown;
    if (categoryHandle !== undefined && ctx.typeof(categoryHandle) !== "undefined") {
      const categoryBridge = runHostBridge(() =>
        serializeFromGuest(ctx, session.bridge, categoryHandle, MAX_SEARCH_ARG_BYTES, MAX_SERIALIZE_DEPTH, isDiscarded),
      );
      if (!categoryBridge.ok) return;
      const categoryResult = categoryBridge.value;
      if (!categoryResult.ok) {
        if (categoryResult.reason === "stack") {
          session.abort(new ScriptLimitError(STACK_LIMIT_ERROR));
          return;
        }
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
    if (session.finished) return;
    if (session.logs.length < limits.maxLogs) {
      const line = runHostBridge(() => formatGuestLog(ctx, session.bridge, args, limits.maxLogChars, isDiscarded));
      if (line.ok) session.logs.push(line.value);
    } else session.droppedLogs += 1;
  });
  const hostObject = ctx.newObject();
  ctx.setProp(hostObject, "call", call);
  ctx.setProp(hostObject, "search", search);
  ctx.setProp(hostObject, "log", log);
  ctx.setProp(ctx.global, "__taxharness", hostObject);
  for (const handle of [call, search, log, hostObject]) handle.dispose();
  ctx.unwrapResult(ctx.evalCode(PRELUDE, "taxharness-prelude.js")).dispose();
  const hardening = ctx.unwrapResult(ctx.evalCode(GUEST_HARDENING_SOURCE, "taxharness-hardening.js"));
  try {
    ctx.unwrapResult(ctx.callFunction(hardening, ctx.undefined, bridge.makeStackError)).dispose();
  } finally {
    hardening.dispose();
  }
}
