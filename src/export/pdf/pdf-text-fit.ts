import type { PDFFont, PDFTextField, PDFWidgetAnnotation } from "pdf-lib";
import { normalizePdfText } from "../field-format.js";
import { fitsParagraphWithinLines, fitsSingleLineStrict, getFontMetrics, truncateLineLinear } from "./pdf-font-metrics.js";

const DEFAULT_FONT_SIZE = 8;
const DEFAULT_DA = `/Helv ${DEFAULT_FONT_SIZE} Tf 0 g`;
const MIN_FONT_SIZE = 5.0;
const FONT_SIZE_STEP = 0.5;
const SINGLELINE_HEIGHT_FACTOR = 1.15;
const MULTILINE_LINE_HEIGHT_FACTOR = 1.2;
const TF_OPERATOR_SOURCE = String.raw`(\/\S+\s+)(\d+(?:\.\d+)?)(\s+Tf)`;
const TF_TEST_RE = new RegExp(TF_OPERATOR_SOURCE);
const NUMERIC_AMOUNT_RE = /^(?:\((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})?\)|-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})?)$/;

const fontCharSetCache = new WeakMap<PDFFont, Set<number>>();

export interface FitTextResult {
  truncated: boolean;
  numericTruncation: boolean;
  replacedUnsupported: boolean;
  zeroSizeWidget: boolean;
}

interface FitTextOptions {
  numeric?: boolean;
}

export function isNumericAmountText(text: string): boolean {
  return NUMERIC_AMOUNT_RE.test(text.trim());
}

interface SanitizedPdfText {
  text: string;
  replacedUnsupported: boolean;
}

function getSupportedCodePoints(font: PDFFont): Set<number> {
  let cached = fontCharSetCache.get(font);
  if (!cached) {
    cached = new Set(font.getCharacterSet());
    fontCharSetCache.set(font, cached);
  }
  return cached;
}

export function sanitizeTextForPdfFont(text: string, font: PDFFont): SanitizedPdfText {
  const normalized = normalizePdfText(text);

  const supported = getSupportedCodePoints(font);
  let out = "";
  let replacedUnsupported = false;

  for (const ch of normalized) {
    if (ch === "\n" || ch === "\r") {
      out += ch;
      continue;
    }
    const cp = ch.codePointAt(0);
    if (cp !== undefined && supported.has(cp)) {
      out += ch;
    } else {
      out += "?";
      replacedUnsupported = true;
    }
  }

  return { text: out, replacedUnsupported };
}

function getLastTfMatch(da: string | undefined): RegExpMatchArray | undefined {
  if (!da) return undefined;
  const matches = Array.from(da.matchAll(new RegExp(TF_OPERATOR_SOURCE, "g")));
  return matches[matches.length - 1];
}

function hasTfOperator(da: string | undefined): da is string {
  return Boolean(da && TF_TEST_RE.test(da));
}

function parseTfFontSize(da: string | undefined): number | undefined {
  const last = getLastTfMatch(da);
  if (!last) return undefined;
  const rawSize = last[2];
  if (rawSize === undefined) return undefined;
  const parsed = Number.parseFloat(rawSize);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function replaceLastTfSize(da: string, fontSize: number, fallbackFontPrefix = "/Helv "): string {
  const last = getLastTfMatch(da);
  if (!last || last.index === undefined) {
    return `${da.trim()} ${fallbackFontPrefix}${fontSize} Tf`.trim();
  }
  const start = last.index;
  const end = start + last[0].length;
  return `${da.slice(0, start)}${last[1]}${fontSize}${last[3]}${da.slice(end)}`;
}

export function parseDefaultFontSize(field: PDFTextField, widget?: PDFWidgetAnnotation): number {
  const targetWidget = widget ?? field.acroField.getWidgets()[0];
  return (
    parseTfFontSize(targetWidget?.getDefaultAppearance()) ?? parseTfFontSize(field.acroField.getDefaultAppearance()) ?? DEFAULT_FONT_SIZE
  );
}

function ensureDefaultAppearance(field: PDFTextField): void {
  const fieldDa = field.acroField.getDefaultAppearance();
  const hasWidgetDa = field.acroField.getWidgets().some((w) => Boolean(w.getDefaultAppearance()));
  if (!fieldDa && !hasWidgetDa) {
    field.acroField.setDefaultAppearance(DEFAULT_DA);
  }
}

function setFieldAndWidgetFontSize(field: PDFTextField, fontSize: number): void {
  const fieldDa = field.acroField.getDefaultAppearance();
  if (!hasTfOperator(fieldDa)) {
    const widgetDaWithTf = field.acroField
      .getWidgets()
      .map((w) => w.getDefaultAppearance())
      .find((da) => hasTfOperator(da));
    const fallbackDa = fieldDa
      ? replaceLastTfSize(fieldDa, fontSize, getLastTfMatch(widgetDaWithTf)?.[1] ?? "/Helv ")
      : (widgetDaWithTf ?? DEFAULT_DA);
    field.acroField.setDefaultAppearance(fallbackDa);
  }
  field.setFontSize(fontSize);

  const resolvedFieldFontPrefix = getLastTfMatch(field.acroField.getDefaultAppearance())?.[1] ?? "/Helv ";

  for (const widget of field.acroField.getWidgets()) {
    const widgetDa = widget.getDefaultAppearance();
    if (widgetDa) {
      widget.setDefaultAppearance(replaceLastTfSize(widgetDa, fontSize, resolvedFieldFontPrefix));
    }
  }
}

function fitsInWidgetBoxSanitized(
  safeText: string,
  font: PDFFont,
  fontSize: number,
  innerWidth: number,
  innerHeight: number,
  multiline: boolean,
  combCells?: number,
): boolean {
  if (safeText.length === 0) return true;
  if (innerWidth <= 0 || innerHeight <= 0 || fontSize <= 0) return false;

  const metrics = getFontMetrics(font);

  if (!multiline) {
    if (fontSize * SINGLELINE_HEIGHT_FACTOR > innerHeight) return false;
    const singleLine = safeText.replace(/\r\n|\r|\n/g, " ");
    if (combCells !== undefined && combCells > 0) {
      if (singleLine.length > combCells) return false;
      const cellWidth = innerWidth / combCells;
      for (let i = 0; i < singleLine.length; i++) {
        if (metrics.charWidth(singleLine.charCodeAt(i)) * (fontSize / 1000) >= cellWidth) return false;
      }
      return true;
    }
    return fitsSingleLineStrict(singleLine, metrics, fontSize, innerWidth);
  }

  const lineHeight = font.heightAtSize(fontSize) * MULTILINE_LINE_HEIGHT_FACTOR;
  if (lineHeight <= 0) return false;
  const maxLines = Math.floor(innerHeight / lineHeight);
  if (maxLines < 1) return false;

  const paragraphs = safeText.split(/\r\n|\r|\n/);
  if (paragraphs.length > maxLines) return false;
  let linesUsed = 0;

  for (const paragraph of paragraphs) {
    const used = fitsParagraphWithinLines(paragraph, metrics, fontSize, innerWidth, maxLines - linesUsed);
    if (used < 0) return false;
    linesUsed += used;
  }

  return true;
}

export function fitsInWidgetBox(
  text: string,
  font: PDFFont,
  fontSize: number,
  innerWidth: number,
  innerHeight: number,
  multiline: boolean,
  combCells?: number,
): boolean {
  const safeText = sanitizeTextForPdfFont(text, font).text;
  return fitsInWidgetBoxSanitized(safeText, font, fontSize, innerWidth, innerHeight, multiline, combCells);
}

function sliceToMaxLength(safeText: string, maxLength: number): string {
  if (maxLength <= 0) return "";
  if (maxLength < 4) return safeText.slice(0, maxLength).trimEnd();
  return `${safeText.slice(0, maxLength - 3).trimEnd()}...`;
}

function truncateToFit(
  safeText: string,
  font: PDFFont,
  fontSize: number,
  innerWidth: number,
  innerHeight: number,
  multiline: boolean,
  combCells?: number,
  maxLength?: number,
): string {
  if (maxLength !== undefined && maxLength <= 0) {
    return "";
  }
  const useEllipsis = maxLength === undefined || maxLength >= 4;
  if (!multiline && !(combCells !== undefined && combCells > 0)) {
    if (innerWidth <= 0 || innerHeight <= 0 || fontSize <= 0 || fontSize * SINGLELINE_HEIGHT_FACTOR > innerHeight) {
      return "";
    }
    const singleLine = safeText.replace(/\r\n|\r|\n/g, " ");
    return truncateLineLinear(singleLine, getFontMetrics(font), fontSize, innerWidth, {
      strict: true,
      ellipsis: useEllipsis ? "..." : "",
      maxLength,
      fallbackWithoutEllipsis: false,
    });
  }
  if (!useEllipsis) {
    let lo = 0;
    let hi = Math.min(safeText.length, maxLength);
    let best = "";
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const candidate = safeText.slice(0, mid).trimEnd();
      if (fitsInWidgetBoxSanitized(candidate, font, fontSize, innerWidth, innerHeight, multiline, combCells)) {
        best = candidate;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return best;
  }

  const ellipsis = "...";
  if (!fitsInWidgetBoxSanitized(ellipsis, font, fontSize, innerWidth, innerHeight, multiline, combCells)) {
    return "";
  }

  let lo = 0;
  let hi = maxLength === undefined ? safeText.length : Math.min(safeText.length, maxLength - ellipsis.length);
  let best = ellipsis;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const candidate = `${safeText.slice(0, mid).trimEnd()}${ellipsis}`;
    if (fitsInWidgetBoxSanitized(candidate, font, fontSize, innerWidth, innerHeight, multiline, combCells)) {
      best = candidate;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  return best;
}

function measureWidgetBounds(
  widgets: readonly PDFWidgetAnnotation[],
  isCombed: boolean,
): { innerWidth: number; innerHeight: number; zeroSizeWidget: boolean } {
  if (widgets.length === 0) {
    return { innerWidth: 0, innerHeight: 0, zeroSizeWidget: true };
  }

  let minInnerWidth = Number.POSITIVE_INFINITY;
  let minInnerHeight = Number.POSITIVE_INFINITY;
  const padding = isCombed ? 0 : 1;

  for (const widget of widgets) {
    const rect = widget.getRectangle();
    const rotation = widget.getAppearanceCharacteristics()?.getRotation() ?? 0;
    const normalizedRot = ((rotation % 360) + 360) % 360;
    const boxWidth = Math.abs(normalizedRot === 90 || normalizedRot === 270 ? rect.height : rect.width);
    const boxHeight = Math.abs(normalizedRot === 90 || normalizedRot === 270 ? rect.width : rect.height);
    const hasBorderColor = (widget.getAppearanceCharacteristics()?.getBorderColor()?.length ?? 0) > 0;
    const borderWidth = hasBorderColor ? (widget.getBorderStyle()?.getWidth() ?? 0) : 0;
    const inset = 2 * borderWidth + 2 * padding;
    const innerWidth = boxWidth - inset;
    const innerHeight = boxHeight - inset;

    if (boxWidth <= 0 || boxHeight <= 0 || innerWidth <= 0 || innerHeight <= 0) {
      return { innerWidth: 0, innerHeight: 0, zeroSizeWidget: true };
    }
    if (innerWidth < minInnerWidth) minInnerWidth = innerWidth;
    if (innerHeight < minInnerHeight) minInnerHeight = innerHeight;
  }

  return { innerWidth: minInnerWidth, innerHeight: minInnerHeight, zeroSizeWidget: false };
}

export function fitTextToWidget(field: PDFTextField, text: string, font: PDFFont, options?: FitTextOptions): FitTextResult {
  const { text: safeText, replacedUnsupported } = sanitizeTextForPdfFont(text, font);
  if (safeText.length === 0) {
    field.setText(safeText);
    return { truncated: false, numericTruncation: false, replacedUnsupported, zeroSizeWidget: false };
  }

  const maxLength = field.getMaxLength();
  const isNumeric = options?.numeric ?? isNumericAmountText(safeText);
  const combCells = field.isCombed() && maxLength !== undefined && maxLength > 0 ? maxLength : undefined;
  const exceedsMaxLength = maxLength !== undefined && safeText.length > maxLength;
  const widgets = field.acroField.getWidgets();
  const { innerWidth, innerHeight, zeroSizeWidget } = measureWidgetBounds(widgets, combCells !== undefined);

  if (maxLength !== undefined && maxLength <= 0) {
    ensureDefaultAppearance(field);
    return { truncated: !isNumeric, numericTruncation: isNumeric, replacedUnsupported, zeroSizeWidget };
  }

  if (zeroSizeWidget) {
    ensureDefaultAppearance(field);
    if (exceedsMaxLength) {
      if (isNumeric) {
        return { truncated: false, numericTruncation: true, replacedUnsupported, zeroSizeWidget: true };
      }
      field.setText(sliceToMaxLength(safeText, maxLength));
      return { truncated: true, numericTruncation: false, replacedUnsupported, zeroSizeWidget: true };
    }
    field.setText(safeText);
    return { truncated: false, numericTruncation: false, replacedUnsupported, zeroSizeWidget: true };
  }

  ensureDefaultAppearance(field);
  const defaultFontSize = parseDefaultFontSize(field, widgets[0]);
  const multiline = field.isMultiline();

  const minSize = Math.min(defaultFontSize, MIN_FONT_SIZE);

  if (!exceedsMaxLength) {
    if (fitsInWidgetBoxSanitized(safeText, font, defaultFontSize, innerWidth, innerHeight, multiline, combCells)) {
      field.setText(safeText);
      if (combCells !== undefined) setFieldAndWidgetFontSize(field, defaultFontSize);
      return { truncated: false, numericTruncation: false, replacedUnsupported, zeroSizeWidget: false };
    }

    if (defaultFontSize > minSize && fitsInWidgetBoxSanitized(safeText, font, minSize, innerWidth, innerHeight, multiline, combCells)) {
      for (let size = defaultFontSize - FONT_SIZE_STEP; size > minSize; size -= FONT_SIZE_STEP) {
        const fontSize = Math.round(size * 10) / 10;
        if (fitsInWidgetBoxSanitized(safeText, font, fontSize, innerWidth, innerHeight, multiline, combCells)) {
          field.setText(safeText);
          setFieldAndWidgetFontSize(field, fontSize);
          return { truncated: false, numericTruncation: false, replacedUnsupported, zeroSizeWidget: false };
        }
      }
      field.setText(safeText);
      setFieldAndWidgetFontSize(field, minSize);
      return { truncated: false, numericTruncation: false, replacedUnsupported, zeroSizeWidget: false };
    }
  }

  if (isNumeric) {
    if (!exceedsMaxLength) {
      field.setText(safeText);
      setFieldAndWidgetFontSize(field, minSize);
    }
    return { truncated: false, numericTruncation: true, replacedUnsupported, zeroSizeWidget: false };
  }

  const trimmed = truncateToFit(safeText, font, minSize, innerWidth, innerHeight, multiline, combCells, maxLength);
  field.setText(trimmed);
  setFieldAndWidgetFontSize(field, minSize);
  return { truncated: true, numericTruncation: false, replacedUnsupported, zeroSizeWidget: false };
}
