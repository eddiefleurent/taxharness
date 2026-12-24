import { isRecord } from "../../tax/core/guards.js";
import { MAX_ERROR_CHARS } from "./guest-bridge.js";

export const MEMORY_LIMIT_ERROR = "Script exceeded the memory limit.";
export const SCRIPT_FAILED_ERROR = "Script failed.";

export class ScriptLimitError extends Error {}

const MEMORY_LIMIT_RATIO = 0.9;
const WASM_TRAP_PATTERN = /out of bounds|memory access|unreachable/i;
const MEMORY_ERROR_PATTERN = /out of memory|out of bounds memory access|memory access out of bounds/i;

export function guestErrorMessage(value: unknown, memoryFull: boolean): string {
  const raw = isRecord(value) && typeof value.message === "string" ? value.message : typeof value === "string" ? value : "";
  const name = isRecord(value) && typeof value.name === "string" ? value.name : "Error";
  if (/interrupted/i.test(raw)) return "Script stopped at the time limit.";
  if (/out of memory/i.test(raw) || (memoryFull && raw === "")) return MEMORY_LIMIT_ERROR;
  if (raw === "") return SCRIPT_FAILED_ERROR;
  if (/stack overflow/i.test(raw)) return "Script exceeded the stack limit.";
  return `${name}: ${raw}`.slice(0, MAX_ERROR_CHARS);
}

export function isWasmMemoryTrap(error: unknown): boolean {
  if (error instanceof WebAssembly.RuntimeError) return true;
  if (!isRecord(error)) return false;
  return error.name === "RuntimeError" && typeof error.message === "string" && WASM_TRAP_PATTERN.test(error.message);
}

export function isMemoryExhaustionError(error: unknown): boolean {
  if (isWasmMemoryTrap(error)) return true;
  if (!isRecord(error)) return false;
  if (error.code === "ERR_WORKER_OUT_OF_MEMORY") return true;
  return typeof error.message === "string" && MEMORY_ERROR_PATTERN.test(error.message);
}

export function isMemoryNearLimit(wasmByteLength: number, memoryBytes: number): boolean {
  return wasmByteLength >= Math.floor(memoryBytes * MEMORY_LIMIT_RATIO);
}

interface DisposableResource {
  readonly alive?: boolean;
  dispose(): void;
}

export function safeDispose(disposable: DisposableResource | undefined): void {
  if (!disposable) return;
  try {
    if (disposable.alive !== false) disposable.dispose();
  } catch {
    return;
  }
}

export function disposeSessionResources(session: {
  finished: boolean;
  pending: Set<DisposableResource>;
  handles: DisposableResource[];
  ctx: DisposableResource;
  runtime: DisposableResource;
}): void {
  session.finished = true;
  for (const deferred of session.pending) safeDispose(deferred);
  session.pending.clear();
  for (const handle of session.handles) safeDispose(handle);
  session.handles.length = 0;
  safeDispose(session.ctx);
  safeDispose(session.runtime);
}
