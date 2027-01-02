import variant from "@jitl/quickjs-ng-wasmfile-release-sync";
import { newQuickJSWASMModuleFromVariant, newVariant } from "quickjs-emscripten-core";
import type { McpToolCallResult } from "../core/protocol.js";
import { toolResult } from "../core/result.js";
import { type CodeHost, type HostOutcome, installHost, type SandboxSession } from "./code-host.js";
import { MAX_SERIALIZE_DEPTH, readGuestError, serializeFromGuest } from "./guest-bridge.js";
import {
  disposeSessionResources,
  MEMORY_LIMIT_ERROR,
  memoryFull,
  runtimeFailure,
  ScriptLimitError,
  STACK_LIMIT_ERROR,
  safeDispose,
} from "./sandbox-guards.js";
import { MAX_NATIVE_DEPTH, sourceExceedsDepth } from "./source-depth-guard.js";

export type { CodeHost, HostOutcome };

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
const MAX_CALL_ARGS_BYTES = CODE_LIMITS.maxResultBytes;
const WASM_PAGE_BYTES = 65_536;

export function resolveCodeLimits(env: Readonly<Record<string, string | undefined>>): CodeLimits {
  const raw = env.TAXHARNESS_MCP_CODE_TIMEOUT_MS;
  const timeoutMs = raw !== undefined && /^\d+$/.test(raw) ? Number(raw) : CODE_LIMITS.timeoutMs;
  return { ...CODE_LIMITS, timeoutMs: Math.min(CODE_LIMITS.timeoutMs, Math.max(MIN_TIMEOUT_MS, timeoutMs)) };
}

async function runScript(session: SandboxSession, code: string, limits: CodeLimits, deadline: number): Promise<unknown> {
  const { ctx } = session;
  const isDiscarded = () => session.discardModule;
  const source = `(async () => {\n${code}\n})()`;
  if (sourceExceedsDepth(source, MAX_NATIVE_DEPTH)) throw new ScriptLimitError(STACK_LIMIT_ERROR);
  const evaluated = ctx.evalCode(source, "taxharness-code.js");
  if (session.discardModule) throw new ScriptLimitError(STACK_LIMIT_ERROR);
  if (evaluated.error) {
    const guestError = readGuestError(ctx, session.bridge, evaluated.error, deadline, memoryFull(session), isDiscarded);
    if (session.discardModule) throw new ScriptLimitError(STACK_LIMIT_ERROR);
    safeDispose(evaluated.error);
    throw new ScriptLimitError(guestError.message, guestError.details);
  }
  const promise = evaluated.value;
  const settled = ctx.resolvePromise(promise);
  safeDispose(promise);
  const jobs = session.runtime.executePendingJobs();
  if (session.discardModule) throw new ScriptLimitError(STACK_LIMIT_ERROR);
  safeDispose(jobs);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ScriptLimitError("Script stopped at the time limit.")), Math.max(0, deadline - Date.now()));
  });
  try {
    const result = await Promise.race([settled, timeout, session.fatal]);
    if (session.discardModule) throw new ScriptLimitError(STACK_LIMIT_ERROR);
    if (result.error) {
      const guestError = readGuestError(ctx, session.bridge, result.error, deadline, memoryFull(session), isDiscarded);
      if (session.discardModule) throw new ScriptLimitError(STACK_LIMIT_ERROR);
      safeDispose(result.error);
      throw new ScriptLimitError(guestError.message, guestError.details);
    }
    const serialized = serializeFromGuest(ctx, session.bridge, result.value, limits.maxResultBytes, MAX_SERIALIZE_DEPTH, isDiscarded);
    if (session.discardModule) throw new ScriptLimitError(STACK_LIMIT_ERROR);
    safeDispose(result.value);
    if (!serialized.ok) {
      if (serialized.reason === "stack") throw new ScriptLimitError(STACK_LIMIT_ERROR);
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
  const session: SandboxSession = {
    memory,
    memoryBytes: limits.memoryBytes,
    memoryExhausted: false,
    discardModule: false,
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
      session.abortError = error;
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
    installHost(session, host, limits, MAX_CALL_ARGS_BYTES);
    onStart();
    session.deadline = Date.now() + limits.timeoutMs;
    runtime.setInterruptHandler(() => session.finished || Date.now() > session.deadline || isCancelled());
    const result = await runScript(session, code, limits, session.deadline);
    if (session.abortError) throw session.abortError;
    outcome = { ok: true, result };
  } catch (caught) {
    const error = session.abortError ?? caught;
    const message = error instanceof ScriptLimitError ? error.message : runtimeFailure(session, error);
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
