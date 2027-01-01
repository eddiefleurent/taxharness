import { unlinkSync } from "node:fs";
import { errorCode } from "./fs-safe.js";

export type RevisionWriter = (path: string, contents: string) => void;

type DetachableRevision = { path: string; raw: Record<string, unknown>; parent: number | null };

function restoreRevision({ path, raw }: DetachableRevision, write: RevisionWriter): boolean {
  try {
    write(path, `${JSON.stringify(raw)}\n`);
    return true;
  } catch {
    return false;
  }
}

export function detachRetainedRoots(
  retained: ReadonlySet<number>,
  read: (revision: number) => DetachableRevision | null,
  write: RevisionWriter,
  restoreSidecar: () => void,
): void {
  const touched: Array<{ revision: number; before: DetachableRevision }> = [];
  try {
    for (const revision of retained) {
      const before = read(revision);
      if (!before || before.parent === null || retained.has(before.parent)) continue;
      touched.push({ revision, before });
      write(before.path, `${JSON.stringify({ ...before.raw, parent: null })}\n`);
    }
  } catch (err) {
    for (const { before } of touched) restoreRevision(before, write);
    if (touched.every(({ revision, before }) => read(revision)?.parent === before.parent)) restoreSidecar();
    throw err;
  }
}

export function unlinkPrunedRevisions(all: readonly number[], retained: ReadonlySet<number>, pathOf: (revision: number) => string): void {
  for (const revision of all) {
    if (retained.has(revision)) continue;
    try {
      unlinkSync(pathOf(revision));
    } catch (err) {
      if (errorCode(err) !== "ENOENT") throw err;
    }
  }
}
