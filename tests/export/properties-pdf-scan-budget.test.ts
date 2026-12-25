import { describe, expect, it } from "vitest";
import { acroformToFiledPacket } from "../../src/export/acroform-to-filed-packet.js";
import { scanPdfObjects } from "../../src/export/pdf/pdf-raw-objects.js";
import { INGEST_MAX_PDF_XREF_ENTRIES } from "../../src/security/pdf-preflight.js";
import { appendMinimalXref } from "../helpers/hardening-harness.js";

function ascii(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

describe("Raw PDF object scan budget", { timeout: 120_000 }, () => {
  it("bounds raw object scanning on repeated unclosed containers and malformed hex tokens", async () => {
    const payloads = [
      `%PDF-1.4\n${"1 0 obj <<\n".repeat(15_000)}%%EOF\n`,
      `%PDF-1.4\n${"1 0 obj [\n".repeat(15_000)}%%EOF\n`,
      `%PDF-1.4\n${"1 0 obj (\n".repeat(15_000)}%%EOF\n`,
      `%PDF-1.4\n${"1 0 obj <\n".repeat(15_000)}%%EOF\n`,
      `%PDF-1.4\n${"trailer <<\n".repeat(15_000)}%%EOF\n`,
      `%PDF-1.4\n${"1 0 obj <z\n".repeat(15_000)}%%EOF\n`,
    ];
    const rejectPdfJs = async () => ({
      getDocument: () => ({ promise: Promise.reject(new Error("invalid")), destroy: async () => undefined }),
    });
    const started = performance.now();
    for (const payload of payloads) {
      const bytes = ascii(payload);
      const scanned = await scanPdfObjects(bytes);
      expect(scanned.ok === true || scanned.error === "too_complex").toBe(true);
      const result = await acroformToFiledPacket(bytes, { loadPdfJs: rejectPdfJs });
      expect(result.ok).toBe(false);
    }
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it("rejects duplicate indirect object headers exceeding INGEST_MAX_PDF_XREF_ENTRIES", async () => {
    const duplicateHeaders = appendMinimalXref([`%PDF-1.4\n${"1 0 obj 0 endobj\n".repeat(INGEST_MAX_PDF_XREF_ENTRIES + 1)}`]);
    expect(await scanPdfObjects(duplicateHeaders)).toEqual({ ok: false, error: "too_large" });
    expect(await acroformToFiledPacket(duplicateHeaders)).toEqual({ ok: false, error: "too_large" });
  });

  it("counts object stream headers before discarding invalid offsets", async () => {
    const headers = "1 99 ".repeat(INGEST_MAX_PDF_XREF_ENTRIES);
    const pdf = ascii(
      `%PDF-1.5\n2 0 obj << /Type /ObjStm /N ${INGEST_MAX_PDF_XREF_ENTRIES} /First ${headers.length} /Length ${headers.length + 1} >>stream\n${headers}0\nendstream\nendobj\n%%EOF\n`,
    );
    expect(await scanPdfObjects(pdf)).toEqual({ ok: false, error: "too_large" });
  });

  it("recovers after a malformed hex string without truncating subsequent valid objects", async () => {
    const pdf = ascii(
      [
        "%PDF-1.4",
        "9 0 obj << /Bad <z >> endobj",
        "1 0 obj << /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >> endobj",
        "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
        "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >> endobj",
        "4 0 obj << /Fields [5 0 R] >> endobj",
        "5 0 obj << /FT /Tx /T (notes) /V (100) >> endobj",
        "trailer << /Root 1 0 R >>",
        "%%EOF",
      ].join("\n"),
    );
    const scanned = await scanPdfObjects(pdf);
    expect(scanned.ok).toBe(true);
    if (scanned.ok) {
      expect(scanned.rootRef).toBe("1 0");
      expect(scanned.objects.has("5 0")).toBe(true);
    }
  });
});
