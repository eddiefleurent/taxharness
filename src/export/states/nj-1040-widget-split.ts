import { PDFArray, PDFDict, type PDFDocument, PDFName, PDFRef, PDFString, PDFTextField } from "pdf-lib";

const NJ_1040_SHARED_WIDGET_FIELD = "undefined_114";
const NJ_1040_LINE40_MILLIONS_FIELD = "undefined_114_line40";
const NJ_1040_LINE55_MILLIONS_FIELD = "undefined_114_line55";

type Nj1040WidgetSplitResult = { ok: true; alreadySplit: boolean } | { ok: false; reason: string };

const EXPECTED_PAGE_INDEX = 2;
const LINE40_Y_MIN = 600;
const LINE40_Y_MAX = 750;
const LINE55_Y_MIN = 250;
const LINE55_Y_MAX = 400;
const MIN_VERTICAL_GAP = 200;
const INHERITABLE_FIELD_KEYS = ["FT", "Ff", "DA", "Q", "MaxLen"] as const;

function fail(detail: string): Nj1040WidgetSplitResult {
  return {
    ok: false,
    reason: `Official NJ-1040 PDF template failed ${NJ_1040_SHARED_WIDGET_FIELD} widget-split verification (${detail}); included structured NJ filing worksheet instead.`,
  };
}

function findWidgetPageIndex(doc: PDFDocument, widgetRef: PDFRef | undefined, widgetPageRef: PDFRef | undefined): number {
  const pages = doc.getPages();
  if (widgetPageRef) {
    const byP = pages.findIndex((page) => page.ref === widgetPageRef);
    if (byP >= 0) return byP;
  }
  if (!widgetRef) return -1;
  for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
    const annots = pages[pageIndex]?.node.Annots();
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i++) {
      if (annots.get(i) === widgetRef) return pageIndex;
    }
  }
  return -1;
}

function findRefForDict(doc: PDFDocument, target: PDFDict): PDFRef | undefined {
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj === target) return ref;
  }
  return undefined;
}

function detachWidgetAsRootTextField(parentDict: PDFDict, widgetDict: PDFDict, fieldName: string): void {
  for (const key of INHERITABLE_FIELD_KEYS) {
    const pdfKey = PDFName.of(key);
    if (!widgetDict.has(pdfKey)) {
      const inherited = parentDict.get(pdfKey);
      if (inherited !== undefined) widgetDict.set(pdfKey, inherited);
    }
  }
  if (!widgetDict.has(PDFName.of("FT"))) {
    widgetDict.set(PDFName.of("FT"), PDFName.of("Tx"));
  }
  widgetDict.delete(PDFName.of("Parent"));
  widgetDict.delete(PDFName.of("V"));
  widgetDict.set(PDFName.of("T"), PDFString.of(fieldName));
}

export function splitNj1040SharedWidget(doc: PDFDocument): Nj1040WidgetSplitResult {
  const form = doc.getForm();
  const fields = form.getFields();
  const sharedField = fields.find((field) => field.getName() === NJ_1040_SHARED_WIDGET_FIELD);
  const hasLine40 = fields.some((field) => field.getName() === NJ_1040_LINE40_MILLIONS_FIELD && field instanceof PDFTextField);
  const hasLine55 = fields.some((field) => field.getName() === NJ_1040_LINE55_MILLIONS_FIELD && field instanceof PDFTextField);

  if (!sharedField) {
    if (hasLine40 && hasLine55) return { ok: true, alreadySplit: true };
    return fail(`missing ${NJ_1040_SHARED_WIDGET_FIELD} text field`);
  }

  if (!(sharedField instanceof PDFTextField)) {
    return fail(`${NJ_1040_SHARED_WIDGET_FIELD} is ${sharedField.constructor.name}, expected PDFTextField`);
  }

  const parentDict = sharedField.acroField.dict;
  const kids = parentDict.lookup(PDFName.of("Kids"));
  const widgets = sharedField.acroField.getWidgets();
  if (!(kids instanceof PDFArray) || kids.size() !== 2 || widgets.length !== 2) {
    return fail(`expected exactly 2 widget annotations on ${NJ_1040_SHARED_WIDGET_FIELD}, found ${widgets.length}`);
  }

  const located: Array<{ dict: PDFDict; ref: PDFRef; pageIndex: number; y: number; width: number; height: number }> = [];
  for (let i = 0; i < 2; i++) {
    const widget = widgets[i];
    const kidRef = kids.get(i);
    if (!widget || !(kidRef instanceof PDFRef)) {
      return fail(`widget ${i} is not an indirect annotation reference`);
    }
    const rect = widget.getRectangle();
    const pageIndex = findWidgetPageIndex(doc, kidRef, widget.P());
    located.push({ dict: widget.dict, ref: kidRef, pageIndex, y: rect.y, width: Math.abs(rect.width), height: Math.abs(rect.height) });
  }

  located.sort((a, b) => b.y - a.y);
  const line40 = located[0];
  const line55 = located[1];
  if (!line40 || !line55) return fail("failed to resolve both widget rectangles");

  if (line40.pageIndex !== EXPECTED_PAGE_INDEX || line55.pageIndex !== EXPECTED_PAGE_INDEX) {
    return fail(`expected widgets on page index ${EXPECTED_PAGE_INDEX}, found ${line40.pageIndex} and ${line55.pageIndex}`);
  }
  if (line40.width <= 0 || line40.height <= 0 || line55.width <= 0 || line55.height <= 0) {
    return fail("zero-size widget rectangle");
  }
  if (
    line40.y < LINE40_Y_MIN ||
    line40.y > LINE40_Y_MAX ||
    line55.y < LINE55_Y_MIN ||
    line55.y > LINE55_Y_MAX ||
    line40.y - line55.y < MIN_VERTICAL_GAP
  ) {
    return fail(`unexpected widget y-coordinates (${Math.round(line40.y)}, ${Math.round(line55.y)})`);
  }

  const acro = doc.catalog.lookup(PDFName.of("AcroForm"));
  if (!(acro instanceof PDFDict)) return fail("missing AcroForm dictionary");
  const rootFields = acro.lookup(PDFName.of("Fields"));
  if (!(rootFields instanceof PDFArray)) return fail("missing AcroForm Fields array");

  const parentRef = findRefForDict(doc, parentDict);
  if (!parentRef) return fail("parent field dictionary is not an indirect object");

  let parentIdx = -1;
  for (let i = 0; i < rootFields.size(); i++) {
    if (rootFields.get(i) === parentRef) {
      parentIdx = i;
      break;
    }
  }
  if (parentIdx < 0) return fail("parent field is not registered in AcroForm Fields");

  detachWidgetAsRootTextField(parentDict, line40.dict, NJ_1040_LINE40_MILLIONS_FIELD);
  detachWidgetAsRootTextField(parentDict, line55.dict, NJ_1040_LINE55_MILLIONS_FIELD);

  rootFields.set(parentIdx, line40.ref);
  rootFields.insert(parentIdx + 1, line55.ref);

  return { ok: true, alreadySplit: false };
}
