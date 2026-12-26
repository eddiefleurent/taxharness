import { type Dirent, lstatSync, opendirSync, type Stats } from "node:fs";
import { basename, join, resolve } from "node:path";
import { documentMimeType, type TxfReferenceProfile } from "../../parsers/index.js";
import type { IngestDocument } from "../../pipeline/types.js";
import { parseReturnJson } from "../../security/json-guard.js";
import type { IngestLimits } from "../../security/limits.js";
import { unlockLocalPdf } from "../../security/pdf-unlock.js";
import { isRecord } from "../../tax/core/guards.js";
import { isInForbiddenRepositoryRoot, readFileRegularNoFollow, validateSafeLocalPath } from "../../workspace/fs-safe.js";
import { validateLocalFilePath } from "../io/local-fs.js";

const MAX_DIRECTORY_DEPTH = 5;
const MAX_DIRECTORIES = 50;
export const MAX_VISITED_ENTRIES = 10_000;

const TEXT_EXTENSIONS = /\.(?:csv|txf|txt|md|json)$/i;
const SKIPPED_SYSTEM_NAMES = new Set(["thumbs.db", "desktop.ini"]);

export interface IngestWarning {
  filename: string;
  message: string;
  code?: string;
}

export function readJsonRecord(
  rawPath: unknown,
  label: string,
  maxBytes: number,
): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  const checked = validateLocalFilePath(rawPath, label);
  if (!checked.ok) return checked;
  const read = readFileRegularNoFollow(checked.path, maxBytes, label);
  if (!read.ok) return { ok: false, error: read.error };
  try {
    const parsed: unknown = parseReturnJson(new TextDecoder("utf-8", { fatal: true }).decode(read.bytes), maxBytes);
    if (!isRecord(parsed)) return { ok: false, error: `Invalid ${label}: JSON file must contain an object.` };
    return { ok: true, value: parsed };
  } catch (err) {
    if (err instanceof SyntaxError) return { ok: false, error: `Invalid ${label}: file is not valid JSON.` };
    return { ok: false, error: `Invalid ${label}: unable to read file.` };
  }
}

export function validateLocalDirPath(raw: unknown, label: string): { ok: true; dir: string } | { ok: false; error: string } {
  const checked = validateSafeLocalPath(raw, {
    label,
    kind: "existingDir",
    emptyMessage: `Invalid ${label}: must be a non-empty absolute directory path.`,
    relativeMessage: `Invalid ${label}: must be an absolute path. Relative paths are not allowed.`,
    forbiddenMessage: `Invalid ${label}: cannot scan repository source or template directories.`,
    symlinkMessage: `Invalid ${label}: symlinks are not allowed in the path.`,
    inspectMessage: `Invalid ${label}: unable to inspect directory path.`,
  });
  return checked.ok ? { ok: true, dir: checked.path } : checked;
}

function isHiddenOrSystem(name: string): boolean {
  return name.startsWith(".") || SKIPPED_SYSTEM_NAMES.has(name.toLowerCase());
}

export function discoverIngestPaths(options: {
  rawPaths: unknown;
  rawDirectories: unknown;
  recursive: boolean;
  maxFiles: number;
  maxVisitedEntries?: number;
}): { ok: true; paths: string[]; warnings: IngestWarning[] } | { ok: false; error: string } {
  const { rawPaths, rawDirectories, recursive, maxFiles, maxVisitedEntries = MAX_VISITED_ENTRIES } = options;
  if (rawPaths !== undefined && !Array.isArray(rawPaths)) {
    return { ok: false, error: "Invalid paths: must be an array of absolute file paths." };
  }
  if (rawDirectories !== undefined && !Array.isArray(rawDirectories)) {
    return { ok: false, error: "Invalid directories: must be an array of absolute directory paths." };
  }
  const pathList = rawPaths ?? [];
  const dirList = rawDirectories ?? [];
  if (pathList.length === 0 && dirList.length === 0) {
    return { ok: false, error: "Invalid paths: provide a non-empty paths array or directories array." };
  }
  if (pathList.length > maxFiles) {
    return { ok: false, error: `Invalid paths: at most ${maxFiles} files per call.` };
  }
  if (dirList.length > MAX_DIRECTORIES) {
    return { ok: false, error: `Invalid directories: at most ${MAX_DIRECTORIES} directories per call.` };
  }

  const discovered: string[] = [];
  const warnings: IngestWarning[] = [];
  const seenPaths = new Set<string>();
  const seenInodes = new Set<string>();

  const registerPath = (filePath: string, dev?: number, ino?: number): { ok: true } | { ok: false; error: string } => {
    const canonical = resolve(filePath);
    const inodeKey = dev !== undefined && ino !== undefined && ino !== 0 ? `${dev}:${ino}` : undefined;
    if (seenPaths.has(canonical) || (inodeKey !== undefined && seenInodes.has(inodeKey))) return { ok: true };
    if (discovered.length >= maxFiles) {
      return { ok: false, error: `Invalid paths: at most ${maxFiles} files per call.` };
    }
    seenPaths.add(canonical);
    if (inodeKey !== undefined) seenInodes.add(inodeKey);
    discovered.push(canonical);
    return { ok: true };
  };

  for (const [index, rawPath] of pathList.entries()) {
    const checked = validateLocalFilePath(rawPath, `paths[${index}]`);
    if (!checked.ok) return checked;
    let stat: Stats;
    try {
      stat = lstatSync(checked.path);
    } catch (err) {
      if (isRecord(err) && err.code === "ENOENT") {
        return { ok: false, error: `Invalid paths[${index}]: file not found: ${basename(checked.path)}.` };
      }
      return { ok: false, error: `Invalid paths[${index}]: unable to inspect path.` };
    }
    if (stat.isSymbolicLink()) {
      return { ok: false, error: `Invalid paths[${index}]: symlinks are not allowed in the path.` };
    }
    if (!stat.isFile()) {
      return { ok: false, error: `Invalid paths[${index}]: path is not a regular file.` };
    }
    const added = registerPath(checked.path, stat.dev, stat.ino);
    if (!added.ok) return added;
  }

  let visitedEntries = 0;
  const scanDir = (dirPath: string, depth: number): { ok: true } | { ok: false; error: string } => {
    const entries: Dirent[] = [];
    try {
      const dir = opendirSync(dirPath);
      try {
        for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
          visitedEntries += 1;
          if (visitedEntries > maxVisitedEntries) {
            return { ok: false, error: `Invalid directories: directory scan exceeded maximum visited entry limit (${maxVisitedEntries}).` };
          }
          entries.push(entry);
        }
      } finally {
        dir.closeSync();
      }
    } catch {
      warnings.push({ filename: basename(dirPath), message: `Unable to read directory ${basename(dirPath)}; skipped.` });
      return { ok: true };
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (isHiddenOrSystem(entry.name)) continue;
      const fullPath = join(dirPath, entry.name);
      let stat: Stats;
      try {
        stat = lstatSync(fullPath);
      } catch {
        warnings.push({ filename: entry.name, message: `Unable to inspect ${entry.name}; skipped.` });
        continue;
      }
      if (entry.isSymbolicLink() || stat.isSymbolicLink()) {
        warnings.push({
          filename: entry.name,
          code: "symlink_rejected",
          message: `Symlink ${entry.name} rejected during directory scan (O_NOFOLLOW).`,
        });
        continue;
      }
      if (stat.isDirectory()) {
        if (!recursive || isInForbiddenRepositoryRoot(fullPath)) continue;
        if (depth >= MAX_DIRECTORY_DEPTH) {
          warnings.push({
            filename: entry.name,
            message: `Skipped subdirectory ${entry.name}: exceeds maximum scan depth (${MAX_DIRECTORY_DEPTH}).`,
          });
          continue;
        }
        const nested = scanDir(fullPath, depth + 1);
        if (!nested.ok) return nested;
        continue;
      }
      if (!stat.isFile()) continue;
      const added = registerPath(fullPath, stat.dev, stat.ino);
      if (!added.ok) return added;
    }
    return { ok: true };
  };

  for (const [index, rawDir] of dirList.entries()) {
    const checked = validateLocalDirPath(rawDir, `directories[${index}]`);
    if (!checked.ok) return checked;
    const scanned = scanDir(checked.dir, 0);
    if (!scanned.ok) return scanned;
  }

  return { ok: true, paths: discovered, warnings };
}

export function readIngestDocuments(
  paths: readonly string[],
  limits: Required<IngestLimits>,
  txfReferenceProfile: TxfReferenceProfile = "v042",
): { ok: true; documents: IngestDocument[]; warnings: IngestWarning[]; origins: WeakMap<object, number> } | { ok: false; error: string } {
  const origins = new WeakMap<object, number>();
  const documents: IngestDocument[] = [];
  const warnings: IngestWarning[] = [];
  let totalBytes = 0;
  for (const [pathIndex, filePath] of paths.entries()) {
    const documentStart = documents.length;
    const warningStart = warnings.length;
    const filename = basename(filePath);
    const read = readFileRegularNoFollow(filePath, limits.maxFileBytes, filename);
    if (!read.ok) {
      if (read.code === "ENOENT") return { ok: false, error: `Invalid paths: file not found: ${filename}.` };
      if (read.code === "ELOOP") return { ok: false, error: read.error };
      const unread = { filename, message: read.error };
      origins.set(unread, pathIndex);
      warnings.push(unread);
      continue;
    }
    totalBytes += read.bytes.byteLength;
    if (totalBytes > limits.maxTotalBytes) {
      return { ok: false, error: `Invalid paths: total size exceeds local ${limits.maxTotalBytes} byte limit.` };
    }
    const bytes = read.bytes;
    const textKind = TEXT_EXTENSIONS.test(filename);
    const mimeType = documentMimeType(filename);
    if (/\.json$/i.test(filename)) documents.push({ filename, content: new TextDecoder().decode(bytes), mimeType: "application/json" });
    else if (/\.(?:txt|md)$/i.test(filename))
      documents.push({ filename, content: new TextDecoder().decode(bytes), mimeType: "text/markdown" });
    else if (mimeType === "application/pdf") documents.push({ filename, content: bytes, mimeType: "application/pdf" });
    else if (mimeType !== undefined) {
      const content = textKind ? new TextDecoder().decode(bytes) : bytes;
      documents.push(
        mimeType === "application/x-txf" || mimeType === "application/zip"
          ? { filename, content, mimeType, txfReferenceProfile }
          : { filename, content, mimeType },
      );
    } else if (/\.(?:png|jpe?g|gif|webp|tiff?|heic|heif)$/i.test(filename)) {
      warnings.push({
        filename,
        code: "needs_ai_or_manual_review",
        message: `Unstructured image ${filename} was not parsed by taxharness_ingest_files (structured files only: CSV/XLS/XLSX/TXF/JSON). Read/extract this image directly as the calling LLM agent and submit the structured fields with taxharness_submit_extraction, then run taxharness_validate and taxharness_calculate.`,
      });
    } else warnings.push({ filename, message: `Unsupported file type for ${filename}; skipped.` });
    for (const added of [...documents.slice(documentStart), ...warnings.slice(warningStart)]) origins.set(added, pathIndex);
  }
  return { ok: true, documents, warnings, origins };
}

export async function prepareLocalPdf(bytes: Uint8Array, limits: Required<IngestLimits>, signal?: AbortSignal) {
  return unlockLocalPdf(
    bytes,
    async (retry) => (retry ? null : (process.env.TAXHARNESS_PDF_PASSWORD ?? null)),
    limits.maxFileBytes,
    signal,
    limits.maxPages,
  );
}
