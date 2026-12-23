import { afterEach, describe, expect, it, vi } from "vitest";
import { DocumentImportError } from "../../src/parsers/index.js";
import { ingestDocuments } from "../../src/pipeline/ingest.js";
import { app } from "../../src/server/app.js";
import { parseFiled1040LinesFromText } from "../../src/tax/index.js";
import { makeZip } from "../helpers/import-fixtures.js";

const W2_TEXT = [
  "Form W-2 Wage and Tax Statement 2025",
  "Employer: Synthetic Employer",
  "Box 1 Wages, tips, other compensation: $85,000.00",
  "Box 2 Federal income tax withheld: $5,500.00",
].join("\n");

const PRIOR_1040_TEXT = [
  "2024 Form 1040 U.S. Individual Income Tax Return",
  "Filing Status: Married filing jointly",
  "Dependents: 2",
  "Adjusted gross income: $182,500.00",
  "Total tax: $41,250.00",
  "Short-term capital loss carryover: $3,000.00",
].join("\n");

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("unstructured text uploads are explicitly rejected, never silently dropped", () => {
  it.each([
    ["w2.txt", "text/plain"],
    ["w2.md", "text/markdown"],
    ["W2.TXT", "text/plain"],
  ] as const)("POST /api/ingest rejects %s with no model call and no $0 return", async (name, type) => {
    const fetchSpy = vi.fn(async () => {
      throw new Error("model gateway must not be called for rejected text uploads");
    });
    vi.stubGlobal("fetch", fetchSpy);
    const form = new FormData();
    form.set("taxYear", "2025");
    form.append("files", new Blob([W2_TEXT], { type }), name);
    const response = await app.request("/api/ingest", { method: "POST", headers: { "x-taxharness-request": "1" }, body: form }, {});
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "unsupported_file_type", filename: name, documentIndex: 0 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("ingestDocuments rejects non-prior-year text/markdown instead of returning an empty return", async () => {
    await expect(
      ingestDocuments([{ filename: "w2.md", mimeType: "text/markdown", content: W2_TEXT }], "text-rejection", 2025, {
        decisionsConfig: { apiKey: "" },
        extractorConfig: { apiKey: "" },
      }),
    ).rejects.toThrowError(DocumentImportError);
    await expect(
      ingestDocuments([{ filename: "w2.md", mimeType: "text/markdown", content: W2_TEXT }], "text-rejection", 2025, {
        decisionsConfig: { apiKey: "" },
        extractorConfig: { apiKey: "" },
      }),
    ).rejects.toThrow(/unsupported_text_document/);
  });

  it("still accepts a prior-year Form 1040 text document through the pipeline", async () => {
    const result = await ingestDocuments(
      [{ filename: "prior-2024-1040.md", mimeType: "text/markdown", content: PRIOR_1040_TEXT }],
      "prior-text",
      2025,
      { decisionsConfig: { apiKey: "" }, extractorConfig: { apiKey: "" } },
    );
    expect(result.priorReturnSummary).toMatchObject({
      priorTaxYear: 2024,
      filingStatus: "mfj",
      dependentCount: 2,
      agiCents: 18_250_000,
      totalTaxCents: 4_125_000,
      shortTermLossCarryforwardCents: 300_000,
    });
    expect(result.taxInput.priorShortTermLossCarryforwardCents).toBe(300_000);
  });

  it("keeps the Cross-Check filed-1040 text parser working on .txt content", () => {
    const lines = parseFiled1040LinesFromText("Form 1040 2025\nAdjusted gross income  182500\nTotal tax  41250\nTaxable income  150000\n");
    expect(lines.line11AgiCents).toBe(18_250_000);
    expect(lines.line24TotalTaxCents).toBe(4_125_000);
  });

  it("skips harmless text members inside a ZIP but rejects a ZIP with no supported documents", async () => {
    const csv = "Symbol,Quantity,Date Acquired,Date Sold,Proceeds,Cost Basis\nACME,1,2024-01-01,2025-03-01,5.00,4.00\n";
    const mixed = makeZip([
      { name: "lots.csv", content: csv, method: 0 },
      { name: "README.txt", content: "export notes\n", method: 0 },
      { name: "notes.md", content: "# Notes\n", method: 0 },
    ]);
    const result = await ingestDocuments([{ filename: "mixed.zip", mimeType: "application/zip", content: mixed }], "zip-skip", 2025, {
      decisionsConfig: { apiKey: "" },
      extractorConfig: { apiKey: "" },
    });
    expect(result.taxInput.capitalLots).toMatchObject([{ proceedsCents: 500, costBasisCents: 400 }]);

    const onlyNotes = makeZip([{ name: "notes.md", content: "# Notes\n", method: 0 }]);
    await expect(
      ingestDocuments([{ filename: "only-notes.zip", mimeType: "application/zip", content: onlyNotes }], "zip-only-notes", 2025, {
        decisionsConfig: { apiKey: "" },
        extractorConfig: { apiKey: "" },
      }),
    ).rejects.toThrow(/ZIP contains no supported documents/);
  });

  it("keeps structured CSV ingest working", async () => {
    const result = await ingestDocuments(
      [
        {
          filename: "lots.csv",
          mimeType: "text/csv",
          content: "Symbol,Quantity,Date Acquired,Date Sold,Proceeds,Cost Basis\nACME,1,2024-01-01,2025-03-01,5.00,4.00\n",
        },
      ],
      "csv-ok",
      2025,
      { decisionsConfig: { apiKey: "" }, extractorConfig: { apiKey: "" } },
    );
    expect(result.taxInput.capitalLots).toMatchObject([{ proceedsCents: 500, costBasisCents: 400 }]);
  });
});
