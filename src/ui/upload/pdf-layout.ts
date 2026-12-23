import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist/types/src/display/api.js";
import { type LayoutMode, reconstructLayoutPages } from "../../parsers/pdf-layout-grid.js";
import { pdfTextPages } from "../../parsers/pdf-text-pages.js";
import { BROWSER_MAX_PDF_BYTES, browserPdfRuntime, loadPdfJs, openHardenedBrowserPdfTask } from "./browser-pdf-loader.js";

const MAX_LAYOUT_PAGES = 200;

export { browserPdfRuntime, loadPdfJs };

export interface BrowserPdfLayoutOptions {
  mode: LayoutMode;
}

export async function extractBrowserPdfLayoutPages(file: File, options: BrowserPdfLayoutOptions): Promise<string[] | null> {
  if (file.size > BROWSER_MAX_PDF_BYTES) return null;
  let task: PDFDocumentLoadingTask | undefined;
  try {
    task = await openHardenedBrowserPdfTask(file);
    const pdf = await task.promise;
    const pages = await pdfTextPages(pdf, MAX_LAYOUT_PAGES);
    if (pages === null) return null;
    return reconstructLayoutPages(pages, { mode: options.mode });
  } catch {
    return null;
  } finally {
    await task?.destroy().catch(() => undefined);
  }
}

export async function extractBrowserPdfText(file: File, signal?: AbortSignal): Promise<string> {
  if (file.size > BROWSER_MAX_PDF_BYTES) {
    const limitMb = Math.round(BROWSER_MAX_PDF_BYTES / (1024 * 1024));
    throw new Error(`PDF exceeds the ${limitMb} MB local cross-check limit. Paste the 1040 text below, or type the lines.`);
  }
  const { prepareBrowserPdf } = await import("./pdf-unlock.js");
  const pages = await extractBrowserPdfLayoutPages(await prepareBrowserPdf(file, false, signal), { mode: "drop-rotated" });
  const text = pages?.join("\n\n").trim() ?? "";
  if (text === "") {
    throw new Error(
      "No readable text was found in this PDF locally (it may be scanned, rotated, or encrypted). Paste the 1040 text below, or type the lines.",
    );
  }
  return text;
}

export interface BrowserPdfDocument {
  renderPage(number: number, canvas: HTMLCanvasElement, signal: AbortSignal, scale?: number): Promise<void>;
  getPageCount(): Promise<number>;
  destroy(): Promise<void>;
}

export function openBrowserPdfDocument(file: Blob): BrowserPdfDocument {
  let disposed = false;
  let task: PDFDocumentLoadingTask | undefined;
  let documentPromise: Promise<PDFDocumentProxy> | undefined;
  let destruction: Promise<void> | undefined;
  let activeRender: { task: RenderTask; done: Promise<void> } | undefined;

  function loadDocument(): Promise<PDFDocumentProxy> {
    if (disposed || file.size > BROWSER_MAX_PDF_BYTES) {
      return Promise.reject(new Error("Page preview unavailable"));
    }
    documentPromise ??= (async () => {
      const checkDisposed = () => {
        if (disposed) throw new Error("Page preview unavailable");
      };
      task = await openHardenedBrowserPdfTask(file, { onCheckCancelled: checkDisposed });
      if (disposed) {
        await destroy();
        throw new Error("Page preview unavailable");
      }
      return await task.promise;
    })();
    return documentPromise;
  }

  async function destroy(): Promise<void> {
    disposed = true;
    activeRender?.task.cancel();
    if (!task) return;
    destruction ??= task.destroy().catch(() => undefined);
    await destruction;
  }

  async function getPageCount(): Promise<number> {
    const document = await loadDocument();
    return typeof document.numPages === "number" && Number.isSafeInteger(document.numPages) && document.numPages >= 1
      ? document.numPages
      : 1;
  }

  async function renderPage(number: number, canvas: HTMLCanvasElement, signal: AbortSignal, scale?: number): Promise<void> {
    if (!Number.isSafeInteger(number) || number < 1 || file.size > BROWSER_MAX_PDF_BYTES) {
      throw new Error("Page preview unavailable");
    }
    if (signal.aborted || disposed) return;
    let page: PDFPageProxy | undefined;
    let renderTask: RenderTask | undefined;
    const stop = () => renderTask?.cancel();
    signal.addEventListener("abort", stop, { once: true });
    try {
      const document = await loadDocument();
      if (signal.aborted || disposed) return;
      page = await document.getPage(number);
      if (signal.aborted || disposed) return;
      while (activeRender) {
        const prior = activeRender;
        prior.task.cancel();
        await prior.done;
        if (signal.aborted || disposed) return;
      }
      const base = page.getViewport({ scale: 1 });
      const defaultScale = Math.min(2, 1600 / Math.max(base.width, base.height));
      const requestedScale = scale !== undefined && Number.isFinite(scale) && scale > 0 ? Math.min(4, Math.max(0.5, scale)) : defaultScale;
      const viewport = page.getViewport({ scale: Math.min(requestedScale, 3200 / Math.max(base.width, base.height)) });
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      renderTask = page.render({ canvas, viewport });
      const current = { task: renderTask, done: renderTask.promise.catch(() => undefined) };
      activeRender = current;
      try {
        await renderTask.promise;
      } finally {
        if (activeRender === current) activeRender = undefined;
      }
    } catch (error) {
      if (signal.aborted || disposed) return;
      throw error;
    } finally {
      signal.removeEventListener("abort", stop);
      page?.cleanup();
    }
  }

  return { renderPage, getPageCount, destroy };
}
