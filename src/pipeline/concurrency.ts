import { GatewayRedirectError } from "../ai/index.js";

export const MAX_INGEST_CONCURRENCY = 32;
export const LOCAL_INGEST_CONCURRENCY = MAX_INGEST_CONCURRENCY;

export function normalizeConcurrency(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 1;
  return Math.min(Math.max(1, Math.trunc(value)), MAX_INGEST_CONCURRENCY);
}

export function resolveIngestConcurrency(raw: string | undefined, fallback: number): number {
  const text = raw?.trim() ?? "";
  if (text === "") return normalizeConcurrency(fallback);
  const parsed = Number(text);
  return normalizeConcurrency(Number.isFinite(parsed) ? parsed : fallback);
}

export function lptOrderIndices<T>(items: readonly T[], weight: (item: T) => number): number[] {
  return items
    .map((item, index) => ({ index, weight: weight(item) }))
    .sort((a, b) => b.weight - a.weight || a.index - b.index)
    .map(({ index }) => index);
}

interface StreamingPoolOptions<T, R> {
  concurrency: number;
  scheduleCompare?: (a: T, b: T) => number;
  errorCompare: (a: T, b: T) => number;
  worker: (item: T) => Promise<R>;
}

interface StreamingPool<T, R> {
  enqueue(items: readonly T[]): void;
  close(): void;
  drain(): Promise<void>;
  waitAll(): Promise<Map<T, R>>;
}

export function createBoundedStreamingPool<T, R>(options: StreamingPoolOptions<T, R>): StreamingPool<T, R> {
  const limit = normalizeConcurrency(options.concurrency);
  const queue: T[] = [];
  const results = new Map<T, R>();
  const errors: Array<{ item: T; error: unknown }> = [];
  let inFlight = 0;
  let closed = false;
  let failed = false;
  let resolveDone!: () => void;
  const donePromise = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });
  let doneResolved = false;

  const maybeFinish = (): void => {
    if (doneResolved) return;
    if (closed && inFlight === 0 && (failed || queue.length === 0)) {
      doneResolved = true;
      resolveDone();
    }
  };

  const popNext = (): T => {
    if (!options.scheduleCompare || queue.length <= 1) {
      const item = queue.shift();
      if (item === undefined) throw new Error("Empty ingest queue");
      return item;
    }
    let best = 0;
    for (let index = 1; index < queue.length; index++) {
      const candidate = queue[index];
      const incumbent = queue[best];
      if (candidate !== undefined && incumbent !== undefined && options.scheduleCompare(candidate, incumbent) < 0) best = index;
    }
    const [chosen] = queue.splice(best, 1);
    if (chosen === undefined) throw new Error("Empty ingest queue");
    return chosen;
  };

  const pump = (): void => {
    while (!failed && inFlight < limit && queue.length > 0) {
      const item = popNext();
      inFlight++;
      void options
        .worker(item)
        .then(
          (value) => {
            results.set(item, value);
          },
          (error: unknown) => {
            errors.push({ item, error });
            failed = true;
          },
        )
        .finally(() => {
          inFlight--;
          pump();
          maybeFinish();
        });
    }
  };

  let pumpScheduled = false;
  const schedulePump = (): void => {
    if (pumpScheduled) return;
    pumpScheduled = true;
    queueMicrotask(() => {
      pumpScheduled = false;
      pump();
      maybeFinish();
    });
  };

  return {
    enqueue(items: readonly T[]): void {
      if (closed || failed || items.length === 0) return;
      queue.push(...items);
      schedulePump();
    },
    close(): void {
      closed = true;
      maybeFinish();
    },
    async drain(): Promise<void> {
      failed = true;
      closed = true;
      maybeFinish();
      await donePromise;
    },
    async waitAll(): Promise<Map<T, R>> {
      closed = true;
      maybeFinish();
      await donePromise;
      if (errors.length > 0) {
        const redirect = errors.find(({ error }) => error instanceof GatewayRedirectError);
        if (redirect) throw redirect.error;
        errors.sort((a, b) => options.errorCompare(a.item, b.item));
        const first = errors[0];
        if (first) throw first.error;
      }
      return results;
    },
  };
}
