const PERCENT = 0x25;
const LPAREN = 0x28;
const RPAREN = 0x29;
const LT = 0x3c;
const GT = 0x3e;
const SLASH = 0x2f;
const BACKSLASH = 0x5c;
const CR = 0x0d;
const LF = 0x0a;
const MAX_INDIRECT_DEPTH = 32;
const MAX_PHYSICAL_OBJECT_HEADERS = 200_000;
const ENDOBJ_WORD = Uint8Array.from("endobj", (c) => c.charCodeAt(0));
const OBJ_WORD = Uint8Array.from("obj", (c) => c.charCodeAt(0));
const STREAM_WORD = Uint8Array.from("stream", (c) => c.charCodeAt(0));
const ENDSTREAM_WORD = Uint8Array.from("endstream", (c) => c.charCodeAt(0));

function isSpace(b: number | undefined): boolean {
  return b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0c || b === 0x0d || b === 0x00;
}

function isDelimiter(b: number | undefined): boolean {
  return (
    b === 0x28 ||
    b === 0x29 ||
    b === 0x3c ||
    b === 0x3e ||
    b === 0x5b ||
    b === 0x5d ||
    b === 0x7b ||
    b === 0x7d ||
    b === SLASH ||
    b === PERCENT
  );
}

function isDigit(b: number | undefined): boolean {
  return b !== undefined && b >= 0x30 && b <= 0x39;
}

function skipComment(bytes: Uint8Array, offset: number, limit: number): number {
  let i = offset + 1;
  while (i < limit && bytes[i] !== LF && bytes[i] !== CR) i += 1;
  return i;
}

function skipWs(bytes: Uint8Array, offset: number, limit: number): number {
  let i = offset;
  while (i < limit) {
    const b = bytes[i];
    if (isSpace(b)) i += 1;
    else if (b === PERCENT) i = skipComment(bytes, i, limit);
    else break;
  }
  return i;
}

function readUnsigned(bytes: Uint8Array, offset: number, limit: number): { value: number; end: number } | null {
  let i = offset;
  let value = 0;
  if (!isDigit(bytes[i])) return null;
  while (i < limit && isDigit(bytes[i])) {
    value = value * 10 + ((bytes[i] ?? 0) - 0x30);
    if (!Number.isSafeInteger(value)) return null;
    i += 1;
  }
  return { value, end: i };
}

export function readIndirectRef(bytes: Uint8Array, offset: number, limit: number): { ref: string; end: number } | null {
  let i = skipWs(bytes, offset, limit);
  const num = readUnsigned(bytes, i, limit);
  if (!num) return null;
  i = skipWs(bytes, num.end, limit);
  const gen = readUnsigned(bytes, i, limit);
  if (!gen) return null;
  i = skipWs(bytes, gen.end, limit);
  const next = bytes[i + 1];
  if (i >= limit || bytes[i] !== 0x52 || (next !== undefined && !isSpace(next) && !isDelimiter(next))) return null;
  return { ref: `${num.value} ${gen.value}`, end: i + 1 };
}

function matchesWord(bytes: Uint8Array, offset: number, limit: number, word: Uint8Array): boolean {
  if (offset < 0 || offset + word.length > limit) return false;
  for (let i = 0; i < word.length; i++) if (bytes[offset + i] !== word[i]) return false;
  const after = bytes[offset + word.length];
  return after === undefined || isSpace(after) || isDelimiter(after);
}

function skipLiteral(bytes: Uint8Array, offset: number, limit: number): number {
  let depth = 1;
  let i = offset + 1;
  while (i < limit) {
    const b = bytes[i];
    if (b === BACKSLASH) {
      i += 2;
      continue;
    }
    if (b === LPAREN) depth += 1;
    else if (b === RPAREN) {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
    i += 1;
  }
  return -1;
}

function skipHex(bytes: Uint8Array, offset: number, limit: number): number {
  for (let i = offset + 1; i < limit; i++) if (bytes[i] === GT) return i + 1;
  return -1;
}

export function isInsideCommentOrLiteralOnLine(bytes: Uint8Array, offset: number, scanBudget?: { remaining: number }): boolean {
  let start = offset;
  const maxBack = scanBudget ? Math.min(65536, Math.max(0, scanBudget.remaining)) : 65536;
  while (start > 0 && bytes[start - 1] !== LF && bytes[start - 1] !== CR) {
    if (offset - start >= maxBack) {
      if (scanBudget) scanBudget.remaining -= offset - start;
      return false;
    }
    if (bytes[start - 1] === RPAREN || bytes[start - 1] === BACKSLASH) {
      if (scanBudget) scanBudget.remaining -= offset - start + 1;
      return false;
    }
    start -= 1;
  }
  if (scanBudget) {
    scanBudget.remaining -= offset - start;
    if (scanBudget.remaining <= 0) return false;
  }
  let i = start;
  while (i < offset) {
    if (scanBudget && scanBudget.remaining <= 0) return false;
    const b = bytes[i];
    if (b === PERCENT) {
      if (scanBudget) scanBudget.remaining -= 1;
      return true;
    }
    if (b === LPAREN) {
      const cap = scanBudget ? Math.min(offset + 1, i + 1 + Math.max(0, scanBudget.remaining)) : offset + 1;
      const next = skipLiteral(bytes, i, cap);
      if (scanBudget) scanBudget.remaining -= (next < 0 ? cap : next) - i;
      if (next < 0 || next > offset) return true;
      i = next;
      continue;
    }
    if (b === LT && bytes[i + 1] === LT) {
      if (scanBudget) scanBudget.remaining -= 2;
      i += 2;
      continue;
    }
    if (b === LT) {
      const cap = scanBudget ? Math.min(offset + 1, i + 1 + Math.max(0, scanBudget.remaining)) : offset + 1;
      const next = skipHex(bytes, i, cap);
      if (scanBudget) scanBudget.remaining -= (next < 0 ? cap : next) - i;
      if (next < 0 || next > offset) return true;
      i = next;
      continue;
    }
    if (scanBudget) scanBudget.remaining -= 1;
    i += 1;
  }
  return false;
}

type IndexedValue = { kind: "integer"; value: number } | { kind: "ref"; ref: string } | { kind: "invalid" };

type IndirectIntegerResolution = { kind: "ok"; value: number } | { kind: "missing" } | { kind: "too_complex" };

export interface IndirectObjectResolver {
  resolveInteger(ref: string): IndirectIntegerResolution;
}

function parseHeader(bytes: Uint8Array, offset: number, limit: number): { ref: string; valueStart: number; afterObj: number } | null {
  const num = readUnsigned(bytes, offset, limit);
  if (!num) return null;
  let i = skipWs(bytes, num.end, limit);
  const gen = readUnsigned(bytes, i, limit);
  if (!gen) return null;
  i = skipWs(bytes, gen.end, limit);
  if (!matchesWord(bytes, i, limit, OBJ_WORD)) return null;
  const after = i + OBJ_WORD.length;
  return { ref: `${num.value} ${gen.value}`, valueStart: skipWs(bytes, after, limit), afterObj: after };
}

function parseValue(bytes: Uint8Array, start: number, limit: number): IndexedValue {
  if (start >= limit) return { kind: "invalid" };
  const first = bytes[start] ?? 0;
  const sign = first === 0x2d ? -1 : 1;
  if (first !== 0x2d && first !== 0x2b && !isDigit(first)) return { kind: "invalid" };
  let i = first === 0x2d || first === 0x2b ? start + 1 : start;
  const parsed = readUnsigned(bytes, i, limit);
  if (!parsed) return { kind: "invalid" };
  i = parsed.end;
  if (i < limit) {
    const terminator = bytes[i];
    if (!isSpace(terminator) && !isDelimiter(terminator)) return { kind: "invalid" };
  }
  const afterValue = skipWs(bytes, i, limit);
  if (sign === 1 && isDigit(bytes[afterValue])) {
    const gen = readUnsigned(bytes, afterValue, limit);
    if (!gen) return { kind: "invalid" };
    const afterGen = skipWs(bytes, gen.end, limit);
    const next = bytes[afterGen + 1];
    if (afterGen < limit && bytes[afterGen] === 0x52 && (next === undefined || isSpace(next) || isDelimiter(next))) {
      if (!matchesWord(bytes, skipWs(bytes, afterGen + 1, limit), limit, ENDOBJ_WORD)) return { kind: "invalid" };
      return { kind: "ref", ref: `${parsed.value} ${gen.value}` };
    }
    return { kind: "invalid" };
  }
  if (!matchesWord(bytes, afterValue, limit, ENDOBJ_WORD)) return { kind: "invalid" };
  return { kind: "integer", value: sign * parsed.value };
}

function sameValue(left: IndexedValue, right: IndexedValue): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === "integer" && right.kind === "integer") return left.value === right.value;
  if (left.kind === "ref" && right.kind === "ref") return left.ref === right.ref;
  return left.kind === "invalid";
}

function findEndstream(bytes: Uint8Array, start: number): number {
  for (let i = start; i + ENDSTREAM_WORD.length <= bytes.length; i++) {
    const before = bytes[i - 1];
    if (i > 0 && before !== undefined && !isSpace(before) && !isDelimiter(before)) continue;
    if (matchesWord(bytes, i, bytes.length, ENDSTREAM_WORD)) return i + ENDSTREAM_WORD.length;
  }
  return bytes.length;
}

export function createIndirectObjectResolver(bytes: Uint8Array, maxObjects: number): IndirectObjectResolver {
  const index = new Map<string, IndexedValue>();
  let incomplete = false;
  const n = bytes.length;
  let i = 0;
  while (i < n) {
    const b = bytes[i];
    if (b === PERCENT) {
      i = skipComment(bytes, i, n);
      continue;
    }
    if (b === LPAREN) {
      const end = skipLiteral(bytes, i, n);
      if (end < 0) {
        incomplete = true;
        break;
      }
      i = end;
      continue;
    }
    if (b === LT && bytes[i + 1] === LT) {
      i += 2;
      continue;
    }
    if (b === LT) {
      const end = skipHex(bytes, i, n);
      if (end < 0) {
        incomplete = true;
        break;
      }
      i = end;
      continue;
    }
    if (b === 0x73 && (isSpace(bytes[i - 1]) || bytes[i - 1] === GT) && matchesWord(bytes, i, n, STREAM_WORD)) {
      i = findEndstream(bytes, i + STREAM_WORD.length);
      continue;
    }
    if (isDigit(b) && (i === 0 || isSpace(bytes[i - 1]) || isDelimiter(bytes[i - 1]))) {
      const header = parseHeader(bytes, i, n);
      if (header) {
        if (index.size >= maxObjects) incomplete = true;
        else {
          const value = parseValue(bytes, header.valueStart, n);
          const existing = index.get(header.ref);
          index.set(header.ref, existing && !sameValue(existing, value) ? { kind: "invalid" } : value);
        }
        i = header.afterObj;
        continue;
      }
    }
    i += 1;
  }
  return {
    resolveInteger(ref: string): IndirectIntegerResolution {
      if (incomplete) return { kind: "too_complex" };
      const seen = new Set<string>();
      let current = ref;
      for (let depth = 0; depth < MAX_INDIRECT_DEPTH; depth++) {
        if (seen.has(current)) return { kind: "too_complex" };
        seen.add(current);
        const entry = index.get(current);
        if (!entry) return { kind: "missing" };
        if (entry.kind === "integer") return { kind: "ok", value: entry.value };
        if (entry.kind === "ref") {
          current = entry.ref;
          continue;
        }
        return { kind: "too_complex" };
      }
      return { kind: "too_complex" };
    },
  };
}

export function validateObjectRevisions(
  bytes: Uint8Array,
  excluded: readonly { start: number; end: number }[],
  sections: ReadonlySet<number>,
  live: ReadonlyMap<number, number>,
  reject: () => never,
): void {
  const boundaries = [...sections].sort((a, b) => a - b);
  const seen = new Map<number, number>();
  const repeated = new Set<number>();
  let insideObject = false;
  let range = 0;
  let revision = 0;
  let count = 0;
  for (let i = 0; i < bytes.length; ) {
    while (range < excluded.length && (excluded[range]?.end ?? 0) <= i) range++;
    const skip = excluded[range];
    if (skip && skip.start <= i) {
      i = skip.end;
      continue;
    }
    if (bytes[i] === LT && bytes[i + 1] === LT) {
      i += 2;
      continue;
    }
    if (
      insideObject &&
      (isSpace(bytes[i - 1]) || (isDelimiter(bytes[i - 1]) && bytes[i - 1] !== SLASH)) &&
      matchesWord(bytes, i, bytes.length, ENDOBJ_WORD)
    ) {
      insideObject = false;
      i += ENDOBJ_WORD.length;
      continue;
    }
    if (insideObject && (bytes[i] === LPAREN || bytes[i] === LT)) {
      i = bytes[i] === LPAREN ? skipLiteral(bytes, i, bytes.length) : skipHex(bytes, i, bytes.length);
      if (i < 0) reject();
      continue;
    }
    if (bytes[i] === PERCENT) {
      i = skipComment(bytes, i, bytes.length);
      continue;
    }
    if (!isDigit(bytes[i]) || (i > 0 && !isSpace(bytes[i - 1]) && !isDelimiter(bytes[i - 1]))) {
      i++;
      continue;
    }
    const header = parseHeader(bytes, i, bytes.length);
    if (!header) {
      i++;
      continue;
    }
    if (++count > MAX_PHYSICAL_OBJECT_HEADERS) reject();
    while ((boundaries[revision] ?? Infinity) < i) revision++;
    const number = Number.parseInt(header.ref, 10);
    const prior = seen.get(number);
    if (prior !== undefined) {
      if (prior === revision) reject();
      repeated.add(number);
    }
    seen.set(number, revision);
    if (live.get(number) === i) repeated.delete(number);
    insideObject = true;
    i = header.afterObj;
  }
  if (repeated.size) reject();
}
