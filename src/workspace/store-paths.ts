import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, posix, resolve, win32 } from "node:path";
import { errorCode, type StoreResult, validateOutputDir } from "./fs-safe.js";

export const WORKSPACE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export interface WorkspaceRef {
  id: string;
  dir: string;
}

export function resolveDefaultWorkspaceRoot(
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
  homeDir?: string,
): string {
  const configured = env.TAXHARNESS_WORKSPACE_DIR?.trim();
  if (configured) return resolve(configured);
  const absolute = (value: string | undefined) => {
    const path = value?.trim();
    if (!path) return undefined;
    if (platform === "win32") return win32.isAbsolute(path) && win32.parse(path).root.length > 1 ? path : undefined;
    return posix.isAbsolute(path) ? path : undefined;
  };
  function home(): string {
    const path = absolute(platform === "win32" ? env.USERPROFILE : env.HOME) ?? absolute(homeDir ?? homedir());
    if (!path) throw new Error("No absolute home directory available. Set TAXHARNESS_WORKSPACE_DIR.");
    return path;
  }
  if (platform === "darwin") {
    return posix.join(home(), "Library", "Application Support", "taxharness", "workspaces");
  }
  if (platform === "win32") {
    const appData = absolute(env.LOCALAPPDATA) ?? absolute(env.APPDATA) ?? win32.join(home(), "AppData", "Local");
    return win32.join(appData, "taxharness", "workspaces");
  }
  const base = absolute(env.XDG_DATA_HOME) ?? posix.join(home(), ".local", "share");
  return posix.join(base, "taxharness", "workspaces");
}

export function defaultWorkspaceRoot(): string {
  return resolveDefaultWorkspaceRoot();
}

export function realRoot(root: string): string {
  const missing: string[] = [];
  let current = resolve(root);
  for (;;) {
    try {
      return join(realpathSync(current), ...missing.reverse());
    } catch (err) {
      const parent = dirname(current);
      if (errorCode(err) !== "ENOENT" || parent === current) return resolve(root);
      missing.push(basename(current));
      current = parent;
    }
  }
}

export function resolveWorkspaceRoot(root: string): StoreResult<string> {
  const checkedRoot = validateOutputDir(realRoot(root));
  if (!checkedRoot.ok) return { ok: false, error: "Invalid workspace root directory." };
  return { ok: true, value: checkedRoot.dir };
}

export function resolveWorkspaceRef(raw: unknown, root: string): StoreResult<WorkspaceRef> {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return { ok: false, error: "Invalid workspace: pass a workspace id (letters, digits, - or _) or an absolute directory path." };
  }
  const trimmed = raw.trim();
  if (isAbsolute(trimmed)) {
    const checked = validateOutputDir(trimmed);
    if (!checked.ok) return { ok: false, error: checked.error.replace("outputDir", "workspace") };
    return { ok: true, value: { id: checked.dir.split(/[/\\]/).filter(Boolean).at(-1) ?? "workspace", dir: checked.dir } };
  }
  if (!WORKSPACE_ID_PATTERN.test(trimmed)) {
    return { ok: false, error: "Invalid workspace: ids use 1-64 letters, digits, - or _, or pass an absolute directory path." };
  }
  const checkedRoot = resolveWorkspaceRoot(root);
  if (!checkedRoot.ok) return checkedRoot;
  const checkedDir = validateOutputDir(join(checkedRoot.value, trimmed));
  if (!checkedDir.ok) return { ok: false, error: checkedDir.error.replaceAll("outputDir", "workspace") };
  return { ok: true, value: { id: trimmed, dir: checkedDir.dir } };
}
