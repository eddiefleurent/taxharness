import type { PDFField, PDFName, PDFWidgetAnnotation } from "pdf-lib";
import {
  bindPdfWidgetPages,
  INGEST_MAX_PDF_ACROFORM_TOTAL_TEXT_CHARS,
  INGEST_MAX_PDF_ACROFORM_VALUE_CHARS,
  validatePdfAcroForm,
  validatePdfPageTree,
} from "../../security/limits.js";

interface AcroFormPageSummary {
  lines: string[];
  visualReview: boolean;
}

export type AcroFormInspection =
  { kind: "none" } | { kind: "failed" } | { kind: "ok"; pages: Map<number, AcroFormPageSummary>; allPagesVisualReview: boolean };

interface PlacedEntry {
  row: number;
  x: number;
  name: string;
  value: string;
  line: string;
}

function getOrCreatePageList<T>(map: Map<number, T[]>, pageNumber: number): T[] {
  let list = map.get(pageNumber);
  if (!list) {
    list = [];
    map.set(pageNumber, list);
  }
  return list;
}

function widgetPosition(widget: PDFWidgetAnnotation): { row: number; x: number } {
  try {
    const rect = widget.getRectangle();
    if (Number.isFinite(rect.x) && Number.isFinite(rect.y) && Number.isFinite(rect.height))
      return { row: Math.round((rect.y + rect.height) / 2), x: Math.round(rect.x) };
  } catch {
    return { row: Number.NEGATIVE_INFINITY, x: Number.POSITIVE_INFINITY };
  }
  return { row: Number.NEGATIVE_INFINITY, x: Number.POSITIVE_INFINITY };
}

function compareEntries(a: PlacedEntry, b: PlacedEntry): number {
  if (a.row !== b.row) return b.row - a.row;
  if (a.x !== b.x) return a.x - b.x;
  return a.name.localeCompare(b.name) || a.value.localeCompare(b.value);
}

function normalizeValueText(raw: string): string {
  return raw.replaceAll("\r\n", "\n").replaceAll("\r", "\n").trim();
}

function formatCheckboxValue(state: string): string {
  return state === "Yes" || state === "On" ? "checked" : `checked (${state})`;
}

function safeDecodeName(name: PDFName | undefined): string | undefined {
  if (!name) return undefined;
  try {
    return name.decodeText();
  } catch {
    return undefined;
  }
}

export function formatPageWithAcroForm(staticText: string, fieldLines: readonly string[]): string {
  if (fieldLines.length === 0) return staticText;
  const section = `[Form Fields]\n${fieldLines.join("\n")}`;
  return staticText.trim().length > 0 ? `${staticText}\n\n${section}` : section;
}

export async function inspectPdfAcroForm(bytes: Uint8Array, expectedPageCount: number, maxPages: number): Promise<AcroFormInspection> {
  const {
    PDFArray,
    PDFButton,
    PDFCheckBox,
    PDFDict,
    PDFDocument,
    PDFDropdown,
    PDFHexString,
    PDFName,
    PDFNull,
    PDFOptionList,
    PDFRadioGroup,
    PDFSignature,
    PDFString,
    PDFTextField,
    ParseSpeeds,
  } = await import("pdf-lib");

  let doc: Awaited<ReturnType<typeof PDFDocument.load>>;
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false, capNumbers: true, parseSpeed: ParseSpeeds.Fastest });
  } catch {
    return { kind: "failed" };
  }

  const acroFormObj = doc.catalog.lookup(PDFName.of("AcroForm"));
  if (!(acroFormObj instanceof PDFDict)) return { kind: "none" };
  const hasXfa = acroFormObj.lookup(PDFName.of("XFA")) !== undefined;

  try {
    const validatedPages = await validatePdfPageTree(doc, maxPages);
    if (validatedPages !== expectedPageCount) return { kind: "failed" };
    await validatePdfAcroForm(doc);
    await bindPdfWidgetPages(doc);
  } catch {
    return { kind: "failed" };
  }

  if (hasXfa) acroFormObj.delete(PDFName.of("XFA"));
  const pageByRef = new Map<string, number>();
  const docPages = doc.getPages();
  for (let i = 0; i < docPages.length; i++) {
    const page = docPages[i];
    if (page) pageByRef.set(page.ref.toString(), i + 1);
  }

  let fields: PDFField[];
  try {
    fields = doc.getForm().getFields();
  } catch {
    return { kind: "failed" };
  }

  const pageEntries = new Map<number, PlacedEntry[]>();
  const visualReviewPages = new Set<number>();
  let allPagesVisualReview = hasXfa;
  let totalChars = 0;

  const flagWidgets = (widgets: readonly PDFWidgetAnnotation[]): void => {
    let flaggedAny = false;
    for (const widget of widgets) {
      const ref = widget.P();
      const pageNumber = ref ? pageByRef.get(ref.toString()) : undefined;
      if (pageNumber !== undefined) {
        visualReviewPages.add(pageNumber);
        flaggedAny = true;
      }
    }
    if (!flaggedAny) allPagesVisualReview = true;
  };

  const addWidgetEntry = (widget: PDFWidgetAnnotation, name: string, value: string): boolean => {
    const ref = widget.P();
    const pageNumber = ref ? pageByRef.get(ref.toString()) : undefined;
    if (pageNumber === undefined) return false;
    if (value.length > INGEST_MAX_PDF_ACROFORM_VALUE_CHARS) throw new Error("acroform_value_limit");
    const line = `${name}: ${value}`;
    totalChars += line.length;
    if (totalChars > INGEST_MAX_PDF_ACROFORM_TOTAL_TEXT_CHARS) throw new Error("acroform_total_limit");
    const pos = widgetPosition(widget);
    getOrCreatePageList(pageEntries, pageNumber).push({ row: pos.row, x: pos.x, name, value, line });

    return true;
  };

  const emitForWidgets = (widgets: readonly PDFWidgetAnnotation[], name: string, value: string): void => {
    let placed = false;
    for (const widget of widgets) {
      if (addWidgetEntry(widget, name, value)) placed = true;
    }
    if (!placed) allPagesVisualReview = true;
  };

  const readStringValue = (raw: unknown): { ok: true; text: string } | { ok: false } => {
    if (!(raw instanceof PDFString || raw instanceof PDFHexString)) return { ok: false };
    try {
      const decoded = raw.decodeText();
      if (decoded.length > INGEST_MAX_PDF_ACROFORM_VALUE_CHARS) return { ok: false };
      return { ok: true, text: normalizeValueText(decoded) };
    } catch {
      return { ok: false };
    }
  };

  const getInheritedValue = (field: PDFField): unknown => {
    const raw = field.acroField.getInheritableAttribute(PDFName.of("V"));
    return raw ? doc.context.lookup(raw) : undefined;
  };

  try {
    for (const field of fields) {
      const widgets = field.acroField.getWidgets();
      const name = field.getName().trim() || "field";
      const rawV = getInheritedValue(field);

      if (field instanceof PDFTextField) {
        if (rawV === undefined || rawV === PDFNull) continue;
        const decoded = readStringValue(rawV);
        if (!decoded.ok) {
          flagWidgets(widgets);
          continue;
        }
        if (decoded.text.length > 0) emitForWidgets(widgets, name, decoded.text);
        continue;
      }

      if (field instanceof PDFCheckBox) {
        if (rawV !== undefined && !(rawV instanceof PDFName) && rawV !== PDFNull) {
          flagWidgets(widgets);
          continue;
        }
        const vName = rawV instanceof PDFName ? safeDecodeName(rawV) : undefined;
        if (rawV instanceof PDFName && vName === undefined) {
          flagWidgets(widgets);
          continue;
        }
        if (vName === "Off") continue;
        let placed = false;
        let anyChecked = false;
        for (const widget of widgets) {
          const asName = safeDecodeName(widget.getAppearanceState());
          const onName = safeDecodeName(widget.getOnValue());
          const checkedState =
            vName !== undefined
              ? widgets.length === 1 || asName === vName || onName === vName || (asName === undefined && onName === undefined)
                ? vName
                : undefined
              : asName !== undefined && asName !== "Off"
                ? asName
                : undefined;
          if (checkedState !== undefined) {
            anyChecked = true;
            if (addWidgetEntry(widget, name, formatCheckboxValue(checkedState))) placed = true;
          }
        }
        if ((anyChecked || vName !== undefined) && !placed) allPagesVisualReview = true;
        continue;
      }

      if (field instanceof PDFRadioGroup) {
        if (rawV !== undefined && !(rawV instanceof PDFName) && rawV !== PDFNull) {
          flagWidgets(widgets);
          continue;
        }
        const vName = rawV instanceof PDFName ? safeDecodeName(rawV) : undefined;
        if (rawV instanceof PDFName && vName === undefined) {
          flagWidgets(widgets);
          continue;
        }
        if (vName === "Off") continue;
        let selectedValue = vName;
        const matchedWidgets: PDFWidgetAnnotation[] = [];
        for (const widget of widgets) {
          const asName = safeDecodeName(widget.getAppearanceState());
          const onName = safeDecodeName(widget.getOnValue());
          if (selectedValue !== undefined) {
            if (asName === selectedValue || onName === selectedValue) matchedWidgets.push(widget);
          } else if (asName !== undefined && asName !== "Off") {
            selectedValue = asName;
            matchedWidgets.push(widget);
          }
        }
        if (selectedValue === undefined) continue;
        let displayValue = selectedValue;
        try {
          const selectedLabel = field.getSelected();
          if (selectedLabel !== undefined && selectedLabel.trim().length > 0) displayValue = normalizeValueText(selectedLabel);
        } catch {
          displayValue = selectedValue;
        }
        if (matchedWidgets.length > 0) {
          emitForWidgets(matchedWidgets, name, displayValue);
        } else {
          flagWidgets(widgets);
        }
        continue;
      }

      if (field instanceof PDFDropdown || field instanceof PDFOptionList) {
        if (rawV === undefined || rawV === PDFNull) continue;
        let selected: string[] = [];
        let failedDecode = false;
        if (rawV instanceof PDFString || rawV instanceof PDFHexString) {
          const decoded = readStringValue(rawV);
          if (!decoded.ok) failedDecode = true;
          else if (decoded.text.length > 0) selected = [decoded.text];
        } else if (rawV instanceof PDFArray) {
          for (let i = 0; i < rawV.size(); i++) {
            const item = rawV.lookup(i);
            const decoded = readStringValue(item);
            if (!decoded.ok) {
              failedDecode = true;
              break;
            }
            if (decoded.text.length > 0) selected.push(decoded.text);
          }
        } else {
          failedDecode = true;
        }
        if (failedDecode) {
          flagWidgets(widgets);
          continue;
        }
        if (selected.length > 0) {
          const joined = selected.join(", ");
          if (joined.length > INGEST_MAX_PDF_ACROFORM_VALUE_CHARS) {
            flagWidgets(widgets);
            continue;
          }
          emitForWidgets(widgets, name, joined);
        }
        continue;
      }

      if (field instanceof PDFButton || field instanceof PDFSignature) continue;
      if (rawV !== undefined && rawV !== PDFNull) flagWidgets(widgets);
    }
  } catch {
    return { kind: "failed" };
  }

  const pages = new Map<number, AcroFormPageSummary>();
  for (let pageNumber = 1; pageNumber <= expectedPageCount; pageNumber++) {
    const rawEntries = pageEntries.get(pageNumber) ?? [];
    rawEntries.sort(compareEntries);
    const seen = new Set<string>();
    const lines: string[] = [];
    for (const entry of rawEntries) {
      if (seen.has(entry.line)) continue;
      seen.add(entry.line);
      lines.push(entry.line);
    }
    const visualReview = allPagesVisualReview || visualReviewPages.has(pageNumber);
    if (lines.length > 0 || visualReview) pages.set(pageNumber, { lines, visualReview });
  }

  return { kind: "ok", pages, allPagesVisualReview };
}
