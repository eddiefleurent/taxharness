import {
  concatTransformationMatrix,
  drawObject,
  PDFArray,
  PDFButton,
  PDFCheckBox,
  PDFDict,
  type PDFDocument,
  type PDFField,
  PDFName,
  PDFNumber,
  type PDFPage,
  PDFRadioGroup,
  PDFRef,
  PDFStream,
  PDFTextField,
  type PDFWidgetAnnotation,
  popGraphicsState,
  pushGraphicsState,
} from "pdf-lib";

const ANNOT_FLAG_INVISIBLE = 1;
const ANNOT_FLAG_HIDDEN = 2;
const ANNOT_FLAG_PRINT = 4;
const ANNOT_FLAG_NO_VIEW = 32;
const FULL_PAGE_BLOCKER_RATIO = 0.5;

interface NormalizedWidgetRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function normalizeRectCoords(rect: { x: number; y: number; width: number; height: number }): NormalizedWidgetRect {
  const x0 = Math.min(rect.x, rect.x + rect.width);
  const y0 = Math.min(rect.y, rect.y + rect.height);
  const x1 = Math.max(rect.x, rect.x + rect.width);
  const y1 = Math.max(rect.y, rect.y + rect.height);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

function normalizeWidgetRects(fields: readonly PDFField[]): void {
  for (const field of fields) {
    for (const widget of field.acroField.getWidgets()) {
      const raw = widget.dict.lookup(PDFName.of("Rect"));
      if (!(raw instanceof PDFArray) || raw.size() !== 4) continue;
      const n0 = raw.get(0);
      const n1 = raw.get(1);
      const n2 = raw.get(2);
      const n3 = raw.get(3);
      if (!(n0 instanceof PDFNumber && n1 instanceof PDFNumber && n2 instanceof PDFNumber && n3 instanceof PDFNumber)) continue;
      const x1 = n0.asNumber();
      const y1 = n1.asNumber();
      const x2 = n2.asNumber();
      const y2 = n3.asNumber();
      if (x1 > x2 || y1 > y2) {
        widget.dict.set(
          PDFName.of("Rect"),
          widget.dict.context.obj([Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)]),
        );
      }
    }
  }
}

export function ensurePopulatedWidgetsVisible(field: PDFField): void {
  for (const widget of field.acroField.getWidgets()) {
    const fObj = widget.dict.lookup(PDFName.of("F"));
    const current = fObj instanceof PDFNumber ? fObj.asNumber() : ANNOT_FLAG_PRINT;
    const next = (current & ~(ANNOT_FLAG_INVISIBLE | ANNOT_FLAG_HIDDEN | ANNOT_FLAG_NO_VIEW)) | ANNOT_FLAG_PRINT;
    if (fObj instanceof PDFNumber ? next !== current : next !== ANNOT_FLAG_PRINT) {
      widget.dict.set(PDFName.of("F"), PDFNumber.of(next));
    }
  }
}

function isWidgetVisibleForFlatten(widget: PDFWidgetAnnotation): boolean {
  const fObj = widget.dict.lookup(PDFName.of("F"));
  if (!(fObj instanceof PDFNumber)) return true;
  const flags = fObj.asNumber();
  if ((flags & (ANNOT_FLAG_INVISIBLE | ANNOT_FLAG_HIDDEN | ANNOT_FLAG_NO_VIEW)) !== 0) return false;
  return (flags & ANNOT_FLAG_PRINT) !== 0;
}

interface WidgetPageLookup {
  pageByRef: Map<PDFRef, PDFPage>;
  pageByAnnotRef: Map<PDFRef, PDFPage>;
  refByAnnotDict: Map<PDFDict, PDFRef>;
}

function buildWidgetPageLookup(doc: PDFDocument): WidgetPageLookup {
  const pageByRef = new Map<PDFRef, PDFPage>();
  const pageByAnnotRef = new Map<PDFRef, PDFPage>();
  const refByAnnotDict = new Map<PDFDict, PDFRef>();
  for (const page of doc.getPages()) {
    pageByRef.set(page.ref, page);
    const annots = page.node.Annots();
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i++) {
      const ref = annots.get(i);
      if (!(ref instanceof PDFRef)) continue;
      pageByAnnotRef.set(ref, page);
      const dict = doc.context.lookup(ref);
      if (dict instanceof PDFDict) refByAnnotDict.set(dict, ref);
    }
  }
  return { pageByRef, pageByAnnotRef, refByAnnotDict };
}

function resolveWidgetPage(widget: PDFWidgetAnnotation, lookup: WidgetPageLookup): PDFPage | undefined {
  const pRef = widget.P();
  if (pRef) {
    const byP = lookup.pageByRef.get(pRef);
    if (byP) return byP;
  }
  const wRef = lookup.refByAnnotDict.get(widget.dict);
  return wRef ? lookup.pageByAnnotRef.get(wRef) : undefined;
}

function removeFieldCleanly(doc: PDFDocument, field: PDFField, lookup: WidgetPageLookup): void {
  const pages = new Set<PDFPage>();
  for (const widget of field.acroField.getWidgets()) {
    const page = resolveWidgetPage(widget, lookup);
    const wRef = lookup.refByAnnotDict.get(widget.dict);
    if (page) {
      pages.add(page);
      if (wRef) page.node.removeAnnot(wRef);
    }
  }
  for (const page of pages) page.node.removeAnnot(field.ref);
  doc.getForm().acroForm.removeField(field.acroField);
  const kids = field.acroField.normalizedEntries().Kids;
  for (let i = 0; i < kids.size(); i++) {
    const kid = kids.get(i);
    if (kid instanceof PDFRef && kid !== field.ref) doc.context.delete(kid);
  }
  doc.context.delete(field.ref);
}

function removeFullPageViewerBlockers(doc: PDFDocument, fields: readonly PDFField[]): void {
  const candidates: PDFField[] = [];
  for (const field of fields) {
    if (field instanceof PDFButton) candidates.push(field);
  }
  if (candidates.length === 0) return;
  const lookup = buildWidgetPageLookup(doc);
  for (const field of candidates) {
    const widgets = field.acroField.getWidgets();
    const isBlocker = widgets.some((widget) => {
      const page = resolveWidgetPage(widget, lookup);
      if (!page) return false;
      const { width: pageWidth, height: pageHeight } = page.getSize();
      const pageArea = pageWidth * pageHeight;
      if (pageArea <= 0) return false;
      const norm = normalizeRectCoords(widget.getRectangle());
      return norm.width * norm.height > pageArea * FULL_PAGE_BLOCKER_RATIO;
    });
    if (isBlocker) removeFieldCleanly(doc, field, lookup);
  }
}

export function prepareVisualWidgets(doc: PDFDocument, fields: readonly PDFField[]): void {
  normalizeWidgetRects(fields);
  removeFullPageViewerBlockers(doc, fields);
}

function readNumericArray(dict: PDFDict, key: string, expectedLen: number): number[] | undefined {
  const arr = dict.lookup(PDFName.of(key));
  if (!(arr instanceof PDFArray) || arr.size() !== expectedLen) return undefined;
  const out: number[] = [];
  for (let i = 0; i < expectedLen; i++) {
    const item = arr.get(i);
    if (!(item instanceof PDFNumber)) return undefined;
    out.push(item.asNumber());
  }
  return out;
}

export function computeAppearanceTransform(
  rawRect: { x: number; y: number; width: number; height: number },
  appearanceStream: PDFStream | undefined,
): [number, number, number, number, number, number] {
  const rect = normalizeRectCoords(rawRect);
  if (!appearanceStream || rect.width <= 0 || rect.height <= 0) {
    return [1, 0, 0, 1, rect.x, rect.y];
  }
  const bbox = readNumericArray(appearanceStream.dict, "BBox", 4);
  if (!bbox) return [1, 0, 0, 1, rect.x, rect.y];
  const [bx0 = 0, by0 = 0, bx1 = 0, by1 = 0] = bbox;
  const mat = readNumericArray(appearanceStream.dict, "Matrix", 6) ?? [1, 0, 0, 1, 0, 0];
  const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = mat;
  const corners: ReadonlyArray<readonly [number, number]> = [
    [bx0, by0],
    [bx0, by1],
    [bx1, by0],
    [bx1, by1],
  ];
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const [cx, cy] of corners) {
    const tx = a * cx + c * cy + e;
    const ty = b * cx + d * cy + f;
    if (tx < minX) minX = tx;
    if (ty < minY) minY = ty;
    if (tx > maxX) maxX = tx;
    if (ty > maxY) maxY = ty;
  }
  const aw = maxX - minX;
  const ah = maxY - minY;
  if (!(aw > 0) || !(ah > 0)) return [1, 0, 0, 1, rect.x, rect.y];
  const sx = rect.width / aw;
  const sy = rect.height / ah;
  return [sx, 0, 0, sy, rect.x - sx * minX, rect.y - sy * minY];
}

export function resolveFlattenAppearanceRef(field: PDFField, widget: PDFWidgetAnnotation): PDFRef | undefined {
  if (field instanceof PDFButton) return undefined;
  if (!isWidgetVisibleForFlatten(widget)) return undefined;
  const ap = widget.dict.lookup(PDFName.of("AP"));
  if (!(ap instanceof PDFDict)) return undefined;
  const rawNormal = ap.get(PDFName.of("N"));
  if (!rawNormal) return undefined;
  const normalDict = rawNormal instanceof PDFDict ? rawNormal : widget.dict.context.lookup(rawNormal);
  if (field instanceof PDFCheckBox || field instanceof PDFRadioGroup) {
    const as = widget.getAppearanceState();
    const state = as ?? field.acroField.getValue();
    if (!state || state === PDFName.of("Off")) return undefined;
    if (normalDict instanceof PDFDict) {
      const ref = normalDict.get(state);
      return ref instanceof PDFRef ? ref : undefined;
    }
    return rawNormal instanceof PDFRef ? rawNormal : undefined;
  }
  if (field instanceof PDFTextField) {
    const text = field.acroField.getValue()?.decodeText();
    if (!text) return undefined;
    return rawNormal instanceof PDFRef ? rawNormal : undefined;
  }
  if (!field.acroField.dict.lookup(PDFName.of("V"))) return undefined;
  return rawNormal instanceof PDFRef ? rawNormal : undefined;
}

export function flattenDocumentForm(doc: PDFDocument): void {
  const form = doc.getForm();
  const fields = form.getFields();
  if (fields.length === 0) return;
  normalizeWidgetRects(fields);
  const lookup = buildWidgetPageLookup(doc);
  for (const field of fields) {
    for (const widget of field.acroField.getWidgets()) {
      const appearanceRef = resolveFlattenAppearanceRef(field, widget);
      if (!appearanceRef) continue;
      const page = resolveWidgetPage(widget, lookup);
      if (!page) continue;
      const resolved = doc.context.lookup(appearanceRef);
      const stream = resolved instanceof PDFStream ? resolved : undefined;
      const xObjectKey = page.node.newXObject("FlatWidget", appearanceRef);
      const [a, b, c, d, e, f] = computeAppearanceTransform(widget.getRectangle(), stream);
      page.pushOperators(pushGraphicsState(), concatTransformationMatrix(a, b, c, d, e, f), drawObject(xObjectKey), popGraphicsState());
    }
    removeFieldCleanly(doc, field, lookup);
  }
}
