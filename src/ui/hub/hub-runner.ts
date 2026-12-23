import { defaultStorage } from "../draft/draft-keys.js";
import { RUNNER_PROVIDERS, type RunnerProviderId } from "../review/filing-runner.js";
import {
  bindRunnerBackend,
  notifyRunnerChanged,
  readSavedRecord,
  runnerStorageKey,
  writeSavedRecord,
} from "../review/filing-runner-store.js";
import { hubCheckoffApi, type RunnerDelta } from "./hub-client.js";

type RunnerEntries = Readonly<Record<string, string>>;
type RunnerCheckoffs = Readonly<Record<string, RunnerEntries>>;

function applyDelta(entries: RunnerEntries, delta: RunnerDelta): RunnerEntries {
  const removed = new Set(delta.remove);
  return { ...Object.fromEntries(Object.entries(entries).filter(([id]) => !removed.has(id))), ...delta.set };
}

function diffEntries(before: RunnerEntries, after: RunnerEntries): Pick<RunnerDelta, "set" | "remove"> {
  return {
    set: Object.fromEntries(Object.entries(after).filter(([id, fingerprint]) => before[id] !== fingerprint)),
    remove: Object.keys(before).filter((id) => after[id] === undefined),
  };
}

interface HubRunnerTarget {
  workspaceId: string;
  taxYear: number;
  adoptDevice: boolean;
}

const pending = new Map<string, ReturnType<typeof createRunner>>();

function createRunner(workspaceId: string, taxYear: number, key: string) {
  let active: symbol | null = null;
  const notify = () => {
    if (active !== null) notifyRunnerChanged();
  };
  let confirmed: RunnerCheckoffs = {};
  let queue: RunnerDelta[] = [];
  let failed = false;
  let chain: Promise<void> = Promise.resolve();
  const enqueue = (task: () => Promise<void>) => {
    chain = chain.then(task, task);
  };
  const settle = (checkoffs: RunnerCheckoffs | null) => {
    failed = checkoffs === null && queue.length > 0;
    if (checkoffs) confirmed = checkoffs;
  };
  const drain = async () => {
    for (let next = queue[0]; next; next = queue[0]) {
      const checkoffs = await hubCheckoffApi.save(workspaceId, next);
      if (checkoffs) queue = queue.slice(1);
      if (!queue.length && pending.get(key) === runner) pending.delete(key);
      settle(checkoffs);
      notify();
      if (!checkoffs) return;
    }
  };
  const read = (provider: RunnerProviderId) =>
    queue.filter((delta) => delta.provider === provider).reduce(applyDelta, confirmed[provider] ?? {});
  const write = (provider: RunnerProviderId, record: Readonly<Record<string, string>>) => {
    queue = [...queue, { provider, ...diffEntries(read(provider), record) }];
    pending.set(key, runner);
    notify();
    enqueue(drain);
  };
  const adoptDeviceRecords = () => {
    const storage = defaultStorage();
    const found = RUNNER_PROVIDERS.map(({ id }) => ({ id, key: runnerStorageKey(taxYear, id) }))
      .map((slot) => ({ ...slot, record: readSavedRecord(storage, slot.key) }))
      .filter((slot) => Object.keys(slot.record).length > 0);
    for (const { id, record } of found) write(id, record);
    enqueue(async () => {
      if (queue.length === 0) for (const { key } of found) writeSavedRecord(storage, key, {});
    });
  };

  const runner = {
    bind(adoptDevice: boolean) {
      const token = Symbol();
      active = token;
      const unbind = bindRunnerBackend({ taxYear, read, write, failed: () => failed });
      if (adoptDevice) adoptDeviceRecords();
      return () => {
        if (active === token) active = null;
        unbind();
      };
    },
    refresh() {
      enqueue(async () => {
        await drain();
        const latest = await hubCheckoffApi.read(workspaceId);
        if (latest) confirmed = latest;
        notify();
      });
    },
  };
  return runner;
}

export function bindHubRunner({ workspaceId, taxYear, adoptDevice }: HubRunnerTarget) {
  const key = `${taxYear}:${workspaceId}`;
  const runner = pending.get(key) ?? createRunner(workspaceId, taxYear, key);
  const unbind = runner.bind(adoptDevice);
  let disposed = false;
  return {
    refresh() {
      if (!disposed) runner.refresh();
    },
    dispose() {
      if (!disposed) unbind();
      disposed = true;
    },
  };
}
