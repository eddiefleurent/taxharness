import {
  createZipBudget,
  DEFAULT_ZIP_LIMITS,
  DOCUMENT_ZIP_LIMITS,
  extractZipEntry,
  isSupportedArchiveEntryName,
  isSupportedDocumentName,
  isZipEntryName,
  readZipEntries,
  resolveZipLimits,
  streamZipEntry,
  type ZipBudget,
  type ZipEntryRecord,
  type ZipLimits,
  type ZipSkipReason,
} from "./zip-entries.js";

export { crc32, ZipSafetyError } from "./zip-inflate.js";
export {
  createZipBudget,
  DEFAULT_ZIP_LIMITS,
  DOCUMENT_ZIP_LIMITS,
  isSupportedArchiveEntryName,
  isSupportedDocumentName,
  isZipEntryName,
  type ZipBudget,
  type ZipLimits,
  type ZipSkipReason,
};

export interface UnpackedFile {
  filename: string;
  content: Uint8Array;
}

export interface SkippedZipEntry {
  filename: string;
  reason: ZipSkipReason;
}

export interface UnpackedZipResult {
  files: UnpackedFile[];
  skipped: SkippedZipEntry[];
}

export const MAX_ZIP_NESTING_DEPTH = 2;

export interface ZipEntryInfo {
  filename: string;
  size: number;
  compressedSize: number;
  method: number;
}

export function inspectZipEntries(
  bytes: Uint8Array,
  overrides: Partial<ZipLimits> = {},
  include: (filename: string) => boolean = isSupportedDocumentName,
  includeIgnored = false,
  budget?: ZipBudget,
): ZipEntryInfo[] {
  const limits = resolveZipLimits(overrides, budget);
  return readZipEntries(bytes, limits, include, includeIgnored, budget)
    .filter((entry) => entry.keep)
    .map(({ filename, size, compressedSize, method }) => ({ filename, size, compressedSize, method }));
}

export interface ZipArchiveReader {
  has(name: string): boolean;
  read(name: string): Promise<Uint8Array | undefined>;
  stream(name: string): AsyncIterable<Uint8Array> | undefined;
}

export function openZipReader(
  bytes: Uint8Array,
  overrides: Partial<ZipLimits> = {},
  include: (filename: string) => boolean = isSupportedDocumentName,
  includeIgnored = false,
  budget?: ZipBudget,
): ZipArchiveReader {
  const limits = resolveZipLimits(overrides, budget);
  const entries = readZipEntries(bytes, limits, include, includeIgnored, budget);
  const exact = new Map<string, ZipEntryRecord>();
  const lower = new Map<string, ZipEntryRecord>();
  for (const entry of entries) {
    if (!entry.keep) continue;
    const normalized = entry.filename.replace(/\\/g, "/").replace(/^\/+/, "");
    exact.set(normalized, entry);
    lower.set(normalized.toLowerCase(), entry);
  }
  const lookup = (name: string) => {
    const clean = name.replace(/\\/g, "/").replace(/^\/+/, "");
    return exact.get(clean) ?? lower.get(clean.toLowerCase());
  };
  return {
    has: (name) => lookup(name) !== undefined,
    read: async (name) => {
      const entry = lookup(name);
      return entry ? extractZipEntry(entry) : undefined;
    },
    stream: (name) => {
      const entry = lookup(name);
      return entry ? streamZipEntry(entry) : undefined;
    },
  };
}

export async function zipContainsEntry(
  bytes: Uint8Array,
  predicate: (filename: string) => boolean,
  zipBudget?: ZipBudget,
  overrides: Partial<ZipLimits> = {},
  maxDepth: number = MAX_ZIP_NESTING_DEPTH,
): Promise<boolean> {
  const budget = zipBudget ?? createZipBudget();
  const limits = resolveZipLimits(overrides, budget);
  async function scan(archiveBytes: Uint8Array, depth: number): Promise<boolean> {
    const include = depth < maxDepth ? isSupportedArchiveEntryName : isSupportedDocumentName;
    const entries = readZipEntries(archiveBytes, limits, include, false, budget);
    let found = false;
    for (const entry of entries) {
      if (!entry.keep) continue;
      if (depth < maxDepth && isZipEntryName(entry.filename)) {
        const nestedBytes = await extractZipEntry(entry);
        if (await scan(nestedBytes, depth + 1)) found = true;
      } else if (predicate(entry.filename)) {
        found = true;
      }
    }
    return found;
  }
  return scan(bytes, 0);
}

export async function unpackZipWithSkipped(
  bytes: Uint8Array,
  overrides: Partial<ZipLimits> = {},
  include: (filename: string) => boolean = isSupportedDocumentName,
  includeIgnored = false,
  budget?: ZipBudget,
  classifySkip?: (filename: string) => ZipSkipReason,
): Promise<UnpackedZipResult> {
  const limits = resolveZipLimits(overrides, budget);
  const entries = readZipEntries(bytes, limits, include, includeIgnored, budget, classifySkip);
  const files: UnpackedFile[] = [];
  const skipped: SkippedZipEntry[] = [];
  for (const entry of entries) {
    if (!entry.keep) {
      if (entry.skipReason) skipped.push({ filename: entry.filename, reason: entry.skipReason });
      continue;
    }
    files.push({ filename: entry.filename, content: await extractZipEntry(entry) });
  }
  return { files, skipped };
}

export async function unpackZip(
  bytes: Uint8Array,
  overrides: Partial<ZipLimits> = {},
  include: (filename: string) => boolean = isSupportedDocumentName,
  includeIgnored = false,
  budget?: ZipBudget,
): Promise<UnpackedFile[]> {
  return (await unpackZipWithSkipped(bytes, overrides, include, includeIgnored, budget)).files;
}
