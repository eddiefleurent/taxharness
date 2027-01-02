import { accessSync, constants, lstatSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { errorCode, isPidDead, syncDir } from "./fs-safe.js";

const TRASH_DIR_PATTERN = /^\.trash-(\d+)-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.([\w-]+)$/;

export interface HubTrashSweepOps {
  hasReturn: (id: string) => boolean;
  restoreTarget: (id: string) => { dir: string; missing: boolean; intact: () => boolean } | null;
}

function canRemoveEntries(dir: string): boolean {
  try {
    accessSync(dir, constants.W_OK | constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function trashNeedsSweep(root: string, id: string, ops: HubTrashSweepOps): boolean {
  if (!ops.hasReturn(id)) return canRemoveEntries(root);
  const target = ops.restoreTarget(id);
  if (!target) return false;
  return target.missing || (target.intact() && canRemoveEntries(root));
}

export function hasPendingHubTrash(root: string, ops?: HubTrashSweepOps): boolean {
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch (err) {
    if (errorCode(err) === "ENOENT") return false;
    throw err;
  }
  for (const name of entries) {
    const match = TRASH_DIR_PATTERN.exec(name);
    if (!match?.[1] || !match[2] || !isPidDead(Number(match[1]))) continue;
    try {
      const stat = lstatSync(join(root, name));
      if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
      if (!ops || trashNeedsSweep(root, match[2], ops)) return true;
    } catch (err) {
      if (errorCode(err) !== "ENOENT") throw err;
    }
  }
  return false;
}

export function sweepStaleHubTrash(root: string, ops: HubTrashSweepOps): void {
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return;
  }
  for (const name of entries) {
    const match = TRASH_DIR_PATTERN.exec(name);
    if (!match?.[1] || !match[2] || !isPidDead(Number(match[1]))) continue;
    const candidate = join(root, name);
    try {
      const stat = lstatSync(candidate);
      if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
      const id = match[2];
      if (ops.hasReturn(id)) {
        const target = ops.restoreTarget(id);
        if (target?.missing) {
          renameSync(candidate, target.dir);
          syncDir(root);
        } else if (target?.intact()) {
          rmSync(candidate, { recursive: true, force: true });
          syncDir(root);
        }
      } else {
        rmSync(candidate, { recursive: true, force: true });
        syncDir(root);
      }
    } catch (err) {
      void err;
    }
  }
}
