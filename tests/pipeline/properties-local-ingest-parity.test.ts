import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";
import { DocumentImportError, type IngestMimeType } from "../../src/parsers/index.js";
import { expandDocuments, importStructuredDocument, type StructuredImportSink } from "../../src/pipeline/structured-import.js";
import type { IngestDocument, IngestProgress } from "../../src/pipeline/types.js";
import { INGEST_MAX_FILE_BYTES, INGEST_MAX_STRUCTURED_ROWS, INGEST_MAX_TOTAL_BYTES } from "../../src/security/limits.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import type { ReturnOptions } from "../../src/ui/review/ReturnBar.js";
import { ingestProgressText } from "../../src/ui/upload/ingest-request.js";
import {
  MAX_LOCAL_FILE_BYTES,
  MAX_LOCAL_STRUCTURED_ROWS,
  MAX_LOCAL_TOTAL_BYTES,
  runLocalDeterministicIngest,
} from "../../src/ui/upload/local-ingest.js";
import { executeIngestBatch } from "../../src/ui/upload/use-local-batch.js";
import { makeXlsx } from "../helpers/excel-fixtures.js";
import { makeZip, txfFile, txfRecord } from "../helpers/import-fixtures.js";
import { runAsyncProperty, SeededRng } from "../helpers/property-harness.js";

const OPTIONS: ReturnOptions = { taxYear: 2025, filingStatus: "mfj", state: "NC", roundingMode: "cents" };

interface LotSpec {
  symbol: string;
  name: string;
  acquired: string;
  sold: string;
  proceedsCents: number;
  basisCents: number;
  washCents: number;
  term: "short" | "long";
  covered: boolean;
}

interface Fixture {
  name: string;
  file: File;
  lots: readonly LotSpec[];
}

const money = (cents: number): string => {
  const dollars = Math.trunc(Math.abs(cents) / 100);
  const remainder = String(Math.abs(cents) % 100).padStart(2, "0");
  return `${cents < 0 ? "-" : ""}$${dollars.toLocaleString("en-US")}.${remainder}`;
};
const quote = (value: string): string => `"${value.replaceAll('"', '""')}"`;
const row = (cells: readonly string[]): string => cells.map(quote).join(",");

function fidelityCsv(lots: readonly LotSpec[], style: { bom: boolean; crlf: boolean }): string {
  const header = [
    "Account",
    "Security Description",
    "Symbol",
    "CUSIP",
    "Date Acquired",
    "Date Sold",
    "Proceeds",
    "Cost Basis",
    "Wash Sale Loss Disallowed",
    "Term",
    "Covered",
  ];
  const body = lots.map((lot) => [
    "ACCT-FID-001",
    lot.name,
    lot.symbol,
    "000001000",
    lot.acquired,
    lot.sold,
    money(lot.proceedsCents),
    money(lot.basisCents),
    lot.washCents ? money(lot.washCents) : "--",
    lot.term === "short" ? "Short Term" : "Long Term",
    lot.covered ? "Yes" : "No",
  ]);
  const text = [header.join(","), ...body.map(row)].join(style.crlf ? "\r\n" : "\n");
  return style.bom ? `\uFEFF${text}` : text;
}

function schwabCsv(lots: readonly LotSpec[]): string {
  const header = [
    "Symbol",
    "Name",
    "Opened Date",
    "Closed Date",
    "Proceeds",
    "Cost Basis (CB)",
    "Wash Sale?",
    "Disallowed Loss",
    "Term",
    "8949 Code",
  ];
  const body = lots.map((lot) => [
    lot.symbol,
    lot.name,
    lot.acquired,
    lot.sold,
    money(lot.proceedsCents),
    money(lot.basisCents),
    lot.washCents > 0 ? "Yes" : "No",
    lot.washCents ? money(lot.washCents) : "$0.00",
    lot.term === "short" ? "Short Term" : "Long Term",
    lot.term === "short" ? "Box A" : "Box D",
  ]);
  return ["Realized Gain/Loss - Lot Details,2025", header.join(","), ...body.map(row)].join("\n");
}

function xlsxSheet(lots: readonly LotSpec[]) {
  return {
    name: "Realized Gain Loss",
    rows: [
      [
        "Account",
        "Security Description",
        "Symbol",
        "CUSIP",
        "Date Acquired",
        "Date Sold",
        "Proceeds",
        "Cost Basis",
        "Wash Sale Loss Disallowed",
        "Term",
        "Covered",
      ],
      ...lots.map((lot) => [
        "ACCT-FID-001",
        lot.name,
        lot.symbol,
        "000001000",
        lot.acquired,
        lot.sold,
        money(lot.proceedsCents),
        money(lot.basisCents),
        lot.washCents ? money(lot.washCents) : "--",
        lot.term === "short" ? "Short Term" : "Long Term",
        lot.covered ? "Yes" : "No",
      ]),
    ],
  };
}

function generateLots(rng: SeededRng, count: number): LotSpec[] {
  return Array.from({ length: count }, (_, index) => {
    const symbol = ["VTI", "MSFT", "SCHB", "NVDA"][index % 4]!;
    const term = rng.pick(["short", "long"] as const);
    const acquiredYear = term === "long" ? rng.int(2020, 2023) : 2025;
    const acquiredMonth = term === "long" ? rng.int(1, 12) : rng.int(1, 5);
    const soldMonth = term === "long" ? rng.int(1, 12) : rng.int(6, 12);
    const day = rng.int(1, 27);
    const proceedsCents = rng.cents(50, 25_000);
    const basisCents = rng.cents(50, 25_000);
    const washCents = rng.bool(0.35) ? rng.int(1, 5_000) : 0;
    return {
      symbol,
      name: `${symbol}, Synthetic ${index + 1}`,
      acquired: `${acquiredYear}-${String(acquiredMonth).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
      sold: `2025-${String(soldMonth).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
      proceedsCents,
      basisCents,
      washCents,
      term,
      covered: rng.bool(0.6),
    };
  });
}

function fixture(rng: SeededRng): Fixture {
  const lots = generateLots(rng, rng.int(1, 6));
  const kind = rng.pick(["fidelity", "schwab", "xlsx"] as const);
  if (kind === "schwab") {
    return { name: "schwab", lots, file: new File([schwabCsv(lots)], "schwab-2025.csv", { type: "text/csv" }) };
  }
  if (kind === "xlsx") {
    return {
      name: "xlsx",
      lots,
      file: new File([makeXlsx([xlsxSheet(lots)])], "fidelity-1099.xlsx", {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
    };
  }
  return {
    name: "fidelity",
    lots,
    file: new File([fidelityCsv(lots, { bom: rng.bool(), crlf: rng.bool() })], "fidelity-2025.csv", { type: "text/csv" }),
  };
}

function emptySink(): StructuredImportSink {
  return {
    capitalLots: [],
    structured1099Ints: [],
    structured1099Divs: [],
    txfRecordCounts: new Map<string, number>(),
    duplicatesDropped: 0,
    importWarnings: [],
    tabularIncomeIdentities: new WeakMap(),
    carryforwardTaxInput: {},
    carryforwards: [],
    carryforwardKeys: new Set<string>(),
    taxYear: OPTIONS.taxYear,
  };
}

function asDocument(file: File, mimeType: IngestMimeType, content: string | Uint8Array): IngestDocument {
  return { filename: file.name, content, mimeType } as IngestDocument;
}

function mimeForFile(file: File): IngestMimeType {
  if (/\.zip$/i.test(file.name)) return "application/zip";
  if (/\.xlsx$/i.test(file.name)) return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  if (/\.xls$/i.test(file.name)) return "application/vnd.ms-excel";
  if (/\.txf$/i.test(file.name)) return "application/x-txf";
  return "text/csv";
}

async function serverStructuredImport(files: readonly File[]): Promise<StructuredImportSink> {
  const sink = emptySink();
  let documentIndex = 0;
  const docs: IngestDocument[] = [];
  for (const file of files) {
    const mimeType = mimeForFile(file);
    const content =
      mimeType === "text/csv" || mimeType === "application/x-txf" ? await file.text() : new Uint8Array(await file.arrayBuffer());
    docs.push(asDocument(file, mimeType, content));
  }
  for await (const doc of expandDocuments(docs)) {
    documentIndex++;
    await importStructuredDocument(doc, documentIndex, sink, { max: MAX_LOCAL_STRUCTURED_ROWS, used: 0 });
  }
  return sink;
}

function expectLocalMatchesServer(local: Awaited<ReturnType<typeof runLocalDeterministicIngest>>, sink: StructuredImportSink): void {
  expect(local.kind).toBe("local");
  if (local.kind !== "local") return;
  expect(local.data.taxInput.capitalLots).toEqual(sink.capitalLots);
  expect(local.data.taxInput.form1099Ints).toEqual(sink.structured1099Ints);
  expect(local.data.taxInput.form1099Divs).toEqual(sink.structured1099Divs);
  expect(local.data.importWarnings).toEqual(sink.importWarnings);
}

describe("browser-local structured ingest stays byte-identical to the server orchestrator", () => {
  it("uses the same ingest limits as the server so previews cannot accept what the server rejects", () => {
    expect(MAX_LOCAL_STRUCTURED_ROWS).toBe(INGEST_MAX_STRUCTURED_ROWS);
    expect(MAX_LOCAL_FILE_BYTES).toBe(INGEST_MAX_FILE_BYTES);
    expect(MAX_LOCAL_TOTAL_BYTES).toBe(INGEST_MAX_TOTAL_BYTES);
  });

  it("Property: random broker CSV and XLSX exports produce the same cents as the server import", async () => {
    await runAsyncProperty<Fixture>({
      name: "local structured ingest matches server import",
      runs: 16,
      baseSeed: 50_050,
      generate: fixture,
      check: async (input) => {
        const local = await runLocalDeterministicIngest([input.file], OPTIONS);
        const sink = await serverStructuredImport([input.file]);
        expectLocalMatchesServer(local, sink);
        if (local.kind !== "local") return;
        const lots = local.data.taxInput.capitalLots ?? [];
        expect(sumSafeCents(lots.map((lot) => lot.proceedsCents))).toBe(sumSafeCents(input.lots.map((lot) => lot.proceedsCents)));
        expect(sumSafeCents(lots.map((lot) => lot.costBasisCents))).toBe(sumSafeCents(input.lots.map((lot) => lot.basisCents)));
        expect(sumSafeCents(lots.map((lot) => lot.washSaleDisallowedCents ?? 0))).toBe(
          sumSafeCents(input.lots.map((lot) => lot.washCents)),
        );
      },
    });
  });

  it("drops duplicate TXF lots and income from a re-uploaded file exactly as the server does", async () => {
    const text = txfFile([
      txfRecord(321, ["P0.5 BTC", "D01/10/2025", "D08/10/2025", "$10000.00", "$14000.00"]),
      txfRecord(287, ["PChase", "$1000.00"]),
    ]);
    const first = new File([text], "crypto.txf", { type: "application/x-txf" });
    const second = new File([text], "crypto-copy.txf", { type: "application/x-txf" });
    const local = await runLocalDeterministicIngest([first, second], OPTIONS);
    const sink = await serverStructuredImport([first, second]);
    expectLocalMatchesServer(local, sink);
    if (local.kind !== "local") return;
    expect(local.data.taxInput.capitalLots?.map((lot) => lot.proceedsCents)).toEqual([1_400_000]);
    expect(local.data.taxInput.form1099Ints?.map((form) => form.box1InterestCents)).toEqual([100_000]);
    expect(local.data.importWarnings).toHaveLength(1);
    expect(local.data.importWarnings[0]?.message).toMatch(/identical content and were dropped/);
  });

  it("dedupes overlapping lots across CSV and XLSX files and inside structured ZIPs", async () => {
    const lots = generateLots(new SeededRng(7), 3);
    const csv = new File([fidelityCsv(lots, { bom: true, crlf: true })], "lots.csv", { type: "text/csv" });
    const xlsx = new File([makeXlsx([xlsxSheet(lots)])], "lots.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    const zip = new File(
      [makeZip([{ name: "lots.csv", content: fidelityCsv(lots, { bom: false, crlf: true }), method: 8 }])],
      "structured.zip",
      { type: "application/zip" },
    );
    const partialZip = new File(
      [makeZip([{ name: "lots.csv", content: fidelityCsv(lots.slice(0, 1), { bom: false, crlf: false }), method: 8 }])],
      "partial.zip",
      { type: "application/zip" },
    );

    const local = await runLocalDeterministicIngest([csv, xlsx, zip, partialZip], OPTIONS);
    const sink = await serverStructuredImport([csv, xlsx, zip, partialZip]);
    expectLocalMatchesServer(local, sink);
    if (local.kind !== "local") return;
    expect(local.data.taxInput.capitalLots).toHaveLength(lots.length);
    expect(sumSafeCents((local.data.taxInput.capitalLots ?? []).map((lot) => lot.proceedsCents))).toBe(
      sumSafeCents(lots.map((lot) => lot.proceedsCents)),
    );
  });

  it("warns on real TXF lots overlapping CSV and XLSX exports in browser-local ingest", async () => {
    const txf = new File([txfFile([txfRecord(323, ["PAAPL", "D01/10/2024", "D03/15/2025", "$1,850.00", "$2,250.00"])])], "trades.txf", {
      type: "application/x-txf",
    });
    const csvText = [
      "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Covered",
      "AAPL,2024-01-10,2025-03-15,$2250.00,$1850.00,Yes",
    ].join("\n");
    const csv = new File([csvText], "trades.csv", { type: "text/csv" });
    const xlsx = new File(
      [
        makeXlsx([
          {
            name: "1099-B",
            rows: [
              ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Covered"],
              ["AAPL", "2024-01-10", "2025-03-15", "$2,250.00", "$1,850.00", "Yes"],
            ],
          },
        ]),
      ],
      "trades.xlsx",
      { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
    );
    for (const tabular of [csv, xlsx]) {
      const local = await runLocalDeterministicIngest([txf, tabular], OPTIONS);
      expect(local.kind).toBe("local");
      if (local.kind !== "local") continue;
      expect(local.data.taxInput.capitalLots).toHaveLength(2);
      expect(local.data.importWarnings.some((warning) => /Possible duplicate 1099-B record/.test(warning.message))).toBe(true);
    }
  });

  it("defers to the server when a ZIP contains a PDF", async () => {
    const zip = new File(
      [
        makeZip([
          { name: "lots.csv", content: "Description,Date Acquired,Date Sold,Proceeds,Cost Basis\nx,2024-01-01,2025-01-01,10.00,5.00\n" },
          { name: "w2.pdf", content: "%PDF-1.4" },
        ]),
      ],
      "mixed.zip",
      { type: "application/zip" },
    );
    const outcome = await runLocalDeterministicIngest([zip], OPTIONS);
    expect(outcome.kind).toBe("requires_server");
  });

  it("fails closed on an oversized structured file instead of reading it into the tab", async () => {
    const oversized = new File([new Uint8Array(MAX_LOCAL_FILE_BYTES + 1)], "huge.csv", { type: "text/csv" });
    const outcome = runLocalDeterministicIngest([oversized], OPTIONS);
    await expect(outcome).rejects.toThrow(DocumentImportError);
    await expect(outcome).rejects.toThrow("64 MB structured import limit");
  });
});

function progressCsv(fileIndex: number, rowCount: number): string {
  const lines = ["Description,Date Acquired,Date Sold,Proceeds,Cost Basis"];
  for (let row = 0; row < rowCount; row++) {
    lines.push(`${fileIndex + 1} sh VTI lot ${row + 1},2024-01-15,2025-06-20,${1000 + fileIndex * 100 + row}.00,500.00`);
  }
  return lines.join("\n");
}

const PROGRESS_OPTIONS = { taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "cents" } as const;

describe("browser-local structured ingest reports per-document progress", () => {
  it("Property: each successful document emits exactly one preparing update and a final calculating stage", async () => {
    await runAsyncProperty<number[]>({
      name: "local ingest per-document progress",
      runs: 12,
      baseSeed: 60_010,
      generate: (rng) => Array.from({ length: rng.int(1, 4) }, () => rng.int(2, 4)),
      shrink: (rowCounts) => (rowCounts.length > 1 ? [rowCounts.slice(0, -1)] : []),
      check: async (rowCounts) => {
        const files = rowCounts.map(
          (rowCount, fileIndex) => new File([progressCsv(fileIndex, rowCount)], `progress-${fileIndex}.csv`, { type: "text/csv" }),
        );
        const events: IngestProgress[] = [];
        const late: IngestProgress[] = [];
        let settled = false;
        const outcome = await runLocalDeterministicIngest(files, OPTIONS, undefined, (progress) => {
          (settled ? late : events).push(progress);
        });
        settled = true;
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(outcome.kind).toBe("local");
        expect(late).toEqual([]);
        const count = rowCounts.length;
        const preparing = events.filter((event) => event.stage === "preparing");
        expect(preparing.map((event) => event.completed)).toEqual(Array.from({ length: count }, (_, index) => index + 1));
        expect(preparing.every((event) => event.total === count)).toBe(true);
        expect(events.at(-1)).toEqual({ stage: "reading", completed: count, total: count });
        expect(ingestProgressText(events.at(-1) ?? null, true)).toBe("Calculating return…");
      },
    });
  });

  it("Property: a failing document emits nothing for itself while the batch still throws", async () => {
    await runAsyncProperty<{ rowCounts: number[]; failure: number }>({
      name: "local ingest failure progress",
      runs: 12,
      baseSeed: 60_110,
      generate: (rng) => {
        const count = rng.int(2, 5);
        return { rowCounts: Array.from({ length: count }, () => rng.int(2, 4)), failure: rng.int(0, count - 1) };
      },
      shrink: (input) =>
        input.rowCounts.length > 2
          ? [{ rowCounts: input.rowCounts.slice(0, -1), failure: Math.min(input.failure, input.rowCounts.length - 2) }]
          : [],
      check: async ({ rowCounts, failure }) => {
        const files = rowCounts.map((rowCount, fileIndex) =>
          fileIndex === failure
            ? new File(["hello\nworld\n"], `broken-${fileIndex}.csv`, { type: "text/csv" })
            : new File([progressCsv(fileIndex, rowCount)], `good-${fileIndex}.csv`, { type: "text/csv" }),
        );
        const events: IngestProgress[] = [];
        let thrown: unknown = null;
        try {
          await runLocalDeterministicIngest(files, OPTIONS, undefined, (progress) => events.push(progress));
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toBeInstanceOf(DocumentImportError);
        expect(events.some((event) => event.stage === "reading")).toBe(false);
        const preparing = events.filter((event) => event.stage === "preparing");
        expect(preparing.map((event) => event.completed)).toEqual(Array.from({ length: failure }, (_, index) => index + 1));
        for (const event of preparing) {
          expect(event.completed).toBeLessThanOrEqual(failure);
          expect(files[event.completed - 1]?.name.startsWith("good-")).toBe(true);
        }
        const last = events.at(-1);
        if (last) expect(ingestProgressText(last, true)).toBe(`Prepared ${failure} of ${rowCounts.length} documents`);
        else expect(failure).toBe(0);
      },
    });
  });
});

describe("browser-local ingest renders advancing progress text", () => {
  it("reports prepared text for each document and hands off to calculating during a two-file local parse", async () => {
    const files = [
      new File(
        ["Description,Date Acquired,Date Sold,Proceeds,Cost Basis\n10 sh AAPL,2024-01-15,2025-06-20,2500.00,1500.00\n"],
        "first.csv",
        { type: "text/csv" },
      ),
      new File(
        ["Description,Date Acquired,Date Sold,Proceeds,Cost Basis\n5 sh MSFT,2024-02-01,2025-07-01,3100.00,2000.00\n"],
        "second.csv",
        { type: "text/csv" },
      ),
    ];
    const texts: string[] = [];
    const outcome = await executeIngestBatch({
      files,
      options: PROGRESS_OPTIONS,
      names: { primary: "", spouse: "" },
      privacyConsent: false,
      signal: new AbortController().signal,
      onProgress: (progress) => texts.push(ingestProgressText(progress, true)),
    });
    expect(outcome.kind).toBe("ok");
    expect(texts).toEqual(["Prepared 1 of 2 documents", "Prepared 2 of 2 documents", "Calculating return…"]);
  });

  it("never claims a failed document was prepared", async () => {
    const files = [
      new File(
        ["Description,Date Acquired,Date Sold,Proceeds,Cost Basis\n10 sh AAPL,2024-01-15,2025-06-20,2500.00,1500.00\n"],
        "first.csv",
        { type: "text/csv" },
      ),
      new File(["hello\nworld\n"], "broken.csv", { type: "text/csv" }),
    ];
    const texts: string[] = [];
    await expect(
      executeIngestBatch({
        files,
        options: PROGRESS_OPTIONS,
        names: { primary: "", spouse: "" },
        privacyConsent: false,
        signal: new AbortController().signal,
        onProgress: (progress) => texts.push(ingestProgressText(progress, true)),
      }),
    ).rejects.toBeInstanceOf(DocumentImportError);
    expect(texts).toEqual(["Prepared 1 of 2 documents"]);
  });
});

describe("local MCP ingest routes unstructured PDFs/images to the calling LLM (property)", () => {
  const FORM_LINES = [
    ["Form W-2 Wage and Tax Statement", "1 Wages, tips, other compensation 95000.00", "2 Federal income tax withheld 15000.00"],
    ["Form 1099-INT Interest Income", "1 Interest income 500.00", "4 Federal income tax withheld 10.00"],
    ["Form 1099-B Proceeds From Broker", "AAA 10 sh 2024-01-10 2025-02-01 100.00 40.00"],
    ["Form 1099-DIV Dividends", "1a Total ordinary dividends 700.00"],
    ["Brokerage statement", "Account value 12,345.00"],
  ] as const;

  it("Property: any tax-form PDF yields needs_ai_or_manual_review and zero parsed W-2/1099 counts, while a sibling CSV in the scanned folder still ingests", async () => {
    await runAsyncProperty<{ lines: readonly string[]; filename: string; extraPdfCount: number }>({
      name: "mcp ingest pdfs to ai review",
      runs: 8,
      baseSeed: 70_070,
      generate: (rng) => ({
        lines: rng.pick(FORM_LINES),
        filename: rng.pick(["w2.pdf", "1099-int.pdf", "statement.pdf", "forms-scan.pdf"] as const),
        extraPdfCount: rng.int(0, 2),
      }),
      check: async ({ lines, filename, extraPdfCount }) => {
        const dir = mkdtempSync(join(tmpdir(), "taxharness-mcp-pdf-property-"));
        try {
          const doc = await PDFDocument.create();
          const font = await doc.embedFont(StandardFonts.Helvetica);
          const page = doc.addPage([612, 792]);
          lines.forEach((line, idx) => {
            page.drawText(line, { x: 50, y: 720 - idx * 20, size: 12, font });
          });
          writeFileSync(join(dir, filename), await doc.save());
          for (let i = 0; i < extraPdfCount; i++) writeFileSync(join(dir, `extra-${i}.pdf`), await doc.save());
          writeFileSync(join(dir, "scan.png"), new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
          const lots = generateLots(new SeededRng(99), 2);
          writeFileSync(join(dir, "lots.csv"), fidelityCsv(lots, { bom: false, crlf: false }));

          const result = await dispatchLocalIngestFiles({ directories: [dir], taxYear: 2025, includeInput: true });
          expect(result.isError).toBeUndefined();
          const payload = JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
          const warnings = payload.warnings as Array<{ filename: string; code?: string; message: string }>;
          const pdfWarnings = warnings.filter((w) => w.filename.endsWith(".pdf") || w.filename === filename);
          expect(pdfWarnings.length).toBe(1 + extraPdfCount);
          expect(pdfWarnings.every((w) => w.code === "needs_ai_or_manual_review")).toBe(true);
          expect(pdfWarnings.every((w) => w.message.includes("taxharness_validate") && w.message.includes("taxharness_calculate"))).toBe(
            true,
          );
          expect(warnings.find((w) => w.filename === "scan.png")?.code).toBe("needs_ai_or_manual_review");
          const parsedCounts = payload.parsedCounts as Record<string, number>;
          expect(parsedCounts.w2s).toBe(0);
          expect(parsedCounts.capitalLots).toBe(2);
          const input = payload.input as { capitalLots: Array<{ proceedsCents: number }> };
          expect(sumSafeCents(input.capitalLots.map((lot) => lot.proceedsCents))).toBe(sumSafeCents(lots.map((lot) => lot.proceedsCents)));
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
    });
  });
});
