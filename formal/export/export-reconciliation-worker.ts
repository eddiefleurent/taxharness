import { type ReconciliationTask, runReconciliationTask } from "./check-export-reconciliation.js";

function postWorkerMessage(message: unknown): void {
  const post: unknown = Reflect.get(globalThis, "postMessage");
  if (typeof post === "function") {
    post.call(globalThis, message);
  }
}

function isReconciliationTaskMessage(value: unknown): value is { index: number; task: ReconciliationTask } {
  return typeof value === "object" && value !== null && "index" in value && typeof value.index === "number" && "task" in value;
}

globalThis.addEventListener("message", async (event: Event) => {
  if (!("data" in event) || !isReconciliationTaskMessage(event.data)) return;
  const { index, task } = event.data;
  try {
    postWorkerMessage({ index, result: await runReconciliationTask(task) });
  } catch (error) {
    postWorkerMessage({ index, error: error instanceof Error ? (error.stack ?? error.message) : String(error) });
  }
});
