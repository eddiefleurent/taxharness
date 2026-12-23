import type { PDFDocumentLoadingTask } from "pdfjs-dist/types/src/display/api.js";
import { INGEST_MAX_FILE_BYTES, INGEST_MAX_PDF_IMAGE_PIXELS, PdfPageCountError, preflightPdfBytes } from "../../security/pdf-preflight.js";

export const BROWSER_MAX_PDF_BYTES = INGEST_MAX_FILE_BYTES;

export const HARDENED_PDFJS_OPTIONS = {
  disableFontFace: true,
  isEvalSupported: false,
  maxImageSize: INGEST_MAX_PDF_IMAGE_PIXELS,
  useSystemFonts: true,
  useWasm: false,
  useWorkerFetch: false,
  verbosity: 0,
} as const;

function isNodeLikeRuntime(): boolean {
  return typeof process !== "undefined" && typeof process.versions?.node === "string";
}

type PdfJsModule = typeof import("pdfjs-dist");

async function importPdfJs(): Promise<PdfJsModule> {
  if (isNodeLikeRuntime()) {
    const legacySpecifier = ["pdfjs-dist", "legacy", "build", "pdf.mjs"].join("/");
    return await import(legacySpecifier);
  }
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).href;
  return pdfjs;
}

let pdfJsPromise: ReturnType<typeof importPdfJs> | null | undefined;

export function loadPdfJs(): ReturnType<typeof importPdfJs> {
  pdfJsPromise ??= importPdfJs().catch((error: unknown) => {
    pdfJsPromise = null;
    throw error;
  });
  return pdfJsPromise;
}

export const browserPdfRuntime: { loadPdfJs: () => Promise<Pick<Awaited<ReturnType<typeof loadPdfJs>>, "getDocument">> } = { loadPdfJs };

interface OpenHardenedBrowserPdfOptions {
  maxBytes?: number;
  onCheckCancelled?: () => void;
}

export async function openHardenedBrowserPdfTask(file: Blob, options?: OpenHardenedBrowserPdfOptions): Promise<PDFDocumentLoadingTask> {
  const maxBytes = options?.maxBytes ?? BROWSER_MAX_PDF_BYTES;
  if (file.size === 0) throw new PdfPageCountError("unreadable");
  if (file.size > maxBytes) throw new PdfPageCountError("too_large");
  options?.onCheckCancelled?.();
  const data = new Uint8Array(await file.arrayBuffer());
  options?.onCheckCancelled?.();
  if (data.byteLength > maxBytes) throw new PdfPageCountError("too_large");
  await preflightPdfBytes(data, maxBytes);
  options?.onCheckCancelled?.();
  const pdfjs = await browserPdfRuntime.loadPdfJs();
  options?.onCheckCancelled?.();
  return pdfjs.getDocument({ data, ...HARDENED_PDFJS_OPTIONS });
}
