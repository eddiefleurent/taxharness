export interface PdfTextItem {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  transform?: readonly number[];
}

export type LayoutMode = "strict" | "drop-rotated";

interface LayoutGridOptions {
  lineToleranceRatio?: number;
  fallbackCharWidthRatio?: number;
  minTextChars?: number;
  minTextCharsPerPage?: number;
  maxLineLength?: number;
  maxPageItems?: number;
  maxPageChars?: number;
  mode?: LayoutMode;
}

const LINE_TOLERANCE_RATIO = 0.45;
const FALLBACK_CHAR_WIDTH_RATIO = 0.55;
const MIN_TEXT_CHARS = 40;
const MIN_TEXT_CHARS_PER_PAGE = 10;
const MAX_LINE_LENGTH = 4096;
const MAX_PAGE_ITEMS = 20_000;
const MAX_PAGE_CHARS = 250_000;
const MIN_CHAR_WIDTH = 0.5;
const ADJACENT_GAP_RATIO = 0.15;
const SEPARATOR_GAP_RATIO = 0.25;
const ROTATION_EPSILON = 1e-3;
const PUNCTUATED_FRAGMENT = /[,$€£¥−()]/u;
const DIGIT_RUN = /^\d+$/u;

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

function hasText(item: PdfTextItem): boolean {
  return typeof item.str === "string" && item.str.trim().length > 0;
}

function isRotated(item: PdfTextItem): boolean {
  const transform = item.transform;
  if (!transform) return false;
  return (
    Math.abs(transform[1] ?? 0) > ROTATION_EPSILON ||
    Math.abs(transform[2] ?? 0) > ROTATION_EPSILON ||
    (transform[0] ?? 0) <= 0 ||
    (transform[3] ?? 0) <= 0
  );
}

function unusable(item: PdfTextItem): boolean {
  return ![item.x, item.y, item.width, item.height].every(Number.isFinite) || item.width <= 0 || item.height <= 0;
}

function nonWhitespaceLength(text: string): number {
  let length = 0;
  for (const char of text) if (!/\s/u.test(char)) length++;
  return length;
}

function pageTextLength(items: readonly PdfTextItem[]): number {
  return items.reduce((total, item) => total + (typeof item.str === "string" ? nonWhitespaceLength(item.str) : 0), 0);
}

function visualLines(items: readonly PdfTextItem[], tolerance: number): PdfTextItem[][] {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: PdfTextItem[][] = [];
  let anchor = Number.NaN;
  for (const item of sorted) {
    if (lines.length === 0 || Math.abs(anchor - item.y) > tolerance) {
      lines.push([item]);
      anchor = item.y;
    } else {
      lines.at(-1)?.push(item);
    }
  }
  return lines;
}

function mergesNumber(line: string, text: string): boolean {
  const left = line.trimEnd();
  const right = text.trimStart();
  if (left.length === 0 || right.length === 0) return false;
  const previous = left.at(-1) ?? "";
  const next = right[0] ?? "";
  if (!/[\d)]/.test(previous)) return false;
  if (/[\d$€£¥(+-]/.test(next)) return true;
  const tail = left.match(/\d[\d,]*(?:\.\d*)?\)?$/)?.[0] ?? "";
  return next === "." && tail.includes(".");
}

function sameTextRun(previous: PdfTextItem | undefined, item: PdfTextItem): boolean {
  if (!previous) return false;
  return Math.abs(previous.y - item.y) <= ROTATION_EPSILON && Math.abs(previous.height - item.height) <= ROTATION_EPSILON;
}

function joinsNumericFragments(previous: PdfTextItem | undefined, item: PdfTextItem): boolean {
  if (!previous) return false;
  const from = previous.str.trim();
  const to = item.str.trim();
  if (PUNCTUATED_FRAGMENT.test(from) || PUNCTUATED_FRAGMENT.test(to)) return false;
  return DIGIT_RUN.test(from) && DIGIT_RUN.test(to);
}

function renderLine(
  items: readonly PdfTextItem[],
  minX: number,
  charWidth: number,
  allowJoinedRun: boolean,
  maxLineLength: number,
): string | null {
  const sorted = [...items].sort((a, b) => a.x - b.x);
  let line = "";
  let previousEnd: number | undefined;
  let previous: PdfTextItem | undefined;
  for (const item of sorted) {
    const text = item.str.replace(/[\r\n]+/g, " ");
    if (!text.trim()) continue;
    const gap = previousEnd === undefined ? undefined : item.x - previousEnd;
    if (gap !== undefined && gap < -charWidth * ADJACENT_GAP_RATIO) return null;
    const adjacent = gap !== undefined && gap <= charWidth * ADJACENT_GAP_RATIO;
    const column = Math.max(0, Math.round((item.x - minX) / charWidth));
    if (!Number.isSafeInteger(column) || !(column <= maxLineLength)) return null;
    if (column > line.length && !adjacent) {
      if (!(column + text.length <= maxLineLength)) return null;
      line = line.padEnd(column) + text;
    } else if (line.length === 0) {
      if (!(text.length <= maxLineLength)) return null;
      line = text;
    } else {
      const separated = gap !== undefined && gap > charWidth * SEPARATOR_GAP_RATIO;
      if (separated && !line.endsWith(" ")) line += " ";
      const joinedRun = allowJoinedRun && adjacent && sameTextRun(previous, item) && joinsNumericFragments(previous, item);
      if (!line.endsWith(" ") && mergesNumber(line, text) && !joinedRun) return null;
      if (!(line.length + text.length <= maxLineLength)) return null;
      line += text;
    }
    previousEnd = item.x + item.width;
    previous = item;
  }
  const trimmed = line.trimEnd();
  return trimmed.length <= maxLineLength ? trimmed : null;
}

export function reconstructLayoutPage(items: readonly PdfTextItem[], opts: LayoutGridOptions = {}): string | null {
  const lineToleranceRatio = opts.lineToleranceRatio ?? LINE_TOLERANCE_RATIO;
  const fallbackCharWidthRatio = opts.fallbackCharWidthRatio ?? FALLBACK_CHAR_WIDTH_RATIO;
  const maxLineLength = opts.maxLineLength ?? MAX_LINE_LENGTH;
  const maxPageItems = opts.maxPageItems ?? MAX_PAGE_ITEMS;
  const maxPageChars = opts.maxPageChars ?? MAX_PAGE_CHARS;
  const pageItems = items.filter(hasText);
  if (pageItems.length === 0) return "";
  if (!(pageItems.length <= maxPageItems)) return null;
  const laidOut = pageItems.filter((item) => !isRotated(item));
  if (opts.mode !== "drop-rotated" && laidOut.length !== pageItems.length) return null;
  if (laidOut.length === 0) return null;
  if (laidOut.some(unusable)) return null;
  const medianHeight = Math.max(1, median(laidOut.map((item) => item.height)));
  const tolerance = Math.max(1, lineToleranceRatio * medianHeight);
  const charWidths = laidOut.filter((item) => item.width > 0 && item.str.trim().length > 0).map((item) => item.width / item.str.length);
  const estimated = median(charWidths);
  const charWidth = Math.max(MIN_CHAR_WIDTH, estimated > 0 ? estimated : medianHeight * fallbackCharWidthRatio);
  let minX = Infinity;
  for (const item of laidOut) minX = Math.min(minX, item.x);
  const rendered: string[] = [];
  let totalChars = 0;
  for (const line of visualLines(laidOut, tolerance)) {
    const text = renderLine(line, minX, charWidth, opts.mode === "drop-rotated", maxLineLength);
    if (text === null) return null;
    totalChars += text.length + (rendered.length > 0 ? 1 : 0);
    if (!(totalChars <= maxPageChars)) return null;
    rendered.push(text);
  }
  return rendered.join("\n");
}

export function reconstructLayoutPages(pages: readonly (readonly PdfTextItem[])[], opts: LayoutGridOptions = {}): string[] | null {
  const minTextChars = opts.minTextChars ?? MIN_TEXT_CHARS;
  const minTextCharsPerPage = opts.minTextCharsPerPage ?? MIN_TEXT_CHARS_PER_PAGE;
  if (pages.length === 0) return null;
  const lengths = pages.map(pageTextLength);
  const total = lengths.reduce((sum, length) => sum + length, 0);
  if (total < minTextChars || total / pages.length < minTextCharsPerPage) return null;
  const rendered: string[] = [];
  for (const page of pages) {
    const text = reconstructLayoutPage(page, opts);
    if (text === null) return null;
    rendered.push(text);
  }
  return rendered;
}
