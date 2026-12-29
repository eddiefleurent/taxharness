import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { PdfTextItem } from "../../src/parsers/pdf-layout-grid.js";
import { pdfTextPages } from "../../src/parsers/pdf-text-pages.js";

export async function pdfPages(path: string): Promise<PdfTextItem[][]> {
  const data = new Uint8Array(readFileSync(path));
  const task = getDocument({
    data,
    standardFontDataUrl: fileURLToPath(new URL("../../node_modules/pdfjs-dist/standard_fonts/", import.meta.url)),
  });
  const pdf = await task.promise;
  try {
    const pages = await pdfTextPages(pdf);
    if (pages === null) throw new Error(`Rotated page in ${path}`);
    return pages;
  } finally {
    await task.destroy();
  }
}
