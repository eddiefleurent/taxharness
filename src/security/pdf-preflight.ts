import type * as PdfLib from "pdf-lib";
import {
  createIndirectObjectResolver,
  type IndirectObjectResolver,
  isInsideCommentOrLiteralOnLine,
  readIndirectRef,
} from "./pdf-preflight-indirect.js";
import {
  findEnclosingDict,
  findTopLevelDictEnd,
  isAsciiLetter,
  matchesAt,
  type ParsedDictInfo,
  parseTopLevelDict,
  readPdfName,
  SLASH,
  skipComment,
  skipHexString,
  skipLiteralString,
  skipWsAndComments,
} from "./pdf-preflight-lexer.js";
import {
  decodeStreamFilters,
  INGEST_MAX_PDF_IMAGE_DIMENSION,
  INGEST_MAX_PDF_IMAGE_PIXELS,
  INGEST_MAX_PDF_STREAMS,
  INGEST_MAX_PDF_TOTAL_IMAGE_PIXELS,
  type StreamKind,
  type StreamSpan,
  validateImageDimensions,
  validateImageFilterNames,
  validateStreamFilters,
} from "./pdf-preflight-streams.js";
import { type ByteRange, validateXrefStreamOffsets } from "./pdf-preflight-xref.js";
import { validateXRefDictInfo } from "./pdf-preflight-xref-decode.js";

const asciiBytes = (s: string) => Uint8Array.from(s, (ch) => ch.charCodeAt(0));
const [PDF_HEADER_BYTES, STREAM_BYTES, ENDSTREAM_BYTES] = [asciiBytes("%PDF-"), asciiBytes("stream"), asciiBytes("endstream")];
const PDF_HEADER_SEARCH_LIMIT = 1024;

export const INGEST_MAX_FILES = 100;
export const INGEST_MAX_FILE_BYTES = 64 * 1024 * 1024;
export const INGEST_MAX_TOTAL_BYTES = 128 * 1024 * 1024;
export const INGEST_MAX_PAGES = 2000;
export const INGEST_MAX_STRUCTURED_ROWS = 250_000;
export const INGEST_MAX_UNPACKED_ZIP_FILES = 500;
export const INGEST_MAX_UNPACKED_ZIP_BYTES = 128 * 1024 * 1024;
export const INGEST_MAX_PDF_PAGE_TREE_NODES = 100_000;
export const INGEST_MAX_PDF_PAGE_TREE_DEPTH = 64;
export const INGEST_MAX_PDF_STREAM_BYTES = 16 * 1024 * 1024;
export const INGEST_MAX_PDF_INFLATED_BYTES = 64 * 1024 * 1024;
export const INGEST_MAX_PDF_OBJECT_STREAMS = 1024;
export const INGEST_MAX_PDF_COMPRESSED_BYTES = 15 * 1024 * 1024;
export const INGEST_MAX_PDF_XREF_ENTRIES = 100_000;
export const INGEST_MAX_PDF_XREF_WIDTH = 8;
export const INGEST_MAX_PDF_FILTER_STAGES = 4;
export { INGEST_MAX_PDF_IMAGE_DIMENSION, INGEST_MAX_PDF_IMAGE_PIXELS, INGEST_MAX_PDF_STREAMS, INGEST_MAX_PDF_TOTAL_IMAGE_PIXELS };

export type PdfPageCountErrorReason = "unreadable" | "encrypted" | "too_large" | "too_complex" | "unsupported_xfa";

export class PdfPageCountError extends Error {
  constructor(readonly reason: PdfPageCountErrorReason) {
    super(`pdf_page_count_${reason}`);
  }
}

function throwTooComplex(): never {
  throw new PdfPageCountError("too_complex");
}
function throwTooLarge(): never {
  throw new PdfPageCountError("too_large");
}
function throwUnreadable(): never {
  throw new PdfPageCountError("unreadable");
}
function validateXRefDict(info: ParsedDictInfo): void {
  validateXRefDictInfo(info, INGEST_MAX_PDF_XREF_ENTRIES, INGEST_MAX_PDF_XREF_WIDTH, throwTooComplex, throwUnreadable);
}

function hasPdfHeader(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, PDF_HEADER_SEARCH_LIMIT) - PDF_HEADER_BYTES.length;
  for (let i = 0; i <= limit; i++) if (matchesAt(bytes, i, PDF_HEADER_BYTES)) return true;
  return false;
}
export function hasEncryptDictionary(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.length; i++) if (bytes[i] === SLASH && readPdfName(bytes, i)?.name === "Encrypt") return true;
  return false;
}
function typeValueScanner(bytes: Uint8Array) {
  let remaining = bytes.length * 2 + 65536;
  return (from: number): number => {
    const cursor = skipWsAndComments(bytes, from, bytes.length);
    remaining -= cursor - from;
    if (remaining < 0) throw new PdfPageCountError("too_complex");
    return cursor;
  };
}
export function countPdfPageObjects(bytes: Uint8Array): number {
  const valueAfter = typeValueScanner(bytes);
  let count = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== SLASH) continue;
    const key = readPdfName(bytes, i);
    if (key?.name !== "Type") continue;
    const cursor = valueAfter(key.end);
    if (bytes[cursor] !== SLASH) continue;
    const val = readPdfName(bytes, cursor);
    if (val?.name === "Page") {
      const after = bytes[val.end];
      if (after === undefined || !isAsciiLetter(after)) count++;
      i = val.end - 1;
    }
  }
  return count;
}

function hasStreamKeywordAfter(bytes: Uint8Array, from: number): boolean {
  const keywordOffset = skipWsAndComments(bytes, from, bytes.length);
  if (!matchesAt(bytes, keywordOffset, STREAM_BYTES)) return false;
  const after = bytes[keywordOffset + STREAM_BYTES.length];
  return after === undefined || !isAsciiLetter(after);
}

function streamBodyAfter(
  bytes: Uint8Array,
  from: number,
  declaredLength?: number | null,
): { start: number; end: number; afterEndstream: number } | null {
  const keywordOffset = skipWsAndComments(bytes, from, bytes.length);
  if (!matchesAt(bytes, keywordOffset, STREAM_BYTES)) return null;
  let start = keywordOffset + STREAM_BYTES.length;
  if (bytes[start] === 0x0d && bytes[start + 1] === 0x0a) start += 2;
  else if (bytes[start] === 0x0a) start += 1;
  else return null;
  if (declaredLength !== undefined && declaredLength !== null) {
    if (declaredLength < 0 || start + declaredLength > bytes.length) return null;
    const end = start + declaredLength;
    const endstreamOffset = skipWsAndComments(bytes, end, bytes.length);
    if (!matchesAt(bytes, endstreamOffset, ENDSTREAM_BYTES)) return null;
    return { start, end, afterEndstream: endstreamOffset + ENDSTREAM_BYTES.length };
  }
  let end = start;
  while (end < bytes.length && !matchesAt(bytes, end, ENDSTREAM_BYTES)) end += 1;
  if (end >= bytes.length) return null;
  let bodyEnd = end;
  if (bodyEnd > start && bytes[bodyEnd - 1] === 0x0a) bodyEnd -= 1;
  if (bodyEnd > start && bytes[bodyEnd - 1] === 0x0d) bodyEnd -= 1;
  return { start, end: bodyEnd, afterEndstream: end + ENDSTREAM_BYTES.length };
}

const classifyStreamKind = (d: ParsedDictInfo): StreamKind =>
  d.type === "XRef" ? "XRef" : d.type === "ObjStm" ? "ObjStm" : d.subtype === "Image" ? "Image" : "Stream";

function advancePastDict(bytes: Uint8Array, i: number, from: number, dictEnd: number): number {
  for (let p = from; p < dictEnd; p++) {
    if (bytes[p] === 0x25 || bytes[p] === 0x28 || (bytes[p] === 0x3c && bytes[p + 1] === 0x3c)) return Math.max(i, p - 1);
  }
  return Math.max(i, dictEnd - 1);
}

interface PreflightScanResult {
  compressed: boolean;
  spans: StreamSpan[];
  excludedRanges: ByteRange[];
  seenStreamStarts: Set<number>;
  resolveDeclaredLength: (dictInfo: ParsedDictInfo, maxLen: number) => number | null;
}

function scanCompressedStructures(bytes: Uint8Array, maxTotalBytes: number): PreflightScanResult {
  const spans: StreamSpan[] = [];
  const excludedRanges: ByteRange[] = [];
  const [seenStreamStarts, seenDictStarts, seenTypeOffsets] = [new Set<number>(), new Set<number>(), new Map<number, number>()];
  const valueAfter = typeValueScanner(bytes);
  const loop2Budget = { remaining: bytes.length * 2 + 262_144 };
  let resolver: IndirectObjectResolver | null = null;
  let [indirectCandidates, loop2Candidates, objectStreamCount, compressedBytes, totalStreamBytes, totalImagePixels] = [0, 0, 0, 0, 0, 0];
  let compressed = false;
  const resolveIndirectInt = (ref: string): number => {
    resolver ??= createIndirectObjectResolver(bytes, INGEST_MAX_PDF_XREF_ENTRIES);
    const resolved = resolver.resolveInteger(ref);
    if (resolved.kind !== "ok") throwTooComplex();
    return resolved.value;
  };
  const resolveDeclaredLength = (dictInfo: ParsedDictInfo, maxLen: number): number | null => {
    if (dictInfo.lengthRef === null) return dictInfo.length;
    const value = resolveIndirectInt(dictInfo.lengthRef);
    if (value < 0) throwTooComplex();
    if (value > bytes.length || value > maxLen) throwTooLarge();
    return value;
  };
  const findDictBounded = (pivot: number) => {
    if (++loop2Candidates > INGEST_MAX_PDF_OBJECT_STREAMS * 4 || loop2Budget.remaining <= 0) throwTooComplex();
    const dict = findEnclosingDict(bytes, pivot, loop2Budget);
    if (loop2Budget.remaining <= 0) throwTooComplex();
    return dict;
  };
  const recordStreamSpan = (kind: StreamKind, dictEnd: number, dictInfo: ParsedDictInfo): number => {
    if (dictInfo.typeInvalid || dictInfo.subtypeInvalid || dictInfo.lengthInvalid) throwTooComplex();
    let imagePixels = 0;
    if (kind === "XRef") {
      compressed = true;
      validateXRefDict(dictInfo);
    } else if (kind === "ObjStm") {
      compressed = true;
      if (dictInfo.invalid) throw new PdfPageCountError("unreadable");
    } else if (dictInfo.invalid) throwTooComplex();
    else if (kind === "Image") imagePixels = validateImageDimensions(dictInfo, resolveIndirectInt, throwTooComplex, throwTooLarge);
    const filters = validateStreamFilters(kind, dictInfo, INGEST_MAX_PDF_FILTER_STAGES, throwTooComplex);
    const maxLen = kind === "XRef" || kind === "ObjStm" ? INGEST_MAX_PDF_COMPRESSED_BYTES : maxTotalBytes;
    const span = streamBodyAfter(bytes, dictEnd, resolveDeclaredLength(dictInfo, maxLen));
    if (!span) throw new PdfPageCountError("unreadable");
    if (!seenStreamStarts.has(span.start)) {
      seenStreamStarts.add(span.start);
      if (spans.length >= INGEST_MAX_PDF_STREAMS) throwTooLarge();
      const spanBytes = span.end - span.start;
      totalStreamBytes += spanBytes;
      if (totalStreamBytes > maxTotalBytes) throwTooLarge();
      if (kind === "Image") {
        totalImagePixels += imagePixels;
        if (totalImagePixels > INGEST_MAX_PDF_TOTAL_IMAGE_PIXELS) throwTooLarge();
      }
      if (kind === "XRef" || kind === "ObjStm") {
        objectStreamCount += 1;
        compressedBytes += spanBytes;
        if (objectStreamCount > INGEST_MAX_PDF_OBJECT_STREAMS || compressedBytes > INGEST_MAX_PDF_COMPRESSED_BYTES) throwTooLarge();
      }
      spans.push({ filterRef: dictInfo.filterRef, kind, start: span.start, end: span.end, filters });
      excludedRanges.push({ start: span.start, end: span.end });
    }
    return span.afterEndstream;
  };

  let pos = 0;
  while (pos < bytes.length) {
    const b = bytes[pos];
    if (b === 0x25) pos = skipComment(bytes, pos, bytes.length);
    else if (b === 0x3c && bytes[pos + 1] === 0x3c) {
      const dictEnd = findTopLevelDictEnd(bytes, pos, bytes.length, excludedRanges);
      if (dictEnd < 0) throw new PdfPageCountError("unreadable");
      if (hasStreamKeywordAfter(bytes, dictEnd)) {
        seenDictStarts.add(pos);
        const dictInfo = parseTopLevelDict(bytes, pos, dictEnd);
        if (dictInfo.typeOffset !== undefined) seenTypeOffsets.set(dictInfo.typeOffset, dictEnd);
        pos = recordStreamSpan(classifyStreamKind(dictInfo), dictEnd, dictInfo);
      } else pos = dictEnd;
    } else if (b === 0x28 || b === 0x3c) {
      const next = b === 0x28 ? skipLiteralString(bytes, pos, bytes.length) : skipHexString(bytes, pos, bytes.length);
      if (next < 0) throw new PdfPageCountError("unreadable");
      excludedRanges.push({ start: pos, end: next });
      pos = next;
    } else pos += 1;
  }

  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== SLASH) continue;
    const key = readPdfName(bytes, i);
    if (key?.name !== "Type") continue;
    const handledDictEnd = seenTypeOffsets.get(i);
    if (handledDictEnd !== undefined) {
      i = advancePastDict(bytes, i, key.end, handledDictEnd);
      continue;
    }
    const cursor = valueAfter(key.end);
    if (bytes[cursor] !== SLASH) {
      if (++indirectCandidates > INGEST_MAX_PDF_OBJECT_STREAMS) throwTooComplex();
      const dict = findDictBounded(i);
      if (dict && hasStreamKeywordAfter(bytes, dict.end)) {
        if (!seenDictStarts.has(dict.start)) {
          seenDictStarts.add(dict.start);
          const dictInfo = parseTopLevelDict(bytes, dict.start, dict.end);
          recordStreamSpan(classifyStreamKind(dictInfo), dict.end, dictInfo);
        }
        i = advancePastDict(bytes, i, key.end, dict.end);
      } else if (!dict && readIndirectRef(bytes, cursor, bytes.length) && !isInsideCommentOrLiteralOnLine(bytes, i)) {
        throwTooComplex();
      }
      continue;
    }
    const val = readPdfName(bytes, cursor);
    if (!val || (val.name !== "ObjStm" && val.name !== "XRef")) continue;
    const dict = findDictBounded(i);
    if (!dict) throw new PdfPageCountError("unreadable");
    if (!seenDictStarts.has(dict.start)) {
      seenDictStarts.add(dict.start);
      recordStreamSpan(val.name, dict.end, parseTopLevelDict(bytes, dict.start, dict.end));
    }
    i = advancePastDict(bytes, i, key.end, dict.end);
  }
  return { compressed, spans, excludedRanges, seenStreamStarts, resolveDeclaredLength };
}

type PdfFilterLib = Pick<typeof PdfLib, "PDFArray" | "PDFName">;

function readRawStreamFlateFilters(pdfLib: PdfFilterLib, stm: PdfLib.PDFRawStream): string[] {
  const { PDFArray, PDFName } = pdfLib;
  const filter = stm.dict.lookup(PDFName.of("Filter"));
  if (filter === undefined) return [];
  const decodeFlateName = (entry: unknown): string => {
    if (!(entry instanceof PDFName)) throw new PdfPageCountError("too_complex");
    const name = entry.decodeText();
    if (name !== "FlateDecode" && name !== "Fl") throw new PdfPageCountError("too_complex");
    return name;
  };
  if (filter instanceof PDFName) return [decodeFlateName(filter)];
  if (filter instanceof PDFArray) {
    if (filter.size() > INGEST_MAX_PDF_FILTER_STAGES) throw new PdfPageCountError("too_complex");
    return Array.from({ length: filter.size() }, (_, i) => decodeFlateName(filter.lookup(i)));
  }
  throw new PdfPageCountError("too_complex");
}

export async function assertBoundedRawStreamInflation(
  pdfLib: PdfFilterLib,
  stm: PdfLib.PDFRawStream,
  remainingBudget: number,
): Promise<number> {
  const filters = readRawStreamFlateFilters(pdfLib, stm);
  const result = await decodeStreamFilters("ObjStm", stm.contents, filters, INGEST_MAX_PDF_STREAM_BYTES, remainingBudget);
  if (result.kind === "unreadable") throw new PdfPageCountError("unreadable");
  if (result.kind === "too_large") throw new PdfPageCountError("too_large");
  return result.bytes;
}

async function inflateSpans(
  bytes: Uint8Array,
  spans: readonly StreamSpan[],
  unreadableReason: () => PdfPageCountErrorReason,
): Promise<void> {
  let total = 0;
  let loaded: PdfLib.PDFDocument | undefined;
  for (const span of [...spans].sort((a, b) => Number(Boolean(a.filterRef)) - Number(Boolean(b.filterRef)))) {
    if (span.filterRef) {
      const { PDFArray, PDFDocument, PDFName, PDFRef } = await import("pdf-lib");
      try {
        loaded ??= await PDFDocument.load(bytes, { updateMetadata: false, capNumbers: true });
      } catch {
        throw new PdfPageCountError(unreadableReason());
      }
      const [object, generation] = span.filterRef.split(" ").map(Number);
      if (object === undefined || generation === undefined) throwTooComplex();
      const resolved = loaded.context.lookup(PDFRef.of(object, generation));
      const filters: string[] = [];
      if (resolved instanceof PDFName) filters.push(resolved.decodeText());
      else if (resolved instanceof PDFArray) {
        if (resolved.size() > INGEST_MAX_PDF_FILTER_STAGES) throwTooComplex();
        for (let i = 0; i < resolved.size(); i++) {
          const entry = resolved.lookup(i);
          if (!(entry instanceof PDFName)) throwTooComplex();
          filters.push(entry.decodeText());
        }
      } else throwTooComplex();
      span.filters = validateImageFilterNames(filters, INGEST_MAX_PDF_FILTER_STAGES, throwTooComplex);
    }
    const body = bytes.subarray(span.start, span.end);
    const remaining = INGEST_MAX_PDF_INFLATED_BYTES - total;
    const limit = span.kind === "Image" ? 32 * 1024 * 1024 : INGEST_MAX_PDF_STREAM_BYTES;
    const result = await decodeStreamFilters(span.kind, body, span.filters, limit, remaining);
    if (result.kind === "unreadable") throw new PdfPageCountError(unreadableReason());
    if (result.kind === "too_large") throw new PdfPageCountError("too_large");
    total += result.bytes;
    if (total > INGEST_MAX_PDF_INFLATED_BYTES) throw new PdfPageCountError("too_large");
  }
}

function preflightStructureInternal(bytes: Uint8Array, maxTotalBytes: number): PreflightScanResult {
  if (bytes.byteLength === 0 || !hasPdfHeader(bytes)) throw new PdfPageCountError("unreadable");
  if (bytes.byteLength > maxTotalBytes) throw new PdfPageCountError("too_large");
  return scanCompressedStructures(bytes, maxTotalBytes);
}
function validateXref(bytes: Uint8Array, structures: PreflightScanResult): Promise<void> {
  return validateXrefStreamOffsets({
    bytes,
    excludedRanges: structures.excludedRanges,
    seenStreamStarts: structures.seenStreamStarts,
    maxEntries: INGEST_MAX_PDF_XREF_ENTRIES,
    maxStreamBytes: INGEST_MAX_PDF_STREAM_BYTES,
    resolveDeclaredLength: structures.resolveDeclaredLength,
    streamBodyAfter,
    validateXRefDict,
    onTooComplex: throwTooComplex,
  });
}
export function preflightPdfStructure(bytes: Uint8Array, maxTotalBytes: number): { compressed: boolean } {
  return { compressed: preflightStructureInternal(bytes, maxTotalBytes).compressed };
}
export async function preflightEncryptedPdfStructure(bytes: Uint8Array, maxTotalBytes: number): Promise<{ compressed: boolean }> {
  const structures = preflightStructureInternal(bytes, maxTotalBytes);
  await inflateSpans(
    bytes,
    structures.spans.filter((span) => span.kind === "XRef"),
    () => "unreadable",
  );
  await validateXref(bytes, structures);
  return { compressed: structures.compressed };
}
export async function preflightPdfBytes(bytes: Uint8Array, maxTotalBytes: number): Promise<{ compressed: boolean }> {
  const structures = preflightStructureInternal(bytes, maxTotalBytes);
  await inflateSpans(bytes, structures.spans, () => (hasEncryptDictionary(bytes) ? "encrypted" : "unreadable"));
  await validateXref(bytes, structures);
  return { compressed: structures.compressed };
}
