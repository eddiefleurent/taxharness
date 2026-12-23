import { breakTextIntoLines, type PDFFont } from "pdf-lib";
import { getFontMetrics, isWhitespaceCode, measureTextWidth, truncateLineLinear } from "./pdf-font-metrics.js";
import { sanitizeTextForPdfFont } from "./pdf-text-fit.js";

function normalizeMathSymbols(text: string): string {
  return text
    .replace(/\u2265/g, ">=")
    .replace(/\u2264/g, "<=")
    .replace(/\u2260/g, "!=");
}

export function sanitizePdfText(text: string, font: PDFFont): string {
  return sanitizeTextForPdfFont(normalizeMathSymbols(text), font).text;
}

export function truncatePdfTextToWidth(text: string, font: PDFFont, fontSize: number, maxWidth: number, ellipsis = "..."): string {
  if (maxWidth <= 0 || fontSize <= 0) return "";
  const safeText = sanitizePdfText(text, font).replace(/\r\n|\r|\n/g, " ");
  if (safeText.length === 0) return "";

  const metrics = getFontMetrics(font);
  if (measureTextWidth(safeText, font, fontSize) <= maxWidth) return safeText;

  return truncateLineLinear(safeText, metrics, fontSize, maxWidth, {
    strict: false,
    ellipsis: sanitizePdfText(ellipsis, font),
    fallbackWithoutEllipsis: true,
  });
}

function splitOverlongLine(line: string, font: PDFFont, fontSize: number, maxWidth: number): string[] {
  if (line.length === 0) return [line];
  const metrics = getFontMetrics(font);
  const parts: string[] = [];
  let start = 0;

  while (start < line.length) {
    let units = 0;
    let splitAt = line.length;
    for (let i = start; i < line.length; i++) {
      const code = line.charCodeAt(i);
      const nextUnits = i === start ? metrics.charWidth(code) : units + metrics.pairAdvance(line.charCodeAt(i - 1), code);
      if (i > start && nextUnits * (fontSize / 1000) > maxWidth) {
        splitAt = i;
        break;
      }
      units = nextUnits;
    }
    parts.push(line.slice(start, splitAt));
    start = splitAt;
    while (start < line.length && isWhitespaceCode(line.charCodeAt(start))) {
      start += 1;
    }
  }

  return parts;
}

export function wrapPdfTextLines(text: string, font: PDFFont, fontSize: number, maxWidth: number): string[] {
  if (maxWidth <= 0 || fontSize <= 0) return [];
  const safeText = sanitizePdfText(text, font);
  if (safeText.length === 0) return [];

  const measure = (line: string) => measureTextWidth(line, font, fontSize);
  const paragraphs = safeText.split(/\r\n|\r|\n/);
  const result: string[] = [];

  for (const paragraph of paragraphs) {
    if (paragraph.length === 0) {
      result.push("");
      continue;
    }
    const wrapped = breakTextIntoLines(paragraph, [" "], maxWidth, measure);
    for (const line of wrapped) {
      for (const part of splitOverlongLine(line, font, fontSize, maxWidth)) result.push(part);
    }
  }

  return result;
}
