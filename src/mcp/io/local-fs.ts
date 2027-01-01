import { randomUUID } from "node:crypto";
import { linkSync, lstatSync, renameSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { errorCode, validateSafeLocalPath, writeAtomicExclusive, writeAtomicReplace } from "../../workspace/fs-safe.js";

export function validateLocalFilePath(raw: unknown, label: string): { ok: true; path: string } | { ok: false; error: string } {
  return validateSafeLocalPath(raw, {
    label,
    kind: "file",
    emptyMessage: `Invalid ${label}: must be a non-empty absolute file path.`,
    relativeMessage: `Invalid ${label}: must be an absolute path. Relative paths are not allowed.`,
    forbiddenMessage: `Invalid ${label}: cannot use files inside repository source or template directories.`,
    symlinkMessage: `Invalid ${label}: symlinks are not allowed in the path.`,
    inspectMessage: `Invalid ${label}: unable to inspect path.`,
  });
}

export function writeBytesExclusive(filePath: string, bytes: Uint8Array): void {
  writeAtomicExclusive(filePath, bytes);
}

export interface WrittenFile {
  path: string;
  backupPath?: string;
}

function unlinkQuietly(path: string): void {
  try {
    unlinkSync(path);
  } catch (err) {
    void err;
  }
}

function backupExisting(filePath: string): string | undefined {
  const existing = lstatSync(filePath, { throwIfNoEntry: false });
  if (!existing || existing.isDirectory()) return undefined;
  const backupPath = join(dirname(filePath), `.bak-${process.pid}-${randomUUID()}`);
  linkSync(filePath, backupPath);
  return backupPath;
}

export function writePdfExclusive(filePath: string, bytes: Uint8Array, written: WrittenFile[], overwrite = false): void {
  if (!overwrite) {
    writeAtomicExclusive(filePath, bytes);
    written.push({ path: filePath });
    return;
  }
  const backupPath = backupExisting(filePath);
  try {
    writeAtomicReplace(filePath, bytes);
  } catch (err) {
    if (backupPath) unlinkQuietly(backupPath);
    throw err;
  }
  written.push({ path: filePath, ...(backupPath ? { backupPath } : {}) });
}

export function commitWrittenFiles(written: readonly WrittenFile[]): void {
  for (const { backupPath } of written) {
    if (backupPath) unlinkQuietly(backupPath);
  }
}

export function rollbackWrittenFiles(written: readonly WrittenFile[]): void {
  for (const { path, backupPath } of written) {
    if (!backupPath) {
      unlinkQuietly(path);
      continue;
    }
    try {
      renameSync(backupPath, path);
    } catch (err) {
      void err;
    }
  }
}

export function sanitizePacketError(err: unknown): string {
  const code = errorCode(err);
  if (code === "EEXIST")
    return "Output file already exists in outputDir; refusing to overwrite. Pass overwrite: true to replace existing packet files.";
  if (code === "ELOOP") return "Symlink rejected while writing filing packet.";
  if (code === "EACCES" || code === "EPERM") return "Permission denied writing filing packet.";
  return "Failed to generate or write filing packet.";
}
