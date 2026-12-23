import { fileURLToPath } from "node:url";
import {
  isJpegBytes,
  MAX_TRIAGE_IMAGE_BYTES,
  MAX_TRIAGE_IMAGE_DIMENSION,
  MAX_TRIAGE_IMAGES_TOTAL_BYTES,
  TRIAGE_JPEG_QUALITY,
} from "../../pipeline/triage-image-limits.js";
import type { IngestDocument } from "../../pipeline/types.js";
import { toBase64 } from "../../redaction/index.js";
import { INGEST_MAX_PDF_IMAGE_PIXELS } from "../../security/pdf-preflight.js";
import { isNonNullObject } from "../../tax/core/guards.js";

interface HeadlessCanvasContext {
  fillStyle: string;
  fillRect(x: number, y: number, width: number, height: number): void;
}

interface HeadlessCanvas {
  getContext(type: "2d"): HeadlessCanvasContext | null;
  encode(format: "jpeg", quality?: number): Promise<Uint8Array>;
}

interface HeadlessCanvasModule {
  createCanvas(width: number, height: number): HeadlessCanvas;
}

interface HeadlessPdfRenderer {
  renderPageImage: (documentIndex: number, pageIndex: number) => Promise<string | null>;
  close: () => Promise<void>;
}

interface PdfViewportLike {
  width: number;
  height: number;
}

interface PdfPageLike {
  getViewport(params: { scale: number }): PdfViewportLike;
  render(params: { canvasContext: HeadlessCanvasContext; canvas: HeadlessCanvas; viewport: PdfViewportLike }): {
    promise: Promise<unknown>;
  };
  cleanup(): void;
}

interface PdfDocumentLike {
  numPages: number;
  getPage(pageNumber: number): Promise<PdfPageLike>;
}

interface PdfLoadingTaskLike {
  promise: Promise<PdfDocumentLike>;
  destroy(): Promise<void>;
}

interface PdfJsLike {
  getDocument(params: Record<string, unknown>): PdfLoadingTaskLike;
}

interface OpenPdfHandle {
  pdf: PdfDocumentLike;
  destroy: () => Promise<void>;
}

const STANDARD_FONT_DATA_URL = fileURLToPath(new URL("../../../node_modules/pdfjs-dist/standard_fonts/", import.meta.url));
const JPEG_QUALITY_PERCENT = Math.round(TRIAGE_JPEG_QUALITY * 100);

let cachedCanvasPromise: Promise<HeadlessCanvasModule | null> | null = null;
let cachedPdfJsPromise: Promise<PdfJsLike | null> | null = null;

function isHeadlessCanvas(value: unknown): value is HeadlessCanvas {
  return isNonNullObject(value) && typeof value.getContext === "function" && typeof value.encode === "function";
}

function asCanvasModule(mod: unknown): HeadlessCanvasModule | null {
  if (!isNonNullObject(mod) || typeof mod.createCanvas !== "function") return null;
  const createCanvasFn = mod.createCanvas;
  return {
    createCanvas(width: number, height: number): HeadlessCanvas {
      const created: unknown = createCanvasFn.call(mod, width, height);
      if (!isHeadlessCanvas(created)) throw new Error("Invalid canvas instance");
      return created;
    },
  };
}

function loadDefaultCanvas(): Promise<HeadlessCanvasModule | null> {
  cachedCanvasPromise ??= (async (): Promise<HeadlessCanvasModule | null> => {
    try {
      const mod: unknown = await import("@napi-rs/canvas");
      return asCanvasModule(mod);
    } catch {
      return null;
    }
  })();
  return cachedCanvasPromise;
}

function loadDefaultPdfJs(): Promise<PdfJsLike | null> {
  cachedPdfJsPromise ??= (async (): Promise<PdfJsLike | null> => {
    try {
      const mod: unknown = await import("pdfjs-dist/legacy/build/pdf.mjs");
      if (!isNonNullObject(mod) || typeof mod.getDocument !== "function") return null;
      const getDocumentFn = mod.getDocument;
      return {
        getDocument(params: Record<string, unknown>): PdfLoadingTaskLike {
          const task: unknown = getDocumentFn.call(mod, params);
          if (!isNonNullObject(task) || typeof task.destroy !== "function" || !(task.promise instanceof Promise)) {
            throw new Error("Invalid pdfjs loading task");
          }
          const destroyFn = task.destroy;
          return {
            promise: task.promise,
            destroy: async () => {
              await destroyFn.call(task);
            },
          };
        },
      };
    } catch {
      return null;
    }
  })();
  return cachedPdfJsPromise;
}

export function createHeadlessPdfPageRenderer(
  pdfDocs: readonly IngestDocument[],
  options: {
    loadCanvas?: () => Promise<HeadlessCanvasModule | null>;
    loadPdfJs?: () => Promise<PdfJsLike | null>;
    maxImageBytes?: number;
    maxTotalBytes?: number;
  } = {},
): HeadlessPdfRenderer {
  const docsByIndex = new Map<number, Uint8Array>();
  for (const [index, doc] of pdfDocs.entries()) {
    if (doc.content instanceof Uint8Array && doc.content.length > 0) {
      docsByIndex.set(doc.uploadIndex ?? index, doc.content);
    }
  }
  const loadCanvas = options.loadCanvas ?? loadDefaultCanvas;
  const loadPdfJs = options.loadPdfJs ?? loadDefaultPdfJs;
  const maxImageBytes = options.maxImageBytes ?? MAX_TRIAGE_IMAGE_BYTES;
  const maxTotalBytes = options.maxTotalBytes ?? MAX_TRIAGE_IMAGES_TOTAL_BYTES;
  const openHandles = new Map<number, Promise<OpenPdfHandle | null>>();
  let totalBytes = 0;
  let closed = false;

  const openDocument = (documentIndex: number): Promise<OpenPdfHandle | null> => {
    const existing = openHandles.get(documentIndex);
    if (existing) return existing;
    const bytes = docsByIndex.get(documentIndex);
    if (!bytes) return Promise.resolve(null);
    const opening = (async (): Promise<OpenPdfHandle | null> => {
      const pdfjs = await loadPdfJs();
      if (!pdfjs || closed) return null;
      let task: PdfLoadingTaskLike | undefined;
      try {
        task = pdfjs.getDocument({
          data: bytes.slice(),
          isEvalSupported: false,
          maxImageSize: INGEST_MAX_PDF_IMAGE_PIXELS,
          useSystemFonts: false,
          disableFontFace: true,
          useWasm: false,
          useWorkerFetch: false,
          verbosity: 0,
          standardFontDataUrl: STANDARD_FONT_DATA_URL,
        });
        const pdf = await task.promise;
        if (closed) {
          await task.destroy().catch(() => undefined);
          return null;
        }
        const activeTask = task;
        return { pdf, destroy: () => activeTask.destroy() };
      } catch {
        await task?.destroy().catch(() => undefined);
        return null;
      }
    })();
    openHandles.set(documentIndex, opening);
    return opening;
  };

  return {
    async renderPageImage(documentIndex: number, pageIndex: number): Promise<string | null> {
      if (closed || !Number.isInteger(pageIndex) || pageIndex < 0 || totalBytes >= maxTotalBytes) return null;
      const canvasMod = await loadCanvas();
      if (!canvasMod || closed) return null;
      const handle = await openDocument(documentIndex);
      if (!handle || closed) return null;
      const pageNumber = pageIndex + 1;
      if (pageNumber < 1 || pageNumber > handle.pdf.numPages) return null;
      let page: PdfPageLike | undefined;
      try {
        page = await handle.pdf.getPage(pageNumber);
        const base = page.getViewport({ scale: 1 });
        const longest = Math.max(base.width, base.height);
        if (!Number.isFinite(longest) || longest <= 0) return null;
        const scale = Math.min(MAX_TRIAGE_IMAGE_DIMENSION / longest, 2.5);
        const viewport = page.getViewport({ scale });
        const width = Math.max(1, Math.floor(viewport.width));
        const height = Math.max(1, Math.floor(viewport.height));
        const canvas = canvasMod.createCanvas(width, height);
        const context = canvas.getContext("2d");
        if (!context) return null;
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, width, height);
        await page.render({ canvasContext: context, canvas, viewport }).promise;
        const bytes = await canvas.encode("jpeg", JPEG_QUALITY_PERCENT);
        if (bytes.length === 0 || bytes.length > maxImageBytes || !isJpegBytes(bytes)) return null;
        if (totalBytes + bytes.length > maxTotalBytes) return null;
        totalBytes += bytes.length;
        return toBase64(bytes);
      } catch {
        return null;
      } finally {
        try {
          page?.cleanup();
        } catch {
          void 0;
        }
      }
    },
    async close(): Promise<void> {
      closed = true;
      const pending = [...openHandles.values()];
      openHandles.clear();
      const handles = await Promise.all(pending.map((p) => p.catch(() => null)));
      await Promise.all(handles.map((handle) => handle?.destroy().catch(() => undefined)));
    },
  };
}
