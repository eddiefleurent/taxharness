import {
  PDFCheckBox,
  type PDFDocument,
  PDFDropdown,
  type PDFField,
  PDFRadioGroup,
  PDFRef,
  PDFTextField,
  type PDFWidgetAnnotation,
} from "pdf-lib";
import { normalizeRect, parseDefaultAppearanceFontSize, type VisualFieldKind, type WidgetSnapshot } from "./audit-pdf-visuals-checks.js";

const refKey = (ref: PDFRef): string => `${ref.objectNumber} ${ref.generationNumber}`;

function widgetPageIndex(
  widget: PDFWidgetAnnotation,
  pageByRef: ReadonlyMap<string, number>,
  pageByDict: ReadonlyMap<object, number>,
): number {
  const pageRef = widget.P();
  if (pageRef) {
    const direct = pageByRef.get(refKey(pageRef));
    if (direct !== undefined) return direct;
  }
  return pageByDict.get(widget.dict) ?? -1;
}

function buildPageMaps(doc: PDFDocument): { pageByRef: Map<string, number>; pageByDict: Map<object, number> } {
  const pageByRef = new Map<string, number>();
  const pageByDict = new Map<object, number>();
  for (let page = 0; page < doc.getPageCount(); page++) {
    const pdfPage = doc.getPage(page);
    pageByRef.set(refKey(pdfPage.ref), page);
    const annots = pdfPage.node.Annots();
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i++) {
      const ref = annots.get(i);
      if (ref instanceof PDFRef) {
        const dict = doc.context.lookup(ref);
        if (dict && typeof dict === "object") pageByDict.set(dict, page);
      }
    }
  }
  return { pageByRef, pageByDict };
}

function fieldKindAndValue(field: PDFField): { kind: VisualFieldKind; value: string; populated: boolean } {
  if (field instanceof PDFTextField) {
    const text = field.getText() ?? "";
    return { kind: "text", value: text, populated: text !== "" };
  }
  if (field instanceof PDFCheckBox) {
    const checked = field.isChecked();
    return { kind: "checkbox", value: checked ? "checked" : "", populated: checked };
  }
  if (field instanceof PDFRadioGroup) {
    const value = field.getSelected() ?? "";
    return { kind: "radio", value, populated: value !== "" };
  }
  if (field instanceof PDFDropdown) {
    const value = (field.getSelected() ?? []).join(", ");
    return { kind: "dropdown", value, populated: value !== "" };
  }
  return { kind: "other", value: "", populated: false };
}

export function widgetFontSize(field: PDFField, widget: PDFWidgetAnnotation): number {
  return (
    parseDefaultAppearanceFontSize(widget.getDefaultAppearance()) || parseDefaultAppearanceFontSize(field.acroField.getDefaultAppearance())
  );
}

export function extractWidgets(
  doc: PDFDocument,
  template: string,
  mappedFieldNames?: ReadonlySet<string>,
  mappedLogicalKeys?: ReadonlyMap<string, readonly string[]>,
): WidgetSnapshot[] {
  const { pageByRef, pageByDict } = buildPageMaps(doc);
  const snapshots: WidgetSnapshot[] = [];
  for (const field of doc.getForm().getFields()) {
    const name = field.getName();
    const { kind, value, populated } = fieldKindAndValue(field);
    const multiline = field instanceof PDFTextField ? field.isMultiline() : false;
    const comb = field instanceof PDFTextField ? field.isCombed() : false;
    const maxLength = field instanceof PDFTextField ? field.getMaxLength() || undefined : undefined;
    const logicalKeys = mappedLogicalKeys?.get(name);
    const mapped = mappedFieldNames ? mappedFieldNames.has(name) : mappedLogicalKeys ? mappedLogicalKeys.has(name) : populated;
    for (const widget of field.acroField.getWidgets()) {
      const raw = widget.getRectangle();
      snapshots.push({
        template,
        page: widgetPageIndex(widget, pageByRef, pageByDict),
        fieldName: name,
        kind,
        rect: normalizeRect(raw.x, raw.y, raw.width, raw.height),
        value,
        populated,
        mapped,
        logicalKeys,
        fontSize: widgetFontSize(field, widget),
        multiline,
        comb,
        maxLength,
      });
    }
  }
  return snapshots;
}
