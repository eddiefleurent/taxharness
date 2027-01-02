import { readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { assertWorkspaceRevisionsDir } from "./dir-guard.js";
import { errorCode, syncDir } from "./fs-safe.js";
import { type IngestWarningEntry, readWorkspaceSidecarUnlocked, type SidecarWriter, writeWorkspaceSidecarUnlocked } from "./sidecar-io.js";

const REVISIONS_DIR_NAME = "revisions";
const REVISION_FILE_PATTERN = /^(\d{6,15})\.json$/;

interface SweepUncommittedOptions {
  uncommittedTargetHead?: number;
  uncommittedTargets?: readonly number[];
  writeSidecar?: SidecarWriter;
}

function uncommittedTargetSet(options?: SweepUncommittedOptions): Set<number> {
  const targets = new Set<number>(options?.uncommittedTargets ?? []);
  if (options?.uncommittedTargetHead !== undefined) targets.add(options.uncommittedTargetHead);
  return targets;
}

export function isUncommittedRevision(
  currentHead: { head: number; redo: readonly number[] },
  rev: number,
  options?: SweepUncommittedOptions,
): boolean {
  let maxCommitted = currentHead.head;
  for (const redoRev of currentHead.redo) maxCommitted = Math.max(maxCommitted, redoRev);
  if (rev > maxCommitted) return true;
  const redoSet = new Set(currentHead.redo);
  return rev > currentHead.head && !redoSet.has(rev) && uncommittedTargetSet(options).has(rev);
}

export function stripSweptWarningReferences(
  entries: readonly IngestWarningEntry[] | undefined,
  swept: ReadonlySet<number>,
): { entries: IngestWarningEntry[] | undefined; changed: boolean } {
  if (!entries || entries.length === 0 || swept.size === 0) {
    return { entries: entries ? [...entries] : undefined, changed: false };
  }
  let changed = false;
  const remaining: IngestWarningEntry[] = [];
  for (const entry of entries) {
    if (entry.revision !== undefined && swept.has(entry.revision)) {
      changed = true;
      continue;
    }
    const dropLegacy = entry.resolvedAtRevision !== undefined && swept.has(entry.resolvedAtRevision);
    const nextResolved = entry.resolvedAtRevisions?.filter((rev) => !swept.has(rev));
    const listShrank =
      entry.resolvedAtRevisions !== undefined && nextResolved !== undefined && nextResolved.length !== entry.resolvedAtRevisions.length;
    if (!dropLegacy && !listShrank) {
      remaining.push(entry);
      continue;
    }
    changed = true;
    const { resolvedAtRevision: _legacy, resolvedAtRevisions: _list, ...rest } = entry;
    remaining.push({
      ...rest,
      ...(dropLegacy || entry.resolvedAtRevision === undefined ? {} : { resolvedAtRevision: entry.resolvedAtRevision }),
      ...(nextResolved && nextResolved.length > 0 ? { resolvedAtRevisions: nextResolved } : {}),
    });
  }
  return { entries: remaining, changed };
}

function reconcileSidecarForSweep(
  dir: string,
  swept: ReadonlySet<number>,
  writeSidecar: SidecarWriter = writeWorkspaceSidecarUnlocked,
): boolean {
  if (swept.size === 0) return true;
  const current = readWorkspaceSidecarUnlocked({ dir });
  if (!current.ok) return false;
  const stripped = stripSweptWarningReferences(current.value.ingestWarnings, swept);
  if (!stripped.changed) return true;
  try {
    const written = writeSidecar({ dir }, { ...current.value, ingestWarnings: stripped.entries });
    return written.ok;
  } catch {
    return false;
  }
}

export function findUncommittedRevisionCandidates(
  dir: string,
  currentHead: { head: number; redo: readonly number[] },
  options?: SweepUncommittedOptions,
): Array<{ rev: number; name: string }> {
  assertWorkspaceRevisionsDir(dir, REVISIONS_DIR_NAME, { allowMissing: true });
  const revisionsDir = join(dir, REVISIONS_DIR_NAME);
  let entries: string[];
  try {
    entries = readdirSync(revisionsDir);
  } catch {
    return [];
  }
  const candidates: Array<{ rev: number; name: string }> = [];
  for (const name of entries) {
    const match = REVISION_FILE_PATTERN.exec(name);
    if (!match?.[1]) continue;
    const rev = Number(match[1]);
    if (!isUncommittedRevision(currentHead, rev, options)) continue;
    candidates.push({ rev, name });
  }
  return candidates;
}

export function unlinkRevisionNumbers(
  dir: string,
  currentHead: { head: number; redo: readonly number[] },
  revisions: readonly number[],
): number[] {
  assertWorkspaceRevisionsDir(dir, REVISIONS_DIR_NAME, { allowMissing: true });
  const revisionsDir = join(dir, REVISIONS_DIR_NAME);
  const redoSet = new Set(currentHead.redo);
  const removed: number[] = [];
  for (const rev of new Set(revisions)) {
    if (!Number.isSafeInteger(rev) || rev < 1 || rev === currentHead.head || redoSet.has(rev)) continue;
    try {
      unlinkSync(join(revisionsDir, `${String(rev).padStart(6, "0")}.json`));
      removed.push(rev);
    } catch (err) {
      if (errorCode(err) !== "ENOENT") throw err;
    }
  }
  if (removed.length > 0) syncDir(revisionsDir);
  return removed;
}

export function sweepUncommittedRevisionsWithStatus(
  dir: string,
  currentHead: { head: number; redo: readonly number[] },
  options?: SweepUncommittedOptions,
): { removed: number[]; deferred: boolean } {
  const candidates = findUncommittedRevisionCandidates(dir, currentHead, options);
  if (candidates.length === 0) return { removed: [], deferred: false };
  const sweptSet = new Set(candidates.map((candidate) => candidate.rev));
  if (!reconcileSidecarForSweep(dir, sweptSet, options?.writeSidecar)) return { removed: [], deferred: true };
  const removed = unlinkRevisionNumbers(
    dir,
    currentHead,
    candidates.map((candidate) => candidate.rev),
  );
  return { removed, deferred: false };
}

export function sweepUncommittedRevisions(
  dir: string,
  currentHead: { head: number; redo: readonly number[] },
  options?: SweepUncommittedOptions,
): number[] {
  return sweepUncommittedRevisionsWithStatus(dir, currentHead, options).removed;
}
