import { isPdfDelimiter, isPdfSpace, LBRACKET, RBRACKET, SLASH, skipComment, skipLiteralString } from "./pdf-preflight-lexer.js";

const [PERCENT, LPAREN, RPAREN, LT, GT, BACKSLASH] = [0x25, 0x28, 0x29, 0x3c, 0x3e, 0x5c];
const [LF, CR] = [0x0a, 0x0d];
export const MAX_CONTAINER_DEPTH = 256;
const MAX_LITERAL_WORD_LEN = 64;
const NUMBER_WORD = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
const LITERAL_WORD = /^(?:[+-]?(?:\d+\.?\d*|\.\d+)|true|false|null)$/;
const HEX_DIGIT = /^[\dA-Fa-f]$/;

type TokenKind = "eof" | "name" | "string" | "word" | "open" | "close" | "other";
export type Ambiguous = () => never;

const ESCAPE_MAP: Readonly<Record<number, number>> = { 110: LF, 114: CR, 116: 9, 98: 8, 102: 12 };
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

export function decodePdfString(bytes: Uint8Array, start: number, end: number): Uint8Array | null {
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

export class ContentCursor {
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

export class ContainerTracker {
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

export function isNumberWord(cursor: ContentCursor): boolean {
  return cursor.pos - cursor.start <= MAX_LITERAL_WORD_LEN && NUMBER_WORD.test(cursor.text());
}

export function isLiteralWord(cursor: ContentCursor): boolean {
  return cursor.pos - cursor.start <= MAX_LITERAL_WORD_LEN && LITERAL_WORD.test(cursor.text());
}
