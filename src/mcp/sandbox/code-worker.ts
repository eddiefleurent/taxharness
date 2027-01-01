import { parentPort } from "node:worker_threads";
import { isRecord } from "../../tax/core/guards.js";
import { toolResult } from "../core/result.js";
import { CODE_LIMITS, type CodeLimits, executeCode, type HostOutcome } from "./code-execute.js";

function asOutcome(value: unknown): HostOutcome {
  if (isRecord(value) && value.ok === true) return { ok: true, data: value.data };
  const error = isRecord(value) && typeof value.error === "string" ? value.error : "Tool call failed.";
  return isRecord(value) && value.details !== undefined ? { ok: false, error, details: value.details } : { ok: false, error };
}

function asLimits(value: unknown): CodeLimits {
  if (!isRecord(value)) return CODE_LIMITS;
  const rawTimeout = value.timeoutMs;
  const timeoutMs =
    typeof rawTimeout === "number" && Number.isFinite(rawTimeout) && rawTimeout > 0
      ? Math.min(CODE_LIMITS.timeoutMs, Math.max(100, Math.floor(rawTimeout)))
      : CODE_LIMITS.timeoutMs;
  const rawMaxCalls = value.maxCalls;
  const maxCalls =
    typeof rawMaxCalls === "number" && Number.isFinite(rawMaxCalls)
      ? Math.min(CODE_LIMITS.maxCalls, Math.max(0, Math.floor(rawMaxCalls)))
      : CODE_LIMITS.maxCalls;
  return { ...CODE_LIMITS, timeoutMs, maxCalls };
}

const port = parentPort;
const waiting = new Map<number, (outcome: HostOutcome) => void>();
let nextId = 0;

function request(message: Record<string, unknown>): Promise<HostOutcome> {
  return new Promise((resolve) => {
    nextId += 1;
    waiting.set(nextId, resolve);
    port?.postMessage({ ...message, id: nextId });
  });
}

port?.on("message", (message: unknown) => {
  if (!isRecord(message)) return;
  if (message.type === "reply" && typeof message.id === "number") {
    waiting.get(message.id)?.(asOutcome(message.outcome));
    waiting.delete(message.id);
    return;
  }
  if (message.type !== "run" || typeof message.code !== "string") return;
  const cancelView = message.cancelBuffer instanceof SharedArrayBuffer ? new Int32Array(message.cancelBuffer) : undefined;
  const isCancelled = cancelView ? () => Atomics.load(cancelView, 0) !== 0 : undefined;
  void executeCode(
    message.code,
    {
      call: (name, args) => request({ type: "call", name, args }),
      search: (query, category) => request({ type: "search", query, category }),
    },
    asLimits(message.limits),
    () => port.postMessage({ type: "started" }),
    isCancelled,
  ).then(
    (result) => port.postMessage({ type: "done", result }),
    () => port.postMessage({ type: "done", result: toolResult({ error: "Script failed.", logs: [], calls: [] }, true) }),
  );
});
