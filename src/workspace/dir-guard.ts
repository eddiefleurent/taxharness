import { lstatSync } from "node:fs";
import { join } from "node:path";
import { errorCode } from "./fs-safe.js";

type DirGuardResult = { ok: true } | { ok: false; code?: string; error: string };

interface DirGuardOptions {
  allowMissing?: boolean;
}

function toDirGuardError(result: Exclude<DirGuardResult, { ok: true }>): Error {
  return result.code ? Object.assign(new Error(result.error), { code: result.code }) : new Error(result.error);
}

export function checkNonSymlinkDir(dir: string, label: string, options?: DirGuardOptions): DirGuardResult {
  try {
    const stat = lstatSync(dir);
    if (stat.isSymbolicLink()) {
      return { ok: false, code: "ELOOP", error: `Invalid ${label}: symlinks are not allowed in the path.` };
    }
    if (!stat.isDirectory()) {
      return { ok: false, code: "ENOTDIR", error: `Invalid ${label}: path is not a directory.` };
    }
    return { ok: true };
  } catch (err) {
    const code = errorCode(err);
    if (code === "ENOENT") {
      if (options?.allowMissing) return { ok: true };
      return { ok: false, code, error: `Invalid ${label}: directory not found.` };
    }
    return { ok: false, ...(code ? { code } : {}), error: `Invalid ${label}: unable to inspect directory.` };
  }
}

export function assertNonSymlinkDir(dir: string, label: string, options?: DirGuardOptions): void {
  const checked = checkNonSymlinkDir(dir, label, options);
  if (!checked.ok) throw toDirGuardError(checked);
}

export function checkWorkspaceRevisionsDir(dir: string, revisionsDirName: string, options?: DirGuardOptions): DirGuardResult {
  const ws = checkNonSymlinkDir(dir, "workspace", options);
  if (!ws.ok) return ws;
  return checkNonSymlinkDir(join(dir, revisionsDirName), "workspace revisions", options);
}

export function assertWorkspaceRevisionsDir(dir: string, revisionsDirName: string, options?: DirGuardOptions): void {
  const checked = checkWorkspaceRevisionsDir(dir, revisionsDirName, options);
  if (!checked.ok) throw toDirGuardError(checked);
}
