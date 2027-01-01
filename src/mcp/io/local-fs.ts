import { unlinkSync } from "node:fs";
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

export function writePdfExclusive(filePath: string, bytes: Uint8Array, writtenPaths: string[], overwrite = false): void {
  if (overwrite) writeAtomicReplace(filePath, bytes);
  else writeAtomicExclusive(filePath, bytes);
  writtenPaths.push(filePath);
}

export function cleanupWrittenFiles(writtenPaths: readonly string[]): void {
  for (const writtenPath of writtenPaths) {
    try {
      unlinkSync(writtenPath);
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
