import { describe, expect, it } from "vitest";
import { createZipBudget, unpackZipWithSkipped, ZipSafetyError } from "../../src/parsers/index.js";
import { ingestDocuments } from "../../src/pipeline/index.js";
import { app } from "../../src/server/app.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { buildReviewQueue } from "../../src/ui/review/review-queue.js";
import { expandZipFiles } from "../../src/ui/upload/client-pdf-triage-images.js";
import { classifyBatchForLocalIngest, expandLocalStructuredFiles, runLocalDeterministicIngest } from "../../src/ui/upload/local-ingest.js";
import { makeZip } from "../helpers/import-fixtures.js";

const PRIMARY_CSV = [
  "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Covered",
  "10 sh AAPL,01/15/2024,06/15/2025,2000.00,1500.00,Yes",
].join("\n");

const SPOUSE_CSV = [
  "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Covered",
  "5 sh MSFT,02/10/2024,07/20/2025,1800.00,1200.00,Yes",
].join("\n");

const DEPTH2_CSV = [
  "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Covered",
  "2 sh NVDA,03/01/2024,08/01/2025,900.00,600.00,Yes",
].join("\n");

const W2_SUMMARY_TXT = ["W-2 summary notes", "Employer: Acme Corp", "Wages: $85,000"].join("\n");

const PRIOR_1040_TXT = [
  "2024 Form 1040 U.S. Individual Income Tax Return",
  "Filing Status: Married filing jointly",
  "Dependents: 1",
  "Adjusted gross income: $150,000.00",
  "Total tax: $22,000.00",
].join("\n");

function makeZipFile(bytes: Uint8Array, name: string): File {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new File([copy], name, { type: "application/zip" });
}

describe("ZIP skip warnings and nested ZIP archive expansion", () => {
  it("imports outer and nested supported files from the 5-file mixed ZIP and reports all skipped entries", async () => {
    const spouseZip = makeZip([{ name: "spouse-trades.csv", content: SPOUSE_CSV, method: 8 }]);
    const mixedZip = makeZip([
      { name: "trades.csv", content: PRIMARY_CSV, method: 8 },
      { name: "W-2-scan.png", content: new Uint8Array([0x89, 0x50, 0x4e, 0x47]), method: 0 },
      { name: "1099-INT.jpg", content: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), method: 0 },
      { name: "spouse-docs.zip", content: spouseZip, method: 8 },
      { name: "w2-summary.txt", content: W2_SUMMARY_TXT, method: 8 },
    ]);

    const result = await ingestDocuments(
      [{ filename: "tax-bundle.zip", mimeType: "application/zip", content: mixedZip }],
      "mixed-zip-repro",
      2025,
      { decisionsConfig: { apiKey: "" }, extractorConfig: { apiKey: "" } },
    );

    expect(result.taxInput.capitalLots).toHaveLength(2);
    expect(result.taxInput.capitalLots.map((lot) => lot.proceedsCents).sort((a, b) => a - b)).toEqual([180_000, 200_000]);

    expect(result.importWarnings).toHaveLength(3);
    const w2Warning = result.importWarnings.find((w) => w.filename.includes("W-2-scan.png"));
    const intWarning = result.importWarnings.find((w) => w.filename.includes("1099-INT.jpg"));
    const txtWarning = result.importWarnings.find((w) => w.filename.includes("w2-summary.txt"));
    expect(w2Warning?.filename).toBe("tax-bundle.zip/W-2-scan.png");
    expect(w2Warning?.message).toMatch(/PDF/i);
    expect(intWarning?.filename).toBe("tax-bundle.zip/1099-INT.jpg");
    expect(intWarning?.message).toMatch(/PDF/i);
    expect(txtWarning?.filename).toBe("tax-bundle.zip/w2-summary.txt");
    expect(txtWarning?.message).toMatch(/prior-year Form 1040/i);
    expect(txtWarning?.message).toMatch(/PDF/i);

    const queue = buildReviewQueue({
      input: result.taxInput,
      result: null,
      readiness: null,
      openFindings: [],
      audit: [],
      importWarnings: result.importWarnings,
    });
    const importItems = queue.items.filter((item) => item.category === "import");
    expect(importItems).toHaveLength(3);
    expect(importItems.every((item) => item.severityLabel === "Import")).toBe(true);
    expect(importItems.some((item) => item.message.includes("tax-bundle.zip/W-2-scan.png") && item.message.includes("PDF"))).toBe(true);
    expect(importItems.some((item) => item.message.includes("tax-bundle.zip/1099-INT.jpg") && item.message.includes("PDF"))).toBe(true);
    expect(
      importItems.some((item) => item.message.includes("tax-bundle.zip/w2-summary.txt") && item.message.includes("prior-year Form 1040")),
    ).toBe(true);
  });

  it("extracts depth-2 nested archives and warns without crashing on depth-3 nested archives", async () => {
    const depth3 = makeZip([{ name: "too-deep.csv", content: PRIMARY_CSV, method: 8 }]);
    const depth2 = makeZip([
      { name: "depth2.csv", content: DEPTH2_CSV, method: 8 },
      { name: "level3.zip", content: depth3, method: 8 },
    ]);
    const depth1 = makeZip([{ name: "level2.zip", content: depth2, method: 8 }]);
    const outer = makeZip([
      { name: "outer.csv", content: PRIMARY_CSV, method: 8 },
      { name: "level1.zip", content: depth1, method: 8 },
    ]);

    const result = await ingestDocuments([{ filename: "nested.zip", mimeType: "application/zip", content: outer }], "depth-limit", 2025, {
      decisionsConfig: { apiKey: "" },
      extractorConfig: { apiKey: "" },
    });

    expect(result.taxInput.capitalLots.map((lot) => lot.proceedsCents).sort((a, b) => a - b)).toEqual([90_000, 200_000]);
    expect(result.importWarnings).toHaveLength(1);
    expect(result.importWarnings[0]?.filename).toBe("nested.zip/level1.zip/level2.zip/level3.zip");
    expect(result.importWarnings[0]?.message).toMatch(/nesting depth of 2/i);
  });

  it("keeps __MACOSX entries, dotfiles, and directory entries silent", async () => {
    const archive = makeZip([
      { name: "docs/", content: "", method: 0 },
      { name: "docs/trades.csv", content: PRIMARY_CSV, method: 8 },
      { name: "__MACOSX/docs/._trades.csv", content: "mac metadata", method: 0 },
      { name: ".DS_Store", content: "finder metadata", method: 0 },
      { name: ".hidden/scan.png", content: "hidden png", method: 0 },
    ]);

    const unpacked = await unpackZipWithSkipped(archive);
    expect(unpacked.files.map((f) => f.filename)).toEqual(["docs/trades.csv"]);
    expect(unpacked.skipped).toEqual([]);

    const result = await ingestDocuments(
      [{ filename: "mac-export.zip", mimeType: "application/zip", content: archive }],
      "macos-silent",
      2025,
      { decisionsConfig: { apiKey: "" }, extractorConfig: { apiKey: "" } },
    );
    expect(result.taxInput.capitalLots).toHaveLength(1);
    expect(result.importWarnings).toEqual([]);
  });

  it("enforces the shared ZipBudget across outer and nested ZIP archives", async () => {
    const inner = makeZip(Array.from({ length: 12 }, (_, i) => ({ name: `inner-${i}.csv`, content: PRIMARY_CSV, method: 0 })));
    const outer = makeZip([
      ...Array.from({ length: 10 }, (_, i) => ({ name: `outer-${i}.csv`, content: PRIMARY_CSV, method: 0 })),
      { name: "inner.zip", content: inner, method: 0 },
    ]);

    await expect(
      ingestDocuments([{ filename: "budget-nested.zip", mimeType: "application/zip", content: outer }], "nested-budget", 2025, {
        decisionsConfig: { apiKey: "" },
        extractorConfig: { apiKey: "" },
        maxUnpackedZipFiles: 20,
      }),
    ).rejects.toBeInstanceOf(ZipSafetyError);
  });

  it("preserves skip warnings and expands nested structured ZIPs in browser local ingest", async () => {
    const spouseZip = makeZip([{ name: "spouse-trades.csv", content: SPOUSE_CSV, method: 8 }]);
    const mixedZip = makeZip([
      { name: "trades.csv", content: PRIMARY_CSV, method: 8 },
      { name: "W-2-scan.png", content: new Uint8Array([0x89, 0x50, 0x4e, 0x47]), method: 0 },
      { name: "1099-INT.jpg", content: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), method: 0 },
      { name: "spouse-docs.zip", content: spouseZip, method: 8 },
      { name: "w2-summary.txt", content: W2_SUMMARY_TXT, method: 8 },
    ]);
    const zipFile = makeZipFile(mixedZip, "mixed-local.zip");

    expect(await classifyBatchForLocalIngest([zipFile])).toBe("local");

    const outcome = await runLocalDeterministicIngest([zipFile], {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "CA",
    });
    expect(outcome.kind).toBe("local");
    if (outcome.kind !== "local") return;
    expect(outcome.data.taxInput.capitalLots).toHaveLength(2);
    expect(outcome.data.importWarnings.map((w) => w.filename)).toEqual([
      "mixed-local.zip/W-2-scan.png",
      "mixed-local.zip/1099-INT.jpg",
      "mixed-local.zip/w2-summary.txt",
    ]);

    const priorZip = makeZip([
      { name: "trades.csv", content: PRIMARY_CSV, method: 8 },
      { name: "prior-2024.txt", content: PRIOR_1040_TXT, method: 8 },
    ]);
    const warnings: Array<{ filename: string; message: string }> = [];
    const expanded = await expandLocalStructuredFiles([makeZipFile(priorZip, "prior.zip")], undefined, createZipBudget(), warnings);
    expect(expanded).toBeNull();
    expect(warnings).toEqual([]);
  });

  it("does not strip unsupported members or depth-3 archives in client expandZipFiles", async () => {
    const mixedZip = makeZipFile(
      makeZip([
        { name: "w2.pdf", content: "%PDF-1.4\n%%EOF\n", method: 0 },
        { name: "W-2-scan.png", content: new Uint8Array([0x89, 0x50, 0x4e, 0x47]), method: 0 },
      ]),
      "mixed-with-image.zip",
    );
    const mixedResult = await expandZipFiles([mixedZip]);
    expect(mixedResult.replacedZip).toBe(false);
    expect(mixedResult.expanded).toEqual([mixedZip]);

    const cleanNested = makeZipFile(
      makeZip([
        { name: "outer.pdf", content: "%PDF-1.4-outer", method: 0 },
        { name: "spouse.zip", content: makeZip([{ name: "spouse.pdf", content: "%PDF-1.4-spouse", method: 0 }]), method: 0 },
      ]),
      "clean-nested.zip",
    );
    const cleanResult = await expandZipFiles([cleanNested]);
    expect(cleanResult.replacedZip).toBe(true);
    expect(cleanResult.expanded.map((f) => f.name)).toEqual(["outer.pdf", "spouse.zip__spouse.pdf"]);
  });

  it("surfaces ZIP skip warnings through /api/ingest HTTP responses", async () => {
    const mixedZip = makeZip([
      { name: "trades.csv", content: PRIMARY_CSV, method: 8 },
      { name: "W-2-scan.png", content: new Uint8Array([0x89, 0x50, 0x4e, 0x47]), method: 0 },
      { name: "w2-summary.txt", content: W2_SUMMARY_TXT, method: 8 },
    ]);
    const form = new FormData();
    form.append("files", makeZipFile(mixedZip, "upload.zip"), "upload.zip");
    const response = await app.request("/api/ingest", { method: "POST", body: form }, {});
    expect(response.status).toBe(200);
    const body = (await response.json()) as { importWarnings: Array<{ filename: string; message: string }> };
    expect(body.importWarnings.map((w) => w.filename)).toEqual(["upload.zip/W-2-scan.png", "upload.zip/w2-summary.txt"]);
    expect(TaxReturnInputSchema.safeParse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", state: "CA" }).success).toBe(
      true,
    );
  });
});
