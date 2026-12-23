import { crc32 } from "../../parsers/zip.js";

export interface WorkpaperZipEntry {
  path: string;
  bytes: Uint8Array;
}

const MAX_WORKPAPER_BUNDLE_BYTES = 256 * 1024 * 1024;
const MAX_ENTRIES = 64;
const LOCAL_SIGNATURE = 0x04034b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const END_SIGNATURE = 0x06054b50;
const UTF8_FLAG = 0x0800;
const VERSION_NEEDED = 20;
const VERSION_MADE_BY = (3 << 8) | 20;
const FIXED_DOS_DATE = (0 << 9) | (1 << 5) | 1;
const FIXED_DOS_TIME = 0;
const REGULAR_FILE_0600 = (0o100600 << 16) >>> 0;
const ENTRY_PATH = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export function isSafeEntryPath(path: string): boolean {
  return ENTRY_PATH.test(path) && !path.includes("..") && !path.endsWith(".");
}

function u16(view: DataView, offset: number, value: number): void {
  view.setUint16(offset, value, true);
}
function u32(view: DataView, offset: number, value: number): void {
  view.setUint32(offset, value >>> 0, true);
}

export function writeCanonicalZip(entries: readonly WorkpaperZipEntry[]): Uint8Array {
  if (entries.length > MAX_ENTRIES) throw new RangeError("Too many workpaper entries.");
  const sorted = [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const encoder = new TextEncoder();
  const staged: { name: Uint8Array; bytes: Uint8Array; offset: number }[] = [];
  let offset = 0;
  let centralSize = 0;
  for (const [index, entry] of sorted.entries()) {
    if (!isSafeEntryPath(entry.path)) throw new RangeError("Unsafe workpaper entry path.");
    if (index > 0 && sorted[index - 1]?.path === entry.path) throw new RangeError("Duplicate workpaper entry path.");
    const name = encoder.encode(entry.path);
    staged.push({ name, bytes: entry.bytes, offset });
    offset += 30 + name.length + entry.bytes.length;
    centralSize += 46 + name.length;
    if (offset + centralSize + 22 > MAX_WORKPAPER_BUNDLE_BYTES) throw new RangeError("Workpaper bundle is too large.");
  }
  const total = offset + centralSize + 22;
  const parts = staged.map((part) => ({ ...part, crc: crc32(part.bytes) }));
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  for (const part of parts) {
    const at = part.offset;
    u32(view, at, LOCAL_SIGNATURE);
    u16(view, at + 4, VERSION_NEEDED);
    u16(view, at + 6, UTF8_FLAG);
    u16(view, at + 8, 0);
    u16(view, at + 10, FIXED_DOS_TIME);
    u16(view, at + 12, FIXED_DOS_DATE);
    u32(view, at + 14, part.crc);
    u32(view, at + 18, part.bytes.length);
    u32(view, at + 22, part.bytes.length);
    u16(view, at + 26, part.name.length);
    u16(view, at + 28, 0);
    out.set(part.name, at + 30);
    out.set(part.bytes, at + 30 + part.name.length);
  }
  let at = offset;
  for (const part of parts) {
    u32(view, at, CENTRAL_SIGNATURE);
    u16(view, at + 4, VERSION_MADE_BY);
    u16(view, at + 6, VERSION_NEEDED);
    u16(view, at + 8, UTF8_FLAG);
    u16(view, at + 10, 0);
    u16(view, at + 12, FIXED_DOS_TIME);
    u16(view, at + 14, FIXED_DOS_DATE);
    u32(view, at + 16, part.crc);
    u32(view, at + 20, part.bytes.length);
    u32(view, at + 24, part.bytes.length);
    u16(view, at + 28, part.name.length);
    u32(view, at + 38, REGULAR_FILE_0600);
    u32(view, at + 42, part.offset);
    out.set(part.name, at + 46);
    at += 46 + part.name.length;
  }
  u32(view, at, END_SIGNATURE);
  u16(view, at + 8, parts.length);
  u16(view, at + 10, parts.length);
  u32(view, at + 12, centralSize);
  u32(view, at + 16, offset);
  return out;
}

type ZipReadResult = { ok: true; entries: WorkpaperZipEntry[] } | { ok: false; error: string };

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

export function readCanonicalZip(bytes: Uint8Array): ZipReadResult {
  if (bytes.length < 22 || bytes.length > MAX_WORKPAPER_BUNDLE_BYTES) return { ok: false, error: "not_a_workpaper_zip" };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  if (view.getUint32(end, true) !== END_SIGNATURE) return { ok: false, error: "not_a_workpaper_zip" };
  const count = view.getUint16(end + 10, true);
  const centralSize = view.getUint32(end + 12, true);
  const centralOffset = view.getUint32(end + 16, true);
  if (count > MAX_ENTRIES || centralOffset + centralSize !== end) return { ok: false, error: "non_canonical_archive" };
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const entries: WorkpaperZipEntry[] = [];
  let at = centralOffset;
  let expectedLocal = 0;
  try {
    for (let i = 0; i < count; i += 1) {
      if (at + 46 > end || view.getUint32(at, true) !== CENTRAL_SIGNATURE) return { ok: false, error: "non_canonical_archive" };
      const method = view.getUint16(at + 10, true);
      const compressedSize = view.getUint32(at + 20, true);
      const size = view.getUint32(at + 24, true);
      const nameLength = view.getUint16(at + 28, true);
      const local = view.getUint32(at + 42, true);
      if (method !== 0 || compressedSize !== size || local !== expectedLocal || at + 46 + nameLength > end) {
        return { ok: false, error: "non_canonical_archive" };
      }
      const path = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
      if (!isSafeEntryPath(path)) return { ok: false, error: "unsafe_entry_path" };
      const dataStart = local + 30 + nameLength;
      if (dataStart + size > centralOffset) return { ok: false, error: "non_canonical_archive" };
      entries.push({ path, bytes: bytes.subarray(dataStart, dataStart + size) });
      expectedLocal = dataStart + size;
      at += 46 + nameLength;
    }
  } catch {
    return { ok: false, error: "unsafe_entry_path" };
  }
  if (expectedLocal !== centralOffset || at !== end) return { ok: false, error: "non_canonical_archive" };
  if (new Set(entries.map((entry) => entry.path)).size !== entries.length) return { ok: false, error: "duplicate_entry_path" };
  let rebuilt: Uint8Array;
  try {
    rebuilt = writeCanonicalZip(entries);
  } catch {
    return { ok: false, error: "non_canonical_archive" };
  }
  if (!sameBytes(rebuilt, bytes)) return { ok: false, error: "non_canonical_archive" };
  return { ok: true, entries: entries.map((entry) => ({ path: entry.path, bytes: entry.bytes.slice() })) };
}
