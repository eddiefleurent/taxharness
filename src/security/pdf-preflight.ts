import { type PdfContentBudgetStats, validatePdfContentBudget } from "./pdf-preflight-content-budget.js";
import {
  createIndirectObjectResolver,
  type IndirectObjectResolver,
  isInsideCommentOrLiteralOnLine,
  readIndirectRef,
} from "./pdf-preflight-indirect.js";
import {
  assertBoundedRawStreamInflation,
  countPdfPageObjects,
  hasEncryptDictionary,
  hasPdfHeader,
  INGEST_MAX_PDF_FILTER_STAGES,
  INGEST_MAX_PDF_INFLATED_BYTES,
  INGEST_MAX_PDF_STREAM_BYTES,
  inflateSpans,
  PdfPageCountError,
  type PdfPageCountErrorReason,
  typeValueScanner,
} from "./pdf-preflight-inflate.js";
import {
  findEnclosingDict,
  findTopLevelDictEnd,
  type ParsedDictInfo,
  parseTopLevelDict,
  readPdfName,
  SLASH,
  skipComment,
  skipHexString,
  skipLiteralString,
} from "./pdf-preflight-lexer.js";
import {
  advancePastDict,
  classifyStreamKind,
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
  validateStreamFilters,
} from "./pdf-preflight-streams.js";
import { type ByteRange, validateXrefStreamOffsets } from "./pdf-preflight-xref.js";
import { parseXrefAuxDict, resolveXrefStageDecodeParms, validateXRefDictInfo } from "./pdf-preflight-xref-decode.js";

export const INGEST_MAX_FILES = 100;
export const INGEST_MAX_FILE_BYTES = 64 * 1024 * 1024;
export const INGEST_MAX_TOTAL_BYTES = 128 * 1024 * 1024;
export const INGEST_MAX_PAGES = 2000;
export const INGEST_MAX_STRUCTURED_ROWS = 250_000;
export const INGEST_MAX_UNPACKED_ZIP_FILES = 500;
export const INGEST_MAX_UNPACKED_ZIP_BYTES = 128 * 1024 * 1024;
export const INGEST_MAX_PDF_PAGE_TREE_NODES = 100_000;
export const INGEST_MAX_PDF_PAGE_TREE_DEPTH = 64;
export const INGEST_MAX_PDF_OBJECT_STREAMS = 1024;
export const INGEST_MAX_PDF_COMPRESSED_BYTES = 15 * 1024 * 1024;
export const INGEST_MAX_PDF_XREF_ENTRIES = 100_000;
export const INGEST_MAX_PDF_XREF_WIDTH = 8;
export { INGEST_MAX_PDF_NESTING_DEPTH } from "./pdf-preflight-lexer.js";
export {
  assertBoundedRawStreamInflation,
  countPdfPageObjects,
  hasEncryptDictionary,
  INGEST_MAX_PDF_FILTER_STAGES,
  INGEST_MAX_PDF_IMAGE_DIMENSION,
  INGEST_MAX_PDF_IMAGE_PIXELS,
  INGEST_MAX_PDF_INFLATED_BYTES,
  INGEST_MAX_PDF_STREAM_BYTES,
  INGEST_MAX_PDF_STREAMS,
  INGEST_MAX_PDF_TOTAL_IMAGE_PIXELS,
  PdfPageCountError,
  type PdfPageCountErrorReason,
};

function failPreflight(reason: Exclude<PdfPageCountErrorReason, "unsupported_xfa">): never {
  throw new PdfPageCountError(reason);
}
const throwTooComplex: () => never = () => failPreflight("too_complex");
const throwTooLarge: () => never = () => failPreflight("too_large");
const throwUnreadable: () => never = () => failPreflight("unreadable");
const validateXRefDict = (info: ParsedDictInfo): void =>
  validateXRefDictInfo(info, INGEST_MAX_PDF_XREF_ENTRIES, INGEST_MAX_PDF_XREF_WIDTH, throwTooComplex, throwUnreadable);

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
    throwTooComplex,
    () => import("pdf-lib"),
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
  await inflateSpans(
    bytes,
    structures.spans,
    () => (hasEncryptDictionary(bytes) ? "encrypted" : "unreadable"),
    throwTooComplex,
    () => import("pdf-lib"),
  );
  if (!options?.skipContentBudget) await validatePdfContentBudget(await import("pdf-lib"), bytes, failPreflight, options?.budgetStats);
  return { compressed: structures.compressed };
}
