import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ingestDocuments } from "../../src/pipeline/ingest.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { expandDocuments } from "../../src/pipeline/structured-import.js";
import type { IngestDocument } from "../../src/pipeline/types.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { mergeIngestBatch } from "../../src/ui/draft/return-merge.js";
import { runLocalDeterministicIngest } from "../../src/ui/upload/local-ingest.js";
import { type FixtureSheet, makeXlsx } from "../helpers/excel-fixtures.js";
import { makeZip, txfFile, txfRecord } from "../helpers/import-fixtures.js";

const OFFLINE_CONFIG = { decisionsConfig: { apiKey: "" }, extractorConfig: { apiKey: "" } };
const LOCAL_OPTIONS = { taxYear: 2025, filingStatus: "mfj", state: "NC", roundingMode: "cents" } as const;
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" as const;

interface LotSpec {
  symbol: string;
  acquired: string;
  sold: string;
  proceeds: number;
  basis: number;
}

const LOT_1: LotSpec = { symbol: "AAPL", acquired: "01/10/2025", sold: "06/15/2025", proceeds: 2000, basis: 1500 };
const LOT_2: LotSpec = { symbol: "MSFT", acquired: "02/01/2025", sold: "07/01/2025", proceeds: 1200, basis: 1000 };
const LOT_3: LotSpec = { symbol: "NVDA", acquired: "03/01/2025", sold: "08/01/2025", proceeds: 3000, basis: 2200 };

function csvText(rows: readonly LotSpec[]): string {
  return [
    "Symbol,Date Acquired,Date Sold,Proceeds,Cost Basis,Form 8949 Box",
    ...rows.map((r) => `${r.symbol},${r.acquired},${r.sold},${r.proceeds.toFixed(2)},${r.basis.toFixed(2)},A`),
  ].join("\n");
}

function txfText(rows: readonly LotSpec[]): string {
  return txfFile(
    rows.map((r) =>
      txfRecord(321, [`P${r.symbol}`, `D${r.acquired}`, `D${r.sold}`, `$${r.basis.toFixed(2)}`, `$${r.proceeds.toFixed(2)}`]),
    ),
  );
}

function xlsxBytes(rows: readonly LotSpec[]): Uint8Array<ArrayBuffer> {
  const sheet: FixtureSheet = {
    name: "1099-B",
    rows: [
      ["Symbol", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Form 8949 Box"],
      ...rows.map((r) => [r.symbol, r.acquired, r.sold, r.proceeds, r.basis, "A"]),
    ],
  };
  return makeXlsx([sheet]);
}

describe("structured capital lot upload provenance across pipeline and local browser ingestion", () => {
  it("skips replayed TXF, XLSX, and ZIP lots in both normal and reversed batch order using real recordSources", async () => {
    const csvA = csvText([LOT_1, LOT_2]);
    const csvB = csvText([LOT_3]);
    const formats: Array<{ name: string; a: IngestDocument; b: IngestDocument; fileA: File; fileB: File }> = [
      {
        name: "txf",
        a: { filename: "acct-a.txf", mimeType: "application/x-txf", content: txfText([LOT_1, LOT_2]) },
        b: { filename: "acct-b.txf", mimeType: "application/x-txf", content: txfText([LOT_3]) },
        fileA: new File([txfText([LOT_1, LOT_2])], "acct-a.txf", { type: "application/x-txf", lastModified: 1_700_000_001_000 }),
        fileB: new File([txfText([LOT_3])], "acct-b.txf", { type: "application/x-txf", lastModified: 1_700_000_002_000 }),
      },
      {
        name: "xlsx",
        a: { filename: "acct-a.xlsx", mimeType: XLSX_MIME, content: xlsxBytes([LOT_1, LOT_2]), brokerHint: "Fidelity" },
        b: { filename: "acct-b.xlsx", mimeType: XLSX_MIME, content: xlsxBytes([LOT_3]), brokerHint: "Fidelity" },
        fileA: new File([xlsxBytes([LOT_1, LOT_2])], "acct-a.xlsx", { type: XLSX_MIME, lastModified: 1_700_000_001_000 }),
        fileB: new File([xlsxBytes([LOT_3])], "acct-b.xlsx", { type: XLSX_MIME, lastModified: 1_700_000_002_000 }),
      },
      {
        name: "zip",
        a: { filename: "acct-a.zip", mimeType: "application/zip", content: makeZip([{ name: "acct-a.csv", content: csvA }]) },
        b: { filename: "acct-b.zip", mimeType: "application/zip", content: makeZip([{ name: "acct-b.csv", content: csvB }]) },
        fileA: new File([makeZip([{ name: "acct-a.csv", content: csvA }])], "acct-a.zip", {
          type: "application/zip",
          lastModified: 1_700_000_001_000,
        }),
        fileB: new File([makeZip([{ name: "acct-b.csv", content: csvB }])], "acct-b.zip", {
          type: "application/zip",
          lastModified: 1_700_000_002_000,
        }),
      },
    ];

    for (const fmt of formats) {
      const expectedFormat = fmt.name === "txf" ? "txf" : fmt.name === "xlsx" ? "spreadsheet" : "csv";
      const baseIngest = await ingestDocuments([fmt.a], `prov-${fmt.name}-a`, 2025, OFFLINE_CONFIG);
      expect(baseIngest.recordSources.capitalLots).toEqual({
        0: { uploadIndex: 0, format: expectedFormat },
        1: { uploadIndex: 0, format: expectedFormat },
      });
      const baseLocal = await runLocalDeterministicIngest([fmt.fileA], LOCAL_OPTIONS);
      expect(baseLocal.kind).toBe("local");
      if (baseLocal.kind !== "local") continue;
      expect(baseLocal.data.recordSources.capitalLots).toEqual({
        0: { uploadIndex: 0, format: expectedFormat },
        1: { uploadIndex: 0, format: expectedFormat },
      });

      for (const reversed of [false, true]) {
        const docs = reversed ? [fmt.b, fmt.a] : [fmt.a, fmt.b];
        const files = reversed ? [fmt.fileB, fmt.fileA] : [fmt.fileA, fmt.fileB];

        const nextIngest = await ingestDocuments(docs, `prov-${fmt.name}-${reversed}`, 2025, OFFLINE_CONFIG);
        const draft = mergeDraftBatch(
          {
            taxInput: baseIngest.taxInput,
            audit: baseIngest.audit,
            fileKeys: [fmt.a.filename],
            recordSources: baseIngest.recordSources,
            importWarnings: baseIngest.importWarnings,
            totalCostUsd: 0,
          },
          {
            taxInput: nextIngest.taxInput,
            audit: nextIngest.audit,
            fileKeys: docs.map((d) => d.filename),
            records: nextIngest.recordSources,
            importWarnings: nextIngest.importWarnings,
            totalCostUsd: 0,
          },
        );
        expect(draft.taxInput.capitalLots).toHaveLength(3);
        expect(sumSafeCents((draft.taxInput.capitalLots ?? []).map((l) => l.proceedsCents))).toBe(620_000);
        expect(draft.stats.duplicatesSkipped).toBe(2);
        expect(draft.importWarnings).toEqual([]);

        const nextLocal = await runLocalDeterministicIngest(files, LOCAL_OPTIONS);
        expect(nextLocal.kind).toBe("local");
        if (nextLocal.kind !== "local") continue;
        const ui = mergeIngestBatch(
          {
            taxInput: baseLocal.data.taxInput,
            audit: [],
            importSources: { files: [fmt.fileA], records: baseLocal.data.recordSources },
            importWarnings: baseLocal.data.importWarnings,
            totalCostUsd: 0,
          },
          {
            taxInput: nextLocal.data.taxInput,
            audit: [],
            files,
            records: nextLocal.data.recordSources,
            importWarnings: nextLocal.data.importWarnings,
            totalCostUsd: 0,
          },
        );
        expect(ui.taxInput.capitalLots).toHaveLength(3);
        expect(sumSafeCents((ui.taxInput.capitalLots ?? []).map((l) => l.proceedsCents))).toBe(620_000);
        expect(ui.stats.duplicatesSkipped).toBe(2);
        expect(ui.importWarnings).toEqual([]);
      }
    }
  });

  it("attributes overlap warnings to the new file and skips replayed unverified lots even when the new file precedes the replay", async () => {
    const csvA = csvText([LOT_1, LOT_2]);
    const csvB = csvText([LOT_1, LOT_3]);
    const docA: IngestDocument = { filename: "acct-a.csv", mimeType: "text/csv", content: csvA, brokerHint: "Fidelity" };
    const docB: IngestDocument = { filename: "acct-b.csv", mimeType: "text/csv", content: csvB, brokerHint: "Fidelity" };
    const base = await ingestDocuments([docA], "overlap-base", 2025, OFFLINE_CONFIG);

    for (const reversed of [false, true]) {
      const docs = reversed ? [docB, docA] : [docA, docB];
      const follow = await ingestDocuments(docs, `overlap-${reversed}`, 2025, OFFLINE_CONFIG);
      const merged = mergeDraftBatch(
        {
          taxInput: base.taxInput,
          audit: base.audit,
          fileKeys: ["acct-a.csv"],
          recordSources: base.recordSources,
          importWarnings: base.importWarnings,
          totalCostUsd: 0,
        },
        {
          taxInput: follow.taxInput,
          audit: follow.audit,
          fileKeys: docs.map((d) => d.filename),
          records: follow.recordSources,
          importWarnings: follow.importWarnings,
          totalCostUsd: 0,
        },
      );
      expect(merged.taxInput.capitalLots).toHaveLength(4);
      expect(merged.stats.duplicatesSkipped).toBe(2);
      const warnFiles = merged.importWarnings.filter((w) => /no verified account identifier/.test(w.message)).map((w) => w.filename);
      expect(warnFiles).toContain("acct-b.csv");
      if (!reversed) expect(warnFiles).toEqual(["acct-b.csv"]);
    }
  });

  it("assigns parent ZIP uploadIndex to unpacked structured files while keeping PDFs and prior-year 1040s undefined", async () => {
    const prior1040 = "Form 1040 (2024)\nAdjusted gross income: $120,000\nTotal tax: $18,000\n";
    const mixedZip = makeZip([
      { name: "lots.csv", content: csvText([LOT_1]) },
      { name: "statement.pdf", content: "%PDF-1.4" },
      { name: "prior-2024-1040.md", content: prior1040 },
    ]);
    const expanded: IngestDocument[] = [];
    for await (const doc of expandDocuments([{ filename: "bundle.zip", mimeType: "application/zip", content: mixedZip }])) {
      expanded.push(doc);
    }
    expect(expanded.find((d) => d.filename === "lots.csv")?.uploadIndex).toBe(0);
    expect(expanded.find((d) => d.filename === "statement.pdf")?.uploadIndex).toBeUndefined();
    expect(expanded.find((d) => d.filename === "prior-2024-1040.md")?.uploadIndex).toBeUndefined();
  });

  it("property: partial batch replay with real recordSources matches single-batch proceeds regardless of file order", async () => {
    const lotArb = (symbol: string, month: number) =>
      fc.record({
        symbol: fc.constant(symbol),
        acquired: fc.constant(`0${month}/05/2025`),
        sold: fc.constant(`0${month + 4}/15/2025`),
        proceeds: fc.integer({ min: 100, max: 9000 }),
        basis: fc.integer({ min: 50, max: 8000 }),
      });

    await fc.assert(
      fc.asyncProperty(lotArb("AAPL", 1), lotArb("MSFT", 2), lotArb("NVDA", 3), fc.boolean(), async (lotA1, lotA2, lotB1, reversed) => {
        const csvA = csvText([lotA1, lotA2]);
        const csvB = csvText([lotB1]);
        const docA: IngestDocument = { filename: "acct-a.csv", mimeType: "text/csv", content: csvA, brokerHint: "Schwab" };
        const docB: IngestDocument = { filename: "acct-b.csv", mimeType: "text/csv", content: csvB, brokerHint: "Schwab" };
        const expectedProceedsCents = (lotA1.proceeds + lotA2.proceeds + lotB1.proceeds) * 100;

        const base = await ingestDocuments([docA], "prop-prov-a", 2025, OFFLINE_CONFIG);
        const docs = reversed ? [docB, docA] : [docA, docB];
        const follow = await ingestDocuments(docs, "prop-prov-ab", 2025, OFFLINE_CONFIG);
        const merged = mergeDraftBatch(
          {
            taxInput: base.taxInput,
            audit: base.audit,
            fileKeys: ["acct-a.csv"],
            recordSources: base.recordSources,
            importWarnings: base.importWarnings,
            totalCostUsd: 0,
          },
          {
            taxInput: follow.taxInput,
            audit: follow.audit,
            fileKeys: docs.map((d) => d.filename),
            records: follow.recordSources,
            importWarnings: follow.importWarnings,
            totalCostUsd: 0,
          },
        );
        expect(merged.taxInput.capitalLots).toHaveLength(3);
        expect(sumSafeCents((merged.taxInput.capitalLots ?? []).map((l) => l.proceedsCents))).toBe(expectedProceedsCents);
        expect(merged.stats.duplicatesSkipped).toBe(2);
      }),
      { numRuns: 16 },
    );
  });
});
