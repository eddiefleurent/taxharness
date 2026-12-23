import { boundarySampleForWidget } from "./audit-pdf-visuals-boundary.js";

export { BOUNDARY_DOLLAR_SAMPLE, boundarySampleForWidget, classifyLogicalKeyBoundarySample } from "./audit-pdf-visuals-boundary.js";

export const DEFAULT_FONT_SIZE_PT = 8;
export const MINIMUM_FONT_SIZE_PT = 5;
export const MIN_FONT_SIZE_PT = MINIMUM_FONT_SIZE_PT;
export const OVERLAP_RATIO_THRESHOLD = 0.2;
export const OVERLAP_FATAL_RATIO = 0.5;
export const LONG_NAME_SAMPLE = "Alexander Maximilian Richardson-Wellington";
export const MIN_DOLLAR_FIELD_WIDTH_PT = 45;

const DOLLAR_SAMPLE_CANDIDATES = ["9,999,999", "999,999", "99,999", "9,999", "999", "99", "9"] as const;
const TF_SIZE_RE = /(\d+(?:\.\d+)?)\s+Tf/g;
const SINGLELINE_HEIGHT_FACTOR = 1.15;
const MULTILINE_LINE_HEIGHT_FACTOR = 1.2;

export type VisualFieldKind = "text" | "checkbox" | "radio" | "dropdown" | "other";
export type VisualDefectKind =
  | "degenerate_rect"
  | "widget_overlap"
  | "text_overflow"
  | "shared_field_collision"
  | "blank_required"
  | "boundary_overflow"
  | "fill_failed"
  | "template_load_failed"
  | "mapper_import_failed"
  | "round_trip_mismatch";
export type VisualSeverity = "fatal" | "warning";

export interface NormalizedRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width: number;
  height: number;
}

export interface WidgetSnapshot {
  template: string;
  page: number;
  fieldName: string;
  kind: VisualFieldKind;
  rect: NormalizedRect;
  value: string;
  populated: boolean;
  mapped: boolean;
  logicalKeys?: readonly string[];
  fontSize: number;
  multiline: boolean;
  comb: boolean;
  maxLength?: number;
}

export interface VisualDefect {
  template: string;
  page: number;
  fieldName: string;
  kind: VisualDefectKind;
  severity: VisualSeverity;
  mapped?: boolean;
  detail: string;
}

export type TextMeasure = (text: string, fontSizePt: number) => number;

export function normalizeRect(x: number, y: number, width: number, height: number): NormalizedRect {
  const x1 = Math.min(x, x + width);
  const x2 = Math.max(x, x + width);
  const y1 = Math.min(y, y + height);
  const y2 = Math.max(y, y + height);
  return { x1, y1, x2, y2, width: x2 - x1, height: y2 - y1 };
}

export function parseDefaultAppearanceFontSize(da: string | undefined): number {
  if (!da) return 0;
  let size = 0;
  for (const match of da.matchAll(TF_SIZE_RE)) {
    const parsed = Number.parseFloat(match[1] ?? "");
    if (Number.isFinite(parsed)) size = parsed;
  }
  return size;
}

export function effectiveFontSize(widget: WidgetSnapshot): number {
  return widget.fontSize > 0 ? widget.fontSize : DEFAULT_FONT_SIZE_PT;
}

export function intersectionRatio(a: NormalizedRect, b: NormalizedRect): number {
  const smaller = Math.min(a.width * a.height, b.width * b.height);
  if (smaller <= 0) return 0;
  const width = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
  const height = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
  return (width * height) / smaller;
}

const isDegenerate = (rect: NormalizedRect): boolean => rect.width <= 0 || rect.height <= 0;

function defect(widget: WidgetSnapshot, kind: VisualDefectKind, severity: VisualSeverity, detail: string): VisualDefect {
  return { template: widget.template, page: widget.page, fieldName: widget.fieldName, kind, severity, mapped: widget.mapped, detail };
}

export function detectDegenerateWidgets(widgets: readonly WidgetSnapshot[]): VisualDefect[] {
  const defects: VisualDefect[] = [];
  for (const widget of widgets) {
    if (!isDegenerate(widget.rect)) continue;
    defects.push(
      defect(
        widget,
        "degenerate_rect",
        widget.populated ? "fatal" : "warning",
        `rect ${widget.rect.width}x${widget.rect.height}pt populated=${widget.populated}`,
      ),
    );
  }
  return defects;
}

export function detectWidgetOverlaps(widgets: readonly WidgetSnapshot[], threshold = OVERLAP_RATIO_THRESHOLD): VisualDefect[] {
  const defects: VisualDefect[] = [];
  const populated = widgets.filter((w) => w.populated && w.page >= 0 && !isDegenerate(w.rect));
  for (let i = 0; i < populated.length; i++) {
    for (let j = i + 1; j < populated.length; j++) {
      const a = populated[i];
      const b = populated[j];
      if (a === undefined || b === undefined) continue;
      if (a.template !== b.template || a.page !== b.page || a.fieldName === b.fieldName) continue;
      const ratio = intersectionRatio(a.rect, b.rect);
      if (ratio <= threshold) continue;
      const bothMapped = a.mapped && b.mapped;
      const severity: VisualSeverity = bothMapped && ratio >= OVERLAP_FATAL_RATIO ? "fatal" : "warning";
      defects.push({
        template: a.template,
        page: a.page,
        fieldName: `${a.fieldName} <-> ${b.fieldName}`,
        kind: "widget_overlap",
        severity,
        mapped: bothMapped,
        detail: `intersection is ${(ratio * 100).toFixed(1)}% of the smaller widget (threshold ${(threshold * 100).toFixed(0)}%)${bothMapped ? "" : " (not both mapped)"}`,
      });
    }
  }
  return defects;
}

interface FitAssessment {
  ok: boolean;
  widthOk: boolean;
}

function assessCombCell(widget: WidgetSnapshot, size: number, measure: TextMeasure, text: string): boolean {
  if (!widget.comb || !widget.maxLength || widget.maxLength <= 0) return true;
  if (text.length > widget.maxLength) return false;
  const cell = widget.rect.width / widget.maxLength;
  for (const ch of text) {
    if (measure(ch, size) > cell) return false;
  }
  return true;
}

function assessSingleLine(widget: WidgetSnapshot, size: number, measure: TextMeasure, text: string): FitAssessment {
  const heightOk = size * SINGLELINE_HEIGHT_FACTOR <= widget.rect.height;
  const widthOk = measure(text.replace(/\r\n|\r|\n/g, " "), size) <= widget.rect.width;
  return { ok: heightOk && widthOk && assessCombCell(widget, size, measure, text), widthOk };
}

function assessMultiline(widget: WidgetSnapshot, size: number, measure: TextMeasure, text: string): FitAssessment {
  if (widget.comb && widget.maxLength && widget.maxLength > 0) return assessSingleLine(widget, size, measure, text);
  const lineHeight = size * MULTILINE_LINE_HEIGHT_FACTOR;
  if (lineHeight <= 0) return { ok: false, widthOk: false };
  const maxLines = Math.floor(widget.rect.height / lineHeight);
  if (maxLines < 1) return { ok: false, widthOk: true };
  let lines = 0;
  let widthOk = true;
  let withinLines = true;
  for (const paragraph of text.split(/\r\n|\r|\n/)) {
    if (paragraph.length === 0) {
      lines += 1;
      if (lines > maxLines) withinLines = false;
      continue;
    }
    let current = "";
    for (const word of paragraph.split(/\s+/).filter((w) => w.length > 0)) {
      if (measure(word, size) > widget.rect.width) widthOk = false;
      const candidate = current ? `${current} ${word}` : word;
      if (measure(candidate, size) <= widget.rect.width) {
        current = candidate;
      } else {
        lines += 1;
        if (lines > maxLines) withinLines = false;
        current = word;
      }
    }
    lines += 1;
    if (lines > maxLines) withinLines = false;
  }
  return { ok: widthOk && withinLines, widthOk };
}

function assessFit(widget: WidgetSnapshot, size: number, measure: TextMeasure): FitAssessment {
  return widget.multiline ? assessMultiline(widget, size, measure, widget.value) : assessSingleLine(widget, size, measure, widget.value);
}

export function detectTextOverflow(widgets: readonly WidgetSnapshot[], measure: TextMeasure): VisualDefect[] {
  const defects: VisualDefect[] = [];
  for (const widget of widgets) {
    if (widget.kind !== "text" || !widget.populated || isDegenerate(widget.rect)) continue;
    const effective = effectiveFontSize(widget);
    if (assessFit(widget, effective, measure).ok) continue;
    const atMinimum = assessFit(widget, MINIMUM_FONT_SIZE_PT, measure);
    const fatal = !atMinimum.widthOk;
    const detail = `text "${widget.value}" overflows widget ${widget.rect.width.toFixed(1)}x${widget.rect.height.toFixed(1)}pt at ${effective}pt${fatal ? ` and width overflows at ${MINIMUM_FONT_SIZE_PT}pt minimum` : ` but width fits at ${MINIMUM_FONT_SIZE_PT}pt minimum`} multiline=${widget.multiline} comb=${widget.comb}`;
    defects.push(defect(widget, "text_overflow", fatal ? "fatal" : "warning", detail));
  }
  return defects;
}

export function detectBoundaryOverflow(widgets: readonly WidgetSnapshot[], measure: TextMeasure): VisualDefect[] {
  const defects: VisualDefect[] = [];
  for (const widget of widgets) {
    if (widget.kind !== "text" || isDegenerate(widget.rect)) continue;
    if (!widget.mapped && widget.rect.width < MIN_DOLLAR_FIELD_WIDTH_PT) continue;
    const size = effectiveFontSize(widget);
    if (widget.comb && widget.maxLength && widget.maxLength > 0) {
      const cell = widget.rect.width / widget.maxLength;
      if (measure("9", size) <= cell) continue;
      defects.push(
        defect(
          widget,
          "boundary_overflow",
          "warning",
          `boundary digit needs ${measure("9", size).toFixed(1)}pt at ${size}pt, comb cell ${cell.toFixed(1)}pt wide`,
        ),
      );
      continue;
    }
    const sample = boundarySampleForWidget(widget, measure, size);
    const needed = measure(sample, size);
    if (needed <= widget.rect.width) continue;
    defects.push(
      defect(
        widget,
        "boundary_overflow",
        "warning",
        `boundary ${sample} needs ${needed.toFixed(1)}pt at ${size}pt, widget ${widget.rect.width.toFixed(1)}pt wide`,
      ),
    );
  }
  return defects;
}

export function detectBlankRequiredFields(
  template: string,
  requiredFieldNames: readonly string[],
  populatedValues: ReadonlyMap<string, string>,
): VisualDefect[] {
  const defects: VisualDefect[] = [];
  for (const fieldName of requiredFieldNames) {
    const value = populatedValues.get(fieldName) ?? "";
    if (value.trim() === "") {
      defects.push({
        template,
        page: -1,
        fieldName,
        kind: "blank_required",
        severity: "fatal",
        detail: "required summary field is blank or missing in the saved PDF",
      });
    }
  }
  return defects;
}

export function verifyRoundTripValues(
  template: string,
  expectedText: ReadonlyMap<string, string>,
  actualText: ReadonlyMap<string, string>,
  expectedFlags?: ReadonlyMap<string, string>,
  actualFlags?: ReadonlyMap<string, string>,
): VisualDefect[] {
  const defects: VisualDefect[] = [...detectBlankRequiredFields(template, [...expectedText.keys()], actualText)];
  for (const [fieldName, expected] of expectedText) {
    const actual = actualText.get(fieldName) ?? "";
    if (actual.trim() !== "" && actual !== expected) {
      defects.push({
        template,
        page: -1,
        fieldName,
        kind: "round_trip_mismatch",
        severity: "fatal",
        detail: `expected "${expected}" after save/reload, found "${actual}"`,
      });
    }
  }
  if (expectedFlags) {
    for (const [fieldName, expected] of expectedFlags) {
      const actual = actualFlags?.get(fieldName) ?? "";
      if (actual !== expected) {
        defects.push({
          template,
          page: -1,
          fieldName,
          kind: "round_trip_mismatch",
          severity: "fatal",
          detail: `expected flag value "${expected}" after save/reload, found "${actual}"`,
        });
      }
    }
  }
  return defects;
}

export function chooseSampleForRect(rect: NormalizedRect, fontSize: number, measure: TextMeasure): string | undefined {
  const size = fontSize > 0 ? fontSize : DEFAULT_FONT_SIZE_PT;
  if (rect.width >= 180 && measure(LONG_NAME_SAMPLE, size) <= rect.width) return LONG_NAME_SAMPLE;
  for (const candidate of DOLLAR_SAMPLE_CANDIDATES) {
    if (measure(candidate, size) <= rect.width) return candidate;
  }
  for (const candidate of DOLLAR_SAMPLE_CANDIDATES) {
    if (measure(candidate, MINIMUM_FONT_SIZE_PT) <= rect.width) return candidate;
  }
  return undefined;
}

export function summarizeDefects(defects: readonly VisualDefect[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of defects) {
    const key = `${item.severity}:${item.kind}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

export function summarizeMappedWarnings(defects: readonly VisualDefect[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of defects) {
    if (item.severity !== "warning" || item.mapped !== true) continue;
    counts[item.kind] = (counts[item.kind] ?? 0) + 1;
  }
  return counts;
}
