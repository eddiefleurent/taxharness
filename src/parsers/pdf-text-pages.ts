import type { PdfTextItem } from "./pdf-layout-grid.js";

interface PdfTextContentEntryWithText {
  str: string;
  transform: readonly number[];
  width: number;
  height: number;
}

interface PdfTextContentEntryMarked {
  type: string;
}

type PdfTextContentEntry = PdfTextContentEntryWithText | PdfTextContentEntryMarked;

interface PdfTextContentLike {
  items: readonly PdfTextContentEntry[];
}

interface PdfPageLike {
  rotate: number;
  getTextContent(): Promise<PdfTextContentLike>;
  cleanup(): void;
}

export interface PdfDocumentLike {
  numPages: number;
  getPage(pageNumber: number): Promise<PdfPageLike>;
}

function toPdfTextItem(item: PdfTextContentEntry): PdfTextItem | null {
  if (!("str" in item)) return null;
  return {
    str: item.str,
    x: item.transform[4] ?? Number.NaN,
    y: item.transform[5] ?? Number.NaN,
    width: item.width,
    height: item.height,
    transform: item.transform,
  };
}

export interface PdfTextPagesLimits {
  maxPageItems?: number;
  maxPageChars?: number;
}

const DEFAULT_MAX_PAGE_ITEMS = 20_000;
const DEFAULT_MAX_PAGE_CHARS = 250_000;

export async function pdfTextPages(pdf: PdfDocumentLike, maxPages?: number, limits?: PdfTextPagesLimits): Promise<PdfTextItem[][] | null> {
  const maxPageItems = limits?.maxPageItems ?? DEFAULT_MAX_PAGE_ITEMS;
  const maxPageChars = limits?.maxPageChars ?? DEFAULT_MAX_PAGE_CHARS;
  if (maxPages !== undefined && pdf.numPages > maxPages) return null;
  const pages: PdfTextItem[][] = [];
  for (let number = 1; number <= pdf.numPages; number++) {
    const page = await pdf.getPage(number);
    try {
      if (page.rotate % 360 !== 0) return null;
      const content = await page.getTextContent();
      const pageItems: PdfTextItem[] = [];
      let pageChars = 0;
      for (const item of content.items) {
        const text = toPdfTextItem(item);
        if (!text) continue;
        pageItems.push(text);
        pageChars += text.str.length;
        if (!(pageItems.length <= maxPageItems) || !(pageChars <= maxPageChars)) return null;
      }
      pages.push(pageItems);
    } finally {
      page.cleanup();
    }
  }
  return pages;
}
