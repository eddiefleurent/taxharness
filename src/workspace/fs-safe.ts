import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, parse, posix, resolve, sep, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { parseReturnJson } from "../security/json-guard.js";
import { isRecord } from "../tax/core/guards.js";

const WORKSPACE_MAX_FILE_BYTES = 32 * 1024 * 1024;
const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export type StoreResult<T> = { ok: true; value: T } | { ok: false; error: string };

export function errorCode(err: unknown): string | undefined {
  if (typeof err !== "object" || err === null || !("code" in err)) return undefined;
  const { code } = err;
  return typeof code === "string" ? code : undefined;
}

export { isRecord };

const SYSTEM_SYMLINK_ROOTS: readonly string[] = ["/tmp", "/var", "/etc"];
const FORBIDDEN_REPO_SUBDIRS: readonly (readonly string[])[] = [[".git"], ["src"], ["assets", "forms"]];

function resolveRealPackageRoot(packageRoot: string): string {
  const resolved = resolve(packageRoot);
  const missing: string[] = [];
  let current = resolved;
  for (;;) {
    try {
      const real = realpathSync(current);
      return missing.length === 0 ? real : join(real, ...missing.reverse());
    } catch {
      const parent = dirname(current);
      if (parent === current) return canonicalizeSystemRootPrefix(resolved);
      missing.push(basename(current));
      current = parent;
    }
  }
}

function buildForbiddenRepositoryRoots(resolvedRoot: string, realRoot: string): readonly string[] {
  const roots = new Set<string>();
  for (const base of [resolvedRoot, realRoot]) {
    for (const segments of FORBIDDEN_REPO_SUBDIRS) {
      roots.add(resolve(base, ...segments));
    }
  }
  return [...roots];
}

const DEFAULT_FORBIDDEN_REPOSITORY_ROOTS: readonly string[] = Object.freeze(
  buildForbiddenRepositoryRoots(PACKAGE_ROOT, resolveRealPackageRoot(PACKAGE_ROOT)),
);

export function forbiddenRepositoryRoots(packageRoot: string = PACKAGE_ROOT): readonly string[] {
  if (packageRoot === PACKAGE_ROOT) return DEFAULT_FORBIDDEN_REPOSITORY_ROOTS;
  const resolvedRoot = resolve(packageRoot);
  if (resolvedRoot === PACKAGE_ROOT) return DEFAULT_FORBIDDEN_REPOSITORY_ROOTS;
  return buildForbiddenRepositoryRoots(resolvedRoot, resolveRealPackageRoot(resolvedRoot));
}

export function isPathWithinRoot(target: string, root: string, platform: NodeJS.Platform = process.platform): boolean {
  const pathApi = platform === "win32" ? win32 : posix;
  const normalizedRoot = platform === "win32" || platform === "darwin" ? root.toLowerCase() : root;
  const normalizedTarget = platform === "win32" || platform === "darwin" ? target.toLowerCase() : target;
  const rel = pathApi.relative(normalizedRoot, normalizedTarget);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${pathApi.sep}`) && !pathApi.isAbsolute(rel));
}

export function isInForbiddenRepositoryRoot(
  resolved: string,
  roots: readonly string[] = forbiddenRepositoryRoots(),
  platform: NodeJS.Platform = process.platform,
): boolean {
  return roots.some((root) => isPathWithinRoot(resolved, root, platform));
}

export function canonicalizeSystemRootPrefix(resolved: string, systemRoots: readonly string[] = SYSTEM_SYMLINK_ROOTS): string {
  if (process.platform === "win32") return resolved;
  for (const sysRoot of systemRoots) {
    const rel = posix.relative(sysRoot, resolved);
    if (rel !== "" && (rel === ".." || rel.startsWith("../") || posix.isAbsolute(rel))) continue;
    try {
      if (!lstatSync(sysRoot).isSymbolicLink()) return resolved;
      const realPrefix = realpathSync(sysRoot);
      return rel === "" ? realPrefix : join(realPrefix, rel);
    } catch {
      return resolved;
    }
  }
  return resolved;
}

interface SafeLocalPathOptions {
  label: string;
  kind: "file" | "existingDir" | "outputDir";
  emptyMessage: string;
  relativeMessage: string;
  forbiddenMessage: string;
  symlinkMessage: string;
  inspectMessage: string;
  systemRoots?: readonly string[];
}

export function validateSafeLocalPath(
  raw: unknown,
  options: SafeLocalPathOptions,
): { ok: true; path: string } | { ok: false; error: string } {
  const { label, kind } = options;
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return { ok: false, error: options.emptyMessage };
  }
  const trimmed = raw.trim();
  if (trimmed.includes("\0")) return { ok: false, error: `Invalid ${label}: null bytes are not allowed.` };
  if (!isAbsolute(trimmed)) return { ok: false, error: options.relativeMessage };
  if (trimmed.split(/[/\\]/).includes("..")) return { ok: false, error: `Invalid ${label}: parent traversal ('..') is not allowed.` };
  const resolved = resolve(trimmed);
  const canonical = canonicalizeSystemRootPrefix(resolved, options.systemRoots);
  if (isInForbiddenRepositoryRoot(resolved) || (canonical !== resolved && isInForbiddenRepositoryRoot(canonical))) {
    return { ok: false, error: options.forbiddenMessage };
  }
  let current = parse(canonical).root;
  for (const part of canonical.slice(current.length).split(sep).filter(Boolean)) {
    current = join(current, part);
    try {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink()) return { ok: false, error: options.symlinkMessage };
      if (kind === "outputDir" && !stat.isDirectory()) {
        return { ok: false, error: `Invalid ${label}: path exists and is not a directory.` };
      }
      if (kind === "existingDir" && !stat.isDirectory()) {
        return { ok: false, error: `Invalid ${label}: path is not a directory.` };
      }
    } catch (err) {
      if (errorCode(err) === "ENOENT") {
        if (kind === "existingDir") return { ok: false, error: `Invalid ${label}: directory not found.` };
        continue;
      }
      return { ok: false, error: options.inspectMessage };
    }
  }
  if (kind === "existingDir") {
    try {
      const stat = lstatSync(canonical);
      if (stat.isSymbolicLink()) return { ok: false, error: options.symlinkMessage };
      if (!stat.isDirectory()) return { ok: false, error: `Invalid ${label}: path is not a directory.` };
    } catch (err) {
      if (errorCode(err) === "ENOENT") return { ok: false, error: `Invalid ${label}: directory not found.` };
      return { ok: false, error: options.inspectMessage };
    }
  }
  return { ok: true, path: canonical };
}

export function validateOutputDir(rawDir: unknown): { ok: true; dir: string } | { ok: false; error: string } {
  const checked = validateSafeLocalPath(rawDir, {
    label: "outputDir",
    kind: "outputDir",
    emptyMessage: "Invalid outputDir: must be a non-empty directory path.",
    relativeMessage: "Invalid outputDir: must be an absolute path. Relative paths would write into the MCP server's working directory.",
    forbiddenMessage: "Invalid outputDir: cannot write into repository source or template directories.",
    symlinkMessage: "Invalid outputDir: symlinks are not allowed in outputDir path.",
    inspectMessage: "Invalid outputDir: unable to inspect directory path.",
  });
  return checked.ok ? { ok: true, dir: checked.path } : checked;
}

export function readFileRegularNoFollow(
  filePath: string,
  maxBytes: number,
  label: string,
): { ok: true; bytes: Uint8Array } | { ok: false; code?: string; error: string } {
  let fd: number;
  try {
    fd = openSync(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch (err) {
    const code = errorCode(err);
    if (code === "ENOENT") return { ok: false, code, error: `Invalid ${label}: file not found.` };
    if (code === "ELOOP") return { ok: false, code, error: `Invalid ${label}: symlinks are not allowed in the path.` };
    return { ok: false, code, error: `Invalid ${label}: unable to read file.` };
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile()) return { ok: false, error: `Invalid ${label}: path is not a regular file.` };
    if (info.size > maxBytes) return { ok: false, error: `Invalid ${label}: file exceeds the size limit.` };
    const buf = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < buf.length) {
      const count = readSync(fd, buf, offset, buf.length - offset, null);
      if (count === 0) return { ok: false, error: `Invalid ${label}: file changed while reading.` };
      offset += count;
    }
    if (readSync(fd, Buffer.alloc(1), 0, 1, null) > 0) return { ok: false, error: `Invalid ${label}: file exceeds the size limit.` };
    return { ok: true, bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) };
  } catch (err) {
    return { ok: false, code: errorCode(err), error: `Invalid ${label}: unable to read file.` };
  } finally {
    closeSync(fd);
  }
}

const IGNORED_SYNC_DIR_CODES = new Set(["EINVAL", "EBADF", "EPERM", "ENOSYS", "ENOTSUP", "EROFS"]);

export function syncDir(dir: string): void {
  let fd: number;
  try {
    fd = openSync(dir, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch (err) {
    const code = errorCode(err);
    if (code === "ENOTDIR") {
      try {
        if (lstatSync(dir).isSymbolicLink()) {
          throw Object.assign(new Error("Invalid directory: symlinks are not allowed in the path."), { code: "ELOOP" });
        }
      } catch (statErr) {
        if (errorCode(statErr) === "ELOOP") throw statErr;
      }
    }
    if (code !== undefined && (IGNORED_SYNC_DIR_CODES.has(code) || code === "EACCES")) return;
    throw err;
  }
  try {
    fsyncSync(fd);
  } catch (err) {
    const code = errorCode(err);
    if (code !== undefined && IGNORED_SYNC_DIR_CODES.has(code)) return;
    throw err;
  } finally {
    closeSync(fd);
  }
}

export function isPidDead(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return errorCode(err) === "ESRCH";
  }
}

function writeTempFile(dir: string, bytes: string | Uint8Array): string {
  const temp = join(dir, `.tmp-${process.pid}-${randomUUID()}`);
  const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
  } catch (err) {
    closeSync(fd);
    unlinkSync(temp);
    throw err;
  }
  closeSync(fd);
  return temp;
}

export function writeAtomicReplace(path: string, bytes: string | Uint8Array): void {
  const dir = dirname(path);
  const temp = writeTempFile(dir, bytes);
  try {
    renameSync(temp, path);
  } catch (err) {
    unlinkSync(temp);
    throw err;
  }
  syncDir(dir);
}

export function writeAtomicExclusive(path: string, bytes: string | Uint8Array): void {
  const dir = dirname(path);
  const temp = writeTempFile(dir, bytes);
  try {
    linkSync(temp, path);
  } finally {
    unlinkSync(temp);
  }
  syncDir(dir);
}

export function readJson(path: string, label: string): StoreResult<Record<string, unknown>> {
  const read = readFileRegularNoFollow(path, WORKSPACE_MAX_FILE_BYTES, label);
  if (!read.ok) return { ok: false, error: read.error };
  try {
    const parsed: unknown = parseReturnJson(new TextDecoder("utf-8", { fatal: true }).decode(read.bytes), WORKSPACE_MAX_FILE_BYTES);
    if (!isRecord(parsed)) return { ok: false, error: `Invalid ${label}: not an object.` };
    return { ok: true, value: parsed };
  } catch {
    return { ok: false, error: `Invalid ${label}: not valid JSON.` };
  }
}

export function entryKind(path: string): "missing" | "dir" | "other" {
  try {
    const stat = lstatSync(path);
    return stat.isDirectory() && !stat.isSymbolicLink() ? "dir" : "other";
  } catch (err) {
    if (errorCode(err) === "ENOENT") return "missing";
    throw err;
  }
}
