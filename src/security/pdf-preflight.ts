import type * as PdfLib from "pdf-lib";
import { type PdfContentBudgetStats, validatePdfContentBudget } from "./pdf-preflight-content-budget.js";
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
  advancePastDict,
  classifyStreamKind,
  decodeStreamFilters,
  hasStreamKeywordAfter,
  INGEST_MAX_PDF_IMAGE_DIMENSION,
  INGEST_MAX_PDF_IMAGE_PIXELS,
  INGEST_MAX_PDF_STREAMS,
  INGEST_MAX_PDF_TOTAL_IMAGE_PIXELS,
  type StreamKind,
  type StreamSpan,
  scanStreamCompressedTypeMarkers,
  streamBodyAfter,
  validateImageDimensions,
  validateImageFilterNames,
  validateStreamFilters,
} from "./pdf-preflight-streams.js";
import { type ByteRange, validateXrefStreamOffsets } from "./pdf-preflight-xref.js";
import { parseXrefAuxDict, resolveXrefStageDecodeParms, validateXRefDictInfo } from "./pdf-preflight-xref-decode.js";

const PDF_HEADER_BYTES = Uint8Array.from("%PDF-", (ch) => ch.charCodeAt(0));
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
export { INGEST_MAX_PDF_NESTING_DEPTH } from "./pdf-preflight-lexer.js";
export { INGEST_MAX_PDF_IMAGE_DIMENSION, INGEST_MAX_PDF_IMAGE_PIXELS, INGEST_MAX_PDF_STREAMS, INGEST_MAX_PDF_TOTAL_IMAGE_PIXELS };
export type PdfPageCountErrorReason = "unreadable" | "encrypted" | "too_large" | "too_complex" | "unsupported_xfa";
export class PdfPageCountError extends Error {
  constructor(readonly reason: PdfPageCountErrorReason) {
    super(`pdf_page_count_${reason}`);
  }
}
function failPreflight(reason: Exclude<PdfPageCountErrorReason, "unsupported_xfa">): never {
  throw new PdfPageCountError(reason);
}
const throwTooComplex: () => never = () => failPreflight("too_complex");
const throwTooLarge: () => never = () => failPreflight("too_large");
const throwUnreadable: () => never = () => failPreflight("unreadable");
const validateXRefDict = (info: ParsedDictInfo): void =>
  validateXRefDictInfo(info, INGEST_MAX_PDF_XREF_ENTRIES, INGEST_MAX_PDF_XREF_WIDTH, throwTooComplex, throwUnreadable);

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
  const budget = { remaining: bytes.length * 2 + 65536 };
  return (from: number, limit = bytes.length): number => {
    const cursor = skipWsAndComments(bytes, from, limit, budget);
    if (budget.remaining <= 0) throw new PdfPageCountError("too_complex");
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
  const streamEndAt = new Map<number, number>();
  const [seenStreamStarts, seenDictStarts, seenTypeOffsets] = [new Set<number>(), new Set<number>(), new Map<number, number>()];
  const valueAfter = typeValueScanner(bytes);
  const loop2Budget = { remaining: bytes.length * 2 + 262_144 };
  const dictScanCache = { safeBelow: 0 };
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
    const dict = findEnclosingDict(bytes, pivot, loop2Budget, dictScanCache);
    if (loop2Budget.remaining <= 0) throwTooComplex();
    return dict;
  };
  const recordStreamSpan = (kind: StreamKind, dictStart: number, dictEnd: number, dictInfo: ParsedDictInfo): number => {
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
    const decodeParms =
      kind === "XRef"
        ? resolveXrefStageDecodeParms(parseXrefAuxDict(bytes, dictStart, dictEnd), filters.length, dictInfo.filterIsArray)
        : undefined;
    if (decodeParms === null) throwTooComplex();
    const maxLen = kind === "XRef" || kind === "ObjStm" ? INGEST_MAX_PDF_COMPRESSED_BYTES : maxTotalBytes;
    const span = streamBodyAfter(
      bytes,
      dictEnd,
      resolveDeclaredLength(dictInfo, maxLen),
      maxLen,
      loop2Budget,
      throwTooComplex,
      throwTooLarge,
    );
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
      spans.push({ filterRef: dictInfo.filterRef, kind, start: span.start, end: span.end, filters, decodeParms });
      streamEndAt.set(span.start, span.end);
      excludedRanges.push({ start: span.start, end: span.end });
    }
    return span.afterEndstream;
  };
  const recordCompressed = (pivot: number, kind: "ObjStm" | "XRef") => {
    const dict = findDictBounded(pivot);
    if (!dict) return null;
    if (seenDictStarts.has(dict.start)) return dict;
    seenDictStarts.add(dict.start);
    recordStreamSpan(kind, dict.start, dict.end, parseTopLevelDict(bytes, dict.start, dict.end));
    return dict;
  };
  let pos = 0;
  while (pos < bytes.length) {
    const b = bytes[pos];
    if (b === 0x25) pos = skipComment(bytes, pos, bytes.length);
    else if (b === 0x3c && bytes[pos + 1] === 0x3c) {
      const dictEnd = findTopLevelDictEnd(bytes, pos, bytes.length, excludedRanges);
      if (dictEnd < 0) failPreflight(dictEnd === -2 ? "too_complex" : "unreadable");
      if (hasStreamKeywordAfter(bytes, dictEnd)) {
        seenDictStarts.add(pos);
        const dictInfo = parseTopLevelDict(bytes, pos, dictEnd);
        if (dictInfo.typeOffset !== undefined) seenTypeOffsets.set(dictInfo.typeOffset, dictEnd);
        pos = recordStreamSpan(classifyStreamKind(dictInfo), pos, dictEnd, dictInfo);
      } else pos = dictEnd;
    } else if (b === 0x28 || b === 0x3c) {
      const next = b === 0x28 ? skipLiteralString(bytes, pos, bytes.length) : skipHexString(bytes, pos, bytes.length);
      if (next < 0) throw new PdfPageCountError("unreadable");
      excludedRanges.push({ start: pos, end: next });
      pos = next;
    } else pos += 1;
  }

  let commentEnd = 0;
  for (let i = 0; i < bytes.length; i++) {
    const bodyEnd = streamEndAt.get(i);
    if (bodyEnd !== undefined && bodyEnd > i) {
      scanStreamCompressedTypeMarkers(bytes, i, bodyEnd, valueAfter, recordCompressed);
      i = bodyEnd - 1;
      continue;
    }
    const b = bytes[i];
    if (b === 0x25 && i >= commentEnd) commentEnd = skipComment(bytes, i, bytes.length);
    if (i >= commentEnd && (b === 0x28 || (b === 0x3c && bytes[i + 1] !== 0x3c))) {
      const next = b === 0x28 ? skipLiteralString(bytes, i, bytes.length) : skipHexString(bytes, i, bytes.length);
      const failEnd = b === 0x28 ? bytes.length : i + 2;
      loop2Budget.remaining -= (next < 0 ? failEnd : next) - i - 1;
      if (loop2Budget.remaining < 0) throwTooComplex();
      if (next > i) i = next - 1;
      continue;
    }
    if (b !== SLASH) continue;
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
      const hasStream = dict ? hasStreamKeywordAfter(bytes, dict.end, loop2Budget) : false;
      if (loop2Budget.remaining <= 0) throwTooComplex();
      if (dict && hasStream) {
        if (!seenDictStarts.has(dict.start)) {
          seenDictStarts.add(dict.start);
          const dictInfo = parseTopLevelDict(bytes, dict.start, dict.end);
          recordStreamSpan(classifyStreamKind(dictInfo), dict.start, dict.end, dictInfo);
        }
        i = advancePastDict(bytes, i, key.end, dict.end);
      } else if (!dict && readIndirectRef(bytes, cursor, bytes.length)) {
        const inside = isInsideCommentOrLiteralOnLine(bytes, i, loop2Budget);
        if (loop2Budget.remaining <= 0 || !inside) throwTooComplex();
      }
      continue;
    }
    const val = readPdfName(bytes, cursor);
    if (!val || (val.name !== "ObjStm" && val.name !== "XRef")) continue;
    const dict = recordCompressed(i, val.name);
    if (!dict) throw new PdfPageCountError("unreadable");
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
  if (result.kind !== "ok") throw new PdfPageCountError(result.kind);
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
    const result = await decodeStreamFilters(span.kind, body, span.filters, limit, remaining, false, span.decodeParms);
    if (result.kind !== "ok") throw new PdfPageCountError(result.kind === "unreadable" ? unreadableReason() : result.kind);
    total += result.bytes;
    if (total > INGEST_MAX_PDF_INFLATED_BYTES) throw new PdfPageCountError("too_large");
  }
}

function preflightStructureInternal(bytes: Uint8Array, maxTotalBytes: number): PreflightScanResult {
  if (bytes.byteLength === 0 || !hasPdfHeader(bytes)) throw new PdfPageCountError("unreadable");
  if (bytes.byteLength > maxTotalBytes) throw new PdfPageCountError("too_large");
  return scanCompressedStructures(bytes, maxTotalBytes);
}
function validateXref(bytes: Uint8Array, structures: PreflightScanResult, skipObjStmDecode = false): Promise<void> {
  return validateXrefStreamOffsets({
    bytes,
    excludedRanges: structures.excludedRanges,
    seenStreamStarts: structures.seenStreamStarts,
    maxEntries: INGEST_MAX_PDF_XREF_ENTRIES,
    maxStreamBytes: INGEST_MAX_PDF_STREAM_BYTES,
    maxObjectStreams: INGEST_MAX_PDF_OBJECT_STREAMS,
    maxInflatedBytes: INGEST_MAX_PDF_INFLATED_BYTES,
    skipObjStmDecode,
    resolveDeclaredLength: structures.resolveDeclaredLength,
    validateXRefDict,
    onTooComplex: throwTooComplex,
    onTooLarge: throwTooLarge,
    onUnreadable: () => failPreflight(hasEncryptDictionary(bytes) ? "encrypted" : "unreadable"),
  });
}
export function preflightPdfStructure(bytes: Uint8Array, maxTotalBytes: number): { compressed: boolean } {
  return { compressed: preflightStructureInternal(bytes, maxTotalBytes).compressed };
}
export async function preflightEncryptedPdfStructure(bytes: Uint8Array, maxTotalBytes: number): Promise<{ compressed: boolean }> {
  const structures = preflightStructureInternal(bytes, maxTotalBytes);
  await validateXref(bytes, structures, true);
  await inflateSpans(
    bytes,
    structures.spans.filter((span) => span.kind === "XRef"),
    () => "unreadable",
  );
  return { compressed: structures.compressed };
}
export async function preflightPdfBytes(
  bytes: Uint8Array,
  maxTotalBytes: number,
  options?: { skipContentBudget?: boolean; budgetStats?: PdfContentBudgetStats },
): Promise<{ compressed: boolean }> {
  const structures = preflightStructureInternal(bytes, maxTotalBytes);
  await validateXref(bytes, structures);
  await inflateSpans(bytes, structures.spans, () => (hasEncryptDictionary(bytes) ? "encrypted" : "unreadable"));
  if (!options?.skipContentBudget) await validatePdfContentBudget(await import("pdf-lib"), bytes, failPreflight, options?.budgetStats);
  return { compressed: structures.compressed };
}
