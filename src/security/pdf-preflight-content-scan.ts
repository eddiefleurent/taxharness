import {
  type Ambiguous,
  ContainerTracker,
  ContentCursor,
  canonicalPdfName,
  decodePdfString,
  isLiteralWord,
  isNumberWord,
  MAX_CONTAINER_DEPTH,
} from "./pdf-preflight-content-strings.js";
import { isPdfSpace } from "./pdf-preflight-lexer.js";

export { canonicalPdfName };

const [GT, TILDE] = [0x3e, 0x7e];
const [SPACE, LF, CR, UPPER_B, UPPER_D, UPPER_E, UPPER_I, LOWER_O] = [0x20, 0x0a, 0x0d, 0x42, 0x44, 0x45, 0x49, 0x6f];
const EI_LOOKAHEAD_BYTES = 15;
const OPERAND_FREE_OPERATORS = new Set(["q", "Q", "BT", "ET", "BI", "EMC", "n"]);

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

const hasTextOperator = (w: string): boolean => w.includes("Tj") || w.includes("TJ") || w.includes("'") || w.includes('"');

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
