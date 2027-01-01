import { isRecord } from "../../tax/core/guards.js";

export const MEMORY_LIMIT_ERROR = "Script exceeded the memory limit.";
export const STACK_LIMIT_ERROR = "Script exceeded the stack limit.";
export const SCRIPT_FAILED_ERROR = "Script failed.";

export class ScriptLimitError extends Error {
  readonly details: unknown;
  constructor(message: string, details?: unknown) {
    super(message);
    this.details = details;
  }
}

export const STACK_ERROR_PATTERN = /stack overflow|maximum call stack size exceeded/i;
const MEMORY_LIMIT_RATIO = 0.9;
const WASM_TRAP_PATTERN = /out of bounds|memory access|unreachable/i;
const MEMORY_ERROR_PATTERN = /out of memory|out of bounds memory access|memory access out of bounds/i;

export function isHostStackOverflowError(error: unknown): boolean {
  return error instanceof RangeError && STACK_ERROR_PATTERN.test(error.message);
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

function isMemoryNearLimit(wasmByteLength: number, memoryBytes: number): boolean {
  return wasmByteLength >= Math.floor(memoryBytes * MEMORY_LIMIT_RATIO);
}

export interface RuntimeState {
  memory: WebAssembly.Memory;
  memoryBytes: number;
  memoryExhausted: boolean;
  discardModule: boolean;
  deadline: number;
}

export function memoryFull(session: RuntimeState): boolean {
  return session.memoryExhausted || isMemoryNearLimit(session.memory.buffer.byteLength, session.memoryBytes);
}

export function runtimeFailure(session: RuntimeState, error: unknown): string {
  if (isHostStackOverflowError(error)) {
    session.discardModule = true;
    return STACK_LIMIT_ERROR;
  }
  if (isMemoryExhaustionError(error)) session.memoryExhausted = true;
  if (memoryFull(session)) return MEMORY_LIMIT_ERROR;
  return Date.now() > session.deadline ? "Script stopped at the time limit." : SCRIPT_FAILED_ERROR;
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
  discardModule: boolean;
  pending: Set<DisposableResource>;
  handles: DisposableResource[];
  ctx: DisposableResource;
  runtime: DisposableResource;
}): void {
  session.finished = true;
  if (session.discardModule) return;
  for (const deferred of session.pending) safeDispose(deferred);
  session.pending.clear();
  for (const handle of session.handles) safeDispose(handle);
  session.handles.length = 0;
  safeDispose(session.ctx);
  safeDispose(session.runtime);
}
