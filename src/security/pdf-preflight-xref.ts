import { isInsideCommentOrLiteralOnLine } from "./pdf-preflight-indirect.js";
import {
  findTopLevelDictEnd,
  isAsciiLetter,
  isPdfDelimiter,
  isPdfSpace,
  matchesAt,
  type ParsedDictInfo,
  parseTopLevelDict,
  skipWsAndComments,
} from "./pdf-preflight-lexer.js";
import { decodeStreamFilters } from "./pdf-preflight-streams.js";
import { parseXrefAuxDict, readUnsignedInt, unpredictXrefStream } from "./pdf-preflight-xref-decode.js";

export interface ByteRange {
  start: number;
  end: number;
}

interface ValidateXrefOptions {
  bytes: Uint8Array;
  excludedRanges: readonly ByteRange[];
  seenStreamStarts: ReadonlySet<number>;
  maxEntries: number;
  maxStreamBytes: number;
  resolveDeclaredLength: (dictInfo: ParsedDictInfo, maxLen: number) => number | null;
  streamBodyAfter: (
    bytes: Uint8Array,
    from: number,
    declaredLength?: number | null,
  ) => { start: number; end: number; afterEndstream: number } | null;
  validateXRefDict: (info: ParsedDictInfo) => void;
  onTooComplex: () => never;
}

const STARTXREF_WORD = Uint8Array.from("startxref", (c) => c.charCodeAt(0));
const XREF_WORD = Uint8Array.from("xref", (c) => c.charCodeAt(0));
const TRAILER_WORD = Uint8Array.from("trailer", (c) => c.charCodeAt(0));
const OBJ_WORD = Uint8Array.from("obj", (c) => c.charCodeAt(0));
const STREAM_WORD = Uint8Array.from("stream", (c) => c.charCodeAt(0));
const PDF_HEADER_WORD = Uint8Array.from("%PDF-", (c) => c.charCodeAt(0));
const MAX_XREF_SECTIONS = 1024;
const STARTXREF_SEARCH_WINDOW = 65536;
const LT = 0x3c;

function matchesKeyword(bytes: Uint8Array, offset: number, word: Uint8Array): boolean {
  if (offset < 0 || offset + word.length > bytes.length) return false;
  if (!matchesAt(bytes, offset, word)) return false;
  const before = offset > 0 ? bytes[offset - 1] : undefined;
  const after = bytes[offset + word.length];
  const okBefore = before === undefined || isPdfSpace(before) || isPdfDelimiter(before);
  const okAfter = after === undefined || isPdfSpace(after) || isPdfDelimiter(after);
  return okBefore && okAfter;
}

function normalizeRanges(ranges: readonly ByteRange[]): ByteRange[] {
  if (ranges.length === 0) return [];
  const sorted = ranges.filter((r) => r.end > r.start).sort((a, b) => (a.start !== b.start ? a.start - b.start : a.end - b.end));
  const merged: ByteRange[] = [];
  for (const range of sorted) {
    const prev = merged[merged.length - 1];
    if (prev && range.start <= prev.end) {
      if (range.end > prev.end) prev.end = range.end;
    } else {
      merged.push({ start: range.start, end: range.end });
    }
  }
  return merged;
}

function isOffsetInRanges(offset: number, ranges: readonly ByteRange[]): boolean {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const range = ranges[mid];
    if (!range) return false;
    if (offset < range.start) hi = mid - 1;
    else if (offset >= range.end) lo = mid + 1;
    else return true;
  }
  return false;
}

function findPdfHeaderOffset(bytes: Uint8Array): number {
  const limit = Math.min(bytes.length, 1024) - PDF_HEADER_WORD.length;
  for (let i = 0; i <= limit; i++) if (matchesAt(bytes, i, PDF_HEADER_WORD)) return i;
  return 0;
}

function findStartXrefOffset(bytes: Uint8Array, excluded: readonly ByteRange[]): number | null {
  const minPos = Math.max(0, bytes.length - STARTXREF_SEARCH_WINDOW);
  for (let i = bytes.length - STARTXREF_WORD.length; i >= minPos; i--) {
    if (bytes[i] !== STARTXREF_WORD[0]) continue;
    if (!matchesKeyword(bytes, i, STARTXREF_WORD)) continue;
    if (isOffsetInRanges(i, excluded) || isInsideCommentOrLiteralOnLine(bytes, i)) continue;
    const numPos = skipWsAndComments(bytes, i + STARTXREF_WORD.length, bytes.length);
    const parsed = readUnsignedInt(bytes, numPos, bytes.length);
    if (parsed) return parsed.value;
  }
  return null;
}

function readUintBE(data: Uint8Array, offset: number, width: number): number | null {
  let value = 0;
  for (let i = 0; i < width; i++) {
    value = value * 256 + (data[offset + i] ?? 0);
    if (!Number.isSafeInteger(value)) return null;
  }
  return value;
}

function parseIndirectObjHeader(bytes: Uint8Array, offset: number): number {
  let i = skipWsAndComments(bytes, offset, bytes.length);
  const num = readUnsignedInt(bytes, i, bytes.length);
  if (!num) return -1;
  i = skipWsAndComments(bytes, num.end, bytes.length);
  const gen = readUnsignedInt(bytes, i, bytes.length);
  if (!gen) return -1;
  i = skipWsAndComments(bytes, gen.end, bytes.length);
  if (!matchesKeyword(bytes, i, OBJ_WORD)) return -1;
  return i + OBJ_WORD.length;
}

function streamBodyStartAfter(bytes: Uint8Array, dictEnd: number): number {
  const kw = skipWsAndComments(bytes, dictEnd, bytes.length);
  if (!matchesAt(bytes, kw, STREAM_WORD)) return -2;
  const after = bytes[kw + STREAM_WORD.length];
  if (after !== undefined && isAsciiLetter(after)) return -2;
  const bodyStart = kw + STREAM_WORD.length;
  if (bytes[bodyStart] === 0x0d && bytes[bodyStart + 1] === 0x0a) return bodyStart + 2;
  if (bytes[bodyStart] === 0x0a) return bodyStart + 1;
  return -1;
}

function parsePlainXrefSection(
  bytes: Uint8Array,
  sectionStart: number,
  seenObjNums: Set<number>,
  liveOffsets: number[],
  state: { totalEntries: number },
  maxEntries: number,
  onTooComplex: () => never,
): { prev: number | null; xrefStm: number | null } {
  let i = skipWsAndComments(bytes, sectionStart + XREF_WORD.length, bytes.length);
  while (i < bytes.length && !matchesKeyword(bytes, i, TRAILER_WORD)) {
    const firstObj = readUnsignedInt(bytes, i, bytes.length);
    if (!firstObj) break;
    i = skipWsAndComments(bytes, firstObj.end, bytes.length);
    const count = readUnsignedInt(bytes, i, bytes.length);
    if (!count) break;
    if (count.value > maxEntries || state.totalEntries + count.value > maxEntries) onTooComplex();
    state.totalEntries += count.value;
    i = count.end;
    for (let k = 0; k < count.value; k++) {
      i = skipWsAndComments(bytes, i, bytes.length);
      const off = readUnsignedInt(bytes, i, bytes.length);
      if (!off) return { prev: null, xrefStm: null };
      i = skipWsAndComments(bytes, off.end, bytes.length);
      const gen = readUnsignedInt(bytes, i, bytes.length);
      if (!gen) return { prev: null, xrefStm: null };
      i = skipWsAndComments(bytes, gen.end, bytes.length);
      const flag = bytes[i];
      if (flag !== 0x6e && flag !== 0x66) return { prev: null, xrefStm: null };
      i += 1;
      const objNum = firstObj.value + k;
      if (!seenObjNums.has(objNum)) {
        seenObjNums.add(objNum);
        if (flag === 0x6e) liveOffsets.push(off.value);
      }
    }
    i = skipWsAndComments(bytes, i, bytes.length);
  }
  if (!matchesKeyword(bytes, i, TRAILER_WORD)) return { prev: null, xrefStm: null };
  const dictStart = skipWsAndComments(bytes, i + TRAILER_WORD.length, bytes.length);
  if (bytes[dictStart] !== LT || bytes[dictStart + 1] !== LT) return { prev: null, xrefStm: null };
  const dictEnd = findTopLevelDictEnd(bytes, dictStart, bytes.length);
  if (dictEnd < 0) onTooComplex();
  const aux = parseXrefAuxDict(bytes, dictStart, dictEnd);
  if (aux.invalid) onTooComplex();
  return { prev: aux.prev, xrefStm: aux.xrefStm };
}

async function parseXrefStreamSection(
  options: ValidateXrefOptions,
  afterObj: number,
  seenObjNums: Set<number>,
  liveOffsets: number[],
  state: { totalEntries: number },
): Promise<{ prev: number | null }> {
  const { bytes, maxEntries, maxStreamBytes, onTooComplex } = options;
  const dictStart = skipWsAndComments(bytes, afterObj, bytes.length);
  if (bytes[dictStart] !== LT || bytes[dictStart + 1] !== LT) return { prev: null };
  const dictEnd = findTopLevelDictEnd(bytes, dictStart, bytes.length);
  if (dictEnd < 0) onTooComplex();
  const dictInfo = parseTopLevelDict(bytes, dictStart, dictEnd);
  if (dictInfo.type !== "XRef") return { prev: null };
  options.validateXRefDict(dictInfo);
  const w = dictInfo.w;
  if (w?.length !== 3) return onTooComplex();
  const [w0, w1, w2] = [w[0] ?? 0, w[1] ?? 0, w[2] ?? 0];
  const rowWidth = w0 + w1 + w2;
  const aux = parseXrefAuxDict(bytes, dictStart, dictEnd);
  if (aux.invalid) return onTooComplex();
  const span = options.streamBodyAfter(bytes, dictEnd, options.resolveDeclaredLength(dictInfo, maxStreamBytes));
  if (!span) return onTooComplex();
  const decodedRes = await decodeStreamFilters(
    "XRef",
    bytes.subarray(span.start, span.end),
    dictInfo.filters,
    maxStreamBytes,
    maxStreamBytes,
    true,
  );
  if (decodedRes.kind !== "ok" || !decodedRes.output) return onTooComplex();
  const rawTable = aux.decodeParms ? unpredictXrefStream(decodedRes.output, aux.decodeParms) : decodedRes.output;
  if (!rawTable) return onTooComplex();
  const index = dictInfo.index ?? [0, dictInfo.size ?? 0];
  let cursor = 0;
  for (let p = 0; p < index.length; p += 2) {
    const startObj = index[p] ?? 0;
    const count = index[p + 1] ?? 0;
    if (count > maxEntries || state.totalEntries + count > maxEntries) return onTooComplex();
    state.totalEntries += count;
    for (let k = 0; k < count; k++) {
      if (cursor + rowWidth > rawTable.length) break;
      const type = w0 === 0 ? 1 : readUintBE(rawTable, cursor, w0);
      const field1 = w1 === 0 ? 0 : readUintBE(rawTable, cursor + w0, w1);
      cursor += rowWidth;
      if (type === null || field1 === null) return onTooComplex();
      const objNum = startObj + k;
      if (!seenObjNums.has(objNum)) {
        seenObjNums.add(objNum);
        if (type === 1) liveOffsets.push(field1);
      }
    }
  }
  return { prev: aux.prev };
}

export async function validateXrefStreamOffsets(options: ValidateXrefOptions): Promise<void> {
  const { bytes, excludedRanges, seenStreamStarts, maxEntries, onTooComplex } = options;
  const excluded = normalizeRanges(excludedRanges);
  const startXref = findStartXrefOffset(bytes, excluded);
  if (startXref === null) return;
  const headerOffset = findPdfHeaderOffset(bytes);
  const queue: number[] = [startXref];
  const visitedSections = new Set<number>();
  const seenObjNums = new Set<number>();
  const liveOffsets: number[] = [];
  const state = { totalEntries: 0 };

  while (queue.length > 0) {
    const rawSectionOffset = queue.shift();
    if (rawSectionOffset === undefined) break;
    let sectionOffset = rawSectionOffset;
    if (sectionOffset >= bytes.length && headerOffset > 0) sectionOffset = rawSectionOffset + headerOffset;
    if (visitedSections.has(sectionOffset)) onTooComplex();
    visitedSections.add(sectionOffset);
    if (visitedSections.size > MAX_XREF_SECTIONS) onTooComplex();
    if (isOffsetInRanges(sectionOffset, excluded)) onTooComplex();
    if (sectionOffset < 0 || sectionOffset >= bytes.length) continue;

    const pos = skipWsAndComments(bytes, sectionOffset, bytes.length);
    if (matchesKeyword(bytes, pos, XREF_WORD)) {
      const next = parsePlainXrefSection(bytes, pos, seenObjNums, liveOffsets, state, maxEntries, onTooComplex);
      if (next.xrefStm !== null) queue.unshift(next.xrefStm);
      if (next.prev !== null) queue.push(next.prev);
      continue;
    }
    const afterObj = parseIndirectObjHeader(bytes, pos);
    if (afterObj >= 0) {
      const next = await parseXrefStreamSection(options, afterObj, seenObjNums, liveOffsets, state);
      if (next.prev !== null) queue.push(next.prev);
    } else if (headerOffset > 0 && sectionOffset === rawSectionOffset) {
      const shifted = rawSectionOffset + headerOffset;
      if (shifted < bytes.length && !visitedSections.has(shifted)) queue.unshift(shifted);
    }
  }

  for (const rawOffset of liveOffsets) {
    const offset = rawOffset + headerOffset;
    if (isOffsetInRanges(offset, excluded)) onTooComplex();
    if (offset < 0 || offset >= bytes.length) continue;
    const afterObj = parseIndirectObjHeader(bytes, offset);
    if (afterObj < 0) continue;
    const dictStart = skipWsAndComments(bytes, afterObj, bytes.length);
    if (bytes[dictStart] !== LT || bytes[dictStart + 1] !== LT) continue;
    const dictEnd = findTopLevelDictEnd(bytes, dictStart, bytes.length);
    if (dictEnd < 0) onTooComplex();
    const bodyStart = streamBodyStartAfter(bytes, dictEnd);
    if (bodyStart === -2) continue;
    if (bodyStart < 0 || !seenStreamStarts.has(bodyStart)) onTooComplex();
  }
}
