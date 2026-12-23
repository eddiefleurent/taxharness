import { PDFDict, type PDFDocument, PDFName, PDFPageLeaf, PDFPageTree } from "pdf-lib";
import { INGEST_MAX_PDF_PAGE_TREE_DEPTH } from "../../security/pdf-preflight.js";
import type { PdfTreeReadError } from "./pdf-readback.js";

export function validatePdfPageTreeBounded(doc: PDFDocument, maxPages: number, maxTreeNodes: number): PdfTreeReadError | null {
  let root: unknown;
  try {
    root = doc.catalog.Pages();
  } catch {
    return "invalid_or_encrypted_pdf";
  }
  const parentKey = PDFName.of("Parent");
  const stack: Array<{ node: unknown; parent: PDFPageTree | undefined; depth: number }> = [{ node: root, parent: undefined, depth: 1 }];
  const seen = new WeakSet<object>();
  let nodes = 0;
  let pages = 0;
  while (stack.length > 0) {
    const entry = stack.pop();
    if (!entry) continue;
    const { node, parent, depth } = entry;
    if (depth > INGEST_MAX_PDF_PAGE_TREE_DEPTH) return "too_complex";
    if (!(node instanceof PDFDict)) return "invalid_or_encrypted_pdf";
    if (seen.has(node)) return "too_complex";
    seen.add(node);
    const resolvedParent = node.lookup(parentKey);
    if (parent === undefined ? node.has(parentKey) : resolvedParent !== undefined && resolvedParent !== parent) return "too_complex";
    nodes += 1;
    if (nodes > maxTreeNodes) return "too_complex";
    if (node instanceof PDFPageLeaf) {
      pages += 1;
      if (pages > maxPages) return "too_large";
    } else if (node instanceof PDFPageTree) {
      const kids = node.Kids();
      if (kids.size() > maxTreeNodes - nodes) return "too_complex";
      for (let i = 0; i < kids.size(); i++) {
        stack.push({ node: doc.context.lookup(kids.get(i)), parent: node, depth: depth + 1 });
      }
    } else {
      return "invalid_or_encrypted_pdf";
    }
  }
  return pages === 0 ? "invalid_or_encrypted_pdf" : null;
}
