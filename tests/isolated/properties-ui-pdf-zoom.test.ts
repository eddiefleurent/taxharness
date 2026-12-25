import { Window } from "happy-dom";
import { expect, it, vi } from "vitest";
import { browserPdfRuntime, openBrowserPdfDocument } from "../../src/ui/upload/pdf-layout.js";
import { appendMinimalXref } from "../helpers/hardening-harness.js";

it("keeps oversized portrait and landscape previews within the canvas budget at every zoom step", async () => {
  const win = new Window();
  vi.stubGlobal("document", win.document);
  const getDocument = vi
    .fn()
    .mockReturnValue({
      promise: Promise.resolve({
        getPage: async (number: number) => ({
          getViewport: ({ scale }: { scale: number }) => ({
            width: (number === 1 ? 14400 : 7200) * scale,
            height: (number === 1 ? 7200 : 14400) * scale,
          }),
          render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
          cleanup: vi.fn(),
        }),
      }),
      destroy: async () => undefined,
    });
  const runtime = vi.spyOn(browserPdfRuntime, "loadPdfJs").mockResolvedValue({ getDocument });
  const pdf = openBrowserPdfDocument(new Blob([appendMinimalXref(["%PDF-1.4\n% synthetic\n"])], { type: "application/pdf" }));
  try {
    const canvas = document.createElement("canvas");
    const signal = new AbortController().signal;
    for (const page of [1, 2]) {
      for (const scale of [0.75, 1.5, 2, 3, 4]) {
        await pdf.renderPage(page, canvas, signal, scale);
        expect([canvas.width, canvas.height]).toEqual(page === 1 ? [3200, 1600] : [1600, 3200]);
      }
    }
  } finally {
    await pdf.destroy();
    runtime.mockRestore();
    vi.unstubAllGlobals();
    await win.happyDOM.close();
  }
});
