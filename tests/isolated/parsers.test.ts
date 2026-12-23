import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { extractPdfPagesLocal } from "../../scripts/dev/pdf-local.js";
import { mapForm8949Sheets, mapScheduleDFields, SCHEDULE_D_FIELDS } from "../../src/export/federal/irs-field-maps.js";
import { parseMoneyCents } from "../../src/parsers/amount.js";
import { parseBrokerCsv, parseCapitalCsv } from "../../src/parsers/broker-csv.js";
import { parseExcel1099, readWorkbook, WorkbookError } from "../../src/parsers/excel.js";
import { documentMimeType } from "../../src/parsers/index.js";
import { parseTxf } from "../../src/parsers/txf.js";
import { unpackZip, ZipSafetyError } from "../../src/parsers/zip.js";
import { ingestDocuments } from "../../src/pipeline/ingest.js";
import { app } from "../../src/server/app.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { form8949Box } from "../../src/tax/form-8949-boxes.js";
import { type FixtureSheet, makeXls, makeXlsx, WEALTHFRONT_HEADER } from "../helpers/excel-fixtures.js";
import { makeZip, txfFile, txfRecord } from "../helpers/import-fixtures.js";

const capitalFields = ["PFund A", "D01/10/2024", "D01/11/2025", "$500.21", "$110.09"];
const sampleTxf = txfFile([txfRecord(323, capitalFields)]);
const sampleBroker = "Symbol,Date Acquired,Date Sold,Proceeds,Cost Basis,Form 8949 Box\r\nBDX,1/2/2025,6/2/2025,65.12,75.31,B";
const sampleCrypto = "asset,holding_period,proceeds,cost_basis,wash_sale\n0.5 ETH,long,55.9978,20.32,0";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("TXF v042", () => {
  it("imports capital lot formats 4 and 5 and preserves not-reported lots", () => {
    const records = [321, 711, 712, 323, 713, 714, 673, 682].map((code) =>
      txfRecord(code, code === 673 ? [...capitalFields, "$($5.01)"] : capitalFields),
    );
    const result = parseTxf(txfFile(records, "\r\n"));
    expect(result.warnings).toEqual([]);
    expect(result.capitalLots.map((lot) => [lot.term, lot.covered, lot.reportedOn1099B, lot.washSaleDisallowedCents])).toEqual([
      ["short", true, undefined, 0],
      ["short", false, undefined, 0],
      ["short", false, false, 0],
      ["long", true, undefined, 0],
      ["long", false, undefined, 0],
      ["long", false, false, 0],
      ["long", true, undefined, 501],
      ["long", true, undefined, 39012],
    ]);
    expect(result.capitalLots[0]).toMatchObject({
      broker: "Test Brokerage",
      costBasisCents: 50021,
      proceedsCents: 11009,
      description: "Fund A",
      dateAcquired: "01/10/2024",
      dateSold: "01/11/2025",
    });
    const input = { taxYear: 2025 as const, capitalLots: result.capitalLots };
    const tax = calculateReturn(input);
    const sheets = mapForm8949Sheets(input, tax).sheets;
    expect(sheets.map(({ part1, part2 }) => [part1?.box, part2?.box])).toEqual([
      ["A", "D"],
      ["B", "E"],
      ["C", "F"],
    ]);
    const scheduleD = mapScheduleDFields(input, tax).text;
    expect(scheduleD[SCHEDULE_D_FIELDS.line3Proceeds]).toBe("110.09");
    expect(scheduleD[SCHEDULE_D_FIELDS.line10Proceeds]).toBe("110.09");
  });

  it("loads standard 1099-INT and 1099-DIV boxes and prefers totals over details", () => {
    const items = [
      txfRecord(287, ["$5.40", "XDetail"]),
      txfRecord(287, ["$5.40", "PTest Brokerage"], "S"),
      txfRecord(288, ["$2.10"]),
      txfRecord(289, ["$1.30"]),
      txfRecord(265, ["$-0.21"]),
      txfRecord(616, ["$-0.30"]),
      txfRecord(286, ["$14.98"]),
      txfRecord(683, ["$2.12"]),
      txfRecord(488, ["$1,234.56"]),
      txfRecord(649, ["$($0.99)"]),
      txfRecord(615, ["$-1.10"]),
      txfRecord(999, ["$bad"]),
    ];
    const result = parseTxf(txfFile(items));
    expect(result.form1099Ints).toMatchObject([
      {
        box1InterestCents: 540,
        box2EarlyWithdrawalPenaltyCents: 21,
        box3UsTreasuryInterestCents: 210,
        box4FedWithheldCents: 30,
        box8TaxExemptInterestCents: 130,
      },
    ]);
    expect(result.form1099Divs).toMatchObject([
      {
        box1aOrdinaryDividendsCents: 1498,
        box1bQualifiedDividendsCents: 212,
        box2aCapitalGainDistCents: 123456,
        box7ForeignTaxPaidCents: 99,
        box4FedWithheldCents: 110,
      },
    ]);
    expect(result.warnings).toEqual(["TXF record 12 (N999): unsupported reference code"]);
  });

  it("accepts the alternate brokerage table only on explicit selection", () => {
    const result = parseTxf(txfFile([287, 288, 289, 290, 286, 488, 285, 490, 491, 492].map((code, i) => txfRecord(code, [`$${i + 1}`]))), {
      referenceProfile: "alternate-brokerage",
    });
    expect(result.form1099Ints).toMatchObject([
      { box1InterestCents: 100, box2EarlyWithdrawalPenaltyCents: 200, box3UsTreasuryInterestCents: 300, box4FedWithheldCents: 400 },
    ]);
    expect(result.form1099Divs).toMatchObject([
      {
        box1aOrdinaryDividendsCents: 500,
        box1bQualifiedDividendsCents: 600,
        box2aCapitalGainDistCents: 1500,
        box7ForeignTaxPaidCents: 900,
        box4FedWithheldCents: 1000,
      },
    ]);
  });

  it("rejects malformed known records and lists review warnings for missing data", () => {
    expect(() => parseTxf(sampleTxf.replace("V042", "V041"))).toThrow("V042");
    expect(() => parseTxf(sampleTxf.trimEnd().slice(0, -1))).toThrow("separator");
    expect(() => parseTxf(sampleTxf.replace("$500.21", "$1.234"))).toThrow("whole cents");
    const result = parseTxf(txfFile([txfRecord(673, ["PSecurity", "D", "D03/12/2025", "$", "$3.01"])]));
    expect(result.capitalLots[0]).toMatchObject({ costBasisCents: 0, covered: false, term: "short" });
    expect(result.warnings).toHaveLength(2);
  });
});

describe("brokerage and crypto CSV", () => {
  it.each([
    [
      "Fidelity",
      'Security Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Wash Sale Loss Disallowed,Term,Covered\r\n"Index, ""Growth""\r\nFund",1/2/2023,12/5/2025,"$1,001.61","$1,201.72",($7.01),LONG TERM,YES',
      {
        description: 'Index, "Growth"\r\nFund',
        proceedsCents: 100161,
        costBasisCents: 120172,
        washSaleDisallowedCents: 701,
        covered: true,
        term: "long",
      },
    ],
    [
      "Schwab",
      "Realized Gain/Loss,2025\nSymbol,Opened Date,Closed Date,Sales Proceeds,Adjusted Cost Basis,8949 Code\nABCD,1/7/2025,4/5/2025,-$10.15,$0.00,Box A",
      { description: "ABCD", costBasisCents: 0, proceedsCents: -1015, covered: true, term: "short" },
    ],
    [
      "Vanguard",
      "\uFEFFInvestment Name,Acquisition Date,Sale Date,Net Proceeds,Cost or Other Basis,Cost Basis Reported to IRS\nVDX,02/29/2024,02/28/2025,88.01,,No",
      { description: "VDX", proceedsCents: 8801, costBasisCents: 0, covered: false, term: "short" },
    ],
    [
      "Robinhood",
      "Description of property,1b Date acquired,1c Date sold or disposed,1d Proceeds,1e Cost or other basis,Form 8949 Category\r\nETF,VARIOUS,2025-11-01,24.05,($8.11),E",
      { description: "ETF", proceedsCents: 2405, costBasisCents: 0, covered: false, term: "long" },
    ],
  ] as const)("imports %s-style headers and fields", (broker, csv, expected) => {
    expect(parseBrokerCsv(csv, broker).capitalLots).toMatchObject([{ broker, source: "1099-b", ...expected }]);
  });

  it("uses the reporting box before a filename hint or an unhelpful term", () => {
    expect(parseCapitalCsv(sampleBroker, "Gemini", "crypto.csv").capitalLots[0]).toMatchObject({
      source: "1099-b",
      term: "short",
      covered: false,
    });
    expect(parseCapitalCsv(sampleCrypto, "Unnamed file").capitalLots[0]).toMatchObject({
      source: "crypto",
      term: "long",
      covered: false,
      proceedsCents: 5600,
    });
    expect(() => parseBrokerCsv("Symbol,Proceeds,Cost Basis,Term,Box\nXYZ,1,2,short,D")).toThrow("conflicts");
  });

  it("rejects malformed quotes, group separators, partial money tokens, and extra precision", () => {
    expect(() => parseBrokerCsv('Symbol,Proceeds,Cost Basis\n"XYZ,1,2')).toThrow("Unclosed");
    expect(() => parseBrokerCsv("Symbol,Proceeds,Cost Basis\nXYZ,12e1,0")).toThrow("Invalid dollar amount");
    for (const [amount, expected] of [
      ["1,23.45", "Invalid dollar amount"],
      ["1.004", "Expected whole cents"],
      ["1.21deduction", "Invalid dollar amount"],
      ["(+1.21)", "Invalid dollar amount"],
      ["90071992547409.92", "safe cent range"],
    ] as const) {
      expect(() => parseMoneyCents(amount)).toThrow(expected);
    }
    expect(parseMoneyCents("90,071,992,547,409.91")).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("requires individual lots when an export only lists position totals", () => {
    expect(() => parseBrokerCsv("Symbol,Proceeds,Cost Basis,Short Term Gain/Loss,Long Term Gain/Loss\nXYZ,12,1,5,6")).toThrow(
      "position totals",
    );
  });
});

describe("ZIP", () => {
  it("reads stored, deflated, and streamed descriptors and excludes junk and nested ZIPs", async () => {
    const entries = [
      { name: "Brokerage/Tax.TXF", content: sampleTxf },
      { name: "Brokerage/lots.csv", content: sampleBroker, method: 8, descriptor: "signed" as const },
      { name: "Archive/tax.pdf", content: "PDF fixture", method: 8, descriptor: "unsigned" as const },
      { name: "note.md", content: "# Tax statement" },
      { name: "memo.txt", content: "Tax statement" },
      { name: "__MACOSX/Tax.txf", content: "junk" },
      { name: "Brokerage/.hidden.csv", content: "junk" },
      { name: "nested.zip", content: "skipped" },
    ];
    const unpacked = await unpackZip(makeZip(entries, "comment"));
    expect(unpacked.map((file) => [file.filename, new TextDecoder().decode(file.content)])).toEqual(
      entries.slice(0, 5).map(({ name, content }) => [name, content]),
    );
  });

  it("enforces the size of actual deflated output even when the header understates it", async () => {
    const bomb = makeZip([{ name: "a.csv", content: "X".repeat(1_000_000), method: 8, declaredSize: 40 }]);
    await expect(unpackZip(bomb, { maxEntryBytes: 100 })).rejects.toThrow(ZipSafetyError);
    await expect(unpackZip(makeZip([{ name: "a.csv", content: "", method: 8, declaredSize: 21_000_000 }]))).rejects.toThrow("per-entry");
  });

  it("bounds and validates zlib output when raw Web decompression is unavailable", async () => {
    vi.stubGlobal("DecompressionStream", undefined);
    const entries = [{ name: "a.csv", content: "x".repeat(2048), method: 8 }];
    expect((await unpackZip(makeZip(entries)))[0]?.content).toHaveLength(2048);
    await expect(unpackZip(makeZip([{ ...entries[0]!, declaredSize: 1 }]))).rejects.toThrow(ZipSafetyError);
  });

  it.each(["../tax.csv", "reports/../../tax.csv", "/absolute.csv", "C:/drive.csv", "..\\data.csv"])(
    "rejects unsafe path %s",
    async (name) => {
      await expect(unpackZip(makeZip([{ name, content: "0" }]))).rejects.toThrow("Unsafe ZIP entry path");
    },
  );

  it("rejects unsupported methods, bad CRCs, and local-header changes", async () => {
    await expect(unpackZip(makeZip([{ name: "a.csv", content: "x", method: 12 }]))).rejects.toThrow("compression method");
    const damaged = makeZip([{ name: "a.csv", content: "x" }]);
    damaged[35] = 0;
    await expect(unpackZip(damaged)).rejects.toThrow("checksum");
    const mismatched = makeZip([{ name: "a.csv", content: "x" }]);
    mismatched[30] = 66;
    await expect(unpackZip(mismatched)).rejects.toThrow("bounds or name");
  });
});

describe("ingestion", () => {
  it("routes every structured member offline and retains warnings without an API key", async () => {
    const fetch = vi.fn(() => {
      throw new Error("Structured data called fetch");
    });
    vi.stubGlobal("fetch", fetch);

    const archive = makeZip([
      { name: "statement.TXF", content: sampleTxf, method: 8 },
      { name: "brokers/1099-b.csv", content: sampleBroker },
      { name: "coinbase.csv", content: sampleCrypto, method: 8 },
    ]);
    const parsed = await ingestDocuments(
      [
        { filename: "other.txf", mimeType: "application/x-txf", content: txfFile([txfRecord(999, ["$0"])]) },
        { filename: "lots.csv", mimeType: "text/csv", content: sampleBroker, brokerHint: "Fidelity" },
        { filename: "archive.zip", mimeType: "application/zip", content: archive, brokerHint: "Fidelity" },
      ],
      "structured",
      2025,
      { decisionsConfig: { apiKey: "" }, extractorConfig: { apiKey: "" } },
    );
    expect(parsed.taxInput.capitalLots.map((lot) => lot.source)).toEqual(["1099-b", "1099-b", "crypto"]);
    expect(new Set(parsed.taxInput.capitalLots.map(({ id }) => id)).size).toBe(3);
    expect(parsed.audit).toEqual([]);
    expect(parsed.totalCostUsd).toBe(0);
    expect(parsed.importWarnings).toHaveLength(2);
    expect(parsed.importWarnings.some((w) => /duplicate lots from an earlier CSV/.test(w.message))).toBe(true);
    expect(parsed.duplicatesDropped).toBe(1);

    const form = new FormData();
    form.append("files", new Blob([archive]), "bundle.zip");
    const response = await app.request("/api/ingest", { method: "POST", body: form }, {});
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      totalCostUsd: 0,
      taxInput: { capitalLots: [{ source: "1099-b" }, { source: "1099-b" }, { source: "crypto" }] },
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("returns a JSON error for an unsafe archive without model credentials", async () => {
    const form = new FormData();
    form.append("files", new Blob([makeZip([{ name: "../private.csv", content: "bad" }])]), "unsafe.zip");
    const response = await app.request("/api/ingest", { method: "POST", body: form }, {});
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "zip_unsafe" });
  });

  it("keeps separate TXF accounts with the same payer and amount", async () => {
    const txf = txfFile([txfRecord(287, ["PBank", "$0.40"], "S"), txfRecord(287, ["PBank", "$0.40"], "S").replace("L1", "L2")]);
    const form = new FormData();
    form.append("files", new Blob([txf]), "bank.txf");
    const response = await app.request("/api/ingest", { method: "POST", body: form }, {});
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ result: { federal: { taxableInterestCents: 80 } } });
  });
});

describe("local PDF text extraction", () => {
  const hasPoppler = spawnSync("pdftotext", ["-v"]).status === 0;
  it.skipIf(!hasPoppler)("keeps PDF pages in order for binary input and file paths", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText("First page");
    pdf.addPage();
    pdf.addPage().drawText("Third page");
    const bytes = await pdf.save();
    const directory = await mkdtemp(join(tmpdir(), "taxharness-pdf-"));
    try {
      const path = join(directory, "synthetic statement.pdf");
      await writeFile(path, bytes);
      for (const input of [bytes, path]) {
        const pages = await extractPdfPagesLocal(input);
        expect(pages.map((page) => page.trim())).toEqual(["First page", "", "Third page"]);
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  it("reports a missing binary with an actionable error", async () => {
    vi.stubEnv("PATH", "/nonexistent-taxharness-test-path");
    await expect(extractPdfPagesLocal(new Uint8Array())).rejects.toThrow("Install Poppler");
  });
});

describe("Excel 1099 workbooks (.xls BIFF8 / .xlsx)", () => {
  const wealthfront: FixtureSheet = {
    name: "All Transactions",
    rows: [
      WEALTHFRONT_HEADER,
      ["10 FUND ALPHA ETF", { date: "2025-01-15" }, { date: "2025-06-02" }, 1234.56, 1000, "", 0, 234.56, "Short-term"],
      ["2.5 FUND BETA ETF", "Various", { date: "2025-03-04" }, 99.99, 150.25, "W", 20.1, -30.16, "Short-term"],
      ["4 FUND GAMMA ETF", { date: "2022-02-01" }, { date: "2025-02-03" }, 500, 400.01, "", 0, 99.99, "Long-term"],
    ],
  };
  const lotView = (lots: Awaited<ReturnType<typeof parseExcel1099>>["capitalLots"]) =>
    lots.map((l) => [
      l.description,
      l.term,
      l.covered,
      l.dateAcquired,
      l.dateSold,
      l.proceedsCents,
      l.costBasisCents,
      l.washSaleDisallowedCents,
    ]);
  const expectedLots = [
    ["10 FUND ALPHA ETF", "short", true, "01/15/2025", "06/02/2025", 123456, 100000, 0],
    ["2.5 FUND BETA ETF", "short", true, "Various", "03/04/2025", 9999, 15025, 2010],
    ["4 FUND GAMMA ETF", "long", true, "02/01/2022", "02/03/2025", 50000, 40001, 0],
  ];

  it("parses a Wealthfront-style .xls (mini stream) into integer-cent lots", async () => {
    const result = await parseExcel1099(makeXls([wealthfront]), { broker: "Wealthfront" });
    expect(lotView(result.capitalLots)).toEqual(expectedLots);
    expect(result.warnings).toEqual(["Sheet 1 row 1: no coverage column; lots use covered (Form 8949 box A or D). Check the 1099-B box."]);
    expect(result.form1099Divs).toEqual([]);
    expect(result.capitalLots.map((l) => l.id)).toEqual(["xls-lot-1-2", "xls-lot-1-3", "xls-lot-1-4"]);
  });

  it("gives identical lots for .xls (regular sectors) and .xlsx", async () => {
    const xls = await parseExcel1099(makeXls([wealthfront], { minStreamBytes: 6000 }), { broker: "Wealthfront" });
    const xlsx = await parseExcel1099(makeXlsx([wealthfront]), { broker: "Wealthfront" });
    const titled = await parseExcel1099(makeXlsx([{ ...wealthfront, rows: [["Box B"], ...wealthfront.rows.slice(0, 3)] }]));
    expect(titled.capitalLots.map((l) => l.covered)).toEqual([false, false]);
    expect(titled.warnings).toEqual([]);
    await expect(parseExcel1099(makeXlsx([{ ...wealthfront, rows: [["Box B"], ...wealthfront.rows] }]))).rejects.toThrow(
      "Sheet 1 row 5: Reporting box conflicts with the holding period",
    );
    const inline = await parseExcel1099(makeXlsx([wealthfront], { inlineStrings: true }), { broker: "Wealthfront" });
    expect(lotView(xls.capitalLots)).toEqual(expectedLots);
    expect(xlsx.capitalLots).toEqual(xls.capitalLots);
    expect(inline.capitalLots).toEqual(xls.capitalLots);
  });

  it("reads SST CONTINUE splits, UTF-16 strings, RK, LABEL, formula results, and 1904 dates", async () => {
    const sheet: FixtureSheet = {
      name: "Realized Gain ☂",
      rows: [
        WEALTHFRONT_HEADER,
        [
          "1 VERY LONG SECURITY DESCRIPTION THAT CROSSES A CONTINUE RECORD",
          { date: "2024-12-30" },
          { date: "2025-01-02" },
          { rkCents: 12345 },
          { formulaNumber: 100 },
          { label: "" },
          0,
          { formulaNumber: 23.45 },
          { formulaText: "Short-term" },
        ],
        ["1 FUND Ünïcødé ☃", { date: "2020-01-01" }, { date: "2025-01-02" }, 0.1 + 0.2, 0, "", 0, 0.3, { label: "Long-term" }],
      ],
    };
    const book = await readWorkbook(makeXls([sheet], { sstSplitLimit: 37, date1904: true }));
    expect(book.date1904).toBe(true);
    expect(book.sheets[0]!.name).toBe("Realized Gain ☂");
    const result = await parseExcel1099(makeXls([sheet], { sstSplitLimit: 37, date1904: true }));
    expect(lotView(result.capitalLots)).toEqual([
      ["1 VERY LONG SECURITY DESCRIPTION THAT CROSSES A CONTINUE RECORD", "short", true, "12/30/2024", "01/02/2025", 12345, 10000, 0],
      ["1 FUND Ünïcødé ☃", "long", true, "01/01/2020", "01/02/2025", 30, 0, 0],
    ]);
  });

  it("fails closed on impossible Form 8949 rows and sub-cent amounts", async () => {
    const withRow = (row: unknown[]) => makeXls([{ name: "All Transactions", rows: [WEALTHFRONT_HEADER, row as never] }]);
    await expect(parseExcel1099(withRow(["A", "Various", { date: "2025-01-02" }, 10, 5, "", 0, 4, "Short-term"]))).rejects.toThrow(
      "Sheet 1 row 2: Gain differs from proceeds minus cost plus adjustment",
    );
    await expect(parseExcel1099(withRow(["A", "Various", { date: "2025-01-02" }, 10, 5, "W", -1, 4, "Short-term"]))).rejects.toThrow(
      "Wash sale adjustment must be positive",
    );
    await expect(parseExcel1099(withRow(["A", "Various", { date: "2025-01-02" }, 10.005, 5, "", 0, 5.005, "Short-term"]))).rejects.toThrow(
      "Expected whole cents",
    );
  });

  it("rejects non-workbooks, BIFF5, and containers without a Workbook stream", async () => {
    await expect(parseExcel1099(new TextEncoder().encode("a,b,c"))).rejects.toBeInstanceOf(WorkbookError);
    const biff5 = makeXls([wealthfront]);
    const stream = biff5.indexOf(0x09, 512 * 4);
    biff5[stream + 4] = 0x00;
    biff5[stream + 5] = 0x05;
    await expect(parseExcel1099(biff5)).rejects.toThrow("Only BIFF8");
    const renamed = makeXls([wealthfront]);
    renamed.set([0x58], 512 * 2 + 128);
    await expect(parseExcel1099(renamed)).rejects.toThrow("no BIFF8 Workbook stream");
    await expect(parseExcel1099(makeXlsx([{ name: "Notes", rows: [["hello"]] }]))).rejects.toThrow("no 1099-B lot table");
  });

  it("reads generic 1099-DIV / 1099-INT box rows and sectioned 1099-B tables", async () => {
    const sheets: FixtureSheet[] = [
      {
        name: "1099-DIV",
        rows: [
          ["Box", "Description", "Amount"],
          ["1a", "Total ordinary dividends", 1500.25],
          ["1b", "Qualified dividends", 1200],
          ["2a", "Total capital gain distr.", 30],
          ["2b", "Unrecap. Sec. 1250 gain", 5],
          ["4", "Federal income tax withheld", 0],
          ["5", "Section 199A dividends", 12.5],
          ["7", "Foreign tax paid", "($3.21)"],
          ["12", "Exempt-interest dividends", 87.65],
          ["13", "Specified private activity bond interest dividends", 4],
        ],
      },
      {
        name: "Summary",
        rows: [
          ["Form 1099-INT"],
          ["Box 1 Interest income", "$100.00"],
          ["Box 3 Interest on U.S. Savings Bonds and Treasury obligations", 40],
          ["Box 8 Tax-exempt interest", "-"],
        ],
      },
      {
        name: "Proceeds",
        rows: [
          ["Form 1099-B"],
          ["Short-term transactions for covered tax lots"],
          ["Security", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Wash Sale Loss Disallowed"],
          ["FUND A", { date: "2025-01-02" }, { date: "2025-03-04" }, 100, 90, null],
          ["Total", null, null, 100, 90, null],
          [],
          ["Long-term transactions for noncovered tax lots"],
          ["Security", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Wash Sale Loss Disallowed"],
          ["FUND B", { date: "2020-01-02" }, { date: "2025-03-04" }, 50, 70, 5],
        ],
      },
    ];
    for (const bytes of [makeXlsx(sheets), makeXls(sheets)]) {
      const result = await parseExcel1099(bytes, { broker: "Example Brokerage" });
      expect(result.form1099Divs).toEqual([
        {
          id: "xls-div-1-2",
          payer: "Example Brokerage",
          box1aOrdinaryDividendsCents: 150025,
          box1bQualifiedDividendsCents: 120000,
          box2aCapitalGainDistCents: 3000,
          box4FedWithheldCents: 0,
          section199aDividendsCents: 1250,
          box7ForeignTaxPaidCents: 321,
          exemptInterestDividendsCents: 8765,
          box13SpecifiedPrivateActivityBondInterestCents: 400,
          usTreasuryDividendCents: 0,
        },
      ]);
      expect(result.form1099Ints).toEqual([
        {
          id: "xls-int-2-2",
          payer: "Example Brokerage",
          box1InterestCents: 10000,
          box3UsTreasuryInterestCents: 4000,
          box4FedWithheldCents: 0,
          box8TaxExemptInterestCents: 0,
        },
      ]);
      expect(
        result.capitalLots.map((l) => [l.description, l.term, l.covered, l.proceedsCents, l.costBasisCents, l.washSaleDisallowedCents]),
      ).toEqual([
        ["FUND A", "short", true, 10000, 9000, 0],
        ["FUND B", "long", false, 5000, 7000, 500],
      ]);
      expect(result.warnings).toEqual(["Sheet 1 row 5: unsupported 1099-DIV box requires review", "Sheet 3 row 5: skipped a total row"]);
    }
  });

  it("maps .xls / .xlsx by extension and imports them from a ZIP with zero model calls", async () => {
    expect(documentMimeType("Q.XLS")).toBe("application/vnd.ms-excel");
    expect(documentMimeType("q.xlsx")).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    const fetch = vi.fn(() => {
      throw new Error("Structured data called fetch");
    });
    vi.stubGlobal("fetch", fetch);
    const content = makeZip([
      { name: "1099/acct.xls", content: makeXls([wealthfront]), method: 8 },
      { name: "1099/acct.xlsx", content: makeXlsx([wealthfront]) },
      { name: "__MACOSX/._acct.xls", content: "junk" },
    ]);
    const result = await ingestDocuments(
      [
        { filename: "drop.zip", mimeType: "application/zip", content },
        { filename: "single.xls", mimeType: "application/pdf", content: makeXls([wealthfront]), brokerHint: "acct" },
      ],
      "excel",
      2025,
      { decisionsConfig: { apiKey: "" }, extractorConfig: { apiKey: "" } },
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(result.audit).toEqual([]);
    expect(result.taxInput.capitalLots).toHaveLength(9);
    expect(new Set(result.taxInput.capitalLots.map((l) => l.id)).size).toBe(9);
    expect(result.duplicatesDropped).toBe(0);
    expect(result.importWarnings.filter((w) => /no verified account identifier/.test(w.message))).toHaveLength(2);
    expect(result.taxInput.capitalLots[0]!.broker).toBe("acct");
    const return2025 = calculateReturn(result.taxInput);
    expect(Number.isSafeInteger(return2025.federal.totalTaxCents)).toBe(true);
  });

  it("returns a JSON 400 for a corrupt workbook upload", async () => {
    const form = new FormData();
    form.append("files", new Blob([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3])]), "broken.xls");
    const response = await app.request("/api/ingest", { method: "POST", body: form }, {});
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_document" });
  });

  it("validates caseId and sanitizes R2 object keys on /api/ingest", async () => {
    const badForm = new FormData();
    badForm.append("caseId", "../other-case");
    badForm.append("files", new Blob([makeXls([wealthfront])]), "acct.xls");
    const badRes = await app.request("/api/ingest", { method: "POST", body: badForm }, {});
    expect(badRes.status).toBe(400);
    expect(await badRes.json()).toEqual({ error: "invalid_case_id" });

    const validCaseId = "case-12345678-1234-4123-8123-123456789abc";
    const okForm = new FormData();
    okForm.append("caseId", validCaseId);
    okForm.append("files", new Blob([makeXls([wealthfront])]), "../../evil\x00dir/..my acct.xls");
    const okRes = await app.request("/api/ingest", { method: "POST", body: okForm });
    expect(okRes.status).toBe(200);
  });

  it("omits $0.00 adjustment placeholders and disambiguates wash sales in CSV/Excel imports", async () => {
    const headers = ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Wash Sale", "Adjustment", "Term"];
    const csv = `${headers.join(",")}\nAAPL,01/02/2025,02/03/2025,1000.00,1500.00,500.00,0.00,Short`;
    const sheet: FixtureSheet = { name: "Wash", rows: [headers, ["AAPL", "01/02/2025", "02/03/2025", 1000, 1500, 500, 0, "Short"]] };
    for (const lot of [parseBrokerCsv(csv).capitalLots[0]!, (await parseExcel1099(makeXlsx([sheet]))).capitalLots[0]!]) {
      expect(lot.adjustmentCents).toBeUndefined();
      expect(lot.washSaleDisallowedCents).toBe(50000);
      expect(calculateReturn({ taxYear: 2025, capitalLots: [lot] }).federal.scheduleD.shortTermAdjustmentsCents).toBe(50000);
    }
  });

  it("parses semantic labels and boolean flags in Noncovered columns across CSV and XLSX", async () => {
    const vals = ["Noncovered", "Covered", "Not Reported", "Reported", "Unknown", "Yes", "No", "", "Mystery"];
    const hB = ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Noncovered"];
    const hD = "Asset,1d Date Acquired,1e Date Sold,1f Proceeds,1g Cost or Other Basis,Noncovered";
    const rows = vals.map((v, i) => [`L${i}`, "2025-01-02", "2025-06-02", 100, 80, v]);
    const b = parseCapitalCsv([hB.join(","), ...rows.map((r) => r.join(","))].join("\n"), "B", "b.csv");
    const d = parseCapitalCsv([hD, ...rows.map((r) => r.join(","))].join("\n"), "C", "d.csv");
    const x = await parseExcel1099(makeXlsx([{ name: "B", rows: [hB, ...rows] }]));
    expect([b, x, d].map((r) => r.capitalLots.map(form8949Box).join(""))).toEqual(["BABABBAAB", "BABABBAAB", "HGHGHHGHH"]);
    expect([b, d, x].map((r) => r.warnings.filter((w) => w.includes("unknown coverage")).length)).toEqual([1, 1, 1]);
  });
});
