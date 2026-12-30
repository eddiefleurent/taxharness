import { readIndirectRef } from "./pdf-preflight-indirect.js";
export const SLASH = 0x2f;
const [HASH, PERCENT, LPAREN, RPAREN, LT, GT, LBRACKET, BACKSLASH, RBRACKET] = [0x23, 0x25, 0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5c, 0x5d];
const [MAX_DICT_SCAN_BYTES, MAX_NAME_LEN, MAX_FILTER_ARRAY_LEN] = [64 * 1024, 64, 64];
const MAX_DICT_SCAN_BUDGET = MAX_DICT_SCAN_BYTES * 4;
export const INGEST_MAX_PDF_NESTING_DEPTH = 128;
export interface ParsedDictInfo {
  filterRef?: string;
  filters: string[];
  filterIsArray?: boolean;
  filterInvalid: boolean;
  length: number | null;
  lengthRef: string | null;
  lengthInvalid: boolean;
  type: string | null;
  typeOffset?: number;
  typeInvalid: boolean;
  subtype: string | null;
  subtypeInvalid: boolean;
  width: number | null;
  widthRef: string | null;
  widthInvalid: boolean;
  height: number | null;
  heightRef: string | null;
  heightInvalid: boolean;
  size: number | null;
  index: number[] | null;
  w: number[] | null;
  xrefInvalid: boolean;
  invalid: boolean;
}
export const isPdfSpace = (b: number): boolean => b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0c || b === 0x0d || b === 0x00;
const PDF_DELIMITERS = new Set([LPAREN, RPAREN, LT, GT, LBRACKET, RBRACKET, 0x7b, 0x7d, SLASH, PERCENT]);
export const isPdfDelimiter = (b: number): boolean => PDF_DELIMITERS.has(b);
export const isAsciiLetter = (b: number): boolean => (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a);
const hexNibble = (b: number): number =>
  b >= 0x30 && b <= 0x39 ? b - 0x30 : b >= 0x41 && b <= 0x46 ? b - 0x37 : b >= 0x61 && b <= 0x66 ? b - 0x57 : -1;
export function matchesAt(bytes: Uint8Array, offset: number, word: Uint8Array): boolean {
  if (offset + word.length > bytes.length) return false;
  for (let i = 0; i < word.length; i++) if (bytes[offset + i] !== word[i]) return false;
  return true;
}
export function skipComment(bytes: Uint8Array, offset: number, limit: number): number {
  let i = offset + 1;
  while (i < limit && bytes[i] !== 0x0a && bytes[i] !== 0x0d) i += 1;
  return i;
}
export type ScanBudget = { remaining: number };
const budgetCap = (limit: number, start: number, scanBudget?: ScanBudget): number =>
  scanBudget ? Math.min(limit, start + Math.max(0, scanBudget.remaining)) : limit;
const finishScan = (scanBudget: ScanBudget | undefined, used: number, result: number): number => {
  if (scanBudget) scanBudget.remaining -= used;
  return result;
};
export function skipWsAndComments(bytes: Uint8Array, offset: number, limit: number, scanBudget?: ScanBudget): number {
  let i = offset;
  while (i < limit && (!scanBudget || scanBudget.remaining > 0)) {
    const b = bytes[i] ?? 0;
    const cap = budgetCap(limit, i, scanBudget);
    const next = isPdfSpace(b) ? i + 1 : b === PERCENT ? skipComment(bytes, i, cap) : -1;
    if (next < 0) break;
    finishScan(scanBudget, next - i, next);
    i = next;
  }
  return i;
}
export function skipLiteralString(bytes: Uint8Array, offset: number, limit: number, scanBudget?: ScanBudget): number {
  if (bytes[offset] !== LPAREN) return -1;
  let [depth, i] = [1, offset + 1];
  const cap = budgetCap(limit, i, scanBudget);
  for (; i < cap; i++) {
    const b = bytes[i];
    if (b === BACKSLASH) {
      if (i + 1 >= cap) return finishScan(scanBudget, cap - offset - 1, -1);
      i += 1;
    } else if (b === LPAREN) depth += 1;
    else if (b === RPAREN && --depth === 0) return finishScan(scanBudget, i - offset, i + 1);
  }
  return finishScan(scanBudget, i - offset - 1, -1);
}
export function skipHexString(bytes: Uint8Array, offset: number, limit: number, scanBudget?: ScanBudget): number {
  if (bytes[offset] !== LT || bytes[offset + 1] === LT) return -1;
  const cap = budgetCap(limit, offset + 1, scanBudget);
  let i = offset + 1;
  while (i < cap) {
    const b = bytes[i] ?? 0;
    if (b === GT) return finishScan(scanBudget, i - offset, i + 1);
    if (hexNibble(b) < 0 && !isPdfSpace(b)) return finishScan(scanBudget, i - offset, -1);
    i += 1;
  }
  return finishScan(scanBudget, i - offset - 1, -1);
}
export function readPdfName(bytes: Uint8Array, slashOffset: number, limit = bytes.length): { name: string; end: number } | null {
  if (bytes[slashOffset] !== SLASH) return null;
  let [i, name] = [slashOffset + 1, ""];
  while (i < limit) {
    const b = bytes[i] ?? 0;
    if (isPdfSpace(b) || isPdfDelimiter(b)) break;
    if (name.length >= MAX_NAME_LEN) {
      i += 1;
      continue;
    }
    if (b === HASH && i + 2 < limit) {
      const [hi, lo] = [hexNibble(bytes[i + 1] ?? -1), hexNibble(bytes[i + 2] ?? -1)];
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
function readDirectInt(bytes: Uint8Array, offset: number, limit: number): { value: number; end: number } | null {
  let i = skipWsAndComments(bytes, offset, limit);
  if (i >= limit) return null;
  const sign = bytes[i] === 0x2d ? -1 : 1;
  if (bytes[i] === 0x2d || bytes[i] === 0x2b) i += 1;
  const start = i;
  let value = 0;
  while (i < limit && (bytes[i] ?? 0) >= 0x30 && (bytes[i] ?? 0) <= 0x39) {
    value = value * 10 + ((bytes[i] ?? 0) - 0x30);
    if (!Number.isSafeInteger(value)) return null;
    i += 1;
  }
  const terminator = bytes[i] ?? 0;
  if (i === start || (i < limit && !isPdfSpace(terminator) && !isPdfDelimiter(terminator))) return null;
  if (readIndirectRef(bytes, start, limit)) return null;
  return { value: sign * value, end: i };
}
function readDirectIntArray(bytes: Uint8Array, offset: number, limit: number): { values: number[]; end: number } | null {
  let i = skipWsAndComments(bytes, offset, limit);
  if (i >= limit || bytes[i] !== LBRACKET) return null;
  i += 1;
  const values: number[] = [];
  for (;;) {
    i = skipWsAndComments(bytes, i, limit);
    if (i >= limit) return null;
    if (bytes[i] === RBRACKET) return { values, end: i + 1 };
    const num = readDirectInt(bytes, i, limit);
    if (!num || values.length > 4096) return null;
    values.push(num.value);
    i = num.end;
  }
}
function readFilterValue(bytes: Uint8Array, offset: number, limit: number): { filters: string[]; isArray: boolean; end: number } | null {
  let i = skipWsAndComments(bytes, offset, limit);
  if (i >= limit) return null;
  if (bytes[i] === SLASH) {
    const parsed = readPdfName(bytes, i, limit);
    return parsed ? { filters: [parsed.name], isArray: false, end: parsed.end } : null;
  }
  if (bytes[i] !== LBRACKET) return null;
  i += 1;
  const filters: string[] = [];
  for (;;) {
    i = skipWsAndComments(bytes, i, limit);
    if (i >= limit) return null;
    if (bytes[i] === RBRACKET) return { filters, isArray: true, end: i + 1 };
    if (bytes[i] !== SLASH || filters.length >= MAX_FILTER_ARRAY_LEN) return null;
    const parsed = readPdfName(bytes, i, limit);
    if (!parsed) return null;
    filters.push(parsed.name);
    i = parsed.end;
  }
}
type ByteRange = { start: number; end: number };
function parseDictEnd(
  bytes: Uint8Array,
  start: number,
  maxEnd: number,
  pivot: number,
  budget: { remaining: number; failedStarts?: ReadonlySet<number> },
  innerStart: number | null,
  excluded?: ByteRange[],
  maxDepth = INGEST_MAX_PDF_NESTING_DEPTH,
): { end: number; sawPivot: boolean } | null {
  let [depth, arrayDepth, i] = [1, 0, start + 2];
  if (depth > maxDepth) return { end: -2, sawPivot: false };
  let sawPivot = false;
  while (i < maxEnd) {
    if (budget.remaining <= 0) return null;
    budget.remaining -= 1;
    if ((innerStart !== null && i === innerStart) || budget.failedStarts?.has(i)) return null;
    if (i === pivot && depth === 1 && arrayDepth === 0) sawPivot = true;
    const b = bytes[i];
    if (b === undefined) return null;
    if (b === PERCENT) {
      const cap = Math.min(maxEnd, i + 1 + budget.remaining);
      const next = skipComment(bytes, i, cap);
      budget.remaining -= next - i - 1;
      i = next;
    } else if (b === LPAREN || (b === LT && (i + 1 >= maxEnd || bytes[i + 1] !== LT))) {
      const next = b === LPAREN ? skipLiteralString(bytes, i, maxEnd, budget) : skipHexString(bytes, i, maxEnd, budget);
      if (next < 0) return null;
      if (b === LPAREN && excluded) excluded.push({ start: i, end: next });
      i = next;
    } else if (b === LT) {
      if (++depth + arrayDepth > maxDepth) return { end: -2, sawPivot: false };
      i += 2;
    } else if (b === GT && i + 1 < maxEnd && bytes[i + 1] === GT) {
      depth -= 1;
      i += 2;
      if (depth === 0) return { end: i, sawPivot };
    } else if (b === LBRACKET || b === RBRACKET) {
      arrayDepth = b === LBRACKET ? arrayDepth + 1 : Math.max(0, arrayDepth - 1);
      if (depth + arrayDepth > maxDepth) return { end: -2, sawPivot: false };
      i += 1;
    } else i += 1;
  }
  return null;
}
export function findEnclosingDict(
  bytes: Uint8Array,
  pivot: number,
  scanBudget?: { remaining: number },
  scanCache?: { safeBelow: number },
): { start: number; end: number } | null {
  const initial = scanBudget ? scanBudget.remaining : MAX_DICT_SCAN_BUDGET;
  if (initial <= 0) return null;
  const scanWindow = scanBudget ? Math.max(MAX_DICT_SCAN_BYTES, Math.min(bytes.length, initial)) : MAX_DICT_SCAN_BYTES;
  const cachedFloor = scanCache && pivot >= scanCache.safeBelow ? scanCache.safeBelow : 0;
  const minStart = Math.max(0, pivot - scanWindow, cachedFloor);
  const failedStarts = new Set<number>();
  const budget: { remaining: number; failedStarts?: ReadonlySet<number> } = { remaining: initial, failedStarts };
  const finish = (res: { start: number; end: number } | null) => {
    if (scanBudget) scanBudget.remaining -= initial - Math.max(0, budget.remaining);
    return res;
  };
  let best: { start: number; end: number } | null = null;
  let [sawLexicalOpener, safePrefix] = [false, true];
  for (let i = pivot - 1; i >= minStart; i--) {
    if (budget.remaining <= 0) return finish(null);
    budget.remaining -= 1;
    const b = bytes[i];
    if (b === LPAREN || b === PERCENT || (b === LT && bytes[i + 1] !== LT && bytes[i - 1] !== LT)) sawLexicalOpener = true;
    if (i > minStart && b === LT && bytes[i - 1] === LT) {
      const start = i - 1;
      if (best === null || sawLexicalOpener) {
        const maxEnd = Math.min(bytes.length, start + scanWindow);
        const parsed = parseDictEnd(bytes, start, maxEnd, pivot, budget, best?.start ?? null);
        if (budget.remaining <= 0) return finish(null);
        if (parsed?.sawPivot && parsed.end > pivot) {
          best = { start, end: parsed.end };
          sawLexicalOpener = false;
        } else if ((parsed === null || parsed.end < 0) && best === null) failedStarts.add(start);
        else if (parsed && parsed.end > pivot) safePrefix = false;
      }
      i -= 1;
    }
  }
  if (scanCache && best === null && safePrefix && budget.remaining > 0 && pivot - scanWindow <= cachedFloor)
    scanCache.safeBelow = Math.max(scanCache.safeBelow, pivot);
  return finish(best);
}
function readDirectName(bytes: Uint8Array, offset: number, limit: number): { name: string; end: number } | null {
  const valOffset = skipWsAndComments(bytes, offset, limit);
  if (valOffset >= limit || bytes[valOffset] !== SLASH) return null;
  return readPdfName(bytes, valOffset, limit);
}
function readIntOrRef(bytes: Uint8Array, offset: number, limit: number): { value: number | null; ref: string | null; end: number } | null {
  const ref = readIndirectRef(bytes, offset, limit);
  if (ref) return { value: null, ref: ref.ref, end: ref.end };
  const num = readDirectInt(bytes, offset, limit);
  if (!num || num.value < 0) return null;
  return { value: num.value, ref: null, end: num.end };
}
export function findTopLevelDictEnd(
  bytes: Uint8Array,
  start: number,
  limit: number,
  excluded?: ByteRange[],
  scanBudget?: ScanBudget,
  maxDepth = INGEST_MAX_PDF_NESTING_DEPTH,
): number {
  const parsed = parseDictEnd(bytes, start, limit, -1, scanBudget ?? { remaining: limit - start + 2 }, null, excluded, maxDepth);
  return parsed ? parsed.end : -1;
}
function skipArray(bytes: Uint8Array, start: number, limit: number, maxDepth = INGEST_MAX_PDF_NESTING_DEPTH): number {
  if (bytes[start] !== LBRACKET) return -1;
  if (maxDepth < 1) return -2;
  let [depth, i] = [1, start + 1];
  while (i < limit) {
    const b = bytes[i];
    if (b === PERCENT) i = skipComment(bytes, i, limit);
    else if (b === LPAREN) i = skipLiteralString(bytes, i, limit);
    else if (b === LT && i + 1 < limit && bytes[i + 1] === LT)
      i = findTopLevelDictEnd(bytes, i, limit, undefined, undefined, maxDepth - depth);
    else if (b === LT) i = skipHexString(bytes, i, limit);
    else if (b === LBRACKET || b === RBRACKET) {
      i += 1;
      depth += b === LBRACKET ? 1 : -1;
      if (depth > maxDepth) return -2;
      if (depth === 0) return i;
    } else i += 1;
    if (i < 0) return i;
  }
  return -1;
}
function skipTokenTail(bytes: Uint8Array, start: number, limit: number): number {
  let end = start;
  while (end < limit && !isPdfSpace(bytes[end] ?? 0) && !isPdfDelimiter(bytes[end] ?? 0)) end += 1;
  return end;
}
export function skipPdfValue(bytes: Uint8Array, offset: number, limit: number): number {
  const i = skipWsAndComments(bytes, offset, limit);
  if (i >= limit) return -1;
  const b = bytes[i] ?? 0;
  if (b === LPAREN) return skipLiteralString(bytes, i, limit);
  if (b === LT) return i + 1 < limit && bytes[i + 1] === LT ? findTopLevelDictEnd(bytes, i, limit) : skipHexString(bytes, i, limit);
  if (b === LBRACKET) return skipArray(bytes, i, limit);
  if (b === SLASH) return skipTokenTail(bytes, i + 1, limit);
  if (isPdfDelimiter(b)) return -1;
  const ref = readIndirectRef(bytes, i, limit);
  return ref ? ref.end : skipTokenTail(bytes, i + 1, limit);
}
function setField<K extends keyof ParsedDictInfo>(info: ParsedDictInfo, field: K, value: ParsedDictInfo[K], end: number): number {
  info[field] = value;
  return end;
}
function parseTrackedValue(bytes: Uint8Array, key: string, valStart: number, limit: number, info: ParsedDictInfo, dup: boolean): number {
  if (key === "Filter") {
    const filter = dup ? null : readFilterValue(bytes, valStart, limit);
    if (filter) {
      info.filterIsArray = filter.isArray;
      return setField(info, "filters", filter.filters, filter.end);
    }
    const ref = dup ? null : readIndirectRef(bytes, valStart, limit);
    if (ref) return setField(info, "filterRef", ref.ref, ref.end);
    info.filterInvalid = true;
  } else if (key === "Length" || key === "Width" || key === "Height") {
    const res = dup ? null : readIntOrRef(bytes, valStart, limit);
    if (res) {
      if (key === "Length") [info.length, info.lengthRef] = [res.value, res.ref];
      else if (key === "Width") [info.width, info.widthRef] = [res.value, res.ref];
      else [info.height, info.heightRef] = [res.value, res.ref];
      return res.end;
    }
    if (key === "Length") info.lengthInvalid = true;
    else if (key === "Width") info.widthInvalid = true;
    else info.heightInvalid = true;
  } else if (key === "Type" || key === "Subtype") {
    const val = dup ? null : readDirectName(bytes, valStart, limit);
    if (val) return setField(info, key === "Type" ? "type" : "subtype", val.name, val.end);
    if (key === "Type") info.typeInvalid = true;
    else info.subtypeInvalid = true;
  } else if (key === "Size") {
    const num = dup ? null : readDirectInt(bytes, valStart, limit);
    if (num) return setField(info, "size", num.value, num.end);
    info.xrefInvalid = true;
  } else if (key === "Index" || key === "W") {
    const arr = dup ? null : readDirectIntArray(bytes, valStart, limit);
    if (arr) return setField(info, key === "Index" ? "index" : "w", arr.values, arr.end);
    info.xrefInvalid = true;
  }
  return skipPdfValue(bytes, valStart, limit);
}
export function parseTopLevelDict(bytes: Uint8Array, start: number, end: number): ParsedDictInfo {
  const info: ParsedDictInfo = {
    filters: [],
    filterInvalid: false,
    length: null,
    lengthRef: null,
    lengthInvalid: false,
    type: null,
    typeInvalid: false,
    subtype: null,
    subtypeInvalid: false,
    width: null,
    widthRef: null,
    widthInvalid: false,
    height: null,
    heightRef: null,
    heightInvalid: false,
    size: null,
    index: null,
    w: null,
    xrefInvalid: false,
    invalid: false,
  };
  const [seen, limit] = [new Set<string>(), end - 2];
  let i = start + 2;
  while (i < limit) {
    i = skipWsAndComments(bytes, i, limit);
    if (i >= limit) break;
    const parsed = readPdfName(bytes, i, limit);
    const valStart = parsed ? skipWsAndComments(bytes, parsed.end, limit) : limit;
    if (!parsed || valStart >= limit) return { ...info, invalid: true };
    const dup = seen.has(parsed.name);
    seen.add(parsed.name);
    if (parsed.name === "Type" && !dup) info.typeOffset = i;
    const next = parseTrackedValue(bytes, parsed.name, valStart, limit, info, dup);
    if (next < 0) return { ...info, invalid: true };
    i = next;
  }
  return info;
}
