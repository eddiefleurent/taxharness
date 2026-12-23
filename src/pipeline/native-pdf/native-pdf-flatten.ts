import type { PDFDict, PDFDocument, PDFField, PDFFont, PDFName, PDFPage, PDFRef, PDFWidgetAnnotation } from "pdf-lib";
import { INGEST_MAX_PDF_ACROFORM_TOTAL_TEXT_CHARS, INGEST_MAX_PDF_ACROFORM_VALUE_CHARS, PdfPageCountError } from "../../security/index.js";

function sanitizeForFont(text: string, supportedCodePoints: ReadonlySet<number>): string {
  let out = "";
  for (const ch of text) {
    if (ch === "\n" || ch === "\r") {
      out += ch;
      continue;
    }
    const codePoint = ch.codePointAt(0);
    out += codePoint !== undefined && supportedCodePoints.has(codePoint) ? ch : "?";
  }
  return out;
}

interface AppearanceTransform {
  rx1: number;
  ry1: number;
  rw: number;
  rh: number;
  sx: number;
  sy: number;
  tx: number;
  ty: number;
}

export async function flattenPdfAcroForm(source: PDFDocument, sourcePages: readonly PDFPage[]): Promise<void> {
  const {
    clip,
    concatTransformationMatrix,
    drawObject,
    endPath,
    PDFArray,
    PDFBool,
    PDFCheckBox,
    PDFDict,
    PDFDropdown,
    PDFName,
    PDFNull,
    PDFNumber,
    PDFOptionList,
    PDFRadioGroup,
    PDFRef,
    PDFStream,
    PDFTextField,
    popGraphicsState,
    pushGraphicsState,
    rectangle,
    StandardFonts,
  } = await import("pdf-lib");

  const acroFormKey = PDFName.of("AcroForm");
  const acroFormDict = source.catalog.lookup(acroFormKey);
  if (!(acroFormDict instanceof PDFDict)) return;

  const xfaKey = PDFName.of("XFA");
  const hasXfa = acroFormDict.has(xfaKey) && acroFormDict.lookup(xfaKey) !== PDFNull;
  if (hasXfa) {
    const fieldsArray = acroFormDict.lookup(PDFName.of("Fields"));
    if (!(fieldsArray instanceof PDFArray) || fieldsArray.size() === 0) {
      throw new PdfPageCountError("unsupported_xfa");
    }
  }

  acroFormDict.delete(xfaKey);
  const needAppearances = acroFormDict.lookup(PDFName.of("NeedAppearances")) === PDFBool.True;
  const offName = PDFName.of("Off");
  const apKey = PDFName.of("AP");
  const nKey = PDFName.of("N");
  const bboxKey = PDFName.of("BBox");
  const matrixKey = PDFName.of("Matrix");
  const pagesByRef = new Map<PDFRef, PDFPage>(sourcePages.map((page) => [page.ref, page]));
  let xObjectCounter = 0;
  const addFlatWidgetXObject = (page: PDFPage, appearanceRef: PDFRef): PDFName => {
    const xObjects = page.node.normalizedEntries().XObject;
    let key = PDFName.of(`FlatWidget${xObjectCounter++}`);
    while (xObjects.has(key)) key = PDFName.of(`FlatWidget${xObjectCounter++}`);
    xObjects.set(key, appearanceRef);
    return key;
  };

  const readFiniteNumberArray = (value: unknown, expectedLength: number): number[] | null => {
    if (!(value instanceof PDFArray) || value.size() !== expectedLength) return null;
    const out: number[] = [];
    for (let i = 0; i < expectedLength; i++) {
      const entry = value.lookup(i);
      if (!(entry instanceof PDFNumber)) return null;
      const num = entry.asNumber();
      if (!Number.isFinite(num)) return null;
      out.push(num);
    }
    return out;
  };

  const computeAppearanceTransform = (
    appearanceDict: PDFDict,
    rect: { x: number; y: number; width: number; height: number },
  ): AppearanceTransform | null => {
    if (!Number.isFinite(rect.x) || !Number.isFinite(rect.y) || !Number.isFinite(rect.width) || !Number.isFinite(rect.height)) {
      return null;
    }
    const rx1 = Math.min(rect.x, rect.x + rect.width);
    const rx2 = Math.max(rect.x, rect.x + rect.width);
    const ry1 = Math.min(rect.y, rect.y + rect.height);
    const ry2 = Math.max(rect.y, rect.y + rect.height);
    const rw = rx2 - rx1;
    const rh = ry2 - ry1;
    if (!(rw > 0) || !(rh > 0) || !Number.isFinite(rw) || !Number.isFinite(rh)) return null;

    const bbox = readFiniteNumberArray(appearanceDict.lookup(bboxKey), 4);
    if (!bbox) return null;
    const [bx1 = 0, by1 = 0, bx2 = 0, by2 = 0] = bbox;
    if (bx1 === bx2 || by1 === by2) return null;

    const rawMatrix = appearanceDict.lookup(matrixKey);
    const matrix = rawMatrix === undefined ? [1, 0, 0, 1, 0, 0] : readFiniteNumberArray(rawMatrix, 6);
    if (!matrix) return null;
    const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = matrix;

    const corners: ReadonlyArray<readonly [number, number]> = [
      [bx1, by1],
      [bx2, by1],
      [bx1, by2],
      [bx2, by2],
    ];
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const [cx, cy] of corners) {
      const px = a * cx + c * cy + e;
      const py = b * cx + d * cy + f;
      if (!Number.isFinite(px) || !Number.isFinite(py)) return null;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    const aw = maxX - minX;
    const ah = maxY - minY;
    if (!(aw > 0) || !(ah > 0) || !Number.isFinite(aw) || !Number.isFinite(ah)) return null;

    const sx = rw / aw;
    const sy = rh / ah;
    const tx = rx1 - minX * sx || 0;
    const ty = ry1 - minY * sy || 0;
    if (!Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(tx) || !Number.isFinite(ty)) return null;

    return { rx1, ry1, rw, rh, sx, sy, tx, ty };
  };

  const resolveStateDictRef = (field: PDFField, widget: PDFWidgetAnnotation, dict: PDFDict): PDFRef | undefined => {
    const widgetState = widget.getAppearanceState();
    const fieldValue = field.acroField.V();
    const entry = widgetState
      ? dict.get(widgetState)
      : fieldValue instanceof PDFName
        ? (dict.get(fieldValue) ?? dict.get(offName))
        : dict.get(offName);
    if (entry instanceof PDFRef) {
      return source.context.lookup(entry) instanceof PDFStream ? entry : undefined;
    }
    if (entry instanceof PDFStream) return source.context.register(entry);
    return undefined;
  };

  const resolveWidgetAppearanceRef = (field: PDFField, widget: PDFWidgetAnnotation): PDFRef | undefined => {
    const ap = widget.dict.lookup(apKey);
    if (!(ap instanceof PDFDict)) return undefined;
    const normalRaw = ap.get(nKey);
    if (!normalRaw) return undefined;
    if (normalRaw instanceof PDFRef) {
      const resolved = source.context.lookup(normalRaw);
      if (resolved instanceof PDFStream) return normalRaw;
      if (resolved instanceof PDFDict) return resolveStateDictRef(field, widget, resolved);
      return undefined;
    }
    if (normalRaw instanceof PDFStream) return source.context.register(normalRaw);
    if (normalRaw instanceof PDFDict) return resolveStateDictRef(field, widget, normalRaw);
    return undefined;
  };

  const fieldHasValue = (field: PDFField): boolean => {
    try {
      if (field instanceof PDFTextField) {
        const text = field.getText();
        return typeof text === "string" && text.length > 0;
      }
      if (field instanceof PDFCheckBox || field instanceof PDFRadioGroup) {
        const value = field.acroField.V();
        return value instanceof PDFName && value !== offName;
      }
      if (field instanceof PDFDropdown || field instanceof PDFOptionList) {
        return field.getSelected().length > 0;
      }
    } catch {
      return false;
    }
    return false;
  };

  const hasMissingPageWidgetAppearance = (field: PDFField, widgets: readonly PDFWidgetAnnotation[]): boolean => {
    const isButtonChoice = field instanceof PDFCheckBox || field instanceof PDFRadioGroup;
    for (const widget of widgets) {
      const pageRef = widget.P();
      if (!pageRef || !pagesByRef.has(pageRef)) continue;
      if (isButtonChoice && widget.getAppearanceState() === offName) continue;
      if (!resolveWidgetAppearanceRef(field, widget)) return true;
    }
    return false;
  };

  const fieldTextLength = (field: PDFField): number => {
    try {
      if (field instanceof PDFTextField) {
        const text = field.getText();
        return typeof text === "string" ? text.length : 0;
      }
      if (field instanceof PDFDropdown || field instanceof PDFOptionList) {
        let total = 0;
        for (const value of field.getSelected()) total += value.length;
        return total;
      }
    } catch {
      return 0;
    }
    return 0;
  };

  const form = source.getForm();
  const fields = form.getFields();
  if (hasXfa) {
    let hasPageBoundWidget = false;
    for (const field of fields) {
      for (const widget of field.acroField.getWidgets()) {
        const pageRef = widget.P();
        if (pageRef && pagesByRef.has(pageRef)) {
          hasPageBoundWidget = true;
          break;
        }
      }
      if (hasPageBoundWidget) break;
    }
    if (!hasPageBoundWidget) throw new PdfPageCountError("unsupported_xfa");
  }
  const isTextLike = (field: PDFField): boolean =>
    field instanceof PDFTextField || field instanceof PDFDropdown || field instanceof PDFOptionList;
  const defaultFont: PDFFont | undefined = fields.some(isTextLike) ? await source.embedFont(StandardFonts.Helvetica) : undefined;
  const defaultFontChars: ReadonlySet<number> | undefined = defaultFont ? new Set(defaultFont.getCharacterSet()) : undefined;

  const tryUpdateFieldAppearance = (field: PDFField): void => {
    if (field instanceof PDFTextField || field instanceof PDFDropdown || field instanceof PDFOptionList) {
      if (!defaultFont) return;
      try {
        field.defaultUpdateAppearances(defaultFont);
      } catch {
        if (!(field instanceof PDFTextField) || !defaultFontChars) return;
        try {
          const rawText = field.getText();
          if (typeof rawText === "string" && rawText.length > 0) {
            field.setText(sanitizeForFont(rawText, defaultFontChars));
            field.defaultUpdateAppearances(defaultFont);
          }
        } catch {
          return;
        }
      }
      return;
    }
    if (field instanceof PDFCheckBox || field instanceof PDFRadioGroup) {
      try {
        field.defaultUpdateAppearances();
      } catch {
        return;
      }
    }
  };

  let totalSynthesizedTextChars = 0;
  for (const field of fields) {
    const widgets = field.acroField.getWidgets();
    if (fieldHasValue(field) && (needAppearances || field.needsAppearancesUpdate() || hasMissingPageWidgetAppearance(field, widgets))) {
      if (isTextLike(field)) {
        const textLength = fieldTextLength(field);
        if (textLength > INGEST_MAX_PDF_ACROFORM_VALUE_CHARS) throw new PdfPageCountError("too_large");
        totalSynthesizedTextChars += textLength * Math.max(1, widgets.length);
        if (totalSynthesizedTextChars > INGEST_MAX_PDF_ACROFORM_TOTAL_TEXT_CHARS) throw new PdfPageCountError("too_large");
      }
      tryUpdateFieldAppearance(field);
    }

    for (const widget of widgets) {
      const pageRef = widget.P();
      if (!pageRef) continue;
      const page = pagesByRef.get(pageRef);
      if (!page) continue;
      const appearanceRef = resolveWidgetAppearanceRef(field, widget);
      if (!appearanceRef) continue;
      const appearanceStream = source.context.lookup(appearanceRef);
      if (!(appearanceStream instanceof PDFStream)) continue;
      const transform = computeAppearanceTransform(appearanceStream.dict, widget.getRectangle());
      if (!transform) continue;
      const xObjectKey = addFlatWidgetXObject(page, appearanceRef);
      page.pushOperators(
        pushGraphicsState(),
        rectangle(transform.rx1, transform.ry1, transform.rw, transform.rh),
        clip(),
        endPath(),
        concatTransformationMatrix(transform.sx, 0, 0, transform.sy, transform.tx, transform.ty),
        drawObject(xObjectKey),
        popGraphicsState(),
      );
    }
  }

  source.catalog.delete(acroFormKey);
}
