import {
  INGEST_MAX_PDF_FILTER_STAGES,
  INGEST_MAX_PDF_INFLATED_BYTES,
  INGEST_MAX_PDF_STREAM_BYTES,
  INGEST_MAX_PDF_XREF_ENTRIES,
} from "../../security/pdf-preflight.js";
import { chargeBudget, hexVal, isDelim, isSpace, type ScanBudget, SLASH, skipComment, skipHex, skipLiteral } from "./pdf-raw-lex.js";
import { decodeBoundedPdfString, inflateDeflateStages } from "./pdf-raw-strings.js";
export type PdfSlice = { buf: Uint8Array; start: number; end: number };
export type RefKey = string;
export type FieldArrayItem = { kind: "ref"; ref: RefKey } | { kind: "inline"; slice: PdfSlice };
const OBJ_WORD = Uint8Array.from("obj", (c) => c.charCodeAt(0));
const ENDOBJ_WORD = Uint8Array.from("endobj", (c) => c.charCodeAt(0));
const STREAM_WORD = Uint8Array.from("stream", (c) => c.charCodeAt(0));
const ENDSTREAM_WORD = Uint8Array.from("endstream", (c) => c.charCodeAt(0));
const TRAILER_WORD = Uint8Array.from("trailer", (c) => c.charCodeAt(0));
const isDigit = (b: number | undefined) => b !== undefined && b >= 0x30 && b <= 0x39;
function matchesAt(bytes: Uint8Array, offset: number, word: Uint8Array): boolean {
  if (offset + word.length > bytes.length) return false;
  for (let i = 0; i < word.length; i++) if (bytes[offset + i] !== word[i]) return false;
  return true;
}
export function skipWs(bytes: Uint8Array, offset: number, limit: number): number {
  let i = offset;
  while (i < limit) {
    if (isSpace(bytes[i])) i += 1;
    else if (bytes[i] === 0x25) i = skipComment(bytes, i, limit);
    else break;
  }
  return i;
}

export function readName(bytes: Uint8Array, offset: number, limit: number): { name: string; end: number } | null {
  if (bytes[offset] !== SLASH) return null;
  let i = offset + 1;
  let name = "";
  while (i < limit && name.length < 128) {
    const b = bytes[i];
    if (b === undefined || isSpace(b) || isDelim(b)) break;
    if (b === 0x23 && i + 2 < limit) {
      const hi = hexVal(bytes[i + 1]);
      const lo = hexVal(bytes[i + 2]);
      if (hi >= 0 && lo >= 0) {
        name += String.fromCharCode((hi << 4) | lo);
        i += 3;
        continue;
      }
    }
    name += String.fromCharCode(b);
    i += 1;
  }
  return { name, end: i };
}

function readUnsigned(bytes: Uint8Array, offset: number, limit: number): { value: number; end: number } | null {
  let i = offset;
  let value = 0;
  while (i < limit && isDigit(bytes[i])) {
    value = value * 10 + ((bytes[i] ?? 0) - 0x30);
    if (!Number.isSafeInteger(value)) return null;
    i += 1;
  }
  return i === offset ? null : { value, end: i };
}

export function readInt(slice: PdfSlice): number | null {
  let i = skipWs(slice.buf, slice.start, slice.end);
  if (i >= slice.end) return null;
  const sign = slice.buf[i] === 0x2d ? -1 : 1;
  if (slice.buf[i] === 0x2d || slice.buf[i] === 0x2b) i += 1;
  const parsed = readUnsigned(slice.buf, i, slice.end);
  if (!parsed) return null;
  return skipWs(slice.buf, parsed.end, slice.end) === slice.end ? sign * parsed.value : null;
}

export function readRef(bytes: Uint8Array, offset: number, limit: number): { ref: RefKey; end: number } | null {
  const objNum = readUnsigned(bytes, skipWs(bytes, offset, limit), limit);
  const genNum = objNum ? readUnsigned(bytes, skipWs(bytes, objNum.end, limit), limit) : null;
  if (!objNum || !genNum) return null;
  const rPos = skipWs(bytes, genNum.end, limit);
  const after = bytes[rPos + 1];
  if (rPos >= limit || bytes[rPos] !== 0x52 || (after !== undefined && !isSpace(after) && !isDelim(after))) return null;
  return { ref: `${objNum.value} ${genNum.value}`, end: rPos + 1 };
}

function findBalancedEnd(bytes: Uint8Array, start: number, limit: number, mode: "dict" | "array", budget?: ScanBudget): number {
  const isDict = mode === "dict";
  if (isDict ? bytes[start] !== 0x3c || bytes[start + 1] !== 0x3c : bytes[start] !== 0x5b) return -1;
  let depth = 1;
  let i = start + (isDict ? 2 : 1);
  while (i < limit) {
    if (!chargeBudget(budget, 1, i)) return -1;
    const b = bytes[i];
    if (b === 0x25) {
      const next = skipComment(bytes, i, limit);
      if (!chargeBudget(budget, next - i - 1, next)) return -1;
      i = next;
    } else if (b === 0x28) {
      i = skipLiteral(bytes, i, limit, budget);
      if (i < 0) return -1;
    } else if (b === 0x3c) {
      if (i + 1 < limit && bytes[i + 1] === 0x3c) {
        if (isDict) depth += 1;
        i += 2;
      } else {
        i = skipHex(bytes, i, limit, budget);
        if (i < 0) return -1;
      }
    } else if (isDict && b === 0x3e && i + 1 < limit && bytes[i + 1] === 0x3e) {
      i += 2;
      if (--depth === 0) return i;
    } else if (!isDict && (b === 0x5b || b === 0x5d)) {
      i += 1;
      depth += b === 0x5b ? 1 : -1;
      if (depth === 0) return i;
    } else i += 1;
  }
  if (budget) budget.stopOffset = limit;
  return -1;
}

function skipValue(bytes: Uint8Array, offset: number, limit: number, budget?: ScanBudget): number {
  const i = skipWs(bytes, offset, limit);
  if (!chargeBudget(budget, i - offset, i)) return -1;
  if (i >= limit) return limit;
  const b = bytes[i];
  if (b === 0x28) return skipLiteral(bytes, i, limit, budget);
  if (b === 0x3c) return bytes[i + 1] === 0x3c ? findBalancedEnd(bytes, i, limit, "dict", budget) : skipHex(bytes, i, limit, budget);
  if (b === 0x5b) return findBalancedEnd(bytes, i, limit, "array", budget);
  let end = b === SLASH ? (readName(bytes, i, limit)?.end ?? i + 1) : (readRef(bytes, i, limit)?.end ?? i);
  if (end === i) {
    while (end < limit && !isSpace(bytes[end]) && !isDelim(bytes[end])) end += 1;
  }
  return chargeBudget(budget, end - i, end) ? end : -1;
}

export function readDict(slice: PdfSlice): Map<string, PdfSlice> | null {
  const start = skipWs(slice.buf, slice.start, slice.end);
  const dictEnd = findBalancedEnd(slice.buf, start, slice.end, "dict");
  if (dictEnd < 0) return null;
  const entries = new Map<string, PdfSlice>();
  const limit = dictEnd - 2;
  let i = start + 2;
  while (i < limit) {
    i = skipWs(slice.buf, i, limit);
    if (i >= limit) break;
    const key = readName(slice.buf, i, limit);
    if (!key || key.end > limit) return null;
    const valStart = skipWs(slice.buf, key.end, limit);
    if (valStart >= limit) break;
    const valEnd = skipValue(slice.buf, valStart, limit);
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

export function readFieldArray(slice: PdfSlice, maxItems: number): FieldArrayItem[] | null {
  const start = skipWs(slice.buf, slice.start, slice.end);
  const end = findBalancedEnd(slice.buf, start, slice.end, "array");
  if (end < 0) return null;
  const items: FieldArrayItem[] = [];
  let total = 0;
  let i = start + 1;
  const limit = end - 1;
  while (i < limit) {
    i = skipWs(slice.buf, i, limit);
    if (i >= limit) break;
    if (++total > maxItems) return null;
    const ref = readRef(slice.buf, i, limit);
    if (ref) {
      items.push({ kind: "ref", ref: ref.ref });
      i = ref.end;
    } else if (slice.buf[i] === 0x3c && slice.buf[i + 1] === 0x3c) {
      const dictEnd = findBalancedEnd(slice.buf, i, limit, "dict");
      if (dictEnd < 0) return null;
      items.push({ kind: "inline", slice: { buf: slice.buf, start: i, end: dictEnd } });
      i = dictEnd;
    } else {
      const next = skipValue(slice.buf, i, limit);
      if (next <= i) return null;
      i = next;
    }
  }
  return items;
}

export function readRefArray(slice: PdfSlice, maxItems: number): RefKey[] | null {
  const items = readFieldArray(slice, maxItems);
  return items ? items.filter((item): item is { kind: "ref"; ref: RefKey } => item.kind === "ref").map((item) => item.ref) : null;
}

export function decodeBoundedString(slice: PdfSlice, maxChars: number, budget?: ScanBudget): string | null | undefined {
  return decodeBoundedPdfString(slice.buf, skipWs(slice.buf, slice.start, slice.end), slice.end, maxChars, budget);
}

type ObjStmSpec = { start: number; end: number; dict: Map<string, PdfSlice> };
type ScanError = "too_large" | "too_complex" | "invalid_or_encrypted_pdf";

function readAllowedFilterName(slice: PdfSlice): boolean {
  const parsed = readName(slice.buf, skipWs(slice.buf, slice.start, slice.end), slice.end);
  return (
    parsed !== null && skipWs(slice.buf, parsed.end, slice.end) === slice.end && (parsed.name === "FlateDecode" || parsed.name === "Fl")
  );
}

function parseObjStmFilterStages(
  objects: Map<RefKey, PdfSlice>,
  rawFilter: PdfSlice | undefined,
): { ok: true; stages: number } | { ok: false; error: "too_complex" | "invalid_or_encrypted_pdf" } {
  if (!rawFilter) return { ok: true, stages: 0 };
  const resolved = resolveSlice(objects, rawFilter);
  if (!resolved) return { ok: false, error: "invalid_or_encrypted_pdf" };
  const start = skipWs(resolved.buf, resolved.start, resolved.end);
  if (start >= resolved.end) return { ok: false, error: "invalid_or_encrypted_pdf" };
  if (resolved.buf[start] === SLASH) return readAllowedFilterName(resolved) ? { ok: true, stages: 1 } : { ok: false, error: "too_complex" };
  const end = resolved.buf[start] === 0x5b ? findBalancedEnd(resolved.buf, start, resolved.end, "array") : -1;
  if (end < 0 || skipWs(resolved.buf, end, resolved.end) !== resolved.end) return { ok: false, error: "too_complex" };
  let stages = 0;
  for (let i = start + 1, limit = end - 1; i < limit; ) {
    i = skipWs(resolved.buf, i, limit);
    if (i >= limit) break;
    const endPos = skipValue(resolved.buf, i, limit);
    if (endPos <= i) return { ok: false, error: "too_complex" };
    const elem = resolveSlice(objects, { buf: resolved.buf, start: i, end: endPos });
    if (!elem) return { ok: false, error: "invalid_or_encrypted_pdf" };
    if (!readAllowedFilterName(elem) || ++stages > INGEST_MAX_PDF_FILTER_STAGES) return { ok: false, error: "too_complex" };
    i = endPos;
  }
  return { ok: true, stages };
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
  for (const spec of objStreams) {
    const countSlice = resolveSlice(objects, spec.dict.get("N"));
    const firstSlice = resolveSlice(objects, spec.dict.get("First"));
    const count = countSlice ? readInt(countSlice) : null;
    const first = firstSlice ? readInt(firstSlice) : null;
    if (count === null || count < 0 || first === null || first < 0) return { ok: false, error: "invalid_or_encrypted_pdf" };
    if (count > INGEST_MAX_PDF_XREF_ENTRIES) return { ok: false, error: "too_large" };
    const filterResult = parseObjStmFilterStages(objects, spec.dict.get("Filter"));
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
