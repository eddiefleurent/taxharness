import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createZipBudget,
  DocumentImportError,
  inspectZipEntries,
  parseExcel1099,
  unpackZip,
  unpackZipForIngest,
  WorkbookError,
  ZipSafetyError,
} from "../../src/parsers/index.js";
import { ingestDocuments } from "../../src/pipeline/index.js";
import { INGEST_MAX_UNPACKED_ZIP_BYTES, INGEST_MAX_UNPACKED_ZIP_FILES } from "../../src/security/index.js";
import { app } from "../../src/server/app.js";
import { expandZipFiles } from "../../src/ui/upload/client-pdf-triage-images.js";
import { expandLocalStructuredFiles } from "../../src/ui/upload/local-ingest.js";
import { makeXlsx } from "../helpers/excel-fixtures.js";
import { makeZip } from "../helpers/import-fixtures.js";

const SAMPLE_CSV = ["Description,Date Acquired,Date Sold,Proceeds,Cost Basis", "10 sh AAPL,01/15/2024,06/15/2025,2000.00,1500.00"].join(
  "\n",
);

const SAMPLE_CSV_TWO = ["Description,Date Acquired,Date Sold,Proceeds,Cost Basis", "5 sh MSFT,02/10/2024,07/20/2025,1800.00,1200.00"].join(
  "\n",
);

function stubCountingDecompressionStream(): { getCalls: () => number } {
  const Original = globalThis.DecompressionStream;
  let calls = 0;
  class CountingDecompressionStream extends Original {
    constructor(format: CompressionFormat) {
      calls++;
      super(format);
    }
  }
  vi.stubGlobal("DecompressionStream", CountingDecompressionStream);
  return { getCalls: () => calls };
}

function makeFile(bytes: Uint8Array, name: string, type = "application/zip"): File {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new File([copy], name, { type });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("shared cumulative ZIP budget and header-only inspection", () => {
  it("rejects a 5-archive 200 MiB cross-archive amplification batch before inflating any entries", async () => {
    const counter = stubCountingDecompressionStream();
    const eightMiB = new Uint8Array(8 * 1024 * 1024);
    const singleArchive = makeZip(
      Array.from({ length: 5 }, (_, entryIndex) => ({ name: `batch/doc-${entryIndex}.csv`, content: eightMiB, method: 8 })),
    );
    const archives = Array.from({ length: 5 }, () => singleArchive);
    const totalCompressedBytes = archives.reduce((sum, archive) => sum + archive.byteLength, 0);
    expect(totalCompressedBytes).toBeLessThan(250_000);

    const budget = createZipBudget();
    expect(() => {
      for (const archive of archives) {
        inspectZipEntries(archive, undefined, undefined, false, budget);
      }
    }).toThrow(ZipSafetyError);
    expect(counter.getCalls()).toBe(0);

    const form = new FormData();
    archives.forEach((archive, index) => {
      form.append("files", makeFile(archive, `archive-${index}.zip`), `archive-${index}.zip`);
    });
    const response = await app.request("/api/ingest", { method: "POST", body: form }, {});
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "zip_unsafe" });
    expect(counter.getCalls()).toBe(0);
  });

  it("fails closed on cumulative extracted file count and byte caps in both server ingest and expandLocalStructuredFiles", async () => {
    const manyEntriesZip = (prefix: string) =>
      makeZip(Array.from({ length: 260 }, (_, i) => ({ name: `${prefix}-${i}.csv`, content: SAMPLE_CSV, method: 0 })));
    const countZipA = manyEntriesZip("a");
    const countZipB = manyEntriesZip("b");

    const countForm = new FormData();
    countForm.append("files", makeFile(countZipA, "count-a.zip"), "count-a.zip");
    countForm.append("files", makeFile(countZipB, "count-b.zip"), "count-b.zip");
    const countResponse = await app.request("/api/ingest", { method: "POST", body: countForm }, {});
    expect(countResponse.status).toBe(400);
    expect(await countResponse.json()).toEqual({ error: "zip_unsafe" });

    await expect(
      expandLocalStructuredFiles([makeFile(countZipA, "count-a.zip"), makeFile(countZipB, "count-b.zip")]),
    ).rejects.toBeInstanceOf(ZipSafetyError);

    const smallBudget = createZipBudget(20, 400);
    const bytesZipA = makeZip([{ name: "a.csv", content: SAMPLE_CSV, method: 0 }]);
    const bytesZipB = makeZip([{ name: "b.csv", content: SAMPLE_CSV_TWO, method: 0 }]);
    const bytesZipC = makeZip([{ name: "c.csv", content: SAMPLE_CSV, method: 0 }]);
    const bytesZipD = makeZip([{ name: "d.csv", content: SAMPLE_CSV_TWO, method: 0 }]);
    const bytesZipE = makeZip([{ name: "e.csv", content: SAMPLE_CSV, method: 0 }]);

    await expect(
      ingestDocuments(
        [
          { filename: "a.zip", mimeType: "application/zip", content: bytesZipA },
          { filename: "b.zip", mimeType: "application/zip", content: bytesZipB },
          { filename: "c.zip", mimeType: "application/zip", content: bytesZipC },
          { filename: "d.zip", mimeType: "application/zip", content: bytesZipD },
          { filename: "e.zip", mimeType: "application/zip", content: bytesZipE },
        ],
        "budget-bytes",
        2025,
        { decisionsConfig: { apiKey: "" }, extractorConfig: { apiKey: "" }, maxUnpackedZipBytes: 400 },
      ),
    ).rejects.toBeInstanceOf(ZipSafetyError);

    await expect(
      expandLocalStructuredFiles(
        [
          makeFile(bytesZipA, "a.zip"),
          makeFile(bytesZipB, "b.zip"),
          makeFile(bytesZipC, "c.zip"),
          makeFile(bytesZipD, "d.zip"),
          makeFile(bytesZipE, "e.zip"),
        ],
        undefined,
        smallBudget,
      ),
    ).rejects.toBeInstanceOf(ZipSafetyError);

    const pendingDocA = `Prior year 1040\n${"a".repeat(250)}`;
    const pendingDocB = `Prior year 1040\n${"b".repeat(250)}`;
    await expect(
      ingestDocuments(
        [
          { filename: "a.md", mimeType: "text/markdown", content: pendingDocA },
          { filename: "b.md", mimeType: "text/markdown", content: pendingDocB },
        ],
        "pending-cap",
        2025,
        { decisionsConfig: { apiKey: "" }, extractorConfig: { apiKey: "" }, maxUnpackedZipBytes: 400 },
      ),
    ).rejects.toBeInstanceOf(ZipSafetyError);
  });

  it("shares the cumulative ZipBudget between outer ZIP archives and nested .xlsx workbooks", async () => {
    const xlsxBytes = makeXlsx([
      {
        name: "1099-B",
        rows: [
          ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis"],
          ["10 sh AAPL", "01/15/2024", "06/15/2025", 2000, 1500],
        ],
      },
    ]);
    const innerUnpacked = await unpackZip(xlsxBytes, {}, (name) => /\.(?:xml|rels)$/i.test(name));
    const innerXmlBytes = innerUnpacked.reduce((sum, file) => sum + file.content.byteLength, 0);
    const outerZip = makeZip([{ name: "statement.xlsx", content: xlsxBytes, method: 0 }]);
    const combinedCap = Math.max(xlsxBytes.byteLength, innerXmlBytes) + 64;
    expect(xlsxBytes.byteLength + innerXmlBytes).toBeGreaterThan(combinedCap);

    await expect(parseExcel1099(xlsxBytes, { zipBudget: createZipBudget(200, combinedCap) })).resolves.toMatchObject({
      capitalLots: [{ proceedsCents: 200_000, costBasisCents: 150_000 }],
    });

    const sharedBudget = createZipBudget(200, combinedCap);
    const outerFiles = await unpackZip(outerZip, undefined, undefined, false, sharedBudget);
    expect(outerFiles).toHaveLength(1);
    await expect(parseExcel1099(outerFiles[0]!.content, { zipBudget: sharedBudget })).rejects.toBeInstanceOf(WorkbookError);

    await expect(
      ingestDocuments([{ filename: "nested.zip", mimeType: "application/zip", content: outerZip }], "nested-xlsx", 2025, {
        decisionsConfig: { apiKey: "" },
        extractorConfig: { apiKey: "" },
        maxUnpackedZipBytes: combinedCap,
      }),
    ).rejects.toBeInstanceOf(DocumentImportError);

    const bombXlsx = makeZip([
      {
        name: "xl/workbook.xml",
        content: `<?xml version="1.0"?><workbook><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
        method: 8,
      },
      { name: "xl/worksheets/sheet1.xml", content: " ".repeat(2 * 1024 * 1024), method: 8 },
    ]);
    const bombOuter = makeZip([{ name: "bomb.xlsx", content: bombXlsx, method: 0 }]);
    const form = new FormData();
    form.append("files", makeFile(bombOuter, "bomb-outer.zip"), "bomb-outer.zip");
    const response = await app.request("/api/ingest", { method: "POST", body: form }, {});
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_document" });
  });

  it("applies a shared ZipBudget across multiple ZIP files in client expandZipFiles", async () => {
    const zipA = makeZip(Array.from({ length: 120 }, (_, i) => ({ name: `a-${i}.csv`, content: SAMPLE_CSV, method: 0 })));
    const zipB = makeZip(Array.from({ length: 120 }, (_, i) => ({ name: `b-${i}.csv`, content: SAMPLE_CSV, method: 0 })));
    const fileA = makeFile(zipA, "a.zip");
    const fileB = makeFile(zipB, "b.zip");
    const { expanded, replacedZip } = await expandZipFiles([fileA, fileB]);
    expect(replacedZip).toBe(false);
    expect(expanded).toEqual([fileA, fileB]);
  });

  it("allows single ZIP archives with 201 to 500 files across ingest paths while keeping the 200-entry default cap", async () => {
    const makeCountZip = (count: number, prefix: string) =>
      makeZip(
        Array.from({ length: count }, (_, i) => ({
          name: `${prefix}-${i}.csv`,
          content: [
            "Description,Date Acquired,Date Sold,Proceeds,Cost Basis",
            `${i + 1} sh AAPL,01/15/2024,06/15/2025,${2000 + i}.00,${1500 + i}.00`,
          ].join("\n"),
          method: 0,
        })),
      );

    const zip201 = makeCountZip(201, "entry201");
    const zip500 = makeCountZip(500, "entry500");

    await expect(unpackZip(zip201)).rejects.toBeInstanceOf(ZipSafetyError);

    for (const [count, archive] of [
      [201, zip201],
      [500, zip500],
    ] as const) {
      const budget = createZipBudget(INGEST_MAX_UNPACKED_ZIP_FILES, INGEST_MAX_UNPACKED_ZIP_BYTES);
      const unpacked = await unpackZipForIngest(archive, `single-${count}.zip`, () => false, budget);
      expect(unpacked.files).toHaveLength(count);
      expect(unpacked.warnings).toEqual([]);

      const ingested = await ingestDocuments(
        [{ filename: `single-${count}.zip`, mimeType: "application/zip", content: archive }],
        `single-zip-${count}`,
        2025,
        { decisionsConfig: { apiKey: "" }, extractorConfig: { apiKey: "" } },
      );
      expect(ingested.taxInput.capitalLots).toHaveLength(count);

      const expanded = await expandLocalStructuredFiles([makeFile(archive, `single-${count}.zip`)]);
      expect(expanded).toHaveLength(count);
    }
  });

  it("fails closed with ZipSafetyError when a single ZIP archive has 501 files or exceeds a smaller custom budget", async () => {
    const zip501 = makeZip(Array.from({ length: 501 }, (_, i) => ({ name: `entry501-${i}.csv`, content: SAMPLE_CSV, method: 0 })));
    const budget = createZipBudget(INGEST_MAX_UNPACKED_ZIP_FILES, INGEST_MAX_UNPACKED_ZIP_BYTES);

    await expect(unpackZipForIngest(zip501, "single-501.zip", () => false, budget)).rejects.toBeInstanceOf(ZipSafetyError);

    await expect(
      ingestDocuments([{ filename: "single-501.zip", mimeType: "application/zip", content: zip501 }], "single-zip-501", 2025, {
        decisionsConfig: { apiKey: "" },
        extractorConfig: { apiKey: "" },
      }),
    ).rejects.toBeInstanceOf(ZipSafetyError);

    await expect(expandLocalStructuredFiles([makeFile(zip501, "single-501.zip")])).rejects.toBeInstanceOf(ZipSafetyError);

    const zip260 = makeZip(Array.from({ length: 260 }, (_, i) => ({ name: `entry260-${i}.csv`, content: SAMPLE_CSV, method: 0 })));
    await expect(
      ingestDocuments([{ filename: "single-260.zip", mimeType: "application/zip", content: zip260 }], "custom-budget-250", 2025, {
        decisionsConfig: { apiKey: "" },
        extractorConfig: { apiKey: "" },
        maxUnpackedZipFiles: 250,
      }),
    ).rejects.toBeInstanceOf(ZipSafetyError);
  });
});
