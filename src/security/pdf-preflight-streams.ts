import {
  isAsciiLetter,
  isPdfSpace,
  matchesAt,
  type ParsedDictInfo,
  readPdfName,
  type ScanBudget,
  SLASH,
  skipComment,
  skipWsAndComments,
} from "./pdf-preflight-lexer.js";
import { unpredictXrefStream, type XrefDecodeParms } from "./pdf-preflight-xref-decode.js";

export type StreamKind = "XRef" | "ObjStm" | "Image" | "Stream";
const [STREAM_BYTES, ENDSTREAM_BYTES] = [
  Uint8Array.from("stream", (ch) => ch.charCodeAt(0)),
  Uint8Array.from("endstream", (ch) => ch.charCodeAt(0)),
];

export interface StreamSpan {
  filterRef: string | undefined;
  kind: StreamKind;
  start: number;
  end: number;
  filters: readonly string[];
  decodeParms?: readonly (XrefDecodeParms | null)[];
}

export const INGEST_MAX_PDF_STREAMS = 8192;
export const INGEST_MAX_PDF_IMAGE_DIMENSION = 16_384;
export const INGEST_MAX_PDF_IMAGE_PIXELS = 50_000_000;
export const INGEST_MAX_PDF_TOTAL_IMAGE_PIXELS = 200_000_000;

const FLATE_FILTERS = new Set(["FlateDecode", "Fl"]);
const GENERAL_FILTERS = new Set(["FlateDecode", "Fl", "ASCIIHexDecode", "AHx", "ASCII85Decode", "A85"]);
const IMAGE_CODEC_FILTERS = new Set(["DCTDecode", "DCT", "CCITTFaxDecode", "CCF", "JBIG2Decode", "JPXDecode"]);

type StageResult = { kind: "ok"; size: number; output: Uint8Array | null } | { kind: "too_large" | "unreadable" };
type DecodeChainResult = { kind: "ok"; bytes: number; output?: Uint8Array } | { kind: "too_large" | "unreadable" | "too_complex" };

const hexValue = (b: number): number =>
  b >= 0x30 && b <= 0x39 ? b - 0x30 : b >= 0x41 && b <= 0x46 ? b - 0x37 : b >= 0x61 && b <= 0x66 ? b - 0x57 : -1;

function concatChunks(chunks: readonly Uint8Array[], totalLength: number): Uint8Array {
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function toBufferSource(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.buffer instanceof ArrayBuffer) return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

export function streamBodyAfter(
  bytes: Uint8Array,
  from: number,
  declaredLength: number | null,
  maxLen: number,
  budget: { remaining: number },
  onTooComplex: () => never,
  onTooLarge: () => never,
): { start: number; end: number; afterEndstream: number } | null {
  const keywordOffset = skipWsAndComments(bytes, from, bytes.length, budget);
  if (budget.remaining <= 0) onTooComplex();
  if (!matchesAt(bytes, keywordOffset, STREAM_BYTES)) return null;
  let start = keywordOffset + STREAM_BYTES.length;
  if (bytes[start] === 0x0d && bytes[start + 1] === 0x0a) start += 2;
  else if (bytes[start] === 0x0a) start += 1;
  else return null;
  if (declaredLength !== null) {
    if (declaredLength < 0 || start + declaredLength > bytes.length) return null;
    const end = start + declaredLength;
    const endstreamOffset = skipWsAndComments(bytes, end, bytes.length, budget);
    if (budget.remaining <= 0) onTooComplex();
    if (!matchesAt(bytes, endstreamOffset, ENDSTREAM_BYTES)) return null;
    return { start, end, afterEndstream: endstreamOffset + ENDSTREAM_BYTES.length };
  }
  const maxEnd = start + maxLen + 2;
  const lastCandidate = bytes.length - ENDSTREAM_BYTES.length;
  let end = start;
  for (;;) {
    if (end >= bytes.length) return null;
    if (matchesAt(bytes, end, ENDSTREAM_BYTES)) break;
    if (--budget.remaining <= 0) onTooComplex();
    if (end >= maxEnd) {
      if (end >= lastCandidate) return null;
      onTooLarge();
    }
    end += 1;
  }
  let bodyEnd = end;
  if (bodyEnd > start && bytes[bodyEnd - 1] === 0x0a) bodyEnd -= 1;
  if (bodyEnd > start && bytes[bodyEnd - 1] === 0x0d) bodyEnd -= 1;
  return { start, end: bodyEnd, afterEndstream: end + ENDSTREAM_BYTES.length };
}

export function hasStreamKeywordAfter(bytes: Uint8Array, from: number, scanBudget?: ScanBudget): boolean {
  const keywordOffset = skipWsAndComments(bytes, from, bytes.length, scanBudget);
  if (scanBudget && scanBudget.remaining <= 0) return false;
  if (!matchesAt(bytes, keywordOffset, STREAM_BYTES)) return false;
  const after = bytes[keywordOffset + STREAM_BYTES.length];
  return after === undefined || !isAsciiLetter(after);
}

export const classifyStreamKind = (d: ParsedDictInfo): StreamKind =>
  d.type === "XRef" ? "XRef" : d.type === "ObjStm" ? "ObjStm" : d.subtype === "Image" ? "Image" : "Stream";

export function advancePastDict(bytes: Uint8Array, i: number, from: number, dictEnd: number): number {
  for (let p = from; p < dictEnd; p++) {
    if (bytes[p] === 0x25 || bytes[p] === 0x28 || (bytes[p] === 0x3c && bytes[p + 1] === 0x3c)) return Math.max(i, p - 1);
  }
  return Math.max(i, dictEnd - 1);
}

export function scanStreamCompressedTypeMarkers(
  bytes: Uint8Array,
  start: number,
  end: number,
  valueAfter: (from: number, limit: number) => number,
  visit: (offset: number, kind: "ObjStm" | "XRef") => void,
): void {
  let commentStart = -1;
  let commentEnd = -1;
  const commentEndAt = (offset: number): number => {
    if (commentStart >= 0 && offset >= commentStart && offset < commentEnd) return commentEnd;
    commentStart = offset;
    commentEnd = skipComment(bytes, offset, end);
    return commentEnd;
  };
  for (let i = start; i < end; i++) {
    if (bytes[i] !== SLASH) continue;
    const key = readPdfName(bytes, i, end);
    if (key?.name !== "Type") continue;
    let cursor = key.end;
    for (;;) {
      let next = cursor;
      while (next < end && isPdfSpace(bytes[next] ?? 0)) next += 1;
      if (next < end && bytes[next] === 0x25) {
        cursor = commentEndAt(next);
        continue;
      }
      cursor = valueAfter(cursor, end);
      break;
    }
    if (cursor >= end || bytes[cursor] !== SLASH) continue;
    const val = readPdfName(bytes, cursor, end);
    if (val && (val.name === "ObjStm" || val.name === "XRef")) visit(i, val.name);
  }
}

export function validateImageFilterNames(filters: readonly string[], maxStages: number, onTooComplex: () => never): readonly string[] {
  if (filters.length > maxStages) onTooComplex();
  for (let i = 0; i < filters.length; i++) {
    const filter = filters[i];
    if (filter === undefined) onTooComplex();
    if (GENERAL_FILTERS.has(filter)) continue;
    if (IMAGE_CODEC_FILTERS.has(filter) && i === filters.length - 1) continue;
    onTooComplex();
  }
  return filters;
}

export function validateStreamFilters(
  kind: StreamKind,
  info: ParsedDictInfo,
  maxStages: number,
  onTooComplex: () => never,
): readonly string[] {
  if ((info.filterRef && kind !== "Image") || info.filterInvalid || info.filters.length > maxStages) onTooComplex();
  if (kind === "ObjStm" || kind === "XRef") {
    for (const filter of info.filters) {
      if (!FLATE_FILTERS.has(filter)) onTooComplex();
    }
    return info.filters;
  }
  if (kind === "Stream") {
    for (const filter of info.filters) {
      if (!GENERAL_FILTERS.has(filter)) onTooComplex();
    }
    return info.filters;
  }
  return validateImageFilterNames(info.filters, maxStages, onTooComplex);
}

export function validateImageDimensions(
  info: ParsedDictInfo,
  resolveIndirectInt: (ref: string) => number,
  onTooComplex: () => never,
  onTooLarge: () => never,
): number {
  if (info.widthInvalid || info.heightInvalid) onTooComplex();
  const width = info.widthRef !== null ? resolveIndirectInt(info.widthRef) : info.width;
  const height = info.heightRef !== null ? resolveIndirectInt(info.heightRef) : info.height;
  if (width === null || height === null || width <= 0 || height <= 0) onTooComplex();
  if (width > INGEST_MAX_PDF_IMAGE_DIMENSION || height > INGEST_MAX_PDF_IMAGE_DIMENSION) onTooLarge();
  const pixels = width * height;
  if (pixels > INGEST_MAX_PDF_IMAGE_PIXELS) onTooLarge();
  return pixels;
}

function decodeAsciiHex(body: Uint8Array, cap: number, collect: boolean): StageResult {
  const out = collect ? new Uint8Array(Math.min(Math.ceil(body.byteLength / 2), cap)) : null;
  let size = 0;
  let high = -1;
  for (let i = 0; i < body.byteLength; i++) {
    const b = body[i] ?? 0;
    if (isPdfSpace(b)) continue;
    if (b === 0x3e) break;
    const nib = hexValue(b);
    if (nib < 0) return { kind: "unreadable" };
    if (high < 0) {
      high = nib;
    } else {
      if (size >= cap) return { kind: "too_large" };
      if (out) out[size] = (high << 4) | nib;
      size += 1;
      high = -1;
    }
  }
  if (high >= 0) {
    if (size >= cap) return { kind: "too_large" };
    if (out) out[size] = high << 4;
    size += 1;
  }
  return { kind: "ok", size, output: out ? out.subarray(0, size) : null };
}

function growBuffer(buf: Uint8Array, needed: number, cap: number): Uint8Array<ArrayBuffer> {
  let nextCap = Math.max(64, buf.byteLength);
  while (nextCap < needed) nextCap = Math.min(cap, nextCap * 2);
  const next = new Uint8Array(nextCap);
  next.set(buf);
  return next;
}

function decodeAscii85(body: Uint8Array, cap: number, collect: boolean): StageResult {
  let out: Uint8Array<ArrayBuffer> | null = collect ? new Uint8Array(Math.min(cap, Math.max(64, body.byteLength))) : null;
  let size = 0;
  let groupLen = 0;
  let tuple = 0;
  const pushBytes = (value: number, count: number): boolean => {
    if (size + count > cap) return false;
    if (out !== null) {
      const target = size + count > out.byteLength ? growBuffer(out, size + count, cap) : out;
      out = target;
      if (count >= 1) target[size] = (value >>> 24) & 0xff;
      if (count >= 2) target[size + 1] = (value >>> 16) & 0xff;
      if (count >= 3) target[size + 2] = (value >>> 8) & 0xff;
      if (count >= 4) target[size + 3] = value & 0xff;
    }
    size += count;
    return true;
  };
  for (let i = 0; i < body.byteLength; i++) {
    const b = body[i] ?? 0;
    if (isPdfSpace(b)) continue;
    if (b === 0x7e) {
      let next = i + 1;
      while (next < body.byteLength && isPdfSpace(body[next] ?? 0)) next += 1;
      if (body[next] !== 0x3e) return { kind: "unreadable" };
      break;
    }
    if (b === 0x7a) {
      if (groupLen !== 0) return { kind: "unreadable" };
      if (!pushBytes(0, 4)) return { kind: "too_large" };
      continue;
    }
    if (b < 0x21 || b > 0x75) return { kind: "unreadable" };
    tuple = tuple * 85 + (b - 0x21);
    groupLen += 1;
    if (groupLen === 5) {
      if (tuple > 0xffff_ffff) return { kind: "unreadable" };
      if (!pushBytes(tuple, 4)) return { kind: "too_large" };
      tuple = 0;
      groupLen = 0;
    }
  }
  if (groupLen === 1) return { kind: "unreadable" };
  if (groupLen > 1) {
    for (let pad = groupLen; pad < 5; pad++) tuple = tuple * 85 + 84;
    if (tuple > 0xffff_ffff) return { kind: "unreadable" };
    if (!pushBytes(tuple, groupLen - 1)) return { kind: "too_large" };
  }
  return { kind: "ok", size, output: out ? out.subarray(0, size) : null };
}

async function inflateSingleStage(body: Uint8Array, cap: number, collect: boolean): Promise<StageResult> {
  let stream: DecompressionStream;
  try {
    stream = new DecompressionStream("deflate");
  } catch {
    return { kind: "unreadable" };
  }
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  void writer
    .write(toBufferSource(body))
    .then(() => writer.close())
    .catch(() => undefined);
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return { kind: "ok", size: total, output: collect ? concatChunks(chunks, total) : null };
      total += value.byteLength;
      if (total > cap) {
        await reader.cancel().catch(() => undefined);
        return { kind: "too_large" };
      }
      if (collect) chunks.push(value);
    }
  } catch {
    return { kind: "unreadable" };
  }
}

function hasAscii85ZlibPrefix(bytes: Uint8Array): boolean {
  if (!bytes.every((b) => isPdfSpace(b) || (b >= 33 && b <= 117) || b === 122)) return false;
  const prefix = decodeAscii85(bytes.subarray(0, 5), 4, true);
  if (prefix.kind !== "ok" || !prefix.output) return false;
  const [cmf, flags] = prefix.output;
  return cmf !== undefined && flags !== undefined && (cmf & 15) === 8 && cmf <= 120 && (cmf * 256 + flags) % 31 === 0;
}

export async function decodeStreamFilters(
  kind: StreamKind,
  body: Uint8Array,
  filters: readonly string[],
  maxStreamBytes: number,
  remainingTotalCap: number,
  collectOutput = false,
  decodeParms?: readonly (XrefDecodeParms | null)[],
): Promise<DecodeChainResult> {
  const decodable = filters.length > 0 && IMAGE_CODEC_FILTERS.has(filters[filters.length - 1] ?? "") ? filters.slice(0, -1) : filters;
  if (decodable.length === 0) {
    if (kind === "Image" && filters.length > 0) return { kind: "ok", bytes: 0 };
    if (body.byteLength > maxStreamBytes || body.byteLength > remainingTotalCap) return { kind: "too_large" };
    return collectOutput ? { kind: "ok", bytes: body.byteLength, output: body } : { kind: "ok", bytes: body.byteLength };
  }
  let current = body;
  let cumulative = 0;
  for (let stage = 0; stage < decodable.length; stage++) {
    const filter = decodable[stage];
    const stageParms = decodeParms?.[stage] ?? null;
    const remaining = remainingTotalCap - cumulative;
    const cap = Math.min(maxStreamBytes, remaining);
    if (cap < 0) return { kind: "too_large" };
    const collect = collectOutput || stage < decodable.length - 1 || stageParms !== null;
    let result: StageResult;
    if (filter === "FlateDecode" || filter === "Fl") {
      result = await inflateSingleStage(current, cap, collect);
      if (result.kind === "unreadable" && current.at(-1) === 10) {
        result = await inflateSingleStage(current.subarray(0, current.at(-2) === 13 ? -2 : -1), cap, collect);
      }
    } else if (filter === "ASCIIHexDecode" || filter === "AHx") {
      result = decodeAsciiHex(current, cap, collect);
    } else if (filter === "ASCII85Decode" || filter === "A85") {
      result = decodeAscii85(current, cap, collect);
    } else {
      return { kind: "unreadable" };
    }
    if (
      result.kind === "unreadable" &&
      kind === "Stream" &&
      filters.length === 1 &&
      filter === "FlateDecode" &&
      current.length >= 2 &&
      current.length <= 512 &&
      ((current[0] ?? 0) * 256 + (current[1] ?? 0)) % 31 !== 0 &&
      hasAscii85ZlibPrefix(current)
    ) {
      const worstCase = current.length * 1032;
      return worstCase > cap ? { kind: "too_large" } : { kind: "ok", bytes: worstCase };
    }
    if (result.kind !== "ok") return result;
    cumulative += result.size;
    if (cumulative > remainingTotalCap) return { kind: "too_large" };
    if (collect) {
      if (!result.output) return { kind: "unreadable" };
      current = result.output;
      if (stageParms) {
        const unpredicted = unpredictXrefStream(current, stageParms);
        if (!unpredicted) return { kind: "too_complex" };
        current = unpredicted;
      }
    }
  }
  return collectOutput ? { kind: "ok", bytes: cumulative, output: current } : { kind: "ok", bytes: cumulative };
}
