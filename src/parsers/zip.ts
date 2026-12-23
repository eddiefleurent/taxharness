import { INGEST_MAX_FILE_BYTES, INGEST_MAX_UNPACKED_ZIP_BYTES, INGEST_MAX_UNPACKED_ZIP_FILES } from "../security/pdf-preflight.js";
import { crc32, crc32Final, crc32Update, inflateRawEntry, inflateRawStream, ZipSafetyError } from "./zip-inflate.js";

export { crc32, ZipSafetyError } from "./zip-inflate.js";

export interface UnpackedFile {
  filename: string;
  content: Uint8Array;
}

export type ZipSkipReason = "unsupported_format" | "nesting_limit_exceeded";

export interface SkippedZipEntry {
  filename: string;
  reason: ZipSkipReason;
}

export interface UnpackedZipResult {
  files: UnpackedFile[];
  skipped: SkippedZipEntry[];
}

export const MAX_ZIP_NESTING_DEPTH = 2;

export interface ZipLimits {
  maxEntries: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
  maxCompressionRatio: number;
}

export const DEFAULT_ZIP_LIMITS: Readonly<ZipLimits> = {
  maxEntries: 200,
  maxEntryBytes: 20 * 1024 * 1024,
  maxTotalBytes: 50 * 1024 * 1024,
  maxCompressionRatio: 100,
};

export const DOCUMENT_ZIP_LIMITS: Readonly<Partial<ZipLimits>> = {
  maxEntries: INGEST_MAX_UNPACKED_ZIP_FILES,
  maxEntryBytes: INGEST_MAX_FILE_BYTES,
  maxTotalBytes: INGEST_MAX_UNPACKED_ZIP_BYTES,
};

export interface ZipBudget {
  readonly maxEntries: number;
  readonly maxTotalBytes: number;
  usedEntries: number;
  usedBytes: number;
  exceeded: boolean;
}

export interface ZipEntryInfo {
  filename: string;
  size: number;
  compressedSize: number;
  method: number;
}

export function createZipBudget(
  maxEntries: number = DEFAULT_ZIP_LIMITS.maxEntries,
  maxTotalBytes: number = DEFAULT_ZIP_LIMITS.maxTotalBytes,
): ZipBudget {
  return { maxEntries, maxTotalBytes, usedEntries: 0, usedBytes: 0, exceeded: false };
}

const MIN_COMPRESSION_RATIO_BYTES = 16 * 1024;

const END_SIGNATURE = 0x06054b50;
const DIRECTORY_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const SUPPORTED_EXTENSION = /\.(?:pdf|csv|json|txf|txt|md|xls|xlsx)$/i;
const ZIP_EXTENSION = /\.zip$/i;

export const isSupportedDocumentName = (filename: string): boolean => SUPPORTED_EXTENSION.test(filename);
export const isZipEntryName = (filename: string): boolean => ZIP_EXTENSION.test(filename.trim());
export const isSupportedArchiveEntryName = (filename: string): boolean => isSupportedDocumentName(filename) || isZipEntryName(filename);
const NAME_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

interface Entry {
  filename: string;
  method: number;
  crc: number;
  size: number;
  compressedSize: number;
  data: Uint8Array;
  keep: boolean;
  skipReason?: ZipSkipReason;
}

function endOfDirectory(view: DataView): number {
  const firstPossible = Math.max(0, view.byteLength - 22 - 0xffff);
  for (let offset = view.byteLength - 22; offset >= firstPossible; offset--) {
    if (view.getUint32(offset, true) === END_SIGNATURE && offset + 22 + view.getUint16(offset + 20, true) === view.byteLength) {
      return offset;
    }
  }
  throw new ZipSafetyError("Missing ZIP directory");
}

function safeName(bytes: Uint8Array): string {
  let name: string;
  try {
    name = NAME_DECODER.decode(bytes);
  } catch {
    throw new ZipSafetyError("Invalid ZIP filename encoding");
  }
  if (!name || /^[/\\]|^[a-z]:/i.test(name) || /[\\\x00-\x1f\x7f]/.test(name) || /(?:^|\/)\.\.(?:\/|$)/.test(name)) {
    throw new ZipSafetyError("Unsafe ZIP entry path");
  }
  return name;
}

function readEntries(
  bytes: Uint8Array,
  limits: ZipLimits,
  include: (filename: string) => boolean,
  includeIgnored: boolean,
  budget?: ZipBudget,
  classifySkip?: (filename: string) => ZipSkipReason,
): Entry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (offset: number) => view.getUint16(offset, true);
  const u32 = (offset: number) => view.getUint32(offset, true);
  const end = endOfDirectory(view);
  const count = u16(end + 10);
  if (budget?.exceeded) throw new ZipSafetyError("ZIP exceeds the shared budget limit");
  if (count > limits.maxEntries) {
    if (budget) budget.exceeded = true;
    throw new ZipSafetyError("ZIP exceeds the entry count limit");
  }
  if (budget) {
    budget.usedEntries += count;
    if (budget.usedEntries > budget.maxEntries) {
      budget.exceeded = true;
      throw new ZipSafetyError("ZIP exceeds the entry count limit");
    }
  }
  if (u16(end + 4) || u16(end + 6) || u16(end + 8) !== count) {
    throw new ZipSafetyError("Multi-disk ZIP archives are unsupported");
  }
  const directory = u32(end + 16);
  if (directory + u32(end + 12) !== end) throw new ZipSafetyError("Invalid ZIP directory bounds");

  const entries: Entry[] = [];
  const ranges: Array<{ start: number; end: number }> = [];
  let total = 0;
  let offset = directory;
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || u32(offset) !== DIRECTORY_SIGNATURE) {
      throw new ZipSafetyError("Invalid ZIP directory entry");
    }
    const flags = u16(offset + 8);
    const method = u16(offset + 10);
    const crc = u32(offset + 16);
    const compressed = u32(offset + 20);
    const size = u32(offset + 24);
    const nameLength = u16(offset + 28);
    const next = offset + 46 + nameLength + u16(offset + 30) + u16(offset + 32);
    const local = u32(offset + 42);
    if (next > end || u16(offset + 34) !== 0) {
      throw new ZipSafetyError("Invalid ZIP directory entry bounds");
    }
    if (method !== 0 && method !== 8) throw new ZipSafetyError("Unsupported ZIP compression method");
    const allowedFlags = 0x0808 | (method === 8 ? 0x0006 : 0);
    if (flags & ~allowedFlags) throw new ZipSafetyError("Unsupported ZIP entry flags");
    if (size > limits.maxEntryBytes) {
      if (budget) budget.exceeded = true;
      throw new ZipSafetyError("ZIP exceeds the per-entry size limit");
    }
    if (method === 8 && size > MIN_COMPRESSION_RATIO_BYTES && size > compressed * limits.maxCompressionRatio) {
      throw new ZipSafetyError("ZIP exceeds the compression ratio limit");
    }
    total += size;
    if (total > limits.maxTotalBytes) {
      if (budget) budget.exceeded = true;
      throw new ZipSafetyError("ZIP exceeds the total size limit");
    }
    if (budget) {
      budget.usedBytes += size;
      if (budget.usedBytes > budget.maxTotalBytes) {
        budget.exceeded = true;
        throw new ZipSafetyError("ZIP exceeds the total size limit");
      }
    }
    if (method === 0 && compressed !== size) throw new ZipSafetyError("Invalid stored ZIP entry size");

    const nameBytes = bytes.subarray(offset + 46, offset + 46 + nameLength);
    const filename = safeName(nameBytes);
    const unixType = (u32(offset + 38) >>> 16) & 0xf000;
    if (u16(offset + 4) >>> 8 === 3 && unixType !== 0 && unixType !== 0x8000 && unixType !== 0x4000) {
      throw new ZipSafetyError("Unsupported ZIP entry file type");
    }

    if (
      local + 30 > directory ||
      u32(local) !== LOCAL_SIGNATURE ||
      flags !== u16(local + 6) ||
      method !== u16(local + 8) ||
      nameLength !== u16(local + 26)
    ) {
      throw new ZipSafetyError("ZIP local header differs from the directory");
    }
    const dataStart = local + 30 + nameLength + u16(local + 28);
    const dataEnd = dataStart + compressed;
    if (dataEnd > directory || !nameBytes.every((byte, j) => byte === bytes[local + 30 + j])) {
      throw new ZipSafetyError("Invalid ZIP local entry bounds or name");
    }
    if (!(flags & 8) && (u32(local + 14) !== crc || u32(local + 18) !== compressed || u32(local + 22) !== size)) {
      throw new ZipSafetyError("ZIP local sizes or checksum differ from the directory");
    }
    let entryEnd = dataEnd;
    if (flags & 8) {
      const hasDescriptor = (start: number) =>
        start + 12 <= directory && u32(start) === crc && u32(start + 4) === compressed && u32(start + 8) === size;
      if (hasDescriptor(dataEnd)) entryEnd += 12;
      else if (dataEnd + 4 <= directory && u32(dataEnd) === 0x08074b50 && hasDescriptor(dataEnd + 4)) {
        entryEnd += 16;
      } else {
        throw new ZipSafetyError("ZIP data descriptor differs from the directory");
      }
    }
    ranges.push({ start: local, end: entryEnd });
    const ignoredPath = filename.split("/").some((part) => part.startsWith(".") || part === "__MACOSX");
    const isDirectory = unixType === 0x4000 || Boolean(u32(offset + 38) & 0x10) || filename.endsWith("/");
    const eligible = (includeIgnored || !ignoredPath) && !isDirectory;
    const keep = eligible && include(filename);
    const skipReason = eligible && !keep ? (classifySkip ? classifySkip(filename) : "unsupported_format") : undefined;
    entries.push({ filename, method, crc, size, compressedSize: compressed, data: bytes.subarray(dataStart, dataEnd), keep, skipReason });
    offset = next;
  }
  if (offset !== end) throw new ZipSafetyError("ZIP directory size or entry count differs");
  ranges.sort((a, b) => a.start - b.start);
  if (ranges.some((range, i) => i > 0 && range.start < (ranges[i - 1]?.end ?? 0))) {
    throw new ZipSafetyError("Overlapping ZIP entries");
  }
  return entries;
}

function resolveZipLimits(overrides: Partial<ZipLimits>, budget?: ZipBudget): ZipLimits {
  const limits = { ...DEFAULT_ZIP_LIMITS, ...overrides };
  if (Object.values(limits).some((limit) => !Number.isSafeInteger(limit) || limit < 0)) {
    throw new ZipSafetyError("Invalid ZIP safety limits");
  }
  if (
    budget &&
    [budget.maxEntries, budget.maxTotalBytes, budget.usedEntries, budget.usedBytes].some(
      (value) => !Number.isSafeInteger(value) || value < 0,
    )
  ) {
    throw new ZipSafetyError("Invalid ZIP safety limits");
  }
  return limits;
}

export function inspectZipEntries(
  bytes: Uint8Array,
  overrides: Partial<ZipLimits> = {},
  include: (filename: string) => boolean = isSupportedDocumentName,
  includeIgnored = false,
  budget?: ZipBudget,
): ZipEntryInfo[] {
  const limits = resolveZipLimits(overrides, budget);
  return readEntries(bytes, limits, include, includeIgnored, budget)
    .filter((entry) => entry.keep)
    .map(({ filename, size, compressedSize, method }) => ({ filename, size, compressedSize, method }));
}

const STORED_CHUNK_BYTES = 16 * 1024;

async function extractEntry(entry: Entry): Promise<Uint8Array> {
  const content = entry.method === 0 ? entry.data.slice() : await inflateRawEntry(entry.data, entry.size);
  if (content.length !== entry.size || crc32(content) !== entry.crc) {
    throw new ZipSafetyError("ZIP entry size or checksum differs");
  }
  return content;
}

async function* streamEntry(entry: Entry): AsyncIterable<Uint8Array> {
  let crc = 0xffffffff;
  let total = 0;
  if (entry.method === 0) {
    for (let offset = 0; offset < entry.data.length; offset += STORED_CHUNK_BYTES) {
      const chunk = entry.data.subarray(offset, Math.min(offset + STORED_CHUNK_BYTES, entry.data.length));
      total += chunk.byteLength;
      if (total > entry.size) throw new ZipSafetyError("ZIP entry size or checksum differs");
      crc = crc32Update(crc, chunk);
      yield chunk;
    }
  } else {
    for await (const chunk of inflateRawStream(entry.data, entry.size)) {
      total += chunk.byteLength;
      if (total > entry.size) throw new ZipSafetyError("ZIP entry size or checksum differs");
      crc = crc32Update(crc, chunk);
      yield chunk;
    }
  }
  if (total !== entry.size || crc32Final(crc) !== entry.crc) {
    throw new ZipSafetyError("ZIP entry size or checksum differs");
  }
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
  const entries = readEntries(bytes, limits, include, includeIgnored, budget);
  const exact = new Map<string, Entry>();
  const lower = new Map<string, Entry>();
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
      return entry ? extractEntry(entry) : undefined;
    },
    stream: (name) => {
      const entry = lookup(name);
      return entry ? streamEntry(entry) : undefined;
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
    const entries = readEntries(archiveBytes, limits, include, false, budget);
    let found = false;
    for (const entry of entries) {
      if (!entry.keep) continue;
      if (depth < maxDepth && isZipEntryName(entry.filename)) {
        const nestedBytes = await extractEntry(entry);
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
  const entries = readEntries(bytes, limits, include, includeIgnored, budget, classifySkip);
  const files: UnpackedFile[] = [];
  const skipped: SkippedZipEntry[] = [];
  for (const entry of entries) {
    if (!entry.keep) {
      if (entry.skipReason) skipped.push({ filename: entry.filename, reason: entry.skipReason });
      continue;
    }
    files.push({ filename: entry.filename, content: await extractEntry(entry) });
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
