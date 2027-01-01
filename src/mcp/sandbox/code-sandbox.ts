import { Worker, type WorkerOptions } from "node:worker_threads";
import { isRecord } from "../../tax/core/guards.js";
import type { McpToolCallResult, McpToolDefinition } from "../core/protocol.js";
import { toolResult } from "../core/result.js";
import { CODE_LIMITS, type CodeHost, type CodeLimits } from "./code-execute.js";
import { isMemoryExhaustionError, MEMORY_LIMIT_ERROR, SCRIPT_FAILED_ERROR } from "./sandbox-guards.js";

const MIB = 1024 * 1024;
const WORKER_OLD_GEN_HEADROOM_MB = 64;
const MIN_WORKER_OLD_GEN_MB = 192;
const WORKER_YOUNG_GEN_MB = 48;

export const CODE_EXECUTE_TOOL: McpToolDefinition = {
  name: "taxharness_code_execute",
  title: "Run a TaxHarness script",
  description: `Use for 2+ read/verify calls (calculate, receipts, check_gaps, cross_check, filing_plan): batch them in 1 round trip and return only needed fields. Runs an async JS body in a QuickJS sandbox (no fs, network, env or imports). await taxharness.call(name, args) or taxharness.<tool>(args) (read-only local tools only; else use taxharness_tool_call), await taxharness.search(queryOrOpts, category), console.log. Never do tax math in JS: get every figure from taxharness.call. Limits: ${CODE_LIMITS.timeoutMs / 1000} s, ${CODE_LIMITS.memoryBytes / MIB} MB, ${CODE_LIMITS.maxCalls} calls, ${CODE_LIMITS.maxResultBytes / 1024} KB result. Returns {result, logs, calls}.`,
  inputSchema: {
    type: "object",
    properties: { code: { type: "string", minLength: 1, maxLength: 20_000 } },
    required: ["code"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

const BOOT_LIMIT_MS = 15_000;
const GRACE_MS = 1_000;
const ACTIVE_SETTLE_GRACE_MS = 500;
const MIN_TIMEOUT_MS = 100;

type QueuedHostRequest =
  | { kind: "call"; id: unknown; name: string; args: Record<string, unknown> }
  | { kind: "search"; id: unknown; query: unknown; category: unknown };

function clampMaxCalls(value: number): number {
  return Number.isFinite(value) ? Math.min(CODE_LIMITS.maxCalls, Math.max(0, Math.floor(value))) : CODE_LIMITS.maxCalls;
}

function clampTimeoutMs(value: number): number {
  return Number.isFinite(value) && value > 0
    ? Math.min(CODE_LIMITS.timeoutMs, Math.max(MIN_TIMEOUT_MS, Math.floor(value)))
    : CODE_LIMITS.timeoutMs;
}

function isToolResult(value: unknown): value is McpToolCallResult {
  return (
    isRecord(value) &&
    Array.isArray(value.content) &&
    value.content.every((item) => isRecord(item) && item.type === "text" && typeof item.text === "string")
  );
}

export function workerOptionsFor(
  limits: CodeLimits,
  versions: Readonly<Record<string, string | undefined>> = process.versions,
): WorkerOptions {
  if (typeof versions.bun === "string" && versions.bun.length > 0) return { env: {} };
  return {
    env: {},
    resourceLimits: {
      maxOldGenerationSizeMb: Math.max(MIN_WORKER_OLD_GEN_MB, Math.ceil(limits.memoryBytes / MIB) + WORKER_OLD_GEN_HEADROOM_MB),
      maxYoungGenerationSizeMb: WORKER_YOUNG_GEN_MB,
    },
  };
}

export function runCodeInWorker(
  code: string,
  host: CodeHost,
  limits: CodeLimits = CODE_LIMITS,
  signal?: AbortSignal,
): Promise<McpToolCallResult> {
  if (signal?.aborted) {
    return Promise.resolve(toolResult({ error: "Tool call aborted.", logs: [], calls: [] }, true));
  }
  const maxCalls = clampMaxCalls(limits.maxCalls);
  const timeoutMs = clampTimeoutMs(limits.timeoutMs);
  const effectiveLimits: CodeLimits = { ...limits, maxCalls, timeoutMs };
  return new Promise((resolve) => {
    const worker = new Worker(new URL("./code-worker.ts", import.meta.url), workerOptionsFor(effectiveLimits));
    const cancelBuffer = new SharedArrayBuffer(4);
    const cancelFlag = new Int32Array(cancelBuffer);
    const controller = new AbortController();
    const calls: { name: string; ok: boolean }[] = [];
    const active = new Set<Promise<void>>();
    const callQueue: QueuedHostRequest[] = [];
    let deadline = Number.POSITIVE_INFINITY;
    let started = false;
    let callRunning = false;
    let finished = false;
    const onParentAbort = () => stopped("Tool call aborted.");
    const finish = (buildResult: () => McpToolCallResult) => {
      if (finished) return;
      finished = true;
      Atomics.store(cancelFlag, 0, 1);
      callQueue.length = 0;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onParentAbort);
      controller.abort();
      void (async () => {
        const keepAlive = setInterval(() => undefined, 1_000);
        try {
          await worker.terminate().catch(() => undefined);
          if (active.size > 0) {
            let settleTimer: ReturnType<typeof setTimeout> | undefined;
            try {
              await Promise.race([
                Promise.allSettled([...active]),
                new Promise<void>((done) => {
                  settleTimer = setTimeout(done, ACTIVE_SETTLE_GRACE_MS);
                }),
              ]);
            } finally {
              if (settleTimer !== undefined) clearTimeout(settleTimer);
            }
          }
        } finally {
          clearInterval(keepAlive);
        }
        resolve(buildResult());
      })();
    };
    const stopped = (error: string) => finish(() => toolResult({ error, logs: [], calls }, true));
    signal?.addEventListener("abort", onParentAbort, { once: true });
    let timer = setTimeout(() => stopped("Script sandbox did not start in time."), BOOT_LIMIT_MS);
    const reply = (id: unknown, outcome: unknown, fallbackError?: string) => {
      if (finished) return;
      try {
        worker.postMessage({ type: "reply", id, outcome });
      } catch {
        if (finished || fallbackError === undefined) return;
        try {
          worker.postMessage({ type: "reply", id, outcome: { ok: false, error: fallbackError } });
        } catch {
          return;
        }
      }
    };
    const pumpCallQueue = () => {
      if (callRunning || finished || callQueue.length === 0) return;
      if (Date.now() >= deadline) {
        stopped("Script stopped at the time limit.");
        return;
      }
      const next = callQueue.shift();
      if (!next) return;
      callRunning = true;
      const record = { name: next.kind === "call" ? next.name : "taxharness_tool_search", ok: false };
      calls.push(record);
      const run =
        next.kind === "call"
          ? () => host.call(next.name, next.args, controller.signal)
          : () => host.search(next.query, next.category, controller.signal);
      const failureError = next.kind === "call" ? "Tool call failed." : "Tool search failed.";
      const task = Promise.resolve()
        .then(run)
        .then(
          (outcome) => {
            if (isRecord(outcome) && outcome.ok === true) {
              record.ok = true;
              reply(next.id, outcome, failureError);
            } else {
              reply(next.id, isRecord(outcome) ? outcome : { ok: false, error: failureError }, failureError);
            }
          },
          () => reply(next.id, { ok: false, error: failureError }),
        )
        .finally(() => {
          active.delete(task);
          callRunning = false;
          pumpCallQueue();
        });
      active.add(task);
    };
    worker.on("message", (message: unknown) => {
      if (finished || !isRecord(message)) return;
      if (message.type === "started") {
        if (started) return;
        started = true;
        clearTimeout(timer);
        deadline = Date.now() + timeoutMs;
        timer = setTimeout(() => stopped("Script stopped at the time limit."), timeoutMs + GRACE_MS);
        return;
      }
      if (message.type === "done") {
        if (isToolResult(message.result)) {
          const doneResult = message.result;
          finish(() => doneResult);
        } else {
          stopped("Script failed.");
        }
        return;
      }
      if (message.type === "search") {
        if (calls.length + callQueue.length >= maxCalls) {
          reply(message.id, { ok: false, error: `Tool-call limit of ${maxCalls} reached.` });
          return;
        }
        callQueue.push({ kind: "search", id: message.id, query: message.query, category: message.category });
        pumpCallQueue();
        return;
      }
      if (message.type !== "call") return;
      const { name, args } = message;
      if (typeof name !== "string" || !isRecord(args)) {
        reply(message.id, { ok: false, error: "Tool call refused." });
        return;
      }
      if (calls.length + callQueue.length >= maxCalls) {
        reply(message.id, { ok: false, error: `Tool-call limit of ${maxCalls} reached.` });
        return;
      }
      callQueue.push({ kind: "call", id: message.id, name, args });
      pumpCallQueue();
    });
    worker.on("error", (error: unknown) => {
      stopped(isMemoryExhaustionError(error) ? MEMORY_LIMIT_ERROR : SCRIPT_FAILED_ERROR);
    });
    worker.on("exit", () => stopped("Script failed."));
    worker.postMessage({ type: "run", code, limits: effectiveLimits, cancelBuffer });
  });
}
