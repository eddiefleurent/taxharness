import os from "node:os";

const DEFAULT_FORMAL_WORKER_CAP = 4;
const MAX_FORMAL_WORKER_OVERRIDE = 16;

export function resolveFormalWorkerCount(
  taskCount: number,
  cpuCount = typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length,
): number {
  const safeTaskCount = Number.isFinite(taskCount) ? Math.max(0, Math.floor(taskCount)) : 0;
  if (safeTaskCount <= 1) return safeTaskCount;
  const raw = process.env.TAXHARNESS_FORMAL_WORKERS?.trim();
  if (raw !== undefined && /^\d+$/.test(raw)) {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isSafeInteger(parsed) && parsed >= 1) {
      return Math.min(parsed, MAX_FORMAL_WORKER_OVERRIDE, safeTaskCount);
    }
  }
  const safeCpuCount = Number.isFinite(cpuCount) ? Math.max(1, Math.floor(cpuCount)) : 1;
  return Math.min(Math.max(1, safeCpuCount - 1), DEFAULT_FORMAL_WORKER_CAP, safeTaskCount);
}

export async function runWorkerPool<TTask, TResult>(
  workerUrl: URL,
  tasks: readonly TTask[],
  workerCount: number,
  dispatchOrder?: readonly number[],
): Promise<TResult[]> {
  if (tasks.length === 0) return [];
  const safeWorkerCount = Number.isFinite(workerCount) ? Math.floor(workerCount) : 1;
  const count = Math.min(Math.max(1, safeWorkerCount), tasks.length);
  const order =
    dispatchOrder !== undefined && dispatchOrder.length === tasks.length
      ? dispatchOrder
      : Array.from({ length: tasks.length }, (_, index) => index);
  const workers: Worker[] = [];
  const terminateAll = () => {
    for (const worker of workers) {
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      worker.terminate();
    }
  };
  try {
    for (let i = 0; i < count; i++) {
      workers.push(new Worker(workerUrl.href, { type: "module" }));
    }
    return await new Promise<TResult[]>((resolve, reject) => {
      const results = new Array<TResult>(tasks.length);
      const inFlight = new Map<Worker, number>();
      const completedSlots = new Set<number>();
      let nextPos = 0;
      let settled = false;

      const fail = (error: unknown) => {
        if (settled) return;
        settled = true;
        terminateAll();
        reject(error instanceof Error ? error : new Error(String(error)));
      };

      const dispatch = (worker: Worker) => {
        if (settled || nextPos >= order.length) return;
        const index = order[nextPos++];
        if (index === undefined) return;
        inFlight.set(worker, index);
        try {
          worker.postMessage({ index, task: tasks[index] });
        } catch (error) {
          inFlight.delete(worker);
          fail(error);
        }
      };

      for (const worker of workers) {
        worker.onmessage = (event: MessageEvent<{ index?: number; result?: TResult; error?: string }>) => {
          if (settled) return;
          const payload = event.data;
          if (typeof payload !== "object" || payload === null || typeof payload.index !== "number") {
            fail(new Error("Invalid worker message payload"));
            return;
          }
          const { index, result, error } = payload;
          const expectedIndex = inFlight.get(worker);
          if (expectedIndex !== index || !Number.isInteger(index) || index < 0 || index >= tasks.length) {
            fail(new Error(`Unexpected worker task index ${String(index)} (expected ${String(expectedIndex)})`));
            return;
          }
          inFlight.delete(worker);
          if (error !== undefined) {
            fail(new Error(error));
            return;
          }
          if (result === undefined) {
            fail(new Error(`Missing worker result for task ${index}`));
            return;
          }
          if (completedSlots.has(index)) {
            fail(new Error(`Duplicate worker result for task ${index}`));
            return;
          }
          results[index] = result;
          completedSlots.add(index);
          if (completedSlots.size === tasks.length) {
            settled = true;
            resolve(results);
            return;
          }
          dispatch(worker);
        };
        worker.onerror = (event) => {
          fail(event.error ?? new Error(event.message || "Worker error"));
        };
        worker.onmessageerror = () => {
          fail(new Error("Worker message deserialization error"));
        };
        worker.addEventListener("close", () => {
          const activeIndex = inFlight.get(worker);
          if (!settled && activeIndex !== undefined) {
            fail(new Error(`Worker exited unexpectedly during task ${activeIndex}`));
          }
        });
        dispatch(worker);
      }
    });
  } finally {
    terminateAll();
  }
}
