import {
  INGEST_MAX_PDF_FILTER_STAGES,
  INGEST_MAX_PDF_INFLATED_BYTES,
  INGEST_MAX_PDF_STREAM_BYTES,
  INGEST_MAX_PDF_XREF_ENTRIES,
} from "../../security/pdf-preflight.js";
import {
  findBalancedEnd,
  isDelim,
  isDigit,
  isSpace,
  readName,
  readRef,
  readUnsigned,
  type ScanBudget,
  SLASH,
  skipComment,
  skipValue,
  skipWs,
  skipWsBounded,
} from "./pdf-raw-lex.js";

export { readName, readRef, skipWs };

import { decodeBoundedPdfString, inflateDeflateStages } from "./pdf-raw-strings.js";
export type PdfSlice = { buf: Uint8Array; start: number; end: number };
export type RefKey = string;
export type FieldArrayItem = { kind: "ref"; ref: RefKey } | { kind: "inline"; slice: PdfSlice };
export type ParsedFieldArray = { items: FieldArrayItem[]; refs: RefKey[]; totalItems: number };
const OBJ_WORD = Uint8Array.from("obj", (c) => c.charCodeAt(0));
const ENDOBJ_WORD = Uint8Array.from("endobj", (c) => c.charCodeAt(0));
const STREAM_WORD = Uint8Array.from("stream", (c) => c.charCodeAt(0));
const ENDSTREAM_WORD = Uint8Array.from("endstream", (c) => c.charCodeAt(0));
const TRAILER_WORD = Uint8Array.from("trailer", (c) => c.charCodeAt(0));
function matchesAt(bytes: Uint8Array, offset: number, word: Uint8Array): boolean {
  if (offset + word.length > bytes.length) return false;
  for (let i = 0; i < word.length; i++) if (bytes[offset + i] !== word[i]) return false;
  return true;
}

export function readInt(slice: PdfSlice, budget?: ScanBudget): number | null {
  let i = skipWsBounded(slice.buf, slice.start, slice.end, budget);
  if (i < 0 || i >= slice.end) return null;
  const sign = slice.buf[i] === 0x2d ? -1 : 1;
  if (slice.buf[i] === 0x2d || slice.buf[i] === 0x2b) i += 1;
  const parsed = readUnsigned(slice.buf, i, slice.end);
  if (!parsed) return null;
  return skipWsBounded(slice.buf, parsed.end, slice.end, budget) === slice.end ? sign * parsed.value : null;
}

export function readDict(slice: PdfSlice, budget?: ScanBudget): Map<string, PdfSlice> | null {
  const start = skipWsBounded(slice.buf, slice.start, slice.end, budget);
  if (start < 0) return null;
  const dictEnd = findBalancedEnd(slice.buf, start, slice.end, "dict", budget);
  if (dictEnd < 0) return null;
  const entries = new Map<string, PdfSlice>();
  const limit = dictEnd - 2;
  let i = start + 2;
  while (i < limit) {
    i = skipWsBounded(slice.buf, i, limit, budget);
    if (i < 0) return null;
    if (i >= limit) break;
    const key = readName(slice.buf, i, limit);
    if (!key || key.end > limit) return null;
    const valStart = skipWsBounded(slice.buf, key.end, limit, budget);
    if (valStart < 0) return null;
    if (valStart >= limit) break;
    const valEnd = skipValue(slice.buf, valStart, limit, budget);
    if (valEnd < 0) return null;
    entries.set(key.name, { buf: slice.buf, start: valStart, end: valEnd });
    i = valEnd;
  }
  return entries;
}

export function resolveSlice(objects: Map<RefKey, PdfSlice>, slice: PdfSlice | undefined): PdfSlice | undefined {
  if (!slice) return undefined;
  const ref = readRef(slice.buf, slice.start, slice.end);
  return ref ? objects.get(ref.ref) : slice;
}

export function readFieldArrayMeasured(slice: PdfSlice, maxItems: number, budget?: ScanBudget): ParsedFieldArray | null {
  const start = skipWsBounded(slice.buf, slice.start, slice.end, budget);
  if (start < 0) return null;
  const end = findBalancedEnd(slice.buf, start, slice.end, "array", budget);
  if (end < 0) return null;
  const items: FieldArrayItem[] = [];
  const refs: RefKey[] = [];
  let totalItems = 0;
  let i = start + 1;
  const limit = end - 1;
  while (i < limit) {
    i = skipWsBounded(slice.buf, i, limit, budget);
    if (i < 0) return null;
    if (i >= limit) break;
    if (++totalItems > maxItems) return null;
    const ref = readRef(slice.buf, i, limit);
    if (ref) {
      items.push({ kind: "ref", ref: ref.ref });
      refs.push(ref.ref);
      i = ref.end;
    } else if (slice.buf[i] === 0x3c && slice.buf[i + 1] === 0x3c) {
      const dictEnd = findBalancedEnd(slice.buf, i, limit, "dict", budget);
      if (dictEnd < 0) return null;
      items.push({ kind: "inline", slice: { buf: slice.buf, start: i, end: dictEnd } });
      i = dictEnd;
    } else {
      const next = skipValue(slice.buf, i, limit, budget);
      if (next <= i) return null;
      i = next;
    }
  }
  return { items, refs, totalItems };
}

export function decodeBoundedString(slice: PdfSlice, maxChars: number, budget?: ScanBudget): string | null | undefined {
  return decodeBoundedPdfString(slice.buf, skipWs(slice.buf, slice.start, slice.end), slice.end, maxChars, budget);
}

type ObjStmSpec = { start: number; end: number; dict: Map<string, PdfSlice> };
type ScanError = "too_large" | "too_complex" | "invalid_or_encrypted_pdf";

function readAllowedFilterName(slice: PdfSlice, budget?: ScanBudget): boolean {
  const start = skipWsBounded(slice.buf, slice.start, slice.end, budget);
  if (start < 0) return false;
  const parsed = readName(slice.buf, start, slice.end);
  return (
    parsed !== null &&
    skipWsBounded(slice.buf, parsed.end, slice.end, budget) === slice.end &&
    (parsed.name === "FlateDecode" || parsed.name === "Fl")
  );
}
type FilterStageResult = { ok: true; stages: number } | { ok: false; error: "too_complex" | "invalid_or_encrypted_pdf" };
function parseObjStmFilterStages(
  objects: Map<RefKey, PdfSlice>,
  rawFilter: PdfSlice | undefined,
  filterCache: Map<RefKey, FilterStageResult>,
  budget: ScanBudget,
): FilterStageResult {
  if (!rawFilter) return { ok: true, stages: 0 };
  const ref = readRef(rawFilter.buf, rawFilter.start, rawFilter.end)?.ref;
  if (ref) {
    const cached = filterCache.get(ref);
    if (cached) return cached;
  }
  const resolved = ref ? objects.get(ref) : rawFilter;
  if (!resolved) return { ok: false, error: "invalid_or_encrypted_pdf" };
  const start = skipWsBounded(resolved.buf, resolved.start, resolved.end, budget);
  if (start < 0 || start >= resolved.end) return { ok: false, error: start < 0 ? "too_complex" : "invalid_or_encrypted_pdf" };
  let result: FilterStageResult;
  if (resolved.buf[start] === SLASH) {
    result = readAllowedFilterName(resolved, budget) ? { ok: true, stages: 1 } : { ok: false, error: "too_complex" };
  } else {
    const end = resolved.buf[start] === 0x5b ? findBalancedEnd(resolved.buf, start, resolved.end, "array", budget) : -1;
    if (end < 0 || skipWsBounded(resolved.buf, end, resolved.end, budget) !== resolved.end) {
      result = { ok: false, error: "too_complex" };
    } else {
      let stages = 0;
      result = { ok: true, stages: 0 };
      for (let i = start + 1, limit = end - 1; i < limit; ) {
        i = skipWsBounded(resolved.buf, i, limit, budget);
        if (i < 0) return { ok: false, error: "too_complex" };
        if (i >= limit) break;
        const endPos = skipValue(resolved.buf, i, limit, budget);
        if (endPos <= i) return { ok: false, error: "too_complex" };
        const elem = resolveSlice(objects, { buf: resolved.buf, start: i, end: endPos });
        if (!elem) return { ok: false, error: "invalid_or_encrypted_pdf" };
        if (!readAllowedFilterName(elem, budget) || ++stages > INGEST_MAX_PDF_FILTER_STAGES) {
          result = { ok: false, error: "too_complex" };
          break;
        }
        i = endPos;
      }
      if (result.ok) result = { ok: true, stages };
    }
  }
  if (ref && budget.remaining > 0) filterCache.set(ref, result);
  return result;
}

function parseStreamObject(
  bytes: Uint8Array,
  bodyStart: number,
  dictEnd: number,
  afterDict: number,
  objects: Map<RefKey, PdfSlice>,
  objStreams: ObjStmSpec[],
): { nextIndex: number; rootRef: RefKey | null; error?: ScanError } {
  const n = bytes.length;
  const dict = readDict({ buf: bytes, start: bodyStart, end: dictEnd });
  const typeSlice = dict?.get("Type");
  let typeName: string | undefined;
  if (typeSlice) {
    const parsedType = readName(bytes, skipWs(bytes, typeSlice.start, typeSlice.end), typeSlice.end);
    if (!parsedType || skipWs(bytes, parsedType.end, typeSlice.end) !== typeSlice.end) {
      return { nextIndex: n, rootRef: null, error: "too_complex" };
    }
    typeName = parsedType.name;
  }
  const rootSlice = typeName === "XRef" ? dict?.get("Root") : undefined;
  const rootRef = rootSlice ? (readRef(bytes, rootSlice.start, rootSlice.end)?.ref ?? null) : null;
  const lenSlice = dict?.get("Length");
  const resolvedLenSlice = lenSlice ? (resolveSlice(objects, lenSlice) ?? lenSlice) : undefined;
  const lenVal = resolvedLenSlice ? readInt(resolvedLenSlice) : null;
  let streamStart = afterDict + STREAM_WORD.length;
  if (bytes[streamStart] === 0x0d && bytes[streamStart + 1] === 0x0a) streamStart += 2;
  else if (bytes[streamStart] === 0x0a) streamStart += 1;
  let cursor = lenVal !== null && lenVal >= 0 && streamStart + lenVal <= n ? streamStart + lenVal : streamStart;
  while (cursor < n && !matchesAt(bytes, cursor, ENDSTREAM_WORD)) cursor += 1;
  let streamEnd = lenVal !== null && lenVal >= 0 && streamStart + lenVal <= cursor ? streamStart + lenVal : cursor;
  if (streamEnd === cursor) {
    if (streamEnd > streamStart && bytes[streamEnd - 1] === 0x0a) streamEnd -= 1;
    if (streamEnd > streamStart && bytes[streamEnd - 1] === 0x0d) streamEnd -= 1;
  }
  if (typeName === "ObjStm" && dict) objStreams.push({ start: streamStart, end: streamEnd, dict });
  return { nextIndex: cursor < n ? cursor + ENDSTREAM_WORD.length : n, rootRef };
}

export async function scanPdfObjects(
  bytes: Uint8Array,
): Promise<{ ok: true; objects: Map<RefKey, PdfSlice>; rootRef: RefKey | null; contentBytes: number } | { ok: false; error: ScanError }> {
  const objects = new Map<RefKey, PdfSlice>();
  const objStreams: ObjStmSpec[] = [];
  let rootRef: RefKey | null = null;
  const n = bytes.length;
  const budget: ScanBudget = { remaining: Math.max(64 * 1024, n * 4), stopOffset: 0 };
  let scannedObjects = 0;
  for (let i = 0; i < n; ) {
    const b = bytes[i];
    if (b === 0x25) {
      i = skipComment(bytes, i, n);
      continue;
    }
    if (isDigit(b) && (i === 0 || isSpace(bytes[i - 1]) || isDelim(bytes[i - 1]))) {
      const objNum = readUnsigned(bytes, i, n);
      const genNum = objNum ? readUnsigned(bytes, skipWs(bytes, objNum.end, n), n) : null;
      const objPos = genNum ? skipWs(bytes, genNum.end, n) : n;
      const afterObj = bytes[objPos + 3];
      if (objNum && genNum && matchesAt(bytes, objPos, OBJ_WORD) && (afterObj === undefined || isSpace(afterObj) || isDelim(afterObj))) {
        scannedObjects += 1;
        if (scannedObjects > INGEST_MAX_PDF_XREF_ENTRIES) return { ok: false, error: "too_large" };
        const bodyStart = skipWs(bytes, objPos + 3, n);
        let bodyEnd = bodyStart;
        if (bytes[bodyStart] === 0x3c && bytes[bodyStart + 1] === 0x3c) {
          const dictEnd = findBalancedEnd(bytes, bodyStart, n, "dict", budget);
          if (dictEnd > bodyStart) {
            bodyEnd = dictEnd;
            const afterDict = skipWs(bytes, dictEnd, n);
            if (matchesAt(bytes, afterDict, STREAM_WORD)) {
              const parsed = parseStreamObject(bytes, bodyStart, dictEnd, afterDict, objects, objStreams);
              if (parsed.error) return { ok: false, error: parsed.error };
              if (parsed.rootRef) rootRef = parsed.rootRef;
              i = parsed.nextIndex;
            } else i = dictEnd;
          } else {
            if (budget.remaining <= 0) return { ok: false, error: "too_complex" };
            i = Math.max(bodyStart + 2, budget.stopOffset);
          }
        } else {
          const valEnd = skipValue(bytes, bodyStart, n, budget);
          if (valEnd < 0) {
            if (budget.remaining <= 0) return { ok: false, error: "too_complex" };
            i = Math.max(bodyStart + 1, budget.stopOffset);
          } else {
            bodyEnd = valEnd;
            i = valEnd;
          }
        }
        objects.set(`${objNum.value} ${genNum.value}`, { buf: bytes, start: bodyStart, end: bodyEnd });
        const endObjPos = skipWs(bytes, i, n);
        if (matchesAt(bytes, endObjPos, ENDOBJ_WORD)) i = endObjPos + ENDOBJ_WORD.length;
        continue;
      }
    }
    if (b === 0x74 && matchesAt(bytes, i, TRAILER_WORD)) {
      const after = bytes[i + TRAILER_WORD.length];
      if (after === undefined || isSpace(after) || isDelim(after)) {
        const dictStart = skipWs(bytes, i + TRAILER_WORD.length, n);
        if (bytes[dictStart] === 0x3c && bytes[dictStart + 1] === 0x3c) {
          const dictEnd = findBalancedEnd(bytes, dictStart, n, "dict", budget);
          if (dictEnd > dictStart) {
            const rootSlice = readDict({ buf: bytes, start: dictStart, end: dictEnd })?.get("Root");
            const parsedRoot = rootSlice ? readRef(bytes, rootSlice.start, rootSlice.end) : null;
            if (parsedRoot) rootRef = parsedRoot.ref;
            i = dictEnd;
          } else {
            if (budget.remaining <= 0) return { ok: false, error: "too_complex" };
            i = Math.max(dictStart + 2, budget.stopOffset);
          }
          continue;
        }
        i = dictStart;
        continue;
      }
    }
    i += 1;
  }

  let totalInflated = 0;
  const filterCache = new Map<RefKey, FilterStageResult>();
  const intCache = new Map<RefKey, number | null>();
  const stmBudget: ScanBudget = { remaining: Math.max(256 * 1024, Math.min(n * 4, 8 * 1024 * 1024)), stopOffset: 0 };
  const readStmInt = (raw: PdfSlice | undefined): { ok: true; value: number | null } | { ok: false; error: "too_complex" } => {
    if (!raw) return { ok: true, value: null };
    const ref = readRef(raw.buf, raw.start, raw.end)?.ref;
    if (ref && intCache.has(ref)) return { ok: true, value: intCache.get(ref) ?? null };
    const slice = ref ? objects.get(ref) : raw;
    if (!slice) return { ok: true, value: null };
    const value = readInt(slice, stmBudget);
    if (stmBudget.remaining <= 0) return { ok: false, error: "too_complex" };
    if (ref) intCache.set(ref, value);
    return { ok: true, value };
  };
  for (const spec of objStreams) {
    const countRes = readStmInt(spec.dict.get("N"));
    const firstRes = readStmInt(spec.dict.get("First"));
    if (!countRes.ok) return countRes;
    if (!firstRes.ok) return firstRes;
    const count = countRes.value;
    const first = firstRes.value;
    if (count === null || count < 0 || first === null || first < 0) return { ok: false, error: "invalid_or_encrypted_pdf" };
    if (count > INGEST_MAX_PDF_XREF_ENTRIES) return { ok: false, error: "too_large" };
    const filterResult = parseObjStmFilterStages(objects, spec.dict.get("Filter"), filterCache, stmBudget);
    if (!filterResult.ok) return filterResult;
    const inflated = await inflateDeflateStages(
      bytes.subarray(spec.start, spec.end),
      filterResult.stages,
      INGEST_MAX_PDF_STREAM_BYTES,
      INGEST_MAX_PDF_INFLATED_BYTES - totalInflated,
    );
    if (!inflated.ok) return inflated;
    totalInflated += inflated.totalInflated;
    const data = inflated.data;
    if (first > data.length) return { ok: false, error: "invalid_or_encrypted_pdf" };
    const entries: Array<{ num: number; offset: number }> = [];
    for (let k = 0, pos = 0; k < count; k++) {
      const num = readUnsigned(data, skipWs(data, pos, first), first);
      const off = num ? readUnsigned(data, skipWs(data, num.end, first), first) : null;
      if (!num || !off) return { ok: false, error: "invalid_or_encrypted_pdf" };
      scannedObjects += 1;
      if (scannedObjects > INGEST_MAX_PDF_XREF_ENTRIES) return { ok: false, error: "too_large" };
      entries.push({ num: num.value, offset: off.value });
      pos = off.end;
    }
    for (let k = 0; k < entries.length; k++) {
      const cur = entries[k];
      if (!cur) continue;
      const start = first + cur.offset;
      const end = k + 1 < entries.length ? first + (entries[k + 1]?.offset ?? 0) : data.length;
      if (start < 0 || end > data.length || start > end) return { ok: false, error: "invalid_or_encrypted_pdf" };
      if (!objects.has(`${cur.num} 0`)) objects.set(`${cur.num} 0`, { buf: data, start, end });
      if (objects.size > INGEST_MAX_PDF_XREF_ENTRIES) return { ok: false, error: "too_large" };
    }
  }
  return { ok: true, objects, rootRef, contentBytes: n + totalInflated };
}
