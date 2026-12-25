import { PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { createZipBudget } from "../../src/parsers/index.js";
import { expandDocuments } from "../../src/pipeline/structured-import.js";
import {
  countPdfPagesAsync,
  INGEST_MAX_FILE_BYTES,
  INGEST_MAX_FILES,
  INGEST_MAX_PAGES,
  INGEST_MAX_STRUCTURED_ROWS,
  INGEST_MAX_TOTAL_BYTES,
  INGEST_MAX_UNPACKED_ZIP_BYTES,
  INGEST_MAX_UNPACKED_ZIP_FILES,
  ingestLimitsFor,
} from "../../src/security/limits.js";
import { createApp } from "../../src/server/app.js";
import { BROWSER_MAX_PDF_BYTES } from "../../src/ui/upload/browser-pdf-loader.js";
import { expandZipFiles } from "../../src/ui/upload/client-pdf-triage-images.js";
import { formatIngestError, INGEST_ERROR_MESSAGES } from "../../src/ui/upload/ingest-errors.js";
import {
  expandLocalStructuredFiles,
  MAX_LOCAL_FILE_BYTES,
  MAX_LOCAL_STRUCTURED_ROWS,
  MAX_LOCAL_TOTAL_BYTES,
  runLocalDeterministicIngest,
} from "../../src/ui/upload/local-ingest.js";
import { makeZip } from "../helpers/import-fixtures.js";

const MIB = 1024 * 1024;

async function paddedPdf(targetBytes: number): Promise<Uint8Array<ArrayBuffer>> {
  const doc = await PDFDocument.create();
  doc.addPage([400, 600]);
  const base = await doc.save({ useObjectStreams: false });
  let remaining = Math.max(0, targetBytes - base.byteLength);
  const chunkCap = 12 * MIB;
  while (remaining > 0) {
    const size = Math.min(remaining, chunkCap);
    const body = new Uint8Array(size);
    body[0] = 0xff;
    body[1] = 0xd8;
    const dict = doc.context.obj({
      Type: PDFName.of("XObject"),
      Subtype: PDFName.of("Image"),
      Width: 1,
      Height: 1,
      Filter: PDFName.of("DCTDecode"),
      Length: size,
    });
    doc.context.register(PDFRawStream.of(dict, body));
    remaining -= size;
  }
  const bytes = await doc.save({ useObjectStreams: false });
  const out = new Uint8Array(bytes.byteLength);
  out.set(bytes, 0);
  return out;
}

describe("unified local upload limits and large PDF preflight", () => {
  it("uses one canonical local limits table across security, UI constants, and error messages", () => {
    const limits = ingestLimitsFor();
    expect(limits.maxFileBytes).toBe(64 * MIB);
    expect(limits.maxTotalBytes).toBe(128 * MIB);
    expect(limits.maxFiles).toBe(100);
    expect(limits.maxPages).toBe(2000);
    expect(limits.maxStructuredRows).toBe(250_000);

    expect(MAX_LOCAL_FILE_BYTES).toBe(INGEST_MAX_FILE_BYTES);
    expect(MAX_LOCAL_TOTAL_BYTES).toBe(INGEST_MAX_TOTAL_BYTES);
    expect(MAX_LOCAL_STRUCTURED_ROWS).toBe(INGEST_MAX_STRUCTURED_ROWS);
    expect(BROWSER_MAX_PDF_BYTES).toBe(INGEST_MAX_FILE_BYTES);

    const maxFileMb = String(Math.round(INGEST_MAX_FILE_BYTES / MIB));
    const maxTotalMb = String(Math.round(INGEST_MAX_TOTAL_BYTES / MIB));
    const maxPagesLabel = INGEST_MAX_PAGES.toLocaleString("en-US");
    const maxRowsLabel = INGEST_MAX_STRUCTURED_ROWS.toLocaleString("en-US");

    expect(INGEST_ERROR_MESSAGES.payload_too_large).toContain(`${maxTotalMb} MB`);
    expect(INGEST_ERROR_MESSAGES.payload_too_large).toContain(`${maxFileMb} MB`);
    expect(INGEST_ERROR_MESSAGES.too_many_files).toContain(String(INGEST_MAX_FILES));
    expect(INGEST_ERROR_MESSAGES.too_many_pages).toContain(maxPagesLabel);
    expect(INGEST_ERROR_MESSAGES.too_many_rows).toContain(maxRowsLabel);

    expect(formatIngestError("payload_too_large", 413, { filename: "big.pdf" })).toContain(`${maxFileMb} MB`);
    expect(formatIngestError("too_many_pages", 413, { filename: "long.pdf" })).toContain(maxPagesLabel);
  });

  it("allows PDFs between 20 MB and 64 MB through page-count preflight and rejects >64 MB with 413 payload_too_large", async () => {
    const pdf24Mb = await paddedPdf(24 * MIB);
    expect(await countPdfPagesAsync(pdf24Mb)).toBe(1);

    const app = createApp();
    const okForm = new FormData();
    okForm.append("files", new File([pdf24Mb], "scan-24mb.pdf", { type: "application/pdf" }));
    const okRes = await app.fetch(new Request("http://127.0.0.1/api/ingest", { method: "POST", body: okForm }), {});
    expect(okRes.status).not.toBe(413);
    if (okRes.status === 400) {
      expect(await okRes.json()).not.toMatchObject({ error: "unreadable_pdf" });
    }

    const pdfOver64Mb = new Uint8Array(INGEST_MAX_FILE_BYTES + 1024);
    pdfOver64Mb.set(new TextEncoder().encode("%PDF-1.4\n"));
    const overForm = new FormData();
    overForm.append("files", new File([pdfOver64Mb], "scan-over-64mb.pdf", { type: "application/pdf" }));
    const overRes = await app.fetch(new Request("http://127.0.0.1/api/ingest", { method: "POST", body: overForm }), {});
    expect(overRes.status).toBe(413);
    expect(await overRes.json()).toEqual({ error: "payload_too_large", filename: "scan-over-64mb.pdf", documentIndex: 0 });
  }, 30_000);

  it("expands browser-local files up to the per-file cap instead of the archive parser defaults", async () => {
    const csv = new File([new Uint8Array(55 * MIB).fill(0x61)], "large.csv", { type: "text/csv" });
    const expanded = await expandLocalStructuredFiles([csv]);
    expect(expanded?.map((doc) => doc.filename)).toEqual(["large.csv"]);
  }, 30_000);

  it("caps a filed-packet upload at the per-file limit, not the batch limit", async () => {
    const headers = {
      host: "127.0.0.1:4100",
      "content-type": "application/pdf",
      "x-taxharness-request": "1",
      "x-taxharness-ai-consent": "openrouter-zdr-filed-return",
    };
    const response = await createApp().fetch(
      new Request("http://127.0.0.1:4100/api/filed-packet/extract", { method: "POST", headers, body: new Uint8Array(64 * MIB + 1) }),
      { OPENROUTER_API_KEY: "test-key" },
    );
    expect(response.status).toBe(413);
  }, 30_000);
});

function zipped(name: string, content: Uint8Array): File {
  return new File([new Uint8Array(makeZip([{ name, content, method: 0 }]))], "bundle.zip", { type: "application/zip" });
}

function lotCsv(rows: number): File {
  const lines = Array.from({ length: rows }, (_, i) => `${i + 1} sh LOT${i},01/02/2024,03/04/2025,${1000 + i}.00,${500 + i}.00`);
  return new File([["Description,Date Acquired,Date Sold,Proceeds,Cost Basis", ...lines].join("\n")], "broker.csv", { type: "text/csv" });
}

async function postIngest(file: File): Promise<Response> {
  const form = new FormData();
  form.append("files", file);
  return createApp().fetch(new Request("http://127.0.0.1/api/ingest", { method: "POST", body: form }), {});
}

async function expandServerZip(content: Uint8Array): Promise<string[]> {
  const names: string[] = [];
  const budget = createZipBudget(INGEST_MAX_UNPACKED_ZIP_FILES, INGEST_MAX_UNPACKED_ZIP_BYTES);
  for await (const doc of expandDocuments([{ filename: "bundle.zip", mimeType: "application/zip", content }], budget)) {
    names.push(doc.filename);
  }
  return names;
}

const RETURN_OPTIONS = { taxYear: 2025, filingStatus: "single", roundingMode: "cents", state: "none" } as const;

describe("documents inside a ZIP get the same per-file cap as direct uploads", () => {
  it.each([25, 55])(
    "accepts a %i MB PDF member on the server and browser paths",
    async (megabytes) => {
      const zip = zipped("scan.pdf", await paddedPdf(megabytes * MIB));
      expect(await expandServerZip(new Uint8Array(await zip.arrayBuffer()))).toEqual(["scan.pdf"]);
      expect((await expandZipFiles([zip])).expanded.map((file) => file.name)).toEqual(["scan.pdf"]);
      expect(await (await postIngest(zip)).json()).toMatchObject({ error: "missing_openrouter_api_key" });
    },
    60_000,
  );

  it("expands a CSV member over 20 MB in the browser-local path", async () => {
    const expanded = await expandLocalStructuredFiles([zipped("large.csv", new Uint8Array(25 * MIB).fill(0x61))]);
    expect(expanded?.map((doc) => doc.filename)).toEqual(["large.csv"]);
  }, 60_000);

  it("still rejects a member over the per-file cap", async () => {
    const archive = makeZip([{ name: "huge.pdf", content: new Uint8Array(INGEST_MAX_FILE_BYTES + 1), method: 0 }]);
    await expect(expandServerZip(archive)).rejects.toThrow("per-entry size limit");
  }, 60_000);
});

describe("capital lot cap reports a readable validation error", () => {
  it("accepts exactly 5,000 lots on both paths", async () => {
    const outcome = await runLocalDeterministicIngest([lotCsv(5_000)], RETURN_OPTIONS);
    expect(outcome.kind === "local" ? outcome.data.taxInput.capitalLots?.length : 0).toBe(5_000);
    expect((await postIngest(lotCsv(5_000))).status).toBe(200);
  }, 60_000);

  it.each([5_001, 5_100])(
    "explains the cap for %i lots instead of dumping a schema error",
    async (rows) => {
      const local = await runLocalDeterministicIngest([lotCsv(rows)], RETURN_OPTIONS).then(
        () => "",
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
      expect(local).toContain("5,000 capital lots");
      expect(local).not.toContain("too_big");

      const response = await postIngest(lotCsv(rows));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "too_many_capital_lots", message: local });
      expect(formatIngestError("too_many_capital_lots", 400)).toBe(local);
    },
    60_000,
  );
});
