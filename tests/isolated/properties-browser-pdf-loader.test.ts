import { deflateSync } from "node:zlib";
import { Window } from "happy-dom";
import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  INGEST_MAX_PDF_FILTER_STAGES,
  INGEST_MAX_PDF_IMAGE_PIXELS,
  INGEST_MAX_PDF_INFLATED_BYTES,
  INGEST_MAX_PDF_STREAM_BYTES,
} from "../../src/security/pdf-preflight.js";
import DocumentWorkbench from "../../src/ui/review/DocumentWorkbench.js";
import type { BrowserPdf } from "../../src/ui/shared/PdfSourceLink.js";
import { browserPdfRuntime, HARDENED_PDFJS_OPTIONS } from "../../src/ui/upload/browser-pdf-loader.js";
import { renderPdfTriageImages } from "../../src/ui/upload/client-pdf-triage-images.js";
import { extractBrowserPdfLayoutPages, openBrowserPdfDocument } from "../../src/ui/upload/pdf-layout.js";
import { photoPage } from "../../src/ui/upload/photo-page.js";
import { actUntil } from "../helpers/act-settle.js";

const VALID_MINIMAL_PDF = "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF";

function buildInflatedBombPdf(): Uint8Array<ArrayBuffer> {
  const chunkSize = 14 * 1024 * 1024;
  const streamCount = Math.floor(INGEST_MAX_PDF_INFLATED_BYTES / chunkSize) + 1;
  const compressed = new Uint8Array(deflateSync(new Uint8Array(chunkSize)));
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [encoder.encode("%PDF-1.4\n")];
  for (let i = 1; i <= streamCount; i++) {
    parts.push(
      encoder.encode(`${i} 0 obj\n<< /Type /ObjStm /N 1 /First 0 /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream\n`),
    );
    parts.push(compressed);
    parts.push(encoder.encode("\nendstream\nendobj\n"));
  }
  parts.push(encoder.encode("%%EOF\n"));
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function buildFilterStageBombPdf(): Uint8Array<ArrayBuffer> {
  const filters = Array.from({ length: INGEST_MAX_PDF_FILTER_STAGES + 1 }, () => "/FlateDecode").join(" ");
  return new Uint8Array(
    new TextEncoder().encode(
      `%PDF-1.4\n1 0 obj\n<< /Type /ObjStm /N 1 /First 0 /Filter [${filters}] /Length 2 >>\nstream\nab\nendstream\nendobj\n%%EOF\n`,
    ),
  );
}

function buildContentsFilterStageBombPdf(): Uint8Array<ArrayBuffer> {
  const filters = Array.from({ length: INGEST_MAX_PDF_FILTER_STAGES + 1 }, () => "/FlateDecode").join(" ");
  let payload: Uint8Array = new TextEncoder().encode("BT (Hi) Tj ET");
  for (let i = 0; i < INGEST_MAX_PDF_FILTER_STAGES + 1; i++) payload = new Uint8Array(deflateSync(payload));
  const encoder = new TextEncoder();
  const head = encoder.encode(
    `%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>\nendobj\n4 0 obj\n<< /Filter [${filters}] /Length ${payload.byteLength} >>\nstream\n`,
  );
  const tail = encoder.encode("\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n");
  const out = new Uint8Array(head.byteLength + payload.byteLength + tail.byteLength);
  out.set(head, 0);
  out.set(payload, head.byteLength);
  out.set(tail, head.byteLength + payload.byteLength);
  return out;
}

function buildFormXObjectBombPdf(): Uint8Array<ArrayBuffer> {
  const compressed = new Uint8Array(deflateSync(new Uint8Array(INGEST_MAX_PDF_STREAM_BYTES + 64 * 1024)));
  const encoder = new TextEncoder();
  const head = encoder.encode(
    `%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Fm0 4 0 R >> >> >>\nendobj\n4 0 obj\n<< /Type /XObject /Subtype /Form /BBox [0 0 100 100] /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream\n`,
  );
  const tail = encoder.encode("\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n");
  const out = new Uint8Array(head.byteLength + compressed.byteLength + tail.byteLength);
  out.set(head, 0);
  out.set(compressed, head.byteLength);
  out.set(tail, head.byteLength + compressed.byteLength);
  return out;
}

function stubCanvasDocument() {
  const win = new Window({ url: "http://localhost:5173" });
  const fakeContext = { fillStyle: "", fillRect: vi.fn() };
  const originalCreateElement = win.document.createElement.bind(win.document);
  vi.spyOn(win.document, "createElement").mockImplementation((tagName: string) => {
    const el = originalCreateElement(tagName);
    if (tagName.toLowerCase() === "canvas") {
      Object.assign(el, {
        getContext: () => fakeContext,
        toBlob: (cb: (blob: Blob | null) => void) => cb(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: "image/jpeg" })),
      });
    }
    return el;
  });
  vi.stubGlobal("document", win.document);
  return win;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("centralized hardened browser PDF loader", () => {
  it("passes HARDENED_PDFJS_OPTIONS across all three browser entry points", async () => {
    const expectedOptions = {
      data: expect.any(Uint8Array),
      disableFontFace: true,
      isEvalSupported: false,
      maxImageSize: INGEST_MAX_PDF_IMAGE_PIXELS,
      useSystemFonts: true,
      useWasm: false,
      useWorkerFetch: false,
      verbosity: 0,
    };
    expect(HARDENED_PDFJS_OPTIONS).toEqual({
      disableFontFace: true,
      isEvalSupported: false,
      maxImageSize: INGEST_MAX_PDF_IMAGE_PIXELS,
      useSystemFonts: true,
      useWasm: false,
      useWorkerFetch: false,
      verbosity: 0,
    });

    const sampleLine = "Form W-2 Wage and Tax Statement 2025 Employer Acme Corp Box 1 Wages 50000.00";
    const getDocument = vi
      .fn()
      .mockImplementation(() => ({
        promise: Promise.resolve({
          numPages: 1,
          getPage: async () => ({
            rotate: 0,
            getTextContent: async () => ({ items: [{ str: sampleLine, transform: [10, 0, 0, 10, 10, 700], width: 400, height: 10 }] }),
            getViewport: ({ scale }: { scale: number }) => ({ width: 612 * scale, height: 792 * scale }),
            render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
            cleanup: vi.fn(),
          }),
        }),
        destroy: vi.fn(async () => undefined),
      }));
    vi.spyOn(browserPdfRuntime, "loadPdfJs").mockResolvedValue({ getDocument });

    const validFile = new File([VALID_MINIMAL_PDF], "sample.pdf", { type: "application/pdf" });

    const layoutPages = await extractBrowserPdfLayoutPages(validFile, { mode: "drop-rotated" });
    expect(layoutPages).toEqual([sampleLine]);
    expect(getDocument).toHaveBeenCalledTimes(1);
    expect(getDocument).toHaveBeenLastCalledWith(expectedOptions);

    const handle = openBrowserPdfDocument(validFile);
    try {
      await expect(handle.getPageCount()).resolves.toBe(1);
      expect(getDocument).toHaveBeenCalledTimes(2);
      expect(getDocument).toHaveBeenLastCalledWith(expectedOptions);
    } finally {
      await handle.destroy();
    }

    const win = stubCanvasDocument();
    try {
      const images = await renderPdfTriageImages(validFile);
      expect(images).toHaveLength(1);
      expect(getDocument).toHaveBeenCalledTimes(3);
      expect(getDocument).toHaveBeenLastCalledWith(expectedOptions);
    } finally {
      await win.happyDOM.close();
    }

    const photoBlob = photoPage(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), 1200, 1600);
    const photoFile = new File([photoBlob], "scan.pdf", { type: "application/pdf" });
    const photoHandle = openBrowserPdfDocument(photoFile);
    try {
      await expect(photoHandle.getPageCount()).resolves.toBe(1);
      expect(getDocument).toHaveBeenCalledTimes(4);
    } finally {
      await photoHandle.destroy();
    }
  });

  it("rejects inflated-bytes and filter-stage bombs before pdfjs.getDocument is called in all three entry points", async () => {
    const getDocument = vi.fn();
    vi.spyOn(browserPdfRuntime, "loadPdfJs").mockResolvedValue({ getDocument });

    const bombCases: Array<{ name: string; bytes: Uint8Array<ArrayBuffer> }> = [
      { name: "inflated-bomb.pdf", bytes: buildInflatedBombPdf() },
      { name: "filter-stages-bomb.pdf", bytes: buildFilterStageBombPdf() },
      { name: "contents-filter-stages-bomb.pdf", bytes: buildContentsFilterStageBombPdf() },
      { name: "form-xobject-bomb.pdf", bytes: buildFormXObjectBombPdf() },
      { name: "missing-header.pdf", bytes: new Uint8Array(new TextEncoder().encode("not a pdf")) },
    ];

    const win = stubCanvasDocument();
    try {
      for (const { name, bytes } of bombCases) {
        const file = new File([bytes], name, { type: "application/pdf" });

        await expect(extractBrowserPdfLayoutPages(file, { mode: "drop-rotated" })).resolves.toBeNull();
        expect(getDocument).not.toHaveBeenCalled();

        await expect(renderPdfTriageImages(file)).resolves.toEqual([]);
        expect(getDocument).not.toHaveBeenCalled();

        const handle = openBrowserPdfDocument(file);
        try {
          await expect(handle.getPageCount()).rejects.toThrow();
          const canvas = document.createElement("canvas");
          await expect(handle.renderPage(1, canvas, new AbortController().signal)).rejects.toThrow();
          expect(getDocument).not.toHaveBeenCalled();
        } finally {
          await handle.destroy();
        }
      }
    } finally {
      await win.happyDOM.close();
    }
  });

  it("surfaces the unavailable preview state in DocumentWorkbench when preflight rejects a malicious PDF", async () => {
    const win = new Window({ url: "http://localhost:5173" });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "Event", "KeyboardEvent"] as const) {
      vi.stubGlobal(key, key === "window" ? win : Reflect.get(win, key));
    }
    const getDocument = vi.fn();
    vi.spyOn(browserPdfRuntime, "loadPdfJs").mockResolvedValue({ getDocument });

    const { createRoot } = await import("react-dom/client");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const bombFile = new Blob([buildFilterStageBombPdf()], { type: "application/pdf" });
    const pdfs = new Map<number, BrowserPdf>([[0, { name: "malicious.pdf", url: "blob:http://localhost:5173/bomb", file: bombFile }]]);

    try {
      await act(async () =>
        root.render(createElement(DocumentWorkbench, { itemId: "bomb-item", sources: [{ uploadIndex: 0, physicalPage: 1 }], pdfs })),
      );
      await actUntil(() => (container.textContent?.includes("This page couldn’t be rendered") ? true : null));
      expect(getDocument).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      await win.happyDOM.close();
    }
  });
});
