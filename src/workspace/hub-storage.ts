import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { hasPendingHubRecovery, recoverHubCommitJournal, sweepStaleHubTrash } from "./commit-journal.js";
import { writeAtomicReplace } from "./fs-safe.js";
import {
  HUB_INDEX_FILE,
  type HubHousehold,
  type HubIndex,
  type HubReturn,
  parseHubReturn,
  readHubIndex,
  validHubIndex,
} from "./hub-index.js";
import { WorkspaceConflictError } from "./lock.js";
import { withSnapshotRecovery } from "./read-snapshot.js";
import { hubRestoreTarget, resolveWorkspaceRef, resolveWorkspaceRoot, type WorkspaceRef, workspaceState } from "./store.js";

const HUB_LOCK_FILE = ".hub-index.lock";

export class HubNotFoundError extends Error {}
export class HubRuleError extends Error {}
export type HubReturnView = HubReturn & { state: "workspace" | "missing" | "corrupt" };

export function hubRoot(rawRoot: string, create: boolean): string {
  const checked = resolveWorkspaceRoot(rawRoot);
  if (!checked.ok) throw new HubRuleError("Invalid workspace root directory.");
  if (create) {
    mkdirSync(checked.value, { recursive: true, mode: 0o700 });
    chmodSync(checked.value, 0o700);
  }
  return checked.value;
}

export function workspaceRef(root: string, id: string): WorkspaceRef {
  const ref = resolveWorkspaceRef(id, root);
  if (!ref.ok) throw new HubRuleError("Invalid return id.");
  return ref.value;
}

export function returnState(root: string, id: string): HubReturnView["state"] {
  const ref = resolveWorkspaceRef(id, root);
  const state = ref.ok ? workspaceState(ref.value) : "corrupt";
  return state === "workspace" || state === "missing" ? state : "corrupt";
}

export function loadIndex(root: string): HubIndex {
  const read = readHubIndex(root);
  if (!read.ok) throw new HubRuleError(read.error);
  return read.value;
}

export function writeIndex(root: string, next: HubIndex): HubIndex {
  const checked = validHubIndex(next);
  if (!checked.ok) throw new HubRuleError(checked.error);
  writeAtomicReplace(join(root, HUB_INDEX_FILE), `${JSON.stringify(checked.value, null, 2)}\n`);
  return checked.value;
}

const trashSweepOps = (root: string) => ({
  hasReturn: (id: string) => loadIndex(root).returns.some((entry) => entry.workspaceId === id),
  restoreTarget: (id: string) => hubRestoreTarget(resolveWorkspaceRef(id, root)),
});

function withExistingHubLock<T>(root: string, fn: (root: string) => T, pending = () => true, snapshot = false): T {
  const recoverAndRead = () => {
    sweepStaleHubTrash(root, trashSweepOps(root));
    recoverHubCommitJournal(root, {
      readIndex: () => loadIndex(root),
      writeIndex: (next) => writeIndex(root, next),
      resolveWorkspaceDir: (id) => {
        const ref = resolveWorkspaceRef(id, root);
        return ref.ok ? ref.value.dir : null;
      },
      parseEntry: parseHubReturn,
    });
    return fn(root);
  };
  return withSnapshotRecovery(root, HUB_LOCK_FILE, snapshot ? [HUB_INDEX_FILE] : [], pending, recoverAndRead, () => fn(root));
}

export const withHubLock = <T>(rawRoot: string, fn: (root: string) => T): T => withExistingHubLock(hubRoot(rawRoot, true), fn);
export const withHubReadRecovery = <T>(rawRoot: string, snapshot: boolean, fn: (root: string) => T): T => {
  const root = hubRoot(rawRoot, false);
  return withExistingHubLock(root, fn, () => hasPendingHubRecovery(root, trashSweepOps(root)), snapshot);
};

export function mutateHub<T>(rawRoot: string, fn: (index: HubIndex, root: string) => { next: HubIndex; value: T }): T {
  return withHubLock(rawRoot, (root) => {
    const current = loadIndex(root);
    const { next, value } = fn(structuredClone(current), root);
    writeIndex(root, { ...next, revision: current.revision + 1 });
    return value;
  });
}

export function findReturn(index: HubIndex, id: string, expectedRevision?: number): HubReturn {
  const entry = index.returns.find((candidate) => candidate.workspaceId === id);
  if (!entry) throw new HubNotFoundError("Return not found.");
  if (expectedRevision !== undefined && entry.revision !== expectedRevision)
    throw new WorkspaceConflictError("Return changed concurrently.");
  return entry;
}

export function findHousehold(index: HubIndex, id: string): HubHousehold {
  const household = index.households.find((candidate) => candidate.id === id);
  if (!household) throw new HubNotFoundError("Household not found.");
  return household;
}

export function newId(prefix: string, index: HubIndex): string {
  for (;;) {
    const id = `${prefix}-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    if (!index.households.some((h) => h.id === id) && !index.returns.some((r) => r.workspaceId === id)) return id;
  }
}
