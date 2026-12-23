import { runCliffShardTask, type CliffShardTask } from "./cliff-catalog.js";

function postWorkerMessage(message: unknown): void {
  const post: unknown = Reflect.get(globalThis, "postMessage");
  if (typeof post === "function") {
    post.call(globalThis, message);
  }
}

function isCliffTaskMessage(value: unknown): value is { index: number; task: CliffShardTask } {
  return typeof value === "object" && value !== null && "index" in value && typeof value.index === "number" && "task" in value;
}

globalThis.addEventListener("message", (event: Event) => {
  if (!("data" in event) || !isCliffTaskMessage(event.data)) return;
  const { index, task } = event.data;
  try {
    const result = runCliffShardTask(task);
    postWorkerMessage({ index, result });
  } catch (error) {
    postWorkerMessage({
      index,
      error: error instanceof Error ? (error.stack ?? error.message) : String(error),
    });
  }
});
