import { isInsideCommentOrLiteralOnLine } from "./pdf-preflight-indirect.js";
import {
  findTopLevelDictEnd,
  isAsciiLetter,
  isPdfDelimiter,
  isPdfSpace,
  matchesAt,
  type ParsedDictInfo,
  parseTopLevelDict,
  type ScanBudget,
  skipWsAndComments,
} from "./pdf-preflight-lexer.js";
import { type CompressedXrefEntry, reconcilePdfObjectRevisions } from "./pdf-preflight-objstm.js";
import { decodeStreamFilters, streamBodyAfter } from "./pdf-preflight-streams.js";
import { parseXrefAuxDict, readUnsignedInt, resolveXrefStageDecodeParms } from "./pdf-preflight-xref-decode.js";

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
  maxObjectStreams?: number;
  maxInflatedBytes?: number;
  skipObjStmDecode?: boolean;
  resolveDeclaredLength: (dictInfo: ParsedDictInfo, maxLen: number) => number | null;
  validateXRefDict: (info: ParsedDictInfo) => void;
  onTooComplex: () => never;
  onTooLarge: () => never;
  onUnreadable?: () => never;
}

const STARTXREF_WORD = Uint8Array.from("startxref", (c) => c.charCodeAt(0));
const XREF_WORD = Uint8Array.from("xref", (c) => c.charCodeAt(0));
const TRAILER_WORD = Uint8Array.from("trailer", (c) => c.charCodeAt(0));
const OBJ_WORD = Uint8Array.from("obj", (c) => c.charCodeAt(0));
const STREAM_WORD = Uint8Array.from("stream", (c) => c.charCodeAt(0));
const PDF_HEADER_WORD = Uint8Array.from("%PDF-", (c) => c.charCodeAt(0));
const MAX_XREF_SECTIONS = 1024;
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

function skipWsBounded(bytes: Uint8Array, offset: number, scanBudget: ScanBudget, onTooComplex: () => never): number {
  const next = skipWsAndComments(bytes, offset, bytes.length, scanBudget);
  if (scanBudget.remaining <= 0) onTooComplex();
  return next;
}

function readUintBounded(
  bytes: Uint8Array,
  offset: number,
  scanBudget: ScanBudget,
  onTooComplex: () => never,
): { value: number; end: number } | null {
  const parsed = readUnsignedInt(bytes, offset, bytes.length, scanBudget);
  if (scanBudget.remaining <= 0) onTooComplex();
  return parsed;
}

function findStartXrefOffset(
  bytes: Uint8Array,
  excluded: readonly ByteRange[],
  scanBudget: ScanBudget,
  onTooComplex: () => never,
): number | null {
  for (let i = bytes.length - STARTXREF_WORD.length; i >= 0; i--) {
    if (bytes[i] !== STARTXREF_WORD[0]) continue;
    if (!matchesKeyword(bytes, i, STARTXREF_WORD)) continue;
    if (isOffsetInRanges(i, excluded)) continue;
    const inside = isInsideCommentOrLiteralOnLine(bytes, i, scanBudget);
    if (scanBudget.remaining <= 0) onTooComplex();
    if (inside) continue;
    const numPos = skipWsBounded(bytes, i + STARTXREF_WORD.length, scanBudget, onTooComplex);
    const parsed = readUintBounded(bytes, numPos, scanBudget, onTooComplex);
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

function parseIndirectObjHeader(bytes: Uint8Array, offset: number, scanBudget: ScanBudget, onTooComplex: () => never): number {
  let i = skipWsBounded(bytes, offset, scanBudget, onTooComplex);
  const num = readUintBounded(bytes, i, scanBudget, onTooComplex);
  if (!num) return -1;
  i = skipWsBounded(bytes, num.end, scanBudget, onTooComplex);
  const gen = readUintBounded(bytes, i, scanBudget, onTooComplex);
  if (!gen) return -1;
  i = skipWsBounded(bytes, gen.end, scanBudget, onTooComplex);
  if (!matchesKeyword(bytes, i, OBJ_WORD)) return -1;
  return i + OBJ_WORD.length;
}

function streamBodyStartAfter(bytes: Uint8Array, dictEnd: number, scanBudget: ScanBudget, onTooComplex: () => never): number {
  const kw = skipWsBounded(bytes, dictEnd, scanBudget, onTooComplex);
  if (!matchesAt(bytes, kw, STREAM_WORD)) return -2;
  const after = bytes[kw + STREAM_WORD.length];
  if (after !== undefined && isAsciiLetter(after)) return -2;
  const bodyStart = kw + STREAM_WORD.length;
  if (bytes[bodyStart] === 0x0d && bytes[bodyStart + 1] === 0x0a) return bodyStart + 2;
  if (bytes[bodyStart] === 0x0a) return bodyStart + 1;
  return -1;
}

interface XrefTables {
  seenObjNums: Set<number>;
  liveOffsets: Map<number, number>;
  liveCompressed: Map<number, CompressedXrefEntry>;
  freeSectionOffsets: Map<number, number>;
}

function parsePlainXrefSection(
  bytes: Uint8Array,
  sectionStart: number,
  tables: XrefTables,
  maxEntries: number,
  offsetShift: number,
  scanBudget: ScanBudget,
  rowBudget: ScanBudget,
  onTooComplex: () => never,
): { prev: number | null; xrefStm: number | null } {
  const { seenObjNums, liveOffsets, freeSectionOffsets } = tables;
  let i = skipWsBounded(bytes, sectionStart + XREF_WORD.length, scanBudget, onTooComplex);
  while (i < bytes.length && !matchesKeyword(bytes, i, TRAILER_WORD)) {
    const firstObj = readUintBounded(bytes, i, scanBudget, onTooComplex);
    if (!firstObj) onTooComplex();
    i = skipWsBounded(bytes, firstObj.end, scanBudget, onTooComplex);
    const count = readUintBounded(bytes, i, scanBudget, onTooComplex);
    if (!count) onTooComplex();
    if (count.value > maxEntries) onTooComplex();
    i = count.end;
    for (let k = 0; k < count.value; k++) {
      if (--rowBudget.remaining < 0) onTooComplex();
      i = skipWsBounded(bytes, i, scanBudget, onTooComplex);
      const off = readUintBounded(bytes, i, scanBudget, onTooComplex);
      if (!off) onTooComplex();
      i = skipWsBounded(bytes, off.end, scanBudget, onTooComplex);
      const gen = readUintBounded(bytes, i, scanBudget, onTooComplex);
      if (!gen) onTooComplex();
      i = skipWsBounded(bytes, gen.end, scanBudget, onTooComplex);
      const flag = bytes[i];
      if (flag !== 0x6e && flag !== 0x66) onTooComplex();
      i += 1;
      const objNum = firstObj.value + k;
      if (!seenObjNums.has(objNum)) {
        if (seenObjNums.size >= maxEntries) onTooComplex();
        seenObjNums.add(objNum);
        if (flag === 0x6e) liveOffsets.set(objNum, off.value + offsetShift);
        else freeSectionOffsets.set(objNum, sectionStart);
      }
    }
    i = skipWsBounded(bytes, i, scanBudget, onTooComplex);
  }
  if (!matchesKeyword(bytes, i, TRAILER_WORD)) onTooComplex();
  const dictStart = skipWsBounded(bytes, i + TRAILER_WORD.length, scanBudget, onTooComplex);
  if (bytes[dictStart] !== LT || bytes[dictStart + 1] !== LT) onTooComplex();
  const dictEnd = findTopLevelDictEnd(bytes, dictStart, bytes.length, undefined, scanBudget);
  if (scanBudget.remaining <= 0 || dictEnd < 0) onTooComplex();
  const aux = parseXrefAuxDict(bytes, dictStart, dictEnd);
  if (aux.invalid) onTooComplex();
  return { prev: aux.prev, xrefStm: aux.xrefStm };
}

async function parseXrefStreamSection(
  options: ValidateXrefOptions,
  sectionPos: number,
  afterObj: number,
  tables: XrefTables,
  offsetShift: number,
  scanBudget: ScanBudget,
  rowBudget: ScanBudget,
  decodedBudget: ScanBudget,
): Promise<{ prev: number | null } | null> {
  const { bytes, maxEntries, maxStreamBytes, onTooComplex } = options;
  const { seenObjNums, liveOffsets, liveCompressed, freeSectionOffsets } = tables;
  const dictStart = skipWsBounded(bytes, afterObj, scanBudget, onTooComplex);
  if (bytes[dictStart] !== LT || bytes[dictStart + 1] !== LT) return null;
  const dictEnd = findTopLevelDictEnd(bytes, dictStart, bytes.length, undefined, scanBudget);
  if (scanBudget.remaining <= 0 || dictEnd < 0) onTooComplex();
  const dictInfo = parseTopLevelDict(bytes, dictStart, dictEnd);
  if (dictInfo.type !== "XRef") return null;
  if (dictInfo.filterInvalid || dictInfo.filterRef !== undefined) return onTooComplex();
  options.validateXRefDict(dictInfo);
  const w = dictInfo.w;
  if (w?.length !== 3) return onTooComplex();
  const [w0, w1, w2] = [w[0] ?? 0, w[1] ?? 0, w[2] ?? 0];
  const rowWidth = w0 + w1 + w2;
  const aux = parseXrefAuxDict(bytes, dictStart, dictEnd);
  const stageDecodeParms = resolveXrefStageDecodeParms(aux, dictInfo.filters.length, dictInfo.filterIsArray);
  if (!stageDecodeParms) return onTooComplex();
  const span = streamBodyAfter(
    bytes,
    dictEnd,
    options.resolveDeclaredLength(dictInfo, maxStreamBytes),
    maxStreamBytes,
    scanBudget,
    onTooComplex,
    options.onTooLarge,
  );
  if (scanBudget.remaining <= 0) return onTooComplex();
  if (!span) return onTooComplex();
  const decodedRes = await decodeStreamFilters(
    "XRef",
    bytes.subarray(span.start, span.end),
    dictInfo.filters,
    maxStreamBytes,
    Math.min(maxStreamBytes, decodedBudget.remaining),
    true,
    stageDecodeParms,
  );
  if (decodedRes.kind !== "ok" || !decodedRes.output) return onTooComplex();
  decodedBudget.remaining -= decodedRes.bytes;
  if (decodedBudget.remaining < 0) return onTooComplex();
  const rawTable = decodedRes.output;
  const index = dictInfo.index ?? [0, dictInfo.size ?? 0];
  let cursor = 0;
  for (let p = 0; p < index.length; p += 2) {
    const startObj = index[p] ?? 0;
    const count = index[p + 1] ?? 0;
    if (count > maxEntries) return onTooComplex();
    for (let k = 0; k < count; k++) {
      if (cursor + rowWidth > rawTable.length) break;
      if (--rowBudget.remaining < 0) return onTooComplex();
      const type = w0 === 0 ? 1 : readUintBE(rawTable, cursor, w0);
      const field1 = w1 === 0 ? 0 : readUintBE(rawTable, cursor + w0, w1);
      const field2 = w2 === 0 ? 0 : readUintBE(rawTable, cursor + w0 + w1, w2);
      cursor += rowWidth;
      if (type === null || field1 === null || field2 === null || type > 2) return onTooComplex();
      const objNum = startObj + k;
      if (!seenObjNums.has(objNum)) {
        if (seenObjNums.size >= maxEntries) return onTooComplex();
        seenObjNums.add(objNum);
        if (type === 1) liveOffsets.set(objNum, field1 + offsetShift);
        else if (type === 2) liveCompressed.set(objNum, { objStmNum: field1, index: field2 });
        else freeSectionOffsets.set(objNum, sectionPos);
      }
    }
  }
  return { prev: aux.prev };
}

export async function validateXrefStreamOffsets(options: ValidateXrefOptions): Promise<void> {
  const { bytes, excludedRanges, seenStreamStarts, maxEntries, maxStreamBytes, onTooComplex } = options;
  const excluded = normalizeRanges(excludedRanges);
  const scanBudget: ScanBudget = { remaining: bytes.length * 2 + 262_144 };
  const rowBudget: ScanBudget = { remaining: Math.max(maxEntries * 4, bytes.length) };
  const decodedBudget: ScanBudget = { remaining: maxStreamBytes * 4 };
  const startXref = findStartXrefOffset(bytes, excluded, scanBudget, onTooComplex);
  if (startXref === null) return onTooComplex();
  const headerOffset = findPdfHeaderOffset(bytes);
  const offsetShifts = headerOffset > 0 ? [0, headerOffset] : [0];
  const queue: number[] = [startXref];
  const visitedSections = new Set<number>();
  const visitedXrefStreams = new Set<number>();
  const tables: XrefTables = {
    seenObjNums: new Set<number>(),
    liveOffsets: new Map<number, number>(),
    liveCompressed: new Map<number, CompressedXrefEntry>(),
    freeSectionOffsets: new Map<number, number>(),
  };
  const { liveOffsets, liveCompressed, freeSectionOffsets } = tables;
  const sections = new Set<number>();
  let sectionCount = 0;
  while (queue.length > 0) {
    const rawSectionOffset = queue.shift();
    if (rawSectionOffset === undefined) break;
    let parsed = false;
    for (const offsetShift of offsetShifts) {
      const sectionOffset = rawSectionOffset + offsetShift;
      if (sectionOffset < 0 || sectionOffset >= bytes.length) continue;
      if (visitedSections.has(sectionOffset)) onTooComplex();
      const pos = skipWsBounded(bytes, sectionOffset, scanBudget, onTooComplex);
      if (visitedSections.has(pos)) onTooComplex();
      let next: { prev: number | null; xrefStm?: number | null } | null = null;
      let streamAfterObj = -1;
      if (matchesKeyword(bytes, pos, XREF_WORD)) {
        next = parsePlainXrefSection(bytes, pos, tables, maxEntries, offsetShift, scanBudget, rowBudget, onTooComplex);
      } else {
        const afterObj = parseIndirectObjHeader(bytes, pos, scanBudget, onTooComplex);
        if (afterObj >= 0) {
          if (visitedXrefStreams.has(afterObj)) onTooComplex();
          next = await parseXrefStreamSection(options, pos, afterObj, tables, offsetShift, scanBudget, rowBudget, decodedBudget);
          if (next) streamAfterObj = afterObj;
        }
      }
      if (!next) continue;
      if (isOffsetInRanges(sectionOffset, excluded) || isOffsetInRanges(pos, excluded)) onTooComplex();
      visitedSections.add(sectionOffset);
      visitedSections.add(pos);
      sections.add(pos);
      if (streamAfterObj >= 0) visitedXrefStreams.add(streamAfterObj);
      if (++sectionCount > MAX_XREF_SECTIONS) onTooComplex();
      if (next.xrefStm !== null && next.xrefStm !== undefined) queue.unshift(next.xrefStm);
      if (next.prev !== null) queue.push(next.prev);
      parsed = true;
      break;
    }
    if (!parsed) onTooComplex();
  }

  const seenAfterObj = new Set<number>();
  const seenDictStarts = new Set<number>();
  const normalized = new Map<number, number>();
  for (const offset of new Set(liveOffsets.values())) {
    if (isOffsetInRanges(offset, excluded)) onTooComplex();
    if (offset < 0 || offset >= bytes.length) onTooComplex();
    const start = skipWsBounded(bytes, offset, scanBudget, onTooComplex);
    normalized.set(offset, start);
    const afterObj = parseIndirectObjHeader(bytes, start, scanBudget, onTooComplex);
    if (afterObj < 0) onTooComplex();
    if (seenAfterObj.has(afterObj)) continue;
    seenAfterObj.add(afterObj);
    const dictStart = skipWsBounded(bytes, afterObj, scanBudget, onTooComplex);
    if (bytes[dictStart] !== LT || bytes[dictStart + 1] !== LT) continue;
    if (seenDictStarts.has(dictStart)) continue;
    seenDictStarts.add(dictStart);
    const dictEnd = findTopLevelDictEnd(bytes, dictStart, bytes.length, undefined, scanBudget);
    if (scanBudget.remaining <= 0 || dictEnd < 0) onTooComplex();
    const bodyStart = streamBodyStartAfter(bytes, dictEnd, scanBudget, onTooComplex);
    if (bodyStart === -2) continue;
    if (bodyStart < 0 || !seenStreamStarts.has(bodyStart)) onTooComplex();
  }
  for (const [number, offset] of liveOffsets) liveOffsets.set(number, normalized.get(offset) ?? offset);
  const streams = normalizeRanges(excludedRanges.filter(({ start }) => seenStreamStarts.has(start)));
  await reconcilePdfObjectRevisions({
    bytes,
    streams,
    sections,
    liveOffsets,
    liveCompressed,
    freeSectionOffsets,
    maxEntries,
    maxStreamBytes,
    maxObjectStreams: options.maxObjectStreams,
    maxInflatedBytes: options.maxInflatedBytes,
    skipObjStmDecode: options.skipObjStmDecode,
    scanBudget,
    rowBudget,
    resolveDeclaredLength: options.resolveDeclaredLength,
    onTooComplex,
    onTooLarge: options.onTooLarge,
    onUnreadable: options.onUnreadable,
  });
}
