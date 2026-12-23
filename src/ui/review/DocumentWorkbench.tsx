import { type CSSProperties, type TouchEvent, useEffect, useMemo, useRef, useState } from "react";
import type { PdfSource } from "../../pipeline/types.js";
import type { BrowserPdf } from "../shared/PdfSourceLink.js";
import type { FocusedPdfSource, MobileSheetSize } from "../shared/pdf-viewer-context.js";
import {
  computePdfRenderScale,
  DEFAULT_PDF_ZOOM,
  formatPdfZoomPercent,
  MAX_PDF_ZOOM,
  MIN_PDF_ZOOM,
  pinchPdfZoom,
  stepPdfZoom,
  touchPairDistance,
} from "../shared/pdf-zoom.js";
import { type BrowserPdfDocument, openBrowserPdfDocument } from "../upload/pdf-layout.js";

function updatePageCountEntry(current: ReadonlyMap<number, number>, uploadIndex: number, count: number): ReadonlyMap<number, number> {
  if (current.get(uploadIndex) === count) return current;
  const next = new Map(current);
  next.set(uploadIndex, count);
  return next;
}

function PageCanvas({
  document,
  file,
  number,
  zoom,
}: {
  document?: BrowserPdfDocument | undefined;
  file: Blob;
  number: number;
  zoom: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const lastRenderedRef = useRef<{ file: Blob; number: number; scale: number } | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "unavailable">("loading");
  const scale = computePdfRenderScale(zoom);

  useEffect(() => {
    const previous = lastRenderedRef.current;
    lastRenderedRef.current = null;
    const isSamePageZoom = previous?.file === file && previous.number === number;
    if (!isSamePageZoom) {
      setStatus("loading");
    }
    const canvas = ref.current;
    if (!canvas || !document) return;
    const controller = new AbortController();
    void document.renderPage(number, canvas, controller.signal, scale).then(
      () => {
        if (controller.signal.aborted) return;
        lastRenderedRef.current = { file, number, scale };
        setStatus("ready");
      },
      () => {
        if (!controller.signal.aborted) setStatus("unavailable");
      },
    );
    return () => controller.abort();
  }, [document, file, number, scale]);

  const canvasStyle: CSSProperties & Record<"--pdf-zoom", string> = { "--pdf-zoom": `${zoom}` };

  return (
    <>
      <canvas ref={ref} style={canvasStyle} hidden={status !== "ready"} aria-label={`Source PDF page ${number}`} role="img" />
      {status === "loading" && <p role="status">Rendering the source page on this device…</p>}
      {status === "unavailable" && <p role="status">This page couldn’t be rendered. You can still open the source PDF.</p>}
    </>
  );
}

function sourceKey({ uploadIndex, physicalPage }: PdfSource) {
  return `${uploadIndex}-${physicalPage ?? 1}`;
}

function normalizeSource(source: PdfSource): PdfSource {
  return { uploadIndex: source.uploadIndex, physicalPage: source.physicalPage ?? 1 };
}

export default function DocumentWorkbench({
  itemId,
  sources,
  focusedSource,
  pdfs,
  sheetSize = "half",
  onToggleSheetSize,
  onClose,
}: {
  itemId?: string | undefined;
  sources: readonly PdfSource[];
  focusedSource?: FocusedPdfSource | null | undefined;
  pdfs?: ReadonlyMap<number, BrowserPdf> | undefined;
  sheetSize?: MobileSheetSize | undefined;
  onToggleSheetSize?: (() => void) | undefined;
  onClose?: (() => void) | undefined;
}) {
  const [selected, setSelected] = useState<string>();
  const [previousItemId, setPreviousItemId] = useState(itemId);
  const [previousFocusSeq, setPreviousFocusSeq] = useState(focusedSource?.seq ?? 0);
  const [zoom, setZoom] = useState(DEFAULT_PDF_ZOOM);
  const [pageCounts, setPageCounts] = useState<ReadonlyMap<number, number>>(() => new Map());
  const pinchRef = useRef<{ startDistance: number; startZoom: number } | null>(null);

  if (previousItemId !== itemId) {
    setPreviousItemId(itemId);
    if (selected !== undefined) setSelected(undefined);
  }
  const currentFocusSeq = focusedSource?.seq ?? 0;
  if (previousFocusSeq !== currentFocusSeq) {
    setPreviousFocusSeq(currentFocusSeq);
    if (focusedSource && pdfs?.has(focusedSource.source.uploadIndex)) {
      setSelected(sourceKey(focusedSource.source));
    }
  }

  const linkedAvailable = useMemo(() => {
    const map = new Map<string, PdfSource>();
    for (const item of sources) {
      if (!pdfs?.has(item.uploadIndex)) continue;
      const normalized = normalizeSource(item);
      map.set(sourceKey(normalized), normalized);
    }
    return [...map.values()];
  }, [sources, pdfs]);

  const fallbackFirst = useMemo(() => {
    if (!pdfs || pdfs.size === 0) return undefined;
    const firstUploadIndex = pdfs.keys().next().value;
    return firstUploadIndex === undefined ? undefined : { uploadIndex: firstUploadIndex, physicalPage: 1 };
  }, [pdfs]);

  const focusedCandidate = focusedSource && pdfs?.has(focusedSource.source.uploadIndex) ? normalizeSource(focusedSource.source) : undefined;

  const pickerOptions = useMemo(() => {
    const map = new Map<string, PdfSource>();
    const add = (item: PdfSource) => {
      const normalized = normalizeSource(item);
      const key = sourceKey(normalized);
      if (!map.has(key)) map.set(key, normalized);
    };
    if (focusedCandidate) add(focusedCandidate);
    for (const item of linkedAvailable) add(item);
    if (pdfs) {
      for (const uploadIndex of pdfs.keys()) {
        const count = pageCounts.get(uploadIndex) ?? 1;
        for (let page = 1; page <= count; page += 1) {
          add({ uploadIndex, physicalPage: page });
        }
      }
    }
    return [...map.values()];
  }, [focusedCandidate, linkedAvailable, pdfs, pageCounts]);

  const source = pickerOptions.find((item) => sourceKey(item) === selected) ?? focusedCandidate ?? linkedAvailable[0] ?? fallbackFirst;

  const pdf = source && pdfs?.get(source.uploadIndex);
  const file = pdf?.file;
  const activeUploadIndex = source?.uploadIndex;

  const [activePdf, setActivePdf] = useState<{ file: Blob; document: BrowserPdfDocument }>();
  useEffect(() => {
    if (!file) {
      setActivePdf(undefined);
      return;
    }
    const document = openBrowserPdfDocument(file);
    setActivePdf({ file, document });
    return () => {
      void document.destroy();
    };
  }, [file]);

  const activeDocument = file && activePdf?.file === file ? activePdf.document : undefined;

  useEffect(() => {
    if (!activeDocument || activeUploadIndex === undefined) return;
    let cancelled = false;
    void activeDocument.getPageCount().then(
      (count) => {
        if (cancelled) return;
        setPageCounts((current) => updatePageCountEntry(current, activeUploadIndex, count));
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [activeDocument, activeUploadIndex]);

  function handleTouchStart(event: TouchEvent<HTMLDivElement>) {
    if (event.touches.length !== 2) {
      pinchRef.current = null;
      return;
    }
    const first = event.touches[0];
    const second = event.touches[1];
    if (!first || !second) return;
    pinchRef.current = { startDistance: touchPairDistance(first, second), startZoom: zoom };
  }

  function handleTouchMove(event: TouchEvent<HTMLDivElement>) {
    if (event.touches.length !== 2 || !pinchRef.current) return;
    const first = event.touches[0];
    const second = event.touches[1];
    if (!first || !second) return;
    const currentDistance = touchPairDistance(first, second);
    setZoom(pinchPdfZoom(pinchRef.current.startZoom, pinchRef.current.startDistance, currentDistance));
  }

  function handleTouchEnd(event: TouchEvent<HTMLDivElement>) {
    if (event.touches.length < 2) pinchRef.current = null;
  }

  if (!source || !pdf)
    return (
      <div>
        <p>No local PDF is linked to this review item. You can still review the fields.</p>
        <button type="button" onClick={onClose}>
          Close document viewer
        </button>
      </div>
    );

  const number = source.physicalPage ?? 1;
  const externalHref = `${pdf.url}#page=${number}`;

  return (
    <div className="document-workbench-body">
      <header className="document-workbench-header">
        <label className="document-workbench-picker">
          <span className="document-workbench-sr-only">Source page</span>
          <select aria-label="Source page" value={sourceKey(source)} onChange={(event) => setSelected(event.currentTarget.value)}>
            {pickerOptions.map((item) => (
              <option key={sourceKey(item)} value={sourceKey(item)}>
                {pdfs?.get(item.uploadIndex)?.name} · Page {item.physicalPage ?? 1}
              </option>
            ))}
          </select>
        </label>
        <div className="document-workbench-header-actions">
          {onToggleSheetSize && (
            <button
              type="button"
              className="document-workbench-sheet-toggle"
              data-testid="sheet-height-toggle"
              aria-pressed={sheetSize === "full"}
              onClick={onToggleSheetSize}
            >
              {sheetSize === "full" ? "Half" : "Full screen"}
            </button>
          )}
          <a
            href={externalHref}
            target="_blank"
            rel="noopener noreferrer"
            className="document-workbench-icon-action"
            aria-label="Open in new tab"
            title="Open in new tab"
          >
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path
                d="M10 6H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4M14 4h6m0 0v6m0-6L10 14"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span className="document-workbench-sr-only">Open in new tab</span>
          </a>
          {onClose && (
            <button
              type="button"
              className="document-workbench-icon-action"
              data-testid="close-pdf-viewer"
              aria-label="Close document viewer"
              title="Close"
              onClick={onClose}
            >
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M6 18 18 6M6 6l12 12" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          )}
        </div>
      </header>

      <div className="document-workbench-zoom-bar" role="toolbar" aria-label="PDF zoom controls">
        <div className="document-workbench-zoom-group">
          <button
            type="button"
            className="document-workbench-zoom-btn"
            aria-label="Zoom out"
            disabled={zoom <= MIN_PDF_ZOOM}
            onClick={() => setZoom((current) => stepPdfZoom(current, -1))}
          >
            −
          </button>
          <span className="document-workbench-zoom-readout" data-testid="pdf-zoom-percent">
            {formatPdfZoomPercent(zoom)}
          </span>
          <button
            type="button"
            className="document-workbench-zoom-btn"
            aria-label="Zoom in"
            disabled={zoom >= MAX_PDF_ZOOM}
            onClick={() => setZoom((current) => stepPdfZoom(current, 1))}
          >
            +
          </button>
        </div>
        <button type="button" className="document-workbench-fit-btn" onClick={() => setZoom(DEFAULT_PDF_ZOOM)}>
          Fit width
        </button>
      </div>

      <div
        className="document-workbench-viewport"
        data-testid="document-workbench-viewport"
        onTouchCancel={handleTouchEnd}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
      >
        {file ? <PageCanvas document={activeDocument} file={file} number={number} zoom={zoom} /> : <p>Inline preview isn’t available.</p>}
      </div>
    </div>
  );
}
