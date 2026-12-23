import type { PDFDocument } from "pdf-lib";
import { toBase64 } from "../../redaction/index.js";
import {
  bindPdfWidgetPages,
  INGEST_MAX_FILE_BYTES,
  PdfPageCountError,
  preflightPdfBytes,
  validatePdfAcroForm,
  validatePdfPageTree,
} from "../../security/index.js";
import { hasEncryptDictionary } from "../../security/pdf-preflight.js";
import { unlockLocalPdf } from "../../security/pdf-unlock.js";
import { IngestPageLimitError, type PdfSource } from "../types.js";
import { flattenPdfAcroForm } from "./native-pdf-flatten.js";

export const MAX_NATIVE_PDF_PAGE_BYTES = 8 * 1024 * 1024;

export interface NativePdfPage {
  url: string;
  pageIdentity: string;
}

export interface NativePdfDocument {
  pageCount: number;
  pageUrl: (pageIndex: number) => Promise<string>;
  page?: (pageIndex: number) => Promise<NativePdfPage>;
  close?: () => void;
}

export interface PageWorkItem {
  filename: string;
  documentIndex: number;
  pageIndex: number;
  page: string;
  source?: PdfSource;
  isPdf: boolean;
  nativePdf?: NativePdfDocument;
}

let pdfCopyTail: Promise<void> = Promise.resolve();

async function runSerializedPdfCopy<T>(work: () => Promise<T>): Promise<T> {
  const prev = pdfCopyTail;
  let release: (() => void) | undefined;
  pdfCopyTail = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    return await work();
  } finally {
    release?.();
  }
}

export async function nativePdfPageIdentity(bytes: Uint8Array): Promise<string> {
  const view =
    bytes.buffer instanceof ArrayBuffer ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : new Uint8Array(bytes);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", view));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function openNativePdf(
  bytes: Uint8Array,
  maxPages: number,
  maxPageBytes: number = MAX_NATIVE_PDF_PAGE_BYTES,
  maxTotalBytes: number = INGEST_MAX_FILE_BYTES,
): Promise<NativePdfDocument> {
  let workingBytes = bytes;
  if (workingBytes.byteLength > maxTotalBytes) throw new PdfPageCountError("too_large");
  if (hasEncryptDictionary(workingBytes)) {
    const unlocked = await unlockLocalPdf(workingBytes, async () => null, maxTotalBytes, undefined, maxPages);
    if (unlocked.kind === "unlocked") workingBytes = unlocked.bytes;
    else if (unlocked.kind !== "plain") throw new PdfPageCountError("encrypted");
  }
  await preflightPdfBytes(workingBytes, maxTotalBytes);
  const { EncryptedPDFError, PDFDocument, PDFName, ParseSpeeds } = await import("pdf-lib");
  let loaded: PDFDocument;
  try {
    loaded = await PDFDocument.load(workingBytes, { updateMetadata: false, capNumbers: true, parseSpeed: ParseSpeeds.Fastest });
  } catch (error) {
    throw new PdfPageCountError(error instanceof EncryptedPDFError ? "encrypted" : "unreadable");
  }
  let sourcePages: ReturnType<PDFDocument["getPages"]>;
  try {
    const validatedPages = await validatePdfPageTree(loaded, maxPages);
    if (validatedPages > maxPages) throw new IngestPageLimitError(maxPages);
    sourcePages = loaded.getPages();
  } catch (error) {
    if (error instanceof PdfPageCountError || error instanceof IngestPageLimitError) throw error;
    throw new PdfPageCountError("unreadable");
  }
  const pageCount = sourcePages.length;
  if (pageCount > maxPages) throw new IngestPageLimitError(maxPages);
  if (pageCount < 1) throw new PdfPageCountError("unreadable");

  if (loaded.catalog.get(PDFName.of("AcroForm"))) {
    try {
      await validatePdfAcroForm(loaded);
      await bindPdfWidgetPages(loaded);
      await flattenPdfAcroForm(loaded, sourcePages);
    } catch (error) {
      if (error instanceof PdfPageCountError) throw error;
      throw new PdfPageCountError("unreadable");
    }
  }
  const pageKeys = new Set([
    "Type",
    "Parent",
    "Resources",
    "MediaBox",
    "CropBox",
    "BleedBox",
    "TrimBox",
    "ArtBox",
    "Rotate",
    "Contents",
    "Group",
    "UserUnit",
  ]);
  for (const { node } of sourcePages) {
    for (const key of node.keys()) if (!pageKeys.has(key.decodeText())) node.delete(key);
  }
  let source: PDFDocument | null = loaded;
  const savePage = async (pageIndex: number): Promise<Uint8Array> =>
    runSerializedPdfCopy(async () => {
      if (!source) throw new PdfPageCountError("unreadable");
      try {
        const page = await PDFDocument.create({ updateMetadata: false });
        const [copied] = await page.copyPages(source, [pageIndex]);
        if (!copied) throw new PdfPageCountError("unreadable");
        page.addPage(copied);
        const saved = await page.save({ addDefaultPage: false, updateFieldAppearances: false });
        if (saved.byteLength > maxPageBytes) throw new PdfPageCountError("too_large");
        return saved;
      } catch (error) {
        if (error instanceof PdfPageCountError) throw error;
        throw new PdfPageCountError("unreadable");
      }
    });
  return {
    pageCount,
    pageUrl: async (pageIndex) => `data:application/pdf;base64,${toBase64(await savePage(pageIndex))}`,
    page: async (pageIndex) => {
      const saved = await savePage(pageIndex);
      return { url: `data:application/pdf;base64,${toBase64(saved)}`, pageIdentity: await nativePdfPageIdentity(saved) };
    },
    close: () => {
      source = null;
    },
  };
}
