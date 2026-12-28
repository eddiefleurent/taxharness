import { readIndirectRef } from "./pdf-preflight-indirect.js";
import {
  findTopLevelDictEnd,
  isPdfDelimiter,
  isPdfSpace,
  matchesAt,
  type ParsedDictInfo,
  readPdfName,
  type ScanBudget,
  skipPdfValue,
  skipWsAndComments,
} from "./pdf-preflight-lexer.js";

const LBRACKET = 0x5b;
const RBRACKET = 0x5d;
const LT = 0x3c;
const GT = 0x3e;
const MAX_DECODE_PARMS_ARRAY_LEN = 64;
const MAX_PREDICTOR_ROW_BYTES = 16 * 1024 * 1024;
const NULL_WORD = Uint8Array.from("null", (c) => c.charCodeAt(0));
const UNIQUE_XREF_AUX_KEYS = new Set(["Prev", "XRefStm", "DecodeParms"]);
const FORBIDDEN_XREF_AUX_KEYS = new Set(["DP", "F", "FFilter", "FDecodeParms"]);
const VALID_BITS_PER_COMPONENT = new Set([1, 2, 4, 8, 16]);

export interface XrefDecodeParms {
  predictor: number;
  columns: number;
  colors: number;
  bitsPerComponent: number;
}

type XrefDecodeParmsValue =
  { kind: "none" } | { kind: "single"; parms: XrefDecodeParms } | { kind: "array"; items: (XrefDecodeParms | null)[] };

interface XrefAuxDict {
  prev: number | null;
  xrefStm: number | null;
  decodeParms: XrefDecodeParmsValue;
  invalid: boolean;
}

export interface ByteRange {
  start: number;
  end: number;
}

export function normalizeRanges(ranges: readonly ByteRange[]): ByteRange[] {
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

export function isOffsetInRanges(offset: number, ranges: readonly ByteRange[]): boolean {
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

export function readUintBE(data: Uint8Array, offset: number, width: number): number | null {
  let value = 0;
  for (let i = 0; i < width; i++) {
    value = value * 256 + (data[offset + i] ?? 0);
    if (!Number.isSafeInteger(value)) return null;
  }
  return value;
}

function isDigit(b: number | undefined): boolean {
  return b !== undefined && b >= 0x30 && b <= 0x39;
}

export function readUnsignedInt(
  bytes: Uint8Array,
  offset: number,
  limit: number,
  scanBudget?: ScanBudget,
): { value: number; end: number } | null {
  let i = offset;
  if (i >= limit || !isDigit(bytes[i])) return null;
  const cap = scanBudget ? Math.min(limit, offset + Math.max(0, scanBudget.remaining)) : limit;
  let value = 0;
  while (i < cap && isDigit(bytes[i])) {
    value = value * 10 + ((bytes[i] ?? 0) - 0x30);
    if (!Number.isSafeInteger(value)) {
      if (scanBudget) scanBudget.remaining -= i - offset + 1;
      return null;
    }
    i += 1;
  }
  if (scanBudget) {
    scanBudget.remaining -= i - offset;
    if (scanBudget.remaining <= 0 && i < limit && isDigit(bytes[i])) return null;
  }
  const after = i < limit ? bytes[i] : undefined;
  if (after !== undefined && !isPdfSpace(after) && !isPdfDelimiter(after)) return null;
  return { value, end: i };
}

function readDirectUnsignedInt(bytes: Uint8Array, offset: number, limit: number): { value: number; end: number } | null {
  const num = readUnsignedInt(bytes, offset, limit);
  if (!num || readIndirectRef(bytes, offset, limit)) return null;
  return num;
}

function readPdfNull(bytes: Uint8Array, offset: number, limit: number): number {
  if (offset + NULL_WORD.length > limit || !matchesAt(bytes, offset, NULL_WORD)) return -1;
  const end = offset + NULL_WORD.length;
  const after = end < limit ? bytes[end] : undefined;
  if (after !== undefined && !isPdfSpace(after) && !isPdfDelimiter(after)) return -1;
  return end;
}

function hasDictDelimiters(bytes: Uint8Array, start: number, end: number): boolean {
  return (
    start >= 0 &&
    end <= bytes.length &&
    end - start >= 4 &&
    bytes[start] === LT &&
    bytes[start + 1] === LT &&
    bytes[end - 2] === GT &&
    bytes[end - 1] === GT
  );
}

function isValidXrefDecodeParms(parms: XrefDecodeParms): boolean {
  const validPredictor = parms.predictor === 1 || parms.predictor === 2 || (parms.predictor >= 10 && parms.predictor <= 15);
  if (!validPredictor) return false;
  if (parms.columns <= 0 || parms.colors <= 0 || !VALID_BITS_PER_COMPONENT.has(parms.bitsPerComponent)) return false;
  if (parms.predictor === 2 && parms.bitsPerComponent !== 8) return false;
  const bitsPerPixel = parms.colors * parms.bitsPerComponent;
  const bitsPerRow = parms.columns * bitsPerPixel;
  if (!Number.isSafeInteger(bitsPerPixel) || !Number.isSafeInteger(bitsPerRow) || bitsPerRow <= 0) return false;
  const rowBytes = Math.ceil(bitsPerRow / 8);
  return rowBytes > 0 && rowBytes <= MAX_PREDICTOR_ROW_BYTES;
}

export function validateXRefDictInfo(
  info: ParsedDictInfo,
  maxEntries: number,
  maxWidth: number,
  onTooComplex: () => never,
  onUnreadable: () => never,
): void {
  if (info.invalid || info.xrefInvalid) onTooComplex();
  if (info.size === null && info.index === null) onUnreadable();
  if (info.size !== null && (info.size < 0 || info.size > maxEntries)) onTooComplex();
  let entries = info.size ?? 0;
  if (info.index !== null) {
    if (info.index.length === 0 || info.index.length % 2 !== 0) onTooComplex();
    let sum = 0;
    for (let i = 0; i < info.index.length; i += 2) {
      const [startObj, count] = [info.index[i], info.index[i + 1]];
      if (startObj === undefined || count === undefined || startObj < 0 || count < 0 || count > maxEntries) onTooComplex();
      sum += count;
      if (sum > maxEntries) onTooComplex();
    }
    entries = sum;
  }
  if (info.w !== null) {
    if (info.w.length !== 3) onTooComplex();
    let widthSum = 0;
    for (const width of info.w) {
      if (width < 0 || width > maxWidth) onTooComplex();
      widthSum += width;
    }
    if (widthSum === 0 && entries > 0) onTooComplex();
  }
}

export function parseDecodeParmsDict(bytes: Uint8Array, start: number, end: number): { parms: XrefDecodeParms; valid: boolean } {
  const parms: XrefDecodeParms = { predictor: 1, columns: 1, colors: 1, bitsPerComponent: 8 };
  if (!hasDictDelimiters(bytes, start, end)) return { parms, valid: false };
  const seen = new Set<string>();
  let i = start + 2;
  const limit = end - 2;
  while (i < limit) {
    i = skipWsAndComments(bytes, i, limit);
    if (i >= limit) break;
    const key = readPdfName(bytes, i, limit);
    if (!key || seen.has(key.name) || key.name === "BPC") return { parms, valid: false };
    seen.add(key.name);
    const valStart = skipWsAndComments(bytes, key.end, limit);
    if (valStart >= limit) return { parms, valid: false };
    if (key.name === "Predictor" || key.name === "Columns" || key.name === "Colors" || key.name === "BitsPerComponent") {
      const num = readDirectUnsignedInt(bytes, valStart, limit);
      if (!num) return { parms, valid: false };
      if (key.name === "Predictor") parms.predictor = num.value;
      else if (key.name === "Columns") parms.columns = num.value;
      else if (key.name === "Colors") parms.colors = num.value;
      else parms.bitsPerComponent = num.value;
      i = num.end;
      continue;
    }
    const next = skipPdfValue(bytes, valStart, limit);
    if (next < 0) return { parms, valid: false };
    i = next;
  }
  return { parms, valid: isValidXrefDecodeParms(parms) };
}

function parseDecodeParmsArray(bytes: Uint8Array, start: number, limit: number): { items: (XrefDecodeParms | null)[]; end: number } | null {
  if (bytes[start] !== LBRACKET) return null;
  const items: (XrefDecodeParms | null)[] = [];
  let i = start + 1;
  for (;;) {
    i = skipWsAndComments(bytes, i, limit);
    if (i >= limit) return null;
    if (bytes[i] === RBRACKET) return { items, end: i + 1 };
    if (items.length >= MAX_DECODE_PARMS_ARRAY_LEN) return null;
    const nullEnd = readPdfNull(bytes, i, limit);
    if (nullEnd >= 0) {
      items.push(null);
      i = nullEnd;
      continue;
    }
    if (i + 1 < limit && bytes[i] === LT && bytes[i + 1] === LT) {
      const subEnd = findTopLevelDictEnd(bytes, i, limit);
      if (subEnd < 0) return null;
      const parsed = parseDecodeParmsDict(bytes, i, subEnd);
      if (!parsed.valid) return null;
      items.push(parsed.parms);
      i = subEnd;
      continue;
    }
    return null;
  }
}

export function parseXrefAuxDict(bytes: Uint8Array, start: number, end: number): XrefAuxDict {
  const result: XrefAuxDict = { prev: null, xrefStm: null, decodeParms: { kind: "none" }, invalid: false };
  if (!hasDictDelimiters(bytes, start, end)) {
    result.invalid = true;
    return result;
  }
  const seen = new Set<string>();
  let i = start + 2;
  const limit = end - 2;
  while (i < limit) {
    i = skipWsAndComments(bytes, i, limit);
    if (i >= limit) break;
    const key = readPdfName(bytes, i, limit);
    if (!key || FORBIDDEN_XREF_AUX_KEYS.has(key.name)) {
      result.invalid = true;
      break;
    }
    if (UNIQUE_XREF_AUX_KEYS.has(key.name)) {
      if (seen.has(key.name)) {
        result.invalid = true;
        break;
      }
      seen.add(key.name);
    }
    const valStart = skipWsAndComments(bytes, key.end, limit);
    if (valStart >= limit) {
      result.invalid = true;
      break;
    }
    if (key.name === "Prev" || key.name === "XRefStm") {
      const num = readDirectUnsignedInt(bytes, valStart, limit);
      if (!num) {
        result.invalid = true;
        break;
      }
      if (key.name === "Prev") result.prev = num.value;
      else result.xrefStm = num.value;
      i = num.end;
      continue;
    }
    if (key.name === "DecodeParms") {
      const nullEnd = readPdfNull(bytes, valStart, limit);
      if (nullEnd >= 0) {
        result.decodeParms = { kind: "none" };
        i = nullEnd;
        continue;
      }
      if (valStart + 1 < limit && bytes[valStart] === LT && bytes[valStart + 1] === LT) {
        const subEnd = findTopLevelDictEnd(bytes, valStart, limit);
        if (subEnd < 0) {
          result.invalid = true;
          break;
        }
        const parsed = parseDecodeParmsDict(bytes, valStart, subEnd);
        if (!parsed.valid) {
          result.invalid = true;
          break;
        }
        result.decodeParms = { kind: "single", parms: parsed.parms };
        i = subEnd;
        continue;
      }
      if (bytes[valStart] === LBRACKET) {
        const parsedArr = parseDecodeParmsArray(bytes, valStart, limit);
        if (!parsedArr) {
          result.invalid = true;
          break;
        }
        result.decodeParms = { kind: "array", items: parsedArr.items };
        i = parsedArr.end;
        continue;
      }
      result.invalid = true;
      break;
    }
    const next = skipPdfValue(bytes, valStart, limit);
    if (next < 0) {
      result.invalid = true;
      break;
    }
    i = next;
  }
  return result;
}

export function resolveXrefStageDecodeParms(
  aux: XrefAuxDict,
  filterCount: number,
  filterIsArray = false,
): readonly (XrefDecodeParms | null)[] | null {
  if (aux.invalid) return null;
  if (aux.decodeParms.kind === "none") return [];
  if (aux.decodeParms.kind === "single") {
    if (filterIsArray || filterCount !== 1) return null;
    return [aux.decodeParms.parms];
  }
  if (!filterIsArray || aux.decodeParms.items.length !== filterCount) return null;
  return aux.decodeParms.items;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

export function unpredictXrefStream(data: Uint8Array, parms: XrefDecodeParms): Uint8Array | null {
  if (!isValidXrefDecodeParms(parms)) return null;
  if (parms.predictor === 1) return data;
  const rowBytes = Math.ceil((parms.columns * parms.colors * parms.bitsPerComponent) / 8);
  const bpp = Math.max(1, Math.ceil((parms.colors * parms.bitsPerComponent) / 8));
  if (parms.predictor === 2) {
    if (data.length % rowBytes !== 0) return null;
    const out = new Uint8Array(data);
    for (let rowStart = 0; rowStart < out.length; rowStart += rowBytes) {
      for (let j = bpp; j < rowBytes; j++) {
        out[rowStart + j] = ((out[rowStart + j] ?? 0) + (out[rowStart + j - bpp] ?? 0)) & 0xff;
      }
    }
    return out;
  }
  const stride = rowBytes + 1;
  if (data.length % stride !== 0) return null;
  const rowCount = data.length / stride;
  const out = new Uint8Array(rowCount * rowBytes);
  for (let row = 0; row < rowCount; row++) {
    const srcStart = row * stride;
    const filterType = data[srcStart] ?? 0;
    const dstStart = row * rowBytes;
    const prevStart = (row - 1) * rowBytes;
    for (let j = 0; j < rowBytes; j++) {
      const raw = data[srcStart + 1 + j] ?? 0;
      const left = j >= bpp ? (out[dstStart + j - bpp] ?? 0) : 0;
      const up = row > 0 ? (out[prevStart + j] ?? 0) : 0;
      const upLeft = row > 0 && j >= bpp ? (out[prevStart + j - bpp] ?? 0) : 0;
      let val = raw;
      if (filterType === 1) val = (raw + left) & 0xff;
      else if (filterType === 2) val = (raw + up) & 0xff;
      else if (filterType === 3) val = (raw + ((left + up) >>> 1)) & 0xff;
      else if (filterType === 4) val = (raw + paethPredictor(left, up, upLeft)) & 0xff;
      else if (filterType !== 0) return null;
      out[dstStart + j] = val;
    }
  }
  return out;
}
