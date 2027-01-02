import { readIndirectRef } from "./pdf-preflight-indirect.js";

export const SLASH = 0x2f;
const RPAREN = 0x29;
export const [LPAREN, LT, GT, LBRACKET, RBRACKET] = [0x28, 0x3c, 0x3e, 0x5b, 0x5d];
export const PERCENT = 0x25;
const [HASH, BACKSLASH] = [0x23, 0x5c];
const [MAX_NAME_LEN, MAX_FILTER_ARRAY_LEN] = [64, 64];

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

export function readDirectInt(bytes: Uint8Array, offset: number, limit: number): { value: number; end: number } | null {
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

export function readDirectIntArray(bytes: Uint8Array, offset: number, limit: number): { values: number[]; end: number } | null {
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

export function readFilterValue(
  bytes: Uint8Array,
  offset: number,
  limit: number,
): { filters: string[]; isArray: boolean; end: number } | null {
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

export function readDirectName(bytes: Uint8Array, offset: number, limit: number): { name: string; end: number } | null {
  const valOffset = skipWsAndComments(bytes, offset, limit);
  if (valOffset >= limit || bytes[valOffset] !== SLASH) return null;
  return readPdfName(bytes, valOffset, limit);
}

export function readIntOrRef(
  bytes: Uint8Array,
  offset: number,
  limit: number,
): { value: number | null; ref: string | null; end: number } | null {
  const ref = readIndirectRef(bytes, offset, limit);
  if (ref) return { value: null, ref: ref.ref, end: ref.end };
  const num = readDirectInt(bytes, offset, limit);
  if (!num || num.value < 0) return null;
  return { value: num.value, ref: null, end: num.end };
}
