import { isInsideCommentOrLiteralOnLine } from "./pdf-preflight-indirect.js";
import { isAsciiLetter, isPdfDelimiter, isPdfSpace, matchesAt, type ScanBudget, skipWsAndComments } from "./pdf-preflight-lexer.js";
import { type ByteRange, isOffsetInRanges, readUnsignedInt } from "./pdf-preflight-xref-decode.js";

const STARTXREF_WORD = Uint8Array.from("startxref", (c) => c.charCodeAt(0));
const OBJ_WORD = Uint8Array.from("obj", (c) => c.charCodeAt(0));
const STREAM_WORD = Uint8Array.from("stream", (c) => c.charCodeAt(0));
const PDF_HEADER_WORD = Uint8Array.from("%PDF-", (c) => c.charCodeAt(0));

export function matchesKeyword(bytes: Uint8Array, offset: number, word: Uint8Array): boolean {
  if (offset < 0 || offset + word.length > bytes.length) return false;
  if (!matchesAt(bytes, offset, word)) return false;
  const before = offset > 0 ? bytes[offset - 1] : undefined;
  const after = bytes[offset + word.length];
  const okBefore = before === undefined || isPdfSpace(before) || isPdfDelimiter(before);
  const okAfter = after === undefined || isPdfSpace(after) || isPdfDelimiter(after);
  return okBefore && okAfter;
}

export function findPdfHeaderOffset(bytes: Uint8Array): number {
  const limit = Math.min(bytes.length, 1024) - PDF_HEADER_WORD.length;
  for (let i = 0; i <= limit; i++) if (matchesAt(bytes, i, PDF_HEADER_WORD)) return i;
  return 0;
}

export function skipWsBounded(bytes: Uint8Array, offset: number, scanBudget: ScanBudget, onTooComplex: () => never): number {
  const next = skipWsAndComments(bytes, offset, bytes.length, scanBudget);
  if (scanBudget.remaining <= 0) onTooComplex();
  return next;
}

export function readUintBounded(
  bytes: Uint8Array,
  offset: number,
  scanBudget: ScanBudget,
  onTooComplex: () => never,
): { value: number; end: number } | null {
  const parsed = readUnsignedInt(bytes, offset, bytes.length, scanBudget);
  if (scanBudget.remaining <= 0) onTooComplex();
  return parsed;
}

export function findStartXrefOffset(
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

export function parseIndirectObjHeader(bytes: Uint8Array, offset: number, scanBudget: ScanBudget, onTooComplex: () => never): number {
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

export function streamBodyStartAfter(bytes: Uint8Array, dictEnd: number, scanBudget: ScanBudget, onTooComplex: () => never): number {
  const kw = skipWsBounded(bytes, dictEnd, scanBudget, onTooComplex);
  if (!matchesAt(bytes, kw, STREAM_WORD)) return -2;
  const after = bytes[kw + STREAM_WORD.length];
  if (after !== undefined && isAsciiLetter(after)) return -2;
  const bodyStart = kw + STREAM_WORD.length;
  if (bytes[bodyStart] === 0x0d && bytes[bodyStart + 1] === 0x0a) return bodyStart + 2;
  if (bytes[bodyStart] === 0x0a) return bodyStart + 1;
  return -1;
}
