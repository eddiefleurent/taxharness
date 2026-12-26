import { isPdfDelimiter, isPdfSpace, SLASH, skipComment, skipLiteralString } from "./pdf-preflight-lexer.js";

const [PERCENT, LPAREN, LT, GT, LBRACKET, RBRACKET, TILDE] = [0x25, 0x28, 0x3c, 0x3e, 0x5b, 0x5d, 0x7e];
const [SPACE, LF, CR, UPPER_B, UPPER_D, UPPER_E, UPPER_I, LOWER_O] = [0x20, 0x0a, 0x0d, 0x42, 0x44, 0x45, 0x49, 0x6f];
const MAX_CONTAINER_DEPTH = 256;
const MAX_LITERAL_WORD_LEN = 64;
const EI_LOOKAHEAD_BYTES = 15;
const LITERAL_WORD = /^(?:[+-]?(?:\d+\.?\d*|\.\d+)|true|false|null)$/;
const HEX_DIGIT = /^[\dA-Fa-f]$/;
const OPERAND_FREE_OPERATORS = new Set(["q", "Q", "BT", "ET", "BI", "EMC", "n"]);

type TokenKind = "eof" | "name" | "string" | "word" | "open" | "close" | "other";
type Ambiguous = () => never;

export function canonicalPdfName(raw: string): string {
  if (!raw.includes("#")) return raw;
  const out: string[] = [];
  for (const ch of raw) {
    out.push(ch);
    while (out.length >= 3 && out.at(-3) === "#" && HEX_DIGIT.test(out.at(-2) ?? "") && HEX_DIGIT.test(out.at(-1) ?? "")) {
      const [, hi, lo] = out.splice(-3);
      out.push(String.fromCharCode(Number.parseInt(`${hi}${lo}`, 16)));
    }
  }
  return out.join("");
}

class ContentCursor {
  kind: TokenKind = "eof";
  isDict = false;
  start = 0;
  constructor(
    readonly bytes: Uint8Array,
    public pos: number,
  ) {}

  next(): TokenKind {
    const { bytes } = this;
    let i = this.pos;
    while (i < bytes.length) {
      const b = bytes[i] ?? 0;
      if (isPdfSpace(b)) i += 1;
      else if (b === PERCENT) i = skipComment(bytes, i, bytes.length);
      else break;
    }
    this.start = i;
    this.kind = this.classify(i);
    return this.kind;
  }

  text(): string {
    let out = "";
    for (let i = this.start; i < this.pos; i++) out += String.fromCharCode(this.bytes[i] ?? 0);
    return out;
  }

  private classify(i: number): TokenKind {
    const { bytes } = this;
    this.pos = i + 1;
    if (i >= bytes.length) {
      this.pos = bytes.length;
      return "eof";
    }
    const b = bytes[i] ?? 0;
    const doubled = bytes[i + 1] === b;
    if (b === LPAREN) {
      const end = skipLiteralString(bytes, i, bytes.length);
      this.pos = end < 0 ? bytes.length : end;
      return "string";
    }
    if (b === LT && !doubled) {
      const end = bytes.indexOf(GT, i + 1);
      this.pos = end < 0 ? bytes.length : end + 1;
      return "string";
    }
    if (b === LBRACKET || b === RBRACKET || ((b === LT || b === GT) && doubled)) {
      this.isDict = b === LT || b === GT;
      if (this.isDict) this.pos = i + 2;
      return b === LT || b === LBRACKET ? "open" : "close";
    }
    if (b !== SLASH && isPdfDelimiter(b)) return "other";
    while (this.pos < bytes.length) {
      const ch = bytes[this.pos] ?? 0;
      if (isPdfSpace(ch) || isPdfDelimiter(ch)) break;
      this.pos += 1;
    }
    return b === SLASH ? "name" : "word";
  }
}

class ContainerTracker {
  valid = true;
  private readonly frames: Array<{ isDict: boolean; items: number }> = [];
  constructor(private readonly onAmbiguous: Ambiguous) {}

  get depth(): number {
    return this.frames.length;
  }

  get awaitsKey(): boolean {
    const frame = this.frames.at(-1);
    return frame === undefined || !frame.isDict || frame.items % 2 === 0;
  }

  accept(cursor: ContentCursor): void {
    if (cursor.kind === "close") {
      const closesCleanly = this.awaitsKey && this.frames.pop()?.isDict === cursor.isDict;
      if (!closesCleanly) this.valid = false;
      return;
    }
    const frame = this.frames.at(-1);
    if (frame) {
      if (frame.isDict && frame.items % 2 === 0 && cursor.kind !== "name") this.valid = false;
      if (cursor.kind === "other" || (cursor.kind === "word" && !isLiteralWord(cursor))) this.valid = false;
      frame.items += 1;
    }
    if (cursor.kind === "open") this.open(cursor.isDict);
  }

  open(isDict: boolean): void {
    if (this.frames.length >= MAX_CONTAINER_DEPTH) this.onAmbiguous();
    this.frames.push({ isDict, items: 0 });
  }
}

function isLiteralWord(cursor: ContentCursor): boolean {
  return cursor.pos - cursor.start <= MAX_LITERAL_WORD_LEN && LITERAL_WORD.test(cursor.text());
}

function countPair(bytes: Uint8Array, start: number, end: number, first: number, second: number): number {
  let count = 0;
  for (let i = start; i + 1 < end; i++) if (bytes[i] === first && bytes[i + 1] === second) count += 1;
  return count;
}

const isEiTerminator = (b: number | undefined): boolean => b === undefined || b === SPACE || b === LF || b === CR;

function findEi(bytes: Uint8Array, from: number, terminated: boolean): number {
  for (let i = bytes.indexOf(UPPER_E, from); i >= 0; i = bytes.indexOf(UPPER_E, i + 1)) {
    if (bytes[i + 1] === UPPER_I && (!terminated || isEiTerminator(bytes[i + 2]))) return i;
  }
  return -1;
}

function isOnlySpace(bytes: Uint8Array, from: number, to: number): boolean {
  for (let i = from; i < to; i++) if (!isPdfSpace(bytes[i] ?? 0)) return false;
  return from <= to;
}

function isDefiniteEi(bytes: Uint8Array, dataStart: number, ei: number): boolean {
  if (ei > dataStart && !isPdfSpace(bytes[ei - 1] ?? 0)) return false;
  const from = ei + 3;
  const window = bytes.subarray(from, from + EI_LOOKAHEAD_BYTES);
  if (window.length === 0) return true;
  if (!window.every((b) => b === LF || b === CR || (b >= SPACE && b <= 0x7f))) return false;
  const cursor = new ContentCursor(window, 0);
  if (cursor.next() !== "word" || !OPERAND_FREE_OPERATORS.has(cursor.text())) return false;
  return cursor.pos < window.length || from + window.length === bytes.length;
}

function readInlineImageHeader(cursor: ContentCursor, onAmbiguous: Ambiguous): Set<string> {
  const names = new Set<string>();
  const containers = new ContainerTracker(onAmbiguous);
  containers.open(true);
  while (cursor.next() !== "eof") {
    const { bytes, start, pos } = cursor;
    const isId = cursor.kind === "word" && pos - start === 2 && bytes[start] === UPPER_I && bytes[start + 1] === UPPER_D;
    if (isId && containers.depth === 1 && containers.awaitsKey) {
      if (pos >= bytes.length || !isPdfSpace(bytes[pos] ?? 0)) onAmbiguous();
      cursor.pos = pos + 1;
      return names;
    }
    containers.accept(cursor);
    if (!containers.valid || containers.depth === 0) onAmbiguous();
    if (cursor.kind === "name") names.add(canonicalPdfName(cursor.text().slice(1)));
  }
  onAmbiguous();
}

function findInlineImageEnd(bytes: Uint8Array, dataStart: number, names: ReadonlySet<string>, onAmbiguous: Ambiguous): number {
  const ei = findEi(bytes, dataStart, true);
  if (ei < 0) onAmbiguous();
  if (names.has("DCT") || names.has("DCTDecode")) {
    if (findEi(bytes, dataStart, false) !== ei || findEi(bytes, ei + 2, false) >= 0) onAmbiguous();
  }
  if (names.has("AHx") || names.has("ASCIIHexDecode")) {
    const eod = bytes.indexOf(GT, dataStart);
    if (eod < 0 || !isOnlySpace(bytes, eod + 1, ei)) onAmbiguous();
  }
  if (names.has("A85") || names.has("ASCII85Decode")) {
    const eod = bytes.indexOf(TILDE, dataStart);
    if (eod < 0 || bytes[eod + 1] !== GT || !isOnlySpace(bytes, eod + 2, ei)) onAmbiguous();
  }
  return ei;
}

export function scanContentDoCalls(bytes: Uint8Array, onAmbiguous: Ambiguous): Map<string, number> {
  const calls = new Map<string, number>();
  const unusedNames = new Map<string, number>();
  const inlineEnds = new Set<number>();
  const containers = new ContainerTracker(onAmbiguous);
  const cursor = new ContentCursor(bytes, 0);
  let uncertainFrom = -1;
  let detachedDoCount = 0;
  let adjacentName: string | null = null;
  while (cursor.next() !== "eof") {
    const { start, pos } = cursor;
    const previousName: string | null = adjacentName;
    adjacentName = null;
    if (cursor.kind === "word") {
      if (countPair(bytes, start, pos, UPPER_B, UPPER_I) > 0) {
        if (pos - start !== 2 || containers.depth > 0 || !containers.valid) onAmbiguous();
        const names = readInlineImageHeader(cursor, onAmbiguous);
        const ei = findInlineImageEnd(bytes, cursor.pos, names, onAmbiguous);
        if (uncertainFrom < 0 && !isDefiniteEi(bytes, cursor.pos, ei)) uncertainFrom = ei;
        inlineEnds.add(ei);
        cursor.pos = Math.min(bytes.length, ei + 3);
        continue;
      }
      const doCount = countPair(bytes, start, pos, UPPER_D, LOWER_O);
      if (doCount === 1 && pos - start === 2 && previousName !== null) {
        calls.set(previousName, (calls.get(previousName) ?? 0) + 1);
        unusedNames.set(previousName, (unusedNames.get(previousName) ?? 1) - 1);
      } else detachedDoCount += doCount;
    } else if (cursor.kind === "name") {
      adjacentName = canonicalPdfName(cursor.text().slice(1));
      unusedNames.set(adjacentName, (unusedNames.get(adjacentName) ?? 0) + 1);
    }
    containers.accept(cursor);
  }
  for (let ei = uncertainFrom; ei >= 0; ei = findEi(bytes, ei + 2, true)) if (!inlineEnds.has(ei)) onAmbiguous();
  for (const [name, unused] of unusedNames) {
    const possible = Math.min(unused, detachedDoCount);
    if (possible > 0) calls.set(name, (calls.get(name) ?? 0) + possible);
  }
  return calls;
}
