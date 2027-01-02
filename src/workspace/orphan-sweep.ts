import { readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { assertWorkspaceRevisionsDir } from "./dir-guard.js";
import { errorCode, syncDir } from "./fs-safe.js";
import { type IngestWarningEntry, readWorkspaceSidecarUnlocked, type SidecarWriter, writeWorkspaceSidecarUnlocked } from "./sidecar-io.js";

const REVISIONS_DIR_NAME = "revisions";
const REVISION_FILE_PATTERN = /^(\d{6,15})\.json$/;

interface SweepUncommittedOptions {
  uncommittedTargetHead?: number;
  writeSidecar?: SidecarWriter;
}

function stripSweptWarningReferences(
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

export function sweepUncommittedRevisions(
  dir: string,
  currentHead: { head: number; redo: readonly number[] },
  options?: SweepUncommittedOptions,
): number[] {
  assertWorkspaceRevisionsDir(dir, REVISIONS_DIR_NAME, { allowMissing: true });
  const revisionsDir = join(dir, REVISIONS_DIR_NAME);
  let entries: string[];
  try {
    entries = readdirSync(revisionsDir);
  } catch {
    return [];
  }
  let maxCommitted = currentHead.head;
  for (const rev of currentHead.redo) maxCommitted = Math.max(maxCommitted, rev);
  const redoSet = new Set(currentHead.redo);
  const target = options?.uncommittedTargetHead;
  const candidates: Array<{ rev: number; name: string }> = [];
  for (const name of entries) {
    const match = REVISION_FILE_PATTERN.exec(name);
    if (!match?.[1]) continue;
    const rev = Number(match[1]);
    const targetedByJournal = target !== undefined && rev === target && rev > currentHead.head && !redoSet.has(rev);
    if (rev <= maxCommitted && !targetedByJournal) continue;
    candidates.push({ rev, name });
  }
  if (candidates.length === 0) return [];
  const sweptSet = new Set(candidates.map((candidate) => candidate.rev));
  if (!reconcileSidecarForSweep(dir, sweptSet, options?.writeSidecar)) return [];
  const removed: number[] = [];
  for (const { rev, name } of candidates) {
    try {
      unlinkSync(join(revisionsDir, name));
      removed.push(rev);
    } catch (err) {
      if (errorCode(err) !== "ENOENT") throw err;
    }
  }
  if (removed.length > 0) syncDir(revisionsDir);
  return removed;
}
