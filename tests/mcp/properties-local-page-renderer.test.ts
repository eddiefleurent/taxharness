import { expect, it } from "vitest";
import { createHeadlessPdfPageRenderer } from "../../src/mcp/ingest/pdf-render.js";

it("returns no page when local PDF rendering is unavailable or closed", async () => {
  const renderer = createHeadlessPdfPageRenderer([{ filename: "sample.pdf", mimeType: "application/pdf", content: new Uint8Array([1]) }], {
    loadPdfJs: async () => null,
  });
  expect(await renderer.renderPageImage(0, 0)).toBeNull();
  await renderer.close();
  expect(await renderer.renderPageImage(0, 0)).toBeNull();
});

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";

it("renders just the requested page after matching local triage and rejects a changed PDF", async () => {
  const dir = mkdtempSync(join(tmpdir(), "local-page-"));
  try {
    const file = join(dir, "example.pdf");
    const pdf = await PDFDocument.create();
    pdf.addPage([200, 300]);
    writeFileSync(file, await pdf.save());
    const read = (pdfPages: object) => dispatchLocalIngestFiles({ paths: [file], pdfPages });
    const triage = await read({ mode: "triage" });
    const documentId = triage.structuredContent?.documentId;
    expect(documentId).toBeTypeOf("string");
    const request = { mode: "render", documentId, pageNumber: 1 };
    const rendered = await read(request);
    expect(rendered.structuredContent?.pages).toEqual([{ pageNumber: 1, jpegBase64: expect.stringMatching(/^\/9j\//) }]);
    pdf.addPage();
    writeFileSync(file, await pdf.save());
    expect((await read(request)).isError).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
