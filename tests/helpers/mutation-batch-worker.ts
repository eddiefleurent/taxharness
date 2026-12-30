import { parentPort } from "node:worker_threads";
import { checkMutationBatch } from "./mutation-batch-check.ts";

interface BatchJob {
  id: number;
  rels: readonly string[];
  root: string;
}

parentPort?.on("message", (job: BatchJob) => {
  try {
    parentPort?.postMessage({ id: job.id, ...checkMutationBatch(job.rels, job.root) });
  } catch (error) {
    parentPort?.postMessage({ id: job.id, error: error instanceof Error ? (error.stack ?? error.message) : String(error) });
  }
});
