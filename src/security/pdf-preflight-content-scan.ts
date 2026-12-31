import { isPdfDelimiter, isPdfSpace, SLASH, skipComment, skipLiteralString } from "./pdf-preflight-lexer.js";

const [PERCENT, LPAREN, RPAREN, LT, GT, LBRACKET, BACKSLASH, RBRACKET, TILDE] = [0x25, 0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5c, 0x5d, 0x7e];
const [SPACE, LF, CR, UPPER_B, UPPER_D, UPPER_E, UPPER_I, LOWER_O] = [0x20, 0x0a, 0x0d, 0x42, 0x44, 0x45, 0x49, 0x6f];
const MAX_CONTAINER_DEPTH = 256;
const MAX_LITERAL_WORD_LEN = 64;
const EI_LOOKAHEAD_BYTES = 15;
const NUMBER_WORD = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
const LITERAL_WORD = /^(?:[+-]?(?:\d+\.?\d*|\.\d+)|true|false|null)$/;
const HEX_DIGIT = /^[\dA-Fa-f]$/;
const OPERAND_FREE_OPERATORS = new Set(["q", "Q", "BT", "ET", "BI", "EMC", "n"]);

type TokenKind = "eof" | "name" | "string" | "word" | "open" | "close" | "other";
type Ambiguous = () => never;

export interface ContentScanResult {
  doCalls: Map<string, number>;
  fontDraws: Map<string, Uint32Array>;
  unknownFontDraws: number;
  ambiguousText: boolean;
}

type TopOperand =
  | { kind: "name"; name: string }
  | { kind: "number" }
  | { kind: "string"; start: number; end: number }
  | { kind: "array"; strings: number[]; invalid: boolean }
  | { kind: "other" };

const ESCAPE_MAP: Readonly<Record<number, number>> = { 110: LF, 114: CR, 116: 9, 98: 8, 102: 12 };
const hasTextOperator = (w: string): boolean => w.includes("Tj") || w.includes("TJ") || w.includes("'") || w.includes('"');
const hexNibble = (b: number): number =>
  b >= 0x30 && b <= 0x39 ? b - 0x30 : b >= 0x41 && b <= 0x46 ? b - 0x37 : b >= 0x61 && b <= 0x66 ? b - 0x57 : -1;

function decodePdfLiteralString(bytes: Uint8Array, start: number, end: number): Uint8Array | null {
  if (end - start < 2 || bytes[start] !== LPAREN) return null;
  const out: number[] = [];
  let depth = 1;
  for (let i = start + 1; i < end; i++) {
    const b = bytes[i] ?? 0;
    if (b === BACKSLASH) {
      if (++i >= end) return null;
      const esc = bytes[i] ?? 0;
      const mapped = ESCAPE_MAP[esc];
      if (mapped !== undefined) out.push(mapped);
      else if (esc === CR) {
        if (i + 1 < end && bytes[i + 1] === LF) i += 1;
      } else if (esc >= 0x30 && esc <= 0x37) {
        let val = esc - 0x30;
        for (let k = 0; k < 2 && i + 1 < end; k++) {
          const next = bytes[i + 1] ?? 0;
          if (next < 0x30 || next > 0x37) break;
          val = (val << 3) | (next - 0x30);
          i += 1;
        }
        out.push(val & 0xff);
      } else if (esc !== LF) out.push(esc);
    } else if (b === LPAREN) {
      depth += 1;
      out.push(b);
    } else if (b === RPAREN) {
      if (--depth === 0) return i === end - 1 ? new Uint8Array(out) : null;
      out.push(b);
    } else if (b === CR) {
      if (i + 1 < end && bytes[i + 1] === LF) i += 1;
      out.push(LF);
    } else out.push(b);
  }
  return null;
}

function decodePdfHexString(bytes: Uint8Array, start: number, end: number): Uint8Array | null {
  if (end - start < 2 || bytes[start] !== LT || bytes[end - 1] !== GT) return null;
  const out: number[] = [];
  let hi = -1;
  for (let i = start + 1; i < end - 1; i++) {
    const b = bytes[i] ?? 0;
    if (isPdfSpace(b)) continue;
    const n = hexNibble(b);
    if (n < 0) return null;
    if (hi < 0) hi = n;
    else [out[out.length], hi] = [(hi << 4) | n, -1];
  }
  if (hi >= 0) out.push(hi << 4);
  return new Uint8Array(out);
}

function decodePdfString(bytes: Uint8Array, start: number, end: number): Uint8Array | null {
  return bytes[start] === LPAREN
    ? decodePdfLiteralString(bytes, start, end)
    : bytes[start] === LT
      ? decodePdfHexString(bytes, start, end)
      : null;
}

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

function isNumberWord(cursor: ContentCursor): boolean {
  return cursor.pos - cursor.start <= MAX_LITERAL_WORD_LEN && NUMBER_WORD.test(cursor.text());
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

export function scanContentOperations(bytes: Uint8Array, onAmbiguous: Ambiguous): ContentScanResult {
  const doCalls = new Map<string, number>();
  const unusedNames = new Map<string, number>();
  const inlineEnds = new Set<number>();
  const fontDraws = new Map<string, Uint32Array>();
  const fontStack: Array<string | null> = [];
  const operands: TopOperand[] = [];
  const containers = new ContainerTracker(onAmbiguous);
  const cursor = new ContentCursor(bytes, 0);
  let [uncertainFrom, detachedDoCount, unknownFontDraws, overflowDepth] = [-1, 0, 0, 0];
  let [adjacentName, currentFont]: [string | null, string | null] = [null, null];
  let [ambiguousText, inTopArray, arrayInvalid] = [false, false, false];
  let arrayStrings: number[] = [];

  const pushOperand = (op: TopOperand) => {
    if (operands.length >= 4) operands.shift();
    operands.push(op);
  };
  const recordString = (sStart: number, sEnd: number) => {
    const decoded = decodePdfString(bytes, sStart, sEnd);
    if (!decoded) {
      ambiguousText = true;
      return;
    }
    if (currentFont === null) {
      unknownFontDraws += decoded.byteLength;
      return;
    }
    const counts = fontDraws.get(currentFont) ?? new Uint32Array(256);
    if (!fontDraws.has(currentFont)) fontDraws.set(currentFont, counts);
    for (let i = 0; i < decoded.byteLength; i++) counts[decoded[i] ?? 0] = (counts[decoded[i] ?? 0] ?? 0) + 1;
  };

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
        operands.length = 0;
        continue;
      }
      const doCount = countPair(bytes, start, pos, UPPER_D, LOWER_O);
      if (doCount === 1 && pos - start === 2 && previousName !== null) {
        doCalls.set(previousName, (doCalls.get(previousName) ?? 0) + 1);
        unusedNames.set(previousName, (unusedNames.get(previousName) ?? 1) - 1);
      } else detachedDoCount += doCount;
    } else if (cursor.kind === "name") {
      adjacentName = canonicalPdfName(cursor.text().slice(1));
      unusedNames.set(adjacentName, (unusedNames.get(adjacentName) ?? 0) + 1);
    }

    if (inTopArray) {
      if (containers.depth === 1) {
        if (cursor.kind === "close" && !cursor.isDict) {
          inTopArray = false;
          pushOperand({ kind: "array", strings: arrayStrings, invalid: arrayInvalid });
        } else if (cursor.kind === "string") arrayStrings.push(start, pos);
        else if (!(cursor.kind === "word" && isNumberWord(cursor))) {
          arrayInvalid = true;
          if (cursor.kind === "close") inTopArray = false;
        }
      } else arrayInvalid = true;
      if (cursor.kind === "word" && hasTextOperator(cursor.text())) ambiguousText = true;
    } else if (containers.depth === 0 && containers.valid) {
      if (cursor.kind === "open") {
        if (!cursor.isDict) [inTopArray, arrayStrings, arrayInvalid] = [true, [], false];
        else pushOperand({ kind: "other" });
      } else if (cursor.kind === "name" && adjacentName !== null) pushOperand({ kind: "name", name: adjacentName });
      else if (cursor.kind === "string") pushOperand({ kind: "string", start, end: pos });
      else if (cursor.kind === "word") {
        if (isNumberWord(cursor)) pushOperand({ kind: "number" });
        else if (isLiteralWord(cursor)) pushOperand({ kind: "other" });
        else {
          const word = cursor.text();
          if (word === "q") {
            if (fontStack.length < MAX_CONTAINER_DEPTH) fontStack.push(currentFont);
            else overflowDepth += 1;
          } else if (word === "Q") {
            if (overflowDepth > 0) [overflowDepth, currentFont] = [overflowDepth - 1, null];
            else currentFont = fontStack.length > 0 ? (fontStack.pop() ?? null) : null;
          } else if (word === "Tf") {
            const [fontOp, sizeOp] = [operands.at(-2), operands.at(-1)];
            currentFont = fontOp?.kind === "name" && sizeOp?.kind === "number" ? fontOp.name : null;
          } else if (word === "Tj" || word === "'") {
            const last = operands.at(-1);
            if (last?.kind === "string") recordString(last.start, last.end);
            else ambiguousText = true;
          } else if (word === '"') {
            const [aw, ac, str] = [operands.at(-3), operands.at(-2), operands.at(-1)];
            if (aw?.kind === "number" && ac?.kind === "number" && str?.kind === "string") recordString(str.start, str.end);
            else ambiguousText = true;
          } else if (word === "TJ") {
            const last = operands.at(-1);
            if (last?.kind === "array" && !last.invalid) {
              for (let i = 0; i < last.strings.length; i += 2) recordString(last.strings[i] ?? 0, last.strings[i + 1] ?? 0);
            } else ambiguousText = true;
          } else if (hasTextOperator(word)) ambiguousText = true;
          else if (word.includes("Tf")) currentFont = null;
          operands.length = 0;
        }
      } else if (cursor.kind === "other") pushOperand({ kind: "other" });
    } else if (cursor.kind === "word" && hasTextOperator(cursor.text())) ambiguousText = true;
    containers.accept(cursor);
  }
  for (let ei = uncertainFrom; ei >= 0; ei = findEi(bytes, ei + 2, true)) if (!inlineEnds.has(ei)) onAmbiguous();
  for (const [name, unused] of unusedNames) {
    const possible = Math.min(unused, detachedDoCount);
    if (possible > 0) doCalls.set(name, (doCalls.get(name) ?? 0) + possible);
  }
  return { doCalls, fontDraws, unknownFontDraws, ambiguousText };
}
