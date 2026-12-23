import type { PDFFont } from "pdf-lib";

const EM_UNIT_SIZE = 1000;

interface FontWidthMetrics {
  charWidth: (code: number) => number;
  pairAdvance: (prevCode: number, currCode: number) => number;
}

const fontMetricsCache = new WeakMap<PDFFont, FontWidthMetrics>();

export function isWhitespaceCode(code: number): boolean {
  return code === 32 || (code >= 9 && code <= 13) || code === 0xa0;
}

export function getFontMetrics(font: PDFFont): FontWidthMetrics {
  let cached = fontMetricsCache.get(font);
  if (cached) return cached;

  const charWidths = new Map<number, number>();
  const pairAdvances = new Map<number, number>();

  const charWidth = (code: number): number => {
    let width = charWidths.get(code);
    if (width === undefined) {
      width = font.widthOfTextAtSize(String.fromCharCode(code), EM_UNIT_SIZE);
      charWidths.set(code, width);
    }
    return width;
  };

  const pairAdvance = (prevCode: number, currCode: number): number => {
    const key = prevCode * 0x10000 + currCode;
    let advance = pairAdvances.get(key);
    if (advance === undefined) {
      advance = font.widthOfTextAtSize(String.fromCharCode(prevCode, currCode), EM_UNIT_SIZE) - charWidth(prevCode);
      pairAdvances.set(key, advance);
    }
    return advance;
  };

  cached = { charWidth, pairAdvance };
  fontMetricsCache.set(font, cached);
  return cached;
}

function measureTextWidth1000(text: string, metrics: FontWidthMetrics): number {
  if (text.length === 0) return 0;
  let units = metrics.charWidth(text.charCodeAt(0));
  for (let i = 1; i < text.length; i++) {
    units += metrics.pairAdvance(text.charCodeAt(i - 1), text.charCodeAt(i));
  }
  return units;
}

export function measureTextWidth(text: string, font: PDFFont, fontSize: number): number {
  if (text.length === 0 || fontSize <= 0) return 0;
  return measureTextWidth1000(text, getFontMetrics(font)) * (fontSize / EM_UNIT_SIZE);
}

export function fitsSingleLineStrict(singleLine: string, metrics: FontWidthMetrics, fontSize: number, maxWidth: number): boolean {
  if (singleLine.length === 0) return true;
  let units = metrics.charWidth(singleLine.charCodeAt(0));
  if (units * (fontSize / EM_UNIT_SIZE) >= maxWidth) return false;
  for (let i = 1; i < singleLine.length; i++) {
    units += metrics.pairAdvance(singleLine.charCodeAt(i - 1), singleLine.charCodeAt(i));
    if (units * (fontSize / EM_UNIT_SIZE) >= maxWidth) return false;
  }
  return true;
}

export function fitsParagraphWithinLines(
  paragraph: string,
  metrics: FontWidthMetrics,
  fontSize: number,
  innerWidth: number,
  remainingLines: number,
): number {
  if (paragraph.length === 0) {
    return remainingLines >= 1 ? 1 : -1;
  }
  let linesUsed = 0;
  let lineStart = 0;
  while (lineStart < paragraph.length) {
    linesUsed += 1;
    if (linesUsed > remainingLines) return -1;

    let lineUnits = 0;
    let lastValidSplit = -1;
    let overflowed = false;

    for (let i = lineStart; i < paragraph.length; i++) {
      const code = paragraph.charCodeAt(i);
      if (i > lineStart && isWhitespaceCode(code) && lineUnits * (fontSize / EM_UNIT_SIZE) < innerWidth) {
        lastValidSplit = i;
      }
      lineUnits += i === lineStart ? metrics.charWidth(code) : metrics.pairAdvance(paragraph.charCodeAt(i - 1), code);
      if (lineUnits * (fontSize / EM_UNIT_SIZE) >= innerWidth) {
        overflowed = true;
        break;
      }
    }

    if (!overflowed) break;
    if (lastValidSplit <= lineStart) return -1;

    lineStart = lastValidSplit;
    while (lineStart < paragraph.length && isWhitespaceCode(paragraph.charCodeAt(lineStart))) {
      lineStart += 1;
    }
  }
  return linesUsed;
}

export function truncateLineLinear(
  singleLine: string,
  metrics: FontWidthMetrics,
  fontSize: number,
  maxWidth: number,
  options: { strict: boolean; ellipsis?: string; maxLength?: number; fallbackWithoutEllipsis?: boolean },
): string {
  const fits = (units: number) =>
    options.strict ? units * (fontSize / EM_UNIT_SIZE) < maxWidth : units * (fontSize / EM_UNIT_SIZE) <= maxWidth;
  const ellipsis = options.ellipsis ?? "";
  const ellipsisUnits = measureTextWidth1000(ellipsis, metrics);

  if (ellipsis.length === 0 || !fits(ellipsisUnits)) {
    if (ellipsis.length > 0 && !options.fallbackWithoutEllipsis) {
      return "";
    }
    const limit = options.maxLength === undefined ? singleLine.length : Math.min(singleLine.length, options.maxLength);
    let units = 0;
    let bestEnd = 0;
    for (let i = 0; i < limit; i++) {
      const code = singleLine.charCodeAt(i);
      units += i === 0 ? metrics.charWidth(code) : metrics.pairAdvance(singleLine.charCodeAt(i - 1), code);
      if (fits(units)) {
        bestEnd = i + 1;
      } else {
        break;
      }
    }
    return singleLine.slice(0, bestEnd).trimEnd();
  }

  const ellipsisFirstCode = ellipsis.charCodeAt(0);
  const ellipsisTailUnits = ellipsisUnits - metrics.charWidth(ellipsisFirstCode);
  const maxPrefix = options.maxLength === undefined ? singleLine.length : Math.min(singleLine.length, options.maxLength - ellipsis.length);
  let units = 0;
  let bestEnd = 0;
  for (let i = 0; i < maxPrefix; i++) {
    const code = singleLine.charCodeAt(i);
    units += i === 0 ? metrics.charWidth(code) : metrics.pairAdvance(singleLine.charCodeAt(i - 1), code);
    if (!isWhitespaceCode(code)) {
      const candidateUnits = units + metrics.pairAdvance(code, ellipsisFirstCode) + ellipsisTailUnits;
      if (fits(candidateUnits)) {
        bestEnd = i + 1;
      }
    }
    if (!fits(units)) {
      break;
    }
  }
  return `${singleLine.slice(0, bestEnd).trimEnd()}${ellipsis}`;
}
