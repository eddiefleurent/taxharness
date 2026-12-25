import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ingestDocuments } from "../../src/pipeline/ingest.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { mergeIngestBatch } from "../../src/ui/draft/return-merge.js";
import { runLocalDeterministicIngest } from "../../src/ui/upload/local-ingest.js";
import { type FixtureSheet, makeXls, makeXlsx } from "../helpers/excel-fixtures.js";
import { makeZip } from "../helpers/import-fixtures.js";

const OFFLINE_CONFIG = { decisionsConfig: { apiKey: "" }, extractorConfig: { apiKey: "" } };

interface LotRow {
  symbol: string;
  acquired: string;
  sold: string;
  proceeds: number;
  basis: number;
  accountId?: string;
}

function buildCsv(rows: readonly LotRow[], includeAccountColumn: boolean): string {
  const header = includeAccountColumn
    ? "Symbol,Date Acquired,Date Sold,Proceeds,Cost Basis,Form 8949 Box,Account Number"
    : "Symbol,Date Acquired,Date Sold,Proceeds,Cost Basis,Form 8949 Box";
  const body = rows.map((row) =>
    includeAccountColumn
      ? `${row.symbol},${row.acquired},${row.sold},${row.proceeds.toFixed(2)},${row.basis.toFixed(2)},A,${row.accountId ?? ""}`
      : `${row.symbol},${row.acquired},${row.sold},${row.proceeds.toFixed(2)},${row.basis.toFixed(2)},A`,
  );
  return [header, ...body].join("\n");
}

function buildXlsx(rows: readonly LotRow[], includeAccountColumn: boolean): Uint8Array<ArrayBuffer> {
  const header = includeAccountColumn
    ? ["Symbol", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Form 8949 Box", "Account Number"]
    : ["Symbol", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Form 8949 Box"];
  const sheet: FixtureSheet = {
    name: "1099-B",
    rows: [
      header,
      ...rows.map((row) =>
        includeAccountColumn
          ? [row.symbol, row.acquired, row.sold, row.proceeds, row.basis, "A", row.accountId ?? ""]
          : [row.symbol, row.acquired, row.sold, row.proceeds, row.basis, "A"],
      ),
    ],
  };
  return makeXlsx([sheet]);
}

const SHARED_LOT: LotRow = { symbol: "AAPL", acquired: "01/10/2025", sold: "06/15/2025", proceeds: 2000, basis: 1500 };
const ACCT_A_ONLY: LotRow = { symbol: "MSFT", acquired: "02/01/2025", sold: "07/01/2025", proceeds: 1200, basis: 1000 };
const ACCT_B_ONLY: LotRow = { symbol: "NVDA", acquired: "03/01/2025", sold: "08/01/2025", proceeds: 3000, basis: 2200 };

describe("structured lot deduplication requires verified account identity", () => {
  it("retains matching lots across non-identical CSV+CSV uploads with missing or masked account IDs", async () => {
    for (const accountId of [undefined, "****1234"]) {
      const includeAccount = accountId !== undefined;
      const rowsA = [SHARED_LOT, ACCT_A_ONLY].map((r) => ({ ...r, accountId }));
      const rowsB = [SHARED_LOT, ACCT_B_ONLY].map((r) => ({ ...r, accountId }));
      const result = await ingestDocuments(
        [
          { filename: "acct-a.csv", mimeType: "text/csv", content: buildCsv(rowsA, includeAccount), brokerHint: "Fidelity" },
          { filename: "acct-b.csv", mimeType: "text/csv", content: buildCsv(rowsB, includeAccount), brokerHint: "Fidelity" },
        ],
        "structured-csv",
        2025,
        OFFLINE_CONFIG,
      );
      expect(result.taxInput.capitalLots).toHaveLength(4);
      expect(result.duplicatesDropped).toBe(0);
      const expectedPattern = accountId ? /masked account identifier/ : /no verified account identifier/;
      expect(result.importWarnings.filter((w) => expectedPattern.test(w.message))).toHaveLength(1);
    }
  });

  it("retains matching lots across non-identical XLSX+XLSX uploads with missing or masked account IDs", async () => {
    for (const accountId of [undefined, "****1234"]) {
      const includeAccount = accountId !== undefined;
      const rowsA = [SHARED_LOT, ACCT_A_ONLY].map((r) => ({ ...r, accountId }));
      const rowsB = [SHARED_LOT, ACCT_B_ONLY].map((r) => ({ ...r, accountId }));
      const result = await ingestDocuments(
        [
          {
            filename: "acct-a.xlsx",
            mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            content: buildXlsx(rowsA, includeAccount),
            brokerHint: "Fidelity",
          },
          {
            filename: "acct-b.xlsx",
            mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            content: buildXlsx(rowsB, includeAccount),
            brokerHint: "Fidelity",
          },
        ],
        "structured-xlsx",
        2025,
        OFFLINE_CONFIG,
      );
      expect(result.taxInput.capitalLots).toHaveLength(4);
      expect(result.duplicatesDropped).toBe(0);
      const expectedPattern = accountId ? /masked account identifier/ : /no verified account identifier/;
      expect(result.importWarnings.filter((w) => expectedPattern.test(w.message))).toHaveLength(1);
    }
  });

  it("drops duplicate lots across CSV+CSV and XLSX+XLSX when matching verified account IDs are present", async () => {
    const accountId = "ACCT-98765432";
    const rowsA = [SHARED_LOT, ACCT_A_ONLY].map((r) => ({ ...r, accountId }));
    const rowsB = [SHARED_LOT, ACCT_B_ONLY].map((r) => ({ ...r, accountId }));

    const csvResult = await ingestDocuments(
      [
        { filename: "acct-a.csv", mimeType: "text/csv", content: buildCsv(rowsA, true), brokerHint: "Fidelity" },
        { filename: "acct-b.csv", mimeType: "text/csv", content: buildCsv(rowsB, true), brokerHint: "Fidelity" },
      ],
      "verified-csv",
      2025,
      OFFLINE_CONFIG,
    );
    expect(csvResult.taxInput.capitalLots).toHaveLength(3);
    expect(csvResult.duplicatesDropped).toBe(1);
    expect(csvResult.importWarnings.filter((w) => /duplicate lots from an earlier CSV or spreadsheet/.test(w.message))).toHaveLength(1);

    const xlsxResult = await ingestDocuments(
      [
        {
          filename: "acct-a.xlsx",
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          content: buildXlsx(rowsA, true),
          brokerHint: "Fidelity",
        },
        {
          filename: "acct-b.xlsx",
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          content: buildXlsx(rowsB, true),
          brokerHint: "Fidelity",
        },
      ],
      "verified-xlsx",
      2025,
      OFFLINE_CONFIG,
    );
    expect(xlsxResult.taxInput.capitalLots).toHaveLength(3);
    expect(xlsxResult.duplicatesDropped).toBe(1);
    expect(xlsxResult.importWarnings.filter((w) => /duplicate lots from an earlier CSV or spreadsheet/.test(w.message))).toHaveLength(1);
  });

  it("deduplicates verified-account XLS and XLSX spreadsheet copies imported from a ZIP", async () => {
    const sheet: FixtureSheet = {
      name: "1099-B",
      rows: [
        ["Symbol", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Form 8949 Box", "Account Number"],
        ["AAPL", "01/10/2025", "06/15/2025", 2000, 1500, "A", "WF-98765432"],
        ["MSFT", "02/01/2025", "07/01/2025", 1200, 1000, "A", "WF-98765432"],
      ],
    };
    const zipBytes = makeZip([
      { name: "1099/acct.xls", content: makeXls([sheet]), method: 8 },
      { name: "1099/acct.xlsx", content: makeXlsx([sheet]) },
    ]);
    const result = await ingestDocuments(
      [
        { filename: "verified.zip", mimeType: "application/zip", content: zipBytes },
        { filename: "single.xls", mimeType: "application/pdf", content: makeXls([sheet]), brokerHint: "acct" },
      ],
      "verified-zip-excel",
      2025,
      OFFLINE_CONFIG,
    );
    expect(result.taxInput.capitalLots).toHaveLength(2);
    expect(result.duplicatesDropped).toBe(4);
    expect(result.importWarnings.filter((w) => /duplicate lots from an earlier/.test(w.message))).toHaveLength(2);
  });

  it("still drops byte-identical CSV+CSV and XLSX+XLSX re-uploads with an established broker identity", async () => {
    const csvContent = buildCsv([SHARED_LOT, ACCT_A_ONLY], false);
    const csvResult = await ingestDocuments(
      [
        { filename: "export-1.csv", mimeType: "text/csv", content: csvContent, brokerHint: "Fidelity" },
        { filename: "export-2.csv", mimeType: "text/csv", content: csvContent, brokerHint: "Fidelity" },
      ],
      "identical-csv",
      2025,
      OFFLINE_CONFIG,
    );
    expect(csvResult.taxInput.capitalLots).toHaveLength(2);
    expect(csvResult.duplicatesDropped).toBe(2);
    expect(csvResult.importWarnings.filter((w) => /identical content and were dropped/.test(w.message))).toHaveLength(1);

    const xlsxContent = buildXlsx([SHARED_LOT, ACCT_A_ONLY], false);
    const xlsxResult = await ingestDocuments(
      [
        {
          filename: "export-1.xlsx",
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          content: xlsxContent,
          brokerHint: "Fidelity",
        },
        {
          filename: "export-2.xlsx",
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          content: xlsxContent,
          brokerHint: "Fidelity",
        },
      ],
      "identical-xlsx",
      2025,
      OFFLINE_CONFIG,
    );
    expect(xlsxResult.taxInput.capitalLots).toHaveLength(2);
    expect(xlsxResult.duplicatesDropped).toBe(2);
    expect(xlsxResult.importWarnings.filter((w) => /identical content and were dropped/.test(w.message))).toHaveLength(1);
  });

  it("property: drops cross-file same-format duplicates iff accountId is verified and preserves intra-file duplicates", async () => {
    const accountCaseArb = fc.oneof(
      fc.constant({ kind: "missing" as const, value: undefined }),
      fc.constantFrom("****1234", "XXXX-5678", "1234", "ending in 9999").map((value) => ({ kind: "masked" as const, value })),
      fc.integer({ min: 100000, max: 999999 }).map((n) => ({ kind: "verified" as const, value: `ACCT-${n}` })),
    );
    const formatArb = fc.constantFrom("csv" as const, "xlsx" as const);
    const intraCountArb = fc.integer({ min: 1, max: 2 });

    await fc.assert(
      fc.asyncProperty(accountCaseArb, formatArb, intraCountArb, async (acct, format, intraCount) => {
        const sharedRows = Array.from({ length: intraCount }, () => ({ ...SHARED_LOT, accountId: acct.value }));
        const rowsA = [...sharedRows, { ...ACCT_A_ONLY, accountId: acct.value }];
        const rowsB = [...sharedRows, { ...ACCT_B_ONLY, accountId: acct.value }];
        const includeCol = acct.value !== undefined;
        const docs =
          format === "csv"
            ? [
                { filename: "a.csv", mimeType: "text/csv" as const, content: buildCsv(rowsA, includeCol), brokerHint: "Schwab" },
                { filename: "b.csv", mimeType: "text/csv" as const, content: buildCsv(rowsB, includeCol), brokerHint: "Schwab" },
              ]
            : [
                {
                  filename: "a.xlsx",
                  mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" as const,
                  content: buildXlsx(rowsA, includeCol),
                  brokerHint: "Schwab",
                },
                {
                  filename: "b.xlsx",
                  mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" as const,
                  content: buildXlsx(rowsB, includeCol),
                  brokerHint: "Schwab",
                },
              ];

        const result = await ingestDocuments(docs, "prop-case", 2025, OFFLINE_CONFIG);
        if (acct.kind === "verified") {
          expect(result.taxInput.capitalLots).toHaveLength(intraCount + 2);
          expect(result.duplicatesDropped).toBe(intraCount);
        } else {
          expect(result.taxInput.capitalLots).toHaveLength(2 * intraCount + 2);
          expect(result.duplicatesDropped).toBe(0);
          const pattern = acct.kind === "masked" ? /masked account identifier/ : /no verified account identifier/;
          expect(result.importWarnings.some((w) => pattern.test(w.message))).toBe(true);
        }
      }),
      { numRuns: 24 },
    );
  });

  it("sequential mergeDraftBatch and mergeIngestBatch retain 4 lots with 1 warning for missing or masked account IDs", async () => {
    for (const accountId of [undefined, "****1234"]) {
      const includeAccount = accountId !== undefined;
      const csvA = buildCsv(
        [SHARED_LOT, ACCT_A_ONLY].map((r) => ({ ...r, accountId })),
        includeAccount,
      );
      const csvB = buildCsv(
        [SHARED_LOT, ACCT_B_ONLY].map((r) => ({ ...r, accountId })),
        includeAccount,
      );
      const batchA = await ingestDocuments(
        [{ filename: "acct-a.csv", mimeType: "text/csv", content: csvA, brokerHint: "Fidelity" }],
        "seq-a",
        2025,
        OFFLINE_CONFIG,
      );
      const batchB = await ingestDocuments(
        [{ filename: "acct-b.csv", mimeType: "text/csv", content: csvB, brokerHint: "Fidelity" }],
        "seq-b",
        2025,
        OFFLINE_CONFIG,
      );
      const expectedPattern = accountId ? /masked account identifier/ : /no verified account identifier/;
      const lotSources = { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: { 0: { uploadIndex: 0 }, 1: { uploadIndex: 0 } } };

      const draftMerged = mergeDraftBatch(
        {
          taxInput: batchA.taxInput,
          audit: batchA.audit,
          fileKeys: ["acct-a.csv"],
          recordSources: lotSources,
          importWarnings: batchA.importWarnings,
          totalCostUsd: 0,
        },
        {
          taxInput: batchB.taxInput,
          audit: batchB.audit,
          fileKeys: ["acct-b.csv"],
          records: lotSources,
          importWarnings: batchB.importWarnings,
          totalCostUsd: 0,
        },
      );
      expect(draftMerged.taxInput.capitalLots).toHaveLength(4);
      expect(new Set(draftMerged.taxInput.capitalLots?.map((l) => l.id)).size).toBe(4);
      expect(draftMerged.stats.duplicatesSkipped).toBe(0);
      expect(draftMerged.importWarnings.filter((w) => expectedPattern.test(w.message))).toHaveLength(1);

      const fileA = new File([csvA], "acct-a.csv", { type: "text/csv", lastModified: 1_700_000_000_001 });
      const fileB = new File([csvB], "acct-b.csv", { type: "text/csv", lastModified: 1_700_000_000_002 });
      const uiMerged = mergeIngestBatch(
        {
          taxInput: batchA.taxInput,
          audit: batchA.audit,
          importSources: { files: [fileA], records: lotSources },
          importWarnings: batchA.importWarnings,
          totalCostUsd: 0,
        },
        {
          taxInput: batchB.taxInput,
          audit: batchB.audit,
          files: [fileB],
          records: lotSources,
          importWarnings: batchB.importWarnings,
          totalCostUsd: 0,
        },
      );
      expect(uiMerged.taxInput.capitalLots).toHaveLength(4);
      expect(new Set(uiMerged.taxInput.capitalLots?.map((l) => l.id)).size).toBe(4);
      expect(uiMerged.importSources?.records?.capitalLots?.[2]).toEqual({ uploadIndex: 1 });
      expect(uiMerged.importSources?.records?.capitalLots?.[3]).toEqual({ uploadIndex: 1 });
      expect(uiMerged.stats.duplicatesSkipped).toBe(0);
      expect(uiMerged.importWarnings.filter((w) => expectedPattern.test(w.message))).toHaveLength(1);
    }
  });

  it("sequential merges with verified accountId retain 3 lots, skip 1 duplicate, and append 1 overlap warning", async () => {
    const accountId = "ACCT-99887766";
    const csvA = buildCsv(
      [SHARED_LOT, ACCT_A_ONLY].map((r) => ({ ...r, accountId })),
      true,
    );
    const csvB = buildCsv(
      [SHARED_LOT, ACCT_B_ONLY].map((r) => ({ ...r, accountId })),
      true,
    );
    const batchA = await ingestDocuments(
      [{ filename: "acct-a.csv", mimeType: "text/csv", content: csvA, brokerHint: "Fidelity" }],
      "ver-a",
      2025,
      OFFLINE_CONFIG,
    );
    const batchB = await ingestDocuments(
      [{ filename: "acct-b.csv", mimeType: "text/csv", content: csvB, brokerHint: "Fidelity" }],
      "ver-b",
      2025,
      OFFLINE_CONFIG,
    );

    const fileA = new File([csvA], "acct-a.csv", { type: "text/csv", lastModified: 1_700_000_000_010 });
    const fileB = new File([csvB], "acct-b.csv", { type: "text/csv", lastModified: 1_700_000_000_020 });
    const uiMerged = mergeIngestBatch(
      {
        taxInput: batchA.taxInput,
        audit: batchA.audit,
        importSources: { files: [fileA] },
        importWarnings: batchA.importWarnings,
        totalCostUsd: 0,
      },
      { taxInput: batchB.taxInput, audit: batchB.audit, files: [fileB], importWarnings: batchB.importWarnings, totalCostUsd: 0 },
    );
    expect(uiMerged.taxInput.capitalLots).toHaveLength(3);
    expect(uiMerged.stats.duplicatesSkipped).toBe(1);
    expect(uiMerged.importWarnings.filter((w) => /duplicate lots from an earlier/.test(w.message))).toHaveLength(1);
  });

  it("re-uploading the exact same File in mergeIngestBatch is idempotent with stats.changed === false, and mixed batches skip replayed sources", async () => {
    for (const accountId of [undefined, "****1234", "ACCT-99887766"]) {
      const includeAccount = accountId !== undefined;
      const csvA = buildCsv(
        [SHARED_LOT, ACCT_A_ONLY].map((r) => ({ ...r, accountId })),
        includeAccount,
      );
      const csvB = buildCsv(
        [SHARED_LOT, ACCT_B_ONLY].map((r) => ({ ...r, accountId })),
        includeAccount,
      );
      const batchA = await ingestDocuments(
        [{ filename: "acct-a.csv", mimeType: "text/csv", content: csvA, brokerHint: "Fidelity" }],
        "replay-a",
        2025,
        OFFLINE_CONFIG,
      );
      const fileA = new File([csvA], "acct-a.csv", { type: "text/csv", lastModified: 1_700_000_000_100 });
      const base = {
        taxInput: batchA.taxInput,
        audit: batchA.audit,
        importSources: {
          files: [fileA],
          records: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: { 0: { uploadIndex: 0 }, 1: { uploadIndex: 0 } } },
        },
        importWarnings: batchA.importWarnings,
        totalCostUsd: 0,
      };
      const reupload = mergeIngestBatch(base, {
        taxInput: batchA.taxInput,
        audit: batchA.audit,
        files: [fileA],
        records: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: { 0: { uploadIndex: 0 }, 1: { uploadIndex: 0 } } },
        importWarnings: batchA.importWarnings,
        totalCostUsd: 0,
      });
      expect(reupload.stats.changed).toBe(false);
      expect(reupload.stats.recordsAdded).toBe(0);
      expect(reupload.taxInput.capitalLots).toHaveLength(2);
      expect(reupload.importWarnings).toEqual(base.importWarnings);

      if (accountId !== "ACCT-99887766") {
        const batchB = await ingestDocuments(
          [{ filename: "acct-b.csv", mimeType: "text/csv", content: csvB, brokerHint: "Fidelity" }],
          "replay-b",
          2025,
          OFFLINE_CONFIG,
        );
        const fileB = new File([csvB], "acct-b.csv", { type: "text/csv", lastModified: 1_700_000_000_200 });
        const mixed = mergeIngestBatch(base, {
          taxInput: { ...batchA.taxInput, capitalLots: [...(batchA.taxInput.capitalLots ?? []), ...(batchB.taxInput.capitalLots ?? [])] },
          files: [fileA, fileB],
          records: {
            w2s: {},
            form1099Ints: {},
            form1099Divs: {},
            capitalLots: { 0: { uploadIndex: 0 }, 1: { uploadIndex: 0 }, 2: { uploadIndex: 1 }, 3: { uploadIndex: 1 } },
          },
        });
        expect(mixed.taxInput.capitalLots).toHaveLength(4);
        expect(mixed.stats.duplicatesSkipped).toBe(2);
        expect(mixed.importSources?.records?.capitalLots?.[2]).toEqual({ uploadIndex: 1 });
        expect(mixed.importSources?.records?.capitalLots?.[3]).toEqual({ uploadIndex: 1 });
      }
    }
  });

  it("property: sequential mergeIngestBatch matches single-batch ingestDocuments and stays idempotent on replay", async () => {
    const accountCaseArb = fc.oneof(
      fc.constant({ kind: "missing" as const, value: undefined }),
      fc.constantFrom("****1234", "XXXX-5678", "1234", "ending in 9999").map((value) => ({ kind: "masked" as const, value })),
      fc.integer({ min: 100000, max: 999999 }).map((n) => ({ kind: "verified" as const, value: `ACCT-${n}` })),
    );
    const intraCountArb = fc.integer({ min: 1, max: 2 });

    await fc.assert(
      fc.asyncProperty(accountCaseArb, intraCountArb, async (acct, intraCount) => {
        const sharedRows = Array.from({ length: intraCount }, () => ({ ...SHARED_LOT, accountId: acct.value }));
        const rowsA = [...sharedRows, { ...ACCT_A_ONLY, accountId: acct.value }];
        const rowsB = [...sharedRows, { ...ACCT_B_ONLY, accountId: acct.value }];
        const includeCol = acct.value !== undefined;
        const csvA = buildCsv(rowsA, includeCol);
        const csvB = buildCsv(rowsB, includeCol);

        const single = await ingestDocuments(
          [
            { filename: "a.csv", mimeType: "text/csv", content: csvA, brokerHint: "Schwab" },
            { filename: "b.csv", mimeType: "text/csv", content: csvB, brokerHint: "Schwab" },
          ],
          "prop-seq-single",
          2025,
          OFFLINE_CONFIG,
        );
        const partA = await ingestDocuments(
          [{ filename: "a.csv", mimeType: "text/csv", content: csvA, brokerHint: "Schwab" }],
          "prop-seq-a",
          2025,
          OFFLINE_CONFIG,
        );
        const partB = await ingestDocuments(
          [{ filename: "b.csv", mimeType: "text/csv", content: csvB, brokerHint: "Schwab" }],
          "prop-seq-b",
          2025,
          OFFLINE_CONFIG,
        );
        const fileA = new File([csvA], "a.csv", { type: "text/csv", lastModified: 1_700_000_000_001 });
        const fileB = new File([csvB], "b.csv", { type: "text/csv", lastModified: 1_700_000_000_002 });
        const batchB = {
          taxInput: partB.taxInput,
          audit: partB.audit,
          files: [fileB],
          importWarnings: partB.importWarnings,
          totalCostUsd: 0,
        };
        const merged = mergeIngestBatch(
          {
            taxInput: partA.taxInput,
            audit: partA.audit,
            importSources: { files: [fileA] },
            importWarnings: partA.importWarnings,
            totalCostUsd: 0,
          },
          batchB,
        );
        expect(merged.taxInput.capitalLots).toHaveLength(single.taxInput.capitalLots?.length ?? 0);
        expect(merged.stats.duplicatesSkipped).toBe(single.duplicatesDropped);
        const pattern =
          acct.kind === "verified"
            ? /duplicate lots from an earlier/
            : acct.kind === "masked"
              ? /masked account identifier/
              : /no verified account identifier/;
        expect(merged.importWarnings.filter((w) => pattern.test(w.message))).toHaveLength(1);

        const replayed = mergeIngestBatch(merged, batchB);
        expect(replayed.stats.changed).toBe(false);
        expect(replayed.taxInput.capitalLots).toHaveLength(merged.taxInput.capitalLots?.length ?? 0);
      }),
      { numRuns: 18 },
    );
  });

  it("partial CSV replay uses real recordSources from ingestDocuments and runLocalDeterministicIngest in either order", async () => {
    const csvA = buildCsv([SHARED_LOT, ACCT_A_ONLY], false);
    const csvB = buildCsv([ACCT_B_ONLY], false);
    const docA = { filename: "acct-a.csv", mimeType: "text/csv" as const, content: csvA, brokerHint: "Fidelity" };
    const docB = { filename: "acct-b.csv", mimeType: "text/csv" as const, content: csvB, brokerHint: "Fidelity" };
    const fileA = new File([csvA], "acct-a.csv", { type: "text/csv", lastModified: 1_700_000_001_000 });
    const fileB = new File([csvB], "acct-b.csv", { type: "text/csv", lastModified: 1_700_000_002_000 });
    const opts = { taxYear: 2025, filingStatus: "mfj", state: "NC", roundingMode: "cents" } as const;
    const baseI = await ingestDocuments([docA], "e2e-csv-a", 2025, OFFLINE_CONFIG);
    const baseL = await runLocalDeterministicIngest([fileA], opts);
    expect(baseI.recordSources.capitalLots).toEqual({ 0: { uploadIndex: 0, format: "csv" }, 1: { uploadIndex: 0, format: "csv" } });
    expect(baseL.kind).toBe("local");
    if (baseL.kind !== "local") return;
    expect(baseL.data.recordSources.capitalLots).toEqual({ 0: { uploadIndex: 0, format: "csv" }, 1: { uploadIndex: 0, format: "csv" } });
    for (const rev of [false, true]) {
      const docs = rev ? [docB, docA] : [docA, docB];
      const files = rev ? [fileB, fileA] : [fileA, fileB];
      const nextI = await ingestDocuments(docs, `e2e-csv-${rev}`, 2025, OFFLINE_CONFIG);
      const draft = mergeDraftBatch(
        {
          taxInput: baseI.taxInput,
          audit: baseI.audit,
          fileKeys: ["acct-a.csv"],
          recordSources: baseI.recordSources,
          importWarnings: [],
          totalCostUsd: 0,
        },
        {
          taxInput: nextI.taxInput,
          audit: nextI.audit,
          fileKeys: docs.map((d) => d.filename),
          records: nextI.recordSources,
          importWarnings: nextI.importWarnings,
          totalCostUsd: 0,
        },
      );
      expect(draft.taxInput.capitalLots).toHaveLength(3);
      expect(sumSafeCents((draft.taxInput.capitalLots ?? []).map((l) => l.proceedsCents))).toBe(620_000);
      expect(draft.stats.duplicatesSkipped).toBe(2);
      expect(draft.importWarnings).toEqual([]);
      const nextL = await runLocalDeterministicIngest(files, opts);
      expect(nextL.kind).toBe("local");
      if (nextL.kind !== "local") continue;
      const ui = mergeIngestBatch(
        {
          taxInput: baseL.data.taxInput,
          audit: [],
          importSources: { files: [fileA], records: baseL.data.recordSources },
          importWarnings: [],
          totalCostUsd: 0,
        },
        {
          taxInput: nextL.data.taxInput,
          audit: [],
          files,
          records: nextL.data.recordSources,
          importWarnings: nextL.data.importWarnings,
          totalCostUsd: 0,
        },
      );
      expect(ui.taxInput.capitalLots).toHaveLength(3);
      expect(sumSafeCents((ui.taxInput.capitalLots ?? []).map((l) => l.proceedsCents))).toBe(620_000);
      expect(ui.stats.duplicatesSkipped).toBe(2);
      expect(ui.importWarnings).toEqual([]);
    }
  });
});
