import { Window } from "happy-dom";
import { act, createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { RecordSources } from "../../src/pipeline/types.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { SAMPLE_2025_INPUT } from "../../src/ui/draft/sample-return.js";
import { AuditTable } from "../../src/ui/review/AuditTable.js";
import { buildReviewQueue } from "../../src/ui/review/review-queue.js";
import { type BrowserPdf, PdfSourceLink } from "../../src/ui/shared/PdfSourceLink.js";
import {
  clampPdfZoom,
  computePdfRenderScale,
  DEFAULT_PDF_ZOOM,
  formatPdfZoomPercent,
  MAX_PDF_ZOOM,
  MIN_PDF_ZOOM,
  pinchPdfZoom,
  stepPdfZoom,
  touchPairDistance,
} from "../../src/ui/shared/pdf-zoom.js";
import * as pdfLayout from "../../src/ui/upload/pdf-layout.js";
import { actUntil } from "../helpers/act-settle.js";
import { appendMinimalXref } from "../helpers/hardening-harness.js";
import { ReturnResultsHarness } from "../helpers/return-results-harness.js";

function setupDom() {
  const win = new Window({ url: "http://localhost:5173" });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "Event", "KeyboardEvent"] as const) {
    vi.stubGlobal(key, key === "window" ? win : Reflect.get(win, key));
  }
  return win;
}

function stubPdfJs(getDocument: Awaited<ReturnType<typeof pdfLayout.loadPdfJs>>["getDocument"]) {
  return vi.spyOn(pdfLayout.browserPdfRuntime, "loadPdfJs").mockResolvedValue({ getDocument });
}

function createFakeMultiPagePdfTask(numPages: number) {
  const renders: Array<{ page: number; scale: number }> = [];
  const cleanup = vi.fn();
  const destroy = vi.fn(async () => undefined);
  const getPage = vi.fn(async (pageNumber: number) => ({
    getViewport: ({ scale }: { scale: number }) => ({ width: 612 * scale, height: 792 * scale, scale }),
    render: vi.fn(({ viewport }: { viewport: { scale: number } }) => {
      renders.push({ page: pageNumber, scale: viewport.scale });
      return { promise: Promise.resolve(), cancel: vi.fn() };
    }),
    cleanup,
  }));
  return { task: { promise: Promise.resolve({ numPages, getPage }), destroy }, renders, getPage, cleanup, destroy };
}

describe("pdf-zoom helpers", () => {
  it("clamps, steps, formats, and computes pinch zoom and render scales safely", () => {
    expect(clampPdfZoom(0.1)).toBe(MIN_PDF_ZOOM);
    expect(clampPdfZoom(10)).toBe(MAX_PDF_ZOOM);
    expect(clampPdfZoom(Number.NaN)).toBe(DEFAULT_PDF_ZOOM);
    expect(stepPdfZoom(1, 1)).toBe(1.25);
    expect(stepPdfZoom(1.25, 1)).toBe(1.5);
    expect(stepPdfZoom(1, -1)).toBe(0.75);
    expect(formatPdfZoomPercent(1.5)).toBe("150%");
    expect(touchPairDistance({ clientX: 0, clientY: 0 }, { clientX: 3, clientY: 4 })).toBe(5);
    expect(pinchPdfZoom(1, 100, 150)).toBe(1.5);
    expect(pinchPdfZoom(1, 0, 150)).toBe(1);
    expect(computePdfRenderScale(1.5)).toBeGreaterThan(computePdfRenderScale(1));
  });
});

describe("review-queue source resolution for blocking, notice, and manual items", () => {
  it("attaches matching PdfSource entries to blocking, notice, and manual queue items", () => {
    const input = {
      ...SAMPLE_2025_INPUT,
      w2s: (SAMPLE_2025_INPUT.w2s ?? []).map((w2, index) =>
        index === 0 ? { ...w2, state: "", box17StateWithheldCents: 420_000, box2FedWithheldCents: w2.box1WagesCents + 100 } : w2,
      ),
      unreadPages: [{ document: 2, page: 4, reason: "invalid_json" as const }],
    };
    const result = calculateReturn(input);
    const readiness = filingReadiness(input, result);
    const records: RecordSources = {
      w2s: { 0: { uploadIndex: 0, physicalPage: 1 } },
      form1099Ints: {},
      form1099Divs: { 0: { uploadIndex: 1, physicalPage: 3 } },
      capitalLots: {},
    };
    const queue = buildReviewQueue({
      input,
      result,
      readiness: {
        ...readiness,
        manualSteps: [
          ...readiness.manualSteps,
          { code: "SINGLE_EMPLOYER_EXCESS_SOCIAL_SECURITY", message: "Verify W-2 Social Security tax withheld." },
        ],
      },
      openFindings: [],
      audit: [],
      importWarnings: [],
      records,
    });

    const blockingW2 = queue.items.find((item) => item.category === "blocking" && item.code === "W2_FED_WITHHOLDING_EXCEEDS_WAGES");
    expect(blockingW2?.sources).toEqual([{ uploadIndex: 0, physicalPage: 1 }]);

    const blockingUnread = queue.items.find((item) => item.category === "blocking" && item.code === "EXTRACTION_FAILED");
    expect(blockingUnread?.sources).toEqual([{ uploadIndex: 1, physicalPage: 4 }]);

    const manualW2 = queue.items.find((item) => item.category === "manual" && item.code === "SINGLE_EMPLOYER_EXCESS_SOCIAL_SECURITY");
    expect(manualW2?.sources).toEqual([{ uploadIndex: 0, physicalPage: 1 }]);

    const advisoryQueue = buildReviewQueue({ input, result, readiness: null, openFindings: [], audit: [], importWarnings: [], records });
    const noticeW2State = advisoryQueue.items.find((item) => item.category === "notice" && item.code === "W2_STATE_MISSING");
    expect(noticeW2State?.sources).toEqual([{ uploadIndex: 0, physicalPage: 1 }]);
    const noticeUnread = advisoryQueue.items.find((item) => item.category === "notice" && item.code === "EXTRACTION_FAILED");
    expect(noticeUnread?.sources).toEqual([{ uploadIndex: 1, physicalPage: 4 }]);
  });
});

describe("Decoupled inline PDF workbench and mobile bottom sheet", () => {
  it("shows Source PDFs on 2. Review with zero queue items and reuses the PDF handle across zoom, sheet size, and close", async () => {
    const win = setupDom();
    const { createRoot } = await import("react-dom/client");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    const fakeA = createFakeMultiPagePdfTask(3);
    const fakeB = createFakeMultiPagePdfTask(2);
    const getDocument = vi.fn();
    getDocument.mockReturnValueOnce(fakeA.task).mockReturnValueOnce(fakeB.task);
    stubPdfJs(getDocument);

    const fileA = new Blob([appendMinimalXref(["%PDF-1.4\n% pdf-w2\n"])], { type: "application/pdf" });
    const fileB = new Blob([appendMinimalXref(["%PDF-1.4\n% pdf-1099\n"])], { type: "application/pdf" });
    const pdfs = new Map<number, BrowserPdf>([
      [0, { name: "2025-W2-Primary.pdf", url: "blob:http://localhost:5173/w2", file: fileA }],
      [1, { name: "2025-1099-DIV.pdf", url: "blob:http://localhost:5173/div", file: fileB }],
    ]);
    const records: RecordSources = {
      w2s: { 0: { uploadIndex: 0, physicalPage: 2 } },
      form1099Ints: {},
      form1099Divs: { 0: { uploadIndex: 1, physicalPage: 1 } },
      capitalLots: {},
    };
    const taxInput = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [{ id: "w2-1", employer: "Acme Corp", owner: "primary", box1WagesCents: 18_540_000, box2FedWithheldCents: 3_429_900 }],
      form1099Divs: [{ id: "div-1", payer: "Vanguard", box1aOrdinaryDividendsCents: 100_000, box1bQualifiedDividendsCents: 80_000 }],
    });
    const noop = () => undefined;

    try {
      await act(async () =>
        root.render(
          createElement(ReturnResultsHarness, {
            tab: "review",
            onTabChange: noop,
            taxInput,
            result: null,
            readiness: null,
            reviewVersion: 0,
            openFindings: [],
            audit: [],
            importWarnings: [],
            records,
            pdfs,
            totalCostUsd: null,
            transferLines: [],
            onJump: noop,
            onChange: noop,
            onOptionsChange: noop,
            onAddMissingFiles: noop,
            onConfirmFinding: noop,
            onAudit: noop,
          }),
        ),
      );

      const sourcePdfsToggle = container.querySelector<HTMLButtonElement>('[data-testid="source-pdfs-toggle"]');
      expect(sourcePdfsToggle).not.toBeNull();
      expect(sourcePdfsToggle?.textContent).toBe("Source PDFs");

      await act(async () => sourcePdfsToggle?.click());

      const sourcePane = await actUntil(() => container.querySelector<HTMLElement>('[data-testid="document-workbench-source"]'));
      expect(sourcePane.getAttribute("data-sheet-size")).toBe("half");

      await actUntil(() => {
        const canvas = sourcePane.querySelector<HTMLCanvasElement>('canvas[role="img"]');
        return canvas && !canvas.hidden && canvas.getAttribute("aria-label") === "Source PDF page 1" ? canvas : null;
      });
      expect(getDocument).toHaveBeenCalledTimes(1);

      const select = await actUntil(() => {
        const node = sourcePane.querySelector("select");
        return node && node.options.length >= 4 ? node : null;
      });
      expect([...select.options].map((option) => option.value)).toEqual(["0-1", "0-2", "0-3", "1-1"]);

      const externalLink = sourcePane.querySelector<HTMLAnchorElement>('a[aria-label="Open in new tab"]');
      expect(externalLink?.getAttribute("target")).toBe("_blank");
      expect(externalLink?.href).toBe("blob:http://localhost:5173/w2#page=1");

      const zoomIn = sourcePane.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]');
      const zoomOut = sourcePane.querySelector<HTMLButtonElement>('button[aria-label="Zoom out"]');
      const fitWidth = [...sourcePane.querySelectorAll<HTMLButtonElement>("button")].find((btn) => btn.textContent === "Fit width");
      const zoomReadout = sourcePane.querySelector<HTMLElement>('[data-testid="pdf-zoom-percent"]');
      expect(zoomReadout?.textContent).toBe("100%");

      await act(async () => zoomIn?.click());
      await act(async () => zoomIn?.click());
      expect(zoomReadout?.textContent).toBe("150%");
      await actUntil(() => (fakeA.renders.some((entry) => entry.scale > 2) ? true : null));
      expect(getDocument).toHaveBeenCalledTimes(1);

      await act(async () => zoomOut?.click());
      expect(zoomReadout?.textContent).toBe("125%");
      await act(async () => fitWidth?.click());
      expect(zoomReadout?.textContent).toBe("100%");
      expect(getDocument).toHaveBeenCalledTimes(1);

      const sheetToggle = sourcePane.querySelector<HTMLButtonElement>('[data-testid="sheet-height-toggle"]');
      expect(sheetToggle?.textContent).toBe("Full screen");
      await act(async () => sheetToggle?.click());
      expect(sourcePane.getAttribute("data-sheet-size")).toBe("full");
      expect(sheetToggle?.textContent).toBe("Half");
      await act(async () => sheetToggle?.click());
      expect(sourcePane.getAttribute("data-sheet-size")).toBe("half");

      const closeBtn = sourcePane.querySelector<HTMLButtonElement>('[data-testid="close-pdf-viewer"]');
      await act(async () => closeBtn?.click());
      expect(container.querySelector('[data-testid="document-workbench-source"]')).toBeNull();
      expect(fakeA.destroy).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => root.unmount());
      await win.happyDOM.close();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });

  it("preserves target=_blank on PdfSourceLink outside the review workspace", async () => {
    const win = setupDom();
    const { createRoot } = await import("react-dom/client");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const pdfs = new Map<number, BrowserPdf>([[0, { name: "W2.pdf", url: "blob:http://localhost:5173/w2" }]]);

    try {
      await act(async () =>
        root.render(
          createElement(
            "div",
            null,
            createElement(PdfSourceLink, { source: { uploadIndex: 0, physicalPage: 1 }, pdfs }),
            createElement(AuditTable, {
              audit: [
                {
                  filename: "W2.pdf",
                  pageIndex: 0,
                  source: { uploadIndex: 0, physicalPage: 1 },
                  triage: { formType: "W-2", formTypeConfidence: 0.99, route: "native", model: "test", costUsd: 0 },
                  skippedAsNoise: false,
                  modelUsed: "test",
                  escalated: false,
                  recordsExtracted: 1,
                  totalCostUsd: 0,
                },
              ],
              totalCostUsd: 0,
              pdfs,
            }),
          ),
        ),
      );
      const links = [...container.querySelectorAll<HTMLAnchorElement>("a")];
      expect(links.length).toBe(2);
      for (const link of links) {
        expect(link.getAttribute("target")).toBe("_blank");
      }
    } finally {
      await act(async () => root.unmount());
      await win.happyDOM.close();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });
});
