import { runStateTaxShard, type StateTaxShardTask } from "./check-state-tax.js";
import { loadStateScheduleProbe, type StateScheduleProbe } from "./state-schedule-oracle.js";

function postWorkerMessage(message: unknown): void {
  const post: unknown = Reflect.get(globalThis, "postMessage");
  if (typeof post === "function") {
    post.call(globalThis, message);
  }
}

function isStateTaxTaskMessage(value: unknown): value is { index: number; task: StateTaxShardTask } {
  return typeof value === "object" && value !== null && "index" in value && typeof value.index === "number" && "task" in value;
}

let cachedBundlePath: string | undefined;
let probePromise: Promise<StateScheduleProbe> | undefined;

globalThis.addEventListener("message", async (event: Event) => {
  if (!("data" in event) || !isStateTaxTaskMessage(event.data)) return;
  const { index, task } = event.data;
  try {
    let probe: StateScheduleProbe | undefined;
    if (task.kind === "schedule") {
      if (cachedBundlePath !== task.probeBundlePath || !probePromise) {
        cachedBundlePath = task.probeBundlePath;
        probePromise = loadStateScheduleProbe(task.probeBundlePath);
      }
      probe = await probePromise;
    }
    const result = runStateTaxShard(task, probe);
    postWorkerMessage({ index, result });
  } catch (error) {
    postWorkerMessage({
      index,
      error: error instanceof Error ? (error.stack ?? error.message) : String(error),
    });
  }
});
