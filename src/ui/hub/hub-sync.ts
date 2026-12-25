import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { canonicalJson } from "../../workspace/return-snapshot.js";
import { shortHash } from "../review/filing-runner.js";
import type { HubCheckpoint } from "./active-hub-return.js";
import type { HubSyncApi } from "./hub-client.js";

export type HubSyncStatus = "filed" | "saved" | "saving" | "remote" | "conflict" | "blocked" | "retrying" | "missing";

interface HubSyncOptions {
  api: HubSyncApi;
  readLocal: () => TaxReturnInputDraft | null;
  commitPending: () => void;
  hasUncommitted: () => boolean;
  canSave: (input: TaxReturnInputDraft) => boolean;
  applyRemote: (input: TaxReturnInputDraft) => void;
  onStatus: (status: HubSyncStatus) => void;
  debounceMs: number;
  retryMs: number;
}

interface HubLink {
  workspaceId: string;
  taxYear: number;
  head: number;
  synced: string | null;
  attempted: string | null;
  explicit: string | null;
  stale: boolean;
  halted: boolean;
}

const MAX_BACKOFF_STEPS = 4;

const fingerprint = (json: string) => `${json.length}:${shortHash(json)}`;
export const returnFingerprint = (input: TaxReturnInputDraft) => fingerprint(canonicalJson(input));

export function createHubSync(options: HubSyncOptions) {
  const { api } = options;
  let link: HubLink | null = null;
  let status: HubSyncStatus = "saved";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let chain: Promise<void> = Promise.resolve();

  const show = (next: HubSyncStatus) => {
    if (status === next) return;
    status = next;
    options.onStatus(next);
  };
  const enqueue = (task: () => Promise<void>) => {
    chain = chain.then(task, task);
    return chain;
  };
  const localState = (at: HubLink) => {
    const input = options.readLocal();
    if (input === null) return null;
    const json = canonicalJson(input);
    return { input, json, dirty: json !== at.synced, savable: input.taxYear === at.taxYear && options.canSave(input) };
  };
  const hasUnsaved = () => link !== null && (options.hasUncommitted() || localState(link)?.dirty === true);
  const schedule = (at: HubLink, delayMs: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => void enqueue(() => synchronize(at, false)), delayMs);
  };
  const halt = (at: HubLink, reason: "conflict" | "missing") => {
    at.halted = true;
    at.explicit = null;
    clearTimeout(timer);
    show(reason);
  };
  const fail = (at: HubLink, kind: "missing" | "failed") => {
    if (link !== at) return;
    if (kind === "missing") return halt(at, "missing");
    show("retrying");
    schedule(at, options.retryMs * 2 ** Math.min(failures, MAX_BACKOFF_STEPS));
    failures += 1;
  };
  const adopt = (at: HubLink, head: number, json: string) => {
    Object.assign(at, { head, synced: json, attempted: null, stale: false, halted: false });
    failures = 0;
  };

  const reconcile = async (at: HubLink) => {
    const remote = await api.read(at.workspaceId);
    if (link !== at) return;
    if (remote.kind !== "read") return fail(at, remote.kind);
    if (remote.head === at.head) {
      at.stale = false;
      return;
    }
    options.commitPending();
    const remoteJson = canonicalJson(remote.input);
    const local = localState(at);
    if (remoteJson !== at.synced && remoteJson !== at.attempted) at.explicit = null;
    if (remoteJson === at.synced || remoteJson === at.attempted || remoteJson === local?.json) {
      return adopt(at, remote.head, remoteJson);
    }
    if (local?.dirty === true || options.hasUncommitted()) return halt(at, "conflict");
    adopt(at, remote.head, remoteJson);
    options.applyRemote(remote.input);
    show("remote");
  };

  const push = async (at: HubLink, drain: boolean): Promise<void> => {
    const local = localState(at);
    if (!local?.dirty) {
      at.explicit = null;
      if (status !== "remote") show("saved");
      return;
    }
    if (!local.savable) return show("blocked");
    show("saving");
    at.attempted = local.json;
    if (at.explicit !== local.json) at.explicit = null;
    const outcome = await api.save(at.workspaceId, at.head, local.input, at.explicit !== null);
    if (outcome.kind === "saved") {
      adopt(at, outcome.head, local.json);
      if (outcome.adjusted) at.synced = null;
      else if (at.explicit === local.json) at.explicit = null;
      if (link !== at) return;
      if (drain || outcome.adjusted) return push(at, drain);
      if (localState(at)?.dirty !== true) show("saved");
      else schedule(at, options.debounceMs);
      return;
    }
    if (link !== at) return;
    if (outcome.kind === "filed") return show("filed");
    if (outcome.kind !== "conflict") return fail(at, outcome.kind);
    at.stale = true;
    return synchronize(at, drain);
  };

  async function synchronize(at: HubLink, drain: boolean): Promise<void> {
    if (link !== at || at.halted) return;
    if (at.stale) await reconcile(at);
    if (link !== at || at.halted || at.stale) return;
    await push(at, drain);
  }

  const detach = () => {
    const at = link;
    const last = at && localState(at);
    link = null;
    clearTimeout(timer);
    if (!at || !last) return;
    void enqueue(async () => {
      if (at.halted || at.stale || !last.savable || last.json === at.synced) return;
      await api.save(at.workspaceId, at.head, last.input);
    });
  };

  const resolve = (apply: (at: HubLink, remote: { head: number; input: TaxReturnInputDraft }) => Promise<void>) =>
    enqueue(async () => {
      const at = link;
      if (!at) return;
      const remote = await api.read(at.workspaceId);
      if (link !== at) return;
      if (remote.kind === "missing") return halt(at, "missing");
      if (remote.kind === "read") await apply(at, remote);
    });

  return {
    attach(target: { workspaceId: string; taxYear: number; head: number }, input: TaxReturnInputDraft, conflicted = false): void {
      detach();
      const { workspaceId, taxYear, head } = target;
      link = { workspaceId, taxYear, head, synced: canonicalJson(input), attempted: null, explicit: null, stale: false, halted: false };
      failures = 0;
      show("saved");
      if (conflicted) halt(link, "conflict");
    },
    detach,
    checkpoint(): HubCheckpoint | undefined {
      if (!link) return undefined;
      options.commitPending();
      const local = localState(link);
      return local ? { head: link.head, unsaved: local.dirty, local: fingerprint(local.json) } : undefined;
    },
    noteLocal(): void {
      if (!link || link.halted) return;
      const local = localState(link);
      if (!local?.dirty) {
        if (status === "filed" || status === "saving" || status === "blocked") show("saved");
        return;
      }
      if (status !== "retrying") show(local.savable ? "saving" : "blocked");
      schedule(link, options.debounceMs);
    },
    noteRemote(revision: number): void {
      const at = link;
      if (!at) return;
      void enqueue(async () => {
        if (link !== at || at.halted || revision === at.head) return;
        at.stale = true;
        await synchronize(at, false);
      });
    },
    async flush(explicit = false): Promise<boolean> {
      const at = link;
      if (!at) return true;
      options.commitPending();
      clearTimeout(timer);
      if (explicit) at.explicit = localState(at)?.json ?? null;
      await enqueue(() => synchronize(at, true));
      return link === at && !at.halted && !at.stale && !hasUnsaved();
    },
    reloadLatest: (discardPending: () => void) =>
      resolve(async (at, remote) => {
        discardPending();
        adopt(at, remote.head, canonicalJson(remote.input));
        at.explicit = null;
        options.applyRemote(remote.input);
        show("remote");
      }),
    keepMine: () =>
      resolve(async (at, remote) => {
        options.commitPending();
        adopt(at, remote.head, canonicalJson(remote.input));
        at.explicit = localState(at)?.json ?? null;
        await push(at, true);
      }),
    hasUnsaved,
    leavingLosesEdits(): boolean {
      if (link === null || !hasUnsaved()) return false;
      return (
        status === "filed" ||
        link.halted ||
        link.stale ||
        status === "retrying" ||
        options.hasUncommitted() ||
        localState(link)?.savable !== true
      );
    },
  };
}
