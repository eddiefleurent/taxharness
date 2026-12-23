import type { PDFDict, PDFDocument, PDFHexString, PDFPageTree, PDFString } from "pdf-lib";
import { INGEST_MAX_PDF_PAGE_TREE_DEPTH, INGEST_MAX_PDF_PAGE_TREE_NODES, PdfPageCountError } from "./pdf-preflight.js";

export const INGEST_MAX_PDF_ACROFORM_FIELDS = 10_000;
export const INGEST_MAX_PDF_ACROFORM_DEPTH = 32;
export const INGEST_MAX_PDF_ANNOTATIONS = 10_000;
export const INGEST_MAX_PDF_ACROFORM_VALUE_CHARS = 4_096;
export const INGEST_MAX_PDF_ACROFORM_TOTAL_TEXT_CHARS = 1_000_000;

const MAX_RAW_ACROFORM_VALUE_BYTES = INGEST_MAX_PDF_ACROFORM_VALUE_CHARS * 8 + 16;

function measureAcroFormStringLength(value: PDFString | PDFHexString): number {
  if (value.sizeInBytes() > MAX_RAW_ACROFORM_VALUE_BYTES) throw new PdfPageCountError("too_large");
  const decoded = value.decodeText();
  if (decoded.length > INGEST_MAX_PDF_ACROFORM_VALUE_CHARS) throw new PdfPageCountError("too_large");
  return decoded.length;
}

export async function validatePdfPageTree(doc: PDFDocument, maxPages?: number): Promise<number> {
  const { PDFDict, PDFName, PDFPageLeaf, PDFPageTree } = await import("pdf-lib");
  const parentKey = PDFName.of("Parent");
  const stack: Array<{ node: unknown; parent: PDFPageTree | undefined; depth: number }> = [
    { node: doc.catalog.Pages(), parent: undefined, depth: 1 },
  ];
  const seen = new WeakSet<object>();
  let nodes = 0;
  let pages = 0;
  while (stack.length > 0) {
    const entry = stack.pop();
    if (!entry) continue;
    const { node, parent, depth } = entry;
    if (depth > INGEST_MAX_PDF_PAGE_TREE_DEPTH) throw new PdfPageCountError("too_complex");
    if (!(node instanceof PDFDict)) throw new PdfPageCountError("unreadable");
    if (seen.has(node)) throw new PdfPageCountError("too_complex");
    seen.add(node);
    const resolvedParent = node.lookup(parentKey);
    if (parent === undefined ? node.has(parentKey) : resolvedParent !== undefined && resolvedParent !== parent) {
      throw new PdfPageCountError("too_complex");
    }
    nodes += 1;
    if (nodes > INGEST_MAX_PDF_PAGE_TREE_NODES) throw new PdfPageCountError("too_complex");
    if (node instanceof PDFPageLeaf) {
      pages += 1;
      if (maxPages !== undefined && pages > maxPages) return pages;
    } else if (node instanceof PDFPageTree) {
      const kids = node.Kids();
      if (kids.size() > INGEST_MAX_PDF_PAGE_TREE_NODES - nodes) throw new PdfPageCountError("too_complex");
      for (const kid of kids.asArray()) stack.push({ node: doc.context.lookup(kid), parent: node, depth: depth + 1 });
    } else {
      throw new PdfPageCountError("unreadable");
    }
  }
  if (pages === 0) throw new PdfPageCountError("unreadable");
  return pages;
}

export async function validatePdfAcroForm(doc: PDFDocument): Promise<void> {
  const { PDFArray, PDFDict, PDFHexString, PDFName, PDFRef, PDFString } = await import("pdf-lib");
  const acroForm = doc.catalog.lookup(PDFName.of("AcroForm"));
  if (!(acroForm instanceof PDFDict)) return;
  const fieldsArray = acroForm.lookup(PDFName.of("Fields"));
  if (!(fieldsArray instanceof PDFArray) || fieldsArray.size() === 0) return;
  if (fieldsArray.size() > INGEST_MAX_PDF_ACROFORM_FIELDS) throw new PdfPageCountError("too_large");

  const parentKey = PDFName.of("Parent");
  const kidsKey = PDFName.of("Kids");
  const valueKey = PDFName.of("V");
  const seenDicts = new WeakSet<object>();
  const seenRefs = new Set<string>();
  const stack: Array<{ ref: unknown; dict: PDFDict; parent: PDFDict | undefined; depth: number; inheritedValueLength: number }> = [];

  const measureFieldValue = (dict: PDFDict): { present: boolean; length: number } => {
    const value = dict.lookup(valueKey);
    if (value === undefined) return { present: false, length: 0 };
    if (value instanceof PDFString || value instanceof PDFHexString) {
      return { present: true, length: measureAcroFormStringLength(value) };
    }
    if (value instanceof PDFArray) {
      if (value.size() > INGEST_MAX_PDF_ACROFORM_VALUE_CHARS) throw new PdfPageCountError("too_large");
      let length = 0;
      for (let i = 0; i < value.size(); i++) {
        const entry = value.lookup(i);
        if (entry instanceof PDFString || entry instanceof PDFHexString) {
          length += measureAcroFormStringLength(entry);
          if (length > INGEST_MAX_PDF_ACROFORM_VALUE_CHARS) throw new PdfPageCountError("too_large");
        }
      }
      return { present: true, length };
    }
    return { present: true, length: 0 };
  };

  for (let i = fieldsArray.size() - 1; i >= 0; i--) {
    const ref = fieldsArray.get(i);
    const dict = fieldsArray.lookup(i);
    if (dict instanceof PDFDict) {
      stack.push({ ref, dict, parent: undefined, depth: 1, inheritedValueLength: 0 });
    }
  }

  let visited = 0;
  let totalTextChars = 0;
  while (stack.length > 0) {
    const frame = stack.pop();
    if (!frame) continue;
    if (frame.depth > INGEST_MAX_PDF_ACROFORM_DEPTH) throw new PdfPageCountError("too_complex");
    if (seenDicts.has(frame.dict)) throw new PdfPageCountError("too_complex");
    seenDicts.add(frame.dict);
    if (frame.ref instanceof PDFRef) {
      const refKey = frame.ref.toString();
      if (seenRefs.has(refKey)) throw new PdfPageCountError("too_complex");
      seenRefs.add(refKey);
    }
    const resolvedParent = frame.dict.lookup(parentKey);
    if (frame.parent === undefined ? frame.dict.has(parentKey) : resolvedParent !== undefined && resolvedParent !== frame.parent) {
      throw new PdfPageCountError("too_complex");
    }
    visited += 1;
    if (visited > INGEST_MAX_PDF_ACROFORM_FIELDS) throw new PdfPageCountError("too_large");

    const ownValue = measureFieldValue(frame.dict);
    const effectiveValueLength = ownValue.present ? ownValue.length : frame.inheritedValueLength;

    const kids = frame.dict.lookup(kidsKey);
    let dictKids = 0;
    if (kids instanceof PDFArray) {
      if (kids.size() > INGEST_MAX_PDF_ACROFORM_FIELDS - visited) throw new PdfPageCountError("too_large");
      for (let i = kids.size() - 1; i >= 0; i--) {
        const kidRef = kids.get(i);
        const kidDict = kids.lookup(i);
        if (kidDict instanceof PDFDict) {
          dictKids += 1;
          stack.push({
            ref: kidRef,
            dict: kidDict,
            parent: frame.dict,
            depth: frame.depth + 1,
            inheritedValueLength: effectiveValueLength,
          });
        }
      }
    }
    if (dictKids === 0 && effectiveValueLength > 0) {
      totalTextChars += effectiveValueLength;
      if (totalTextChars > INGEST_MAX_PDF_ACROFORM_TOTAL_TEXT_CHARS) throw new PdfPageCountError("too_large");
    }
  }
}

export async function bindPdfWidgetPages(doc: PDFDocument): Promise<void> {
  const { PDFArray, PDFDict, PDFName } = await import("pdf-lib");
  const pageKey = PDFName.of("P");
  const annotsKey = PDFName.of("Annots");
  const pages = doc.getPages();
  const pageRefs = new Set<unknown>(pages.map((page) => page.ref));
  let total = 0;
  for (const page of pages) {
    const annots = page.node.lookup(annotsKey);
    if (!(annots instanceof PDFArray)) continue;
    total += annots.size();
    if (total > INGEST_MAX_PDF_ANNOTATIONS) throw new PdfPageCountError("too_complex");
    for (let i = 0; i < annots.size(); i++) {
      const annot = annots.lookup(i);
      if (annot instanceof PDFDict && !pageRefs.has(annot.get(pageKey))) annot.set(pageKey, page.ref);
    }
  }
}
