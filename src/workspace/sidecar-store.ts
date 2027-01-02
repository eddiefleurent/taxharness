import { join } from "node:path";
import { finishWorkspaceSweep, inferNextTargetHead, removeWorkspaceCommitJournal, stageWorkspaceCommitJournal } from "./commit-journal.js";
import { applyWorkspaceConfirmations } from "./confirmations.js";
import { assertNonSymlinkDir } from "./dir-guard.js";
import { type StoreResult, writeAtomicReplace } from "./fs-safe.js";
import {
  beginDeferredPrune,
  endDeferredPrune,
  flushDeferredPrunes,
  type IngestWarningEntry,
  PriorHintsSchema,
  prepareWorkspaceSidecar,
  readWorkspaceSidecarUnlocked,
  SIDECAR_FILE,
  type WorkspaceSidecar,
  WorkspaceSidecarSchema,
  writeWorkspaceSidecarUnlocked,
} from "./sidecar-io.js";
import { type WorkspaceRef, withWorkspaceReadRecovery } from "./store.js";

export {
  type IngestWarningEntry,
  PriorHintsSchema,
  readWorkspaceSidecarUnlocked,
  SIDECAR_FILE,
  type WorkspaceSidecar,
  WorkspaceSidecarSchema,
  writeWorkspaceSidecarUnlocked,
};

export function readWorkspaceSidecar(ref: WorkspaceRef): StoreResult<WorkspaceSidecar> {
  return withWorkspaceReadRecovery(ref, () => readWorkspaceSidecarUnlocked(ref));
}

export function readEffectiveRevisionInputUnlocked(
  ref: WorkspaceRef,
  record: { revision: number; input: Record<string, unknown> },
): { input: Record<string, unknown>; sidecar?: WorkspaceSidecar; sidecarError?: string } {
  const sidecar = readWorkspaceSidecarUnlocked(ref);
  if (!sidecar.ok) return { input: record.input, sidecarError: sidecar.error };
  const legacy = sidecar.value.confirmations;
  return { input: legacy ? applyWorkspaceConfirmations(record.input, legacy, record.revision) : record.input, sidecar: sidecar.value };
}

export function withSidecarRollback<T>(
  ref: WorkspaceRef,
  next: WorkspaceSidecar,
  append: (value: WorkspaceSidecar) => T,
  targetHead?: number,
  options?: { sweepRevisions?: readonly number[] },
): T {
  assertNonSymlinkDir(ref.dir, "workspace");
  const prepared = prepareWorkspaceSidecar(next);
  if (!prepared.ok) throw new Error(prepared.error);
  const resolvedTarget = targetHead ?? inferNextTargetHead(ref.dir);
  const sweepRevisions = options?.sweepRevisions;
  stageWorkspaceCommitJournal(ref.dir, resolvedTarget, prepared.value.value, sweepRevisions);
  let committed = false;
  beginDeferredPrune(ref.dir);
  try {
    const result = append(prepared.value.value);
    committed = true;
    writeAtomicReplace(join(ref.dir, SIDECAR_FILE), prepared.value.bytes);
    finishWorkspaceSweep(ref.dir, sweepRevisions);
    removeWorkspaceCommitJournal(ref.dir);
    for (const prune of flushDeferredPrunes(ref.dir)) prune();
    return result;
  } catch (err) {
    if (!committed && !sweepRevisions?.length) removeWorkspaceCommitJournal(ref.dir);
    throw err;
  } finally {
    endDeferredPrune(ref.dir);
  }
}
