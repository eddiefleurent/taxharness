import { describe, expect, it } from "vitest";
import { isCapitalHeaderRow, parseCapitalCsv } from "../../src/parsers/broker-csv.js";
import { columnsFor } from "../../src/parsers/broker-dialects.js";
import { cellText, parseExcel1099, unsupportedFormLabel } from "../../src/parsers/excel.js";
import { ingestDocuments } from "../../src/pipeline/ingest.js";
import { type FixtureSheet, makeXls, makeXlsx } from "../helpers/excel-fixtures.js";
import { runAsyncProperty, runProperty } from "../helpers/property-harness.js";

const UNSUPPORTED_TAGS = ["MISC", "OID", "R", "K", "NEC", "Q", "SA", "G"] as const;

describe("Excel 1099 unsupported sheet and formula error warnings", () => {
  it("normalizes unsupported 1099 form labels without leaking arbitrary text", () => {
    for (const tag of UNSUPPORTED_TAGS) {
      expect(unsupportedFormLabel(`2025 Form 1099 ${tag} - Jane Doe Acct 9999`)).toBe(`1099-${tag}`);
      expect(unsupportedFormLabel(`1099-${tag.toLowerCase()}`)).toBe(`1099-${tag}`);
    }
    expect(unsupportedFormLabel("1099-DIV")).toBeUndefined();
    expect(unsupportedFormLabel("1099-INT")).toBeUndefined();
    expect(unsupportedFormLabel("1099-B")).toBeUndefined();
    expect(unsupportedFormLabel("1099-DA")).toBeUndefined();
    expect(unsupportedFormLabel("1099-DIV / 1099-MISC")).toBeUndefined();
    expect(unsupportedFormLabel("Notes")).toBeUndefined();
  });

  it("warns on non-empty other 1099 sheets and skips empty other tabs in .xlsx and .xls", async () => {
    const sheets: FixtureSheet[] = [
      {
        name: "1099-DIV",
        rows: [
          ["Box", "Description", "Amount"],
          ["1a", "Total ordinary dividends", 425.5],
        ],
      },
      {
        name: "1099-MISC Jane Doe Secret",
        rows: [
          ["Box 3 Other income", 2500],
          ["Box 4 Federal income tax withheld", 250],
        ],
      },
      { name: "Form 1099 OID (Acct 1234)", rows: [["Form 1099-OID"], ["Box 1 Original issue discount", 750]] },
      { name: "1099-NEC Empty", rows: [] },
      { name: "1099-R Title Only", rows: [["Form 1099-R"]] },
    ];

    for (const bytes of [makeXlsx(sheets), makeXls(sheets)]) {
      const result = await parseExcel1099(bytes, { broker: "Example Brokerage" });
      expect(result.form1099Divs).toHaveLength(1);
      expect(result.form1099Divs[0]?.box1aOrdinaryDividendsCents).toBe(42550);
      expect(result.warnings).toEqual([
        "Sheet 2: unsupported 1099-MISC sheet ignored; enter manually if applicable",
        "Sheet 3: unsupported 1099-OID sheet ignored; enter manually if applicable",
      ]);
      for (const warning of result.warnings) {
        expect(warning).not.toContain("Jane Doe");
        expect(warning).not.toContain("Secret");
        expect(warning).not.toContain("Acct 1234");
      }
    }
  });

  it("warns once per non-empty inline unsupported 1099 section and deduplicates repeated headers", async () => {
    const sheets: FixtureSheet[] = [
      {
        name: "Summary",
        rows: [
          ["Form 1099-INT"],
          ["Box 1 Interest income", 120.25],
          ["Form 1099-MISC - Royalties (Jane Doe)"],
          ["Box 2 Royalties", 300],
          ["Box 3 Other income", 400],
          ["Form 1099-MISC Duplicate Header"],
          ["Box 3 Other income", 50],
          ["Form 1099-K Empty Section"],
          ["Form 1099-OID"],
          ["Box 1 Original issue discount", 85],
        ],
      },
    ];

    for (const bytes of [makeXlsx(sheets), makeXls(sheets)]) {
      const result = await parseExcel1099(bytes, { broker: "Example Brokerage" });
      expect(result.form1099Ints).toHaveLength(1);
      expect(result.form1099Ints[0]?.box1InterestCents).toBe(12025);
      expect(result.warnings).toEqual([
        "Sheet 1 row 3: unsupported 1099-MISC section ignored; enter manually if applicable",
        "Sheet 1 row 9: unsupported 1099-OID section ignored; enter manually if applicable",
      ]);
    }
  });

  it("preserves the empty-workbook throw when a workbook has only unsupported 1099 sheets", async () => {
    const sheets: FixtureSheet[] = [
      { name: "1099-MISC", rows: [["Box 3 Other income", 2500]] },
      { name: "1099-OID", rows: [["Box 1 Original issue discount", 750]] },
    ];

    for (const bytes of [makeXlsx(sheets), makeXls(sheets)]) {
      await expect(parseExcel1099(bytes)).rejects.toThrow("Spreadsheet has no 1099-B lot table and no 1099-DIV or 1099-INT box rows");
    }
  });

  it("warns on formula error cells in 1099-DIV, 1099-INT, 1099-B, and 1099-DA tables across .xlsx and .xls", async () => {
    expect(cellText({ kind: "error" }, false)).toBe("");

    const sheets: FixtureSheet[] = [
      {
        name: "1099-DIV",
        rows: [
          ["Box", "Description", "Amount"],
          ["1a", "Total ordinary dividends", 1500.25],
          ["1b", "Qualified dividends", { error: "#VALUE!" }],
          ["2a", "Total capital gain distr.", { formulaError: "#REF!" }],
        ],
      },
      {
        name: "1099-INT",
        rows: [
          ["Box 1 Interest income", 200],
          ["Box 3 Interest on U.S. Savings Bonds and Treasury obligations", { error: "#REF!" }],
        ],
      },
      {
        name: "1099-B",
        rows: [
          ["Short-term transactions for covered tax lots"],
          ["Security", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Wash Sale Loss Disallowed"],
          ["AAPL", { date: "2025-01-02" }, { date: "2025-03-04" }, 1000, 900, { formulaError: "#DIV/0!" }],
          ["MSFT", { date: "2025-01-05" }, { date: "2025-03-06" }, 500, 400, 0],
        ],
      },
      {
        name: "1099-DA",
        rows: [
          ["Short-term transactions for covered tax lots"],
          ["Asset", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Wash Sale Loss Disallowed"],
          ["0.5 BTC", { date: "2025-02-01" }, { date: "2025-04-01" }, 40000, 35000, { error: "#VALUE!" }],
        ],
      },
    ];

    for (const bytes of [makeXlsx(sheets), makeXls(sheets)]) {
      const result = await parseExcel1099(bytes, { broker: "Example Brokerage" });
      expect(result.form1099Divs[0]?.box1aOrdinaryDividendsCents).toBe(150025);
      expect(result.form1099Ints[0]?.box1InterestCents).toBe(20000);
      expect(result.capitalLots).toHaveLength(3);
      expect(result.warnings).toEqual([
        "Sheet 1 row 3: spreadsheet formula error cell in 1099-DIV row; verify amounts manually",
        "Sheet 1 row 4: spreadsheet formula error cell in 1099-DIV row; verify amounts manually",
        "Sheet 2 row 2: spreadsheet formula error cell in 1099-INT row; verify amounts manually",
        "Sheet 3 row 3: spreadsheet formula error cell in 1099-B row; verify amounts manually",
        "Sheet 4 row 3: spreadsheet formula error cell in 1099-DA row; verify amounts manually",
      ]);
    }
  });

  it("forwards Excel unsupported-sheet and formula-error warnings through ingestDocuments", async () => {
    const sheets: FixtureSheet[] = [
      {
        name: "1099-DIV",
        rows: [
          ["Box 1a Total ordinary dividends", 500],
          ["Box 1b Qualified dividends", { formulaError: "#VALUE!" }],
        ],
      },
      { name: "1099-MISC", rows: [["Box 3 Other income", 1200]] },
    ];

    const result = await ingestDocuments(
      [
        {
          filename: "broker-statement.xlsx",
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          content: makeXlsx(sheets),
          brokerHint: "Example Brokerage",
        },
      ],
      "excel-warnings",
      2025,
      { decisionsConfig: { apiKey: "" }, extractorConfig: { apiKey: "" } },
    );

    expect(result.importWarnings).toContainEqual({
      filename: "broker-statement.xlsx",
      message: "Sheet 1 row 2: spreadsheet formula error cell in 1099-DIV row; verify amounts manually",
    });
    expect(result.importWarnings).toContainEqual({
      filename: "broker-statement.xlsx",
      message: "Sheet 2: unsupported 1099-MISC sheet ignored; enter manually if applicable",
    });
  });

  it("Property: every non-empty unsupported 1099 sheet emits exactly one normalized warning across .xlsx and .xls", async () => {
    await runAsyncProperty({
      name: "unsupported 1099 sheets emit normalized deduplicated warnings",
      runs: 32,
      baseSeed: 0x1099_e001,
      generate: (rng) => {
        const tag = UNSUPPORTED_TAGS.at(rng.int(0, UNSUPPORTED_TAGS.length - 1)) ?? "MISC";
        const emptyTag = UNSUPPORTED_TAGS.at(rng.int(0, UNSUPPORTED_TAGS.length - 1)) ?? "MISC";
        const rowCount = rng.int(1, 4);
        const divCents = rng.cents(100, 50_000);
        const useXls = rng.bool(0.5);
        return { tag, emptyTag, rowCount, divCents, useXls };
      },
      check: async ({ tag, emptyTag, rowCount, divCents, useXls }) => {
        const rows = Array.from({ length: rowCount }, (_, i) => [`Box ${i + 1}`, (i + 1) * 100]);
        const sheets: FixtureSheet[] = [
          { name: "1099-DIV", rows: [["Box 1a Total ordinary dividends", divCents / 100]] },
          { name: `1099-${tag} PrivateName`, rows },
          { name: `1099-${emptyTag} Empty`, rows: [] },
        ];
        const bytes = useXls ? makeXls(sheets) : makeXlsx(sheets);
        const parsed = await parseExcel1099(bytes, { broker: "Broker" });
        expect(parsed.form1099Divs[0]?.box1aOrdinaryDividendsCents).toBe(divCents);
        expect(parsed.warnings).toEqual([`Sheet 2: unsupported 1099-${tag} sheet ignored; enter manually if applicable`]);
      },
    });
  });

  it("Property: fast-path isCapitalHeaderRow matches columnsFor across random headers, data rows, and currency-date rules", () => {
    expect(isCapitalHeaderRow(["Currency", "Date Received", "Proceeds", "Cost"])).toBe(true);
    expect(isCapitalHeaderRow(["Currency", "Date Disposed", "Proceeds", "Cost"])).toBe(true);
    expect(isCapitalHeaderRow(["Currency", "Date Acquired", "Proceeds", "Cost"])).toBe(false);
    expect(isCapitalHeaderRow(["(1d) Proceeds", "Name", "Cost"])).toBe(true);
    expect(isCapitalHeaderRow(["1a Code for Digital Asset", "1f Proceeds", "1g Cost or Other Basis"])).toBe(true);
    expect(isCapitalHeaderRow(["2025-01-02", "1000.00", "800.00"])).toBe(false);
    expect(isCapitalHeaderRow(["BTC", "100", "80"])).toBe(false);

    const pool = [
      "",
      "A",
      "BTC",
      "Name",
      "Cost",
      "Symbol",
      "Description",
      "1a Description of Property",
      "1b Name of Digital Asset",
      "Proceeds",
      "(1d) Proceeds",
      "1f Proceeds",
      "Net Proceeds",
      "Cost Basis",
      "1e Cost or Other Basis",
      "1g Basis",
      "Currency",
      "Date Received",
      "Date Disposed",
      "Date Acquired",
      "Date Sold",
      "Box",
      "1000.00",
      "-50.25",
      "$1,234.56",
      "(500.00)",
      "01/15/2025",
      "2025-01-02",
      "2025-01-02T12:00:00Z",
      "100 AAPL",
      "Short-term",
      "Covered",
    ];
    runProperty({
      name: "isCapitalHeaderRow matches columnsFor",
      runs: 250,
      baseSeed: 0x1099_e002,
      generate: (rng) => {
        const len = rng.int(0, 10);
        return Array.from({ length: len }, () => rng.pick(pool));
      },
      check: (row) => {
        const cols = columnsFor(row);
        const expected = cols.description >= 0 && cols.proceeds >= 0 && cols.basis >= 0;
        expect(isCapitalHeaderRow(row)).toBe(expected);
      },
    });
  });

  it("handles mid-sheet repeated headers and schema changes when the proceeds column moves", async () => {
    const sheets: FixtureSheet[] = [
      {
        name: "1099-B",
        rows: [
          ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Box"],
          ["AAPL", { date: "2025-01-02" }, { date: "2025-03-04" }, 1000, 800, "A"],
          ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Box"],
          ["MSFT", { date: "2025-01-05" }, { date: "2025-03-06" }, 2000, 1500, "A"],
          ["Symbol", "Quantity", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Box"],
          ["NVDA", 10, { date: "2025-02-01" }, { date: "2025-06-01" }, 3000, 2200, "B"],
        ],
      },
    ];

    for (const bytes of [makeXlsx(sheets), makeXls(sheets)]) {
      const result = await parseExcel1099(bytes, { broker: "Example Brokerage" });
      expect(result.capitalLots.map((l) => [l.id, l.description, l.source, l.covered, l.proceedsCents, l.costBasisCents])).toEqual([
        ["xls-lot-1-2", "AAPL", "1099-b", true, 100000, 80000],
        ["xls-lot-1-4", "MSFT", "1099-b", true, 200000, 150000],
        ["xls-lot-1-6", "NVDA", "1099-b", false, 300000, 220000],
      ]);
    }
  });

  it("promotes blank-box lots to crypto immediately on 1099-DA boxes while preserving explicit coverage and 1099-B defaults", async () => {
    const daWithoutCoverage: FixtureSheet = {
      name: "Lots",
      rows: [
        ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Box"],
        ["0.5 BTC", "01/02/2025", "03/04/2025", 40000, 30000, ""],
        ["1.0 ETH", "01/03/2025", "03/05/2025", 3000, 2500, "G"],
        ["2.0 SOL", "01/04/2025", "03/06/2025", 400, 300, ""],
      ],
    };
    const resNoCov = await parseExcel1099(makeXlsx([daWithoutCoverage]), { broker: "Broker" });
    expect(resNoCov.capitalLots.map((l) => [l.id, l.source, l.covered])).toEqual([
      ["xls-crypto-1-2", "crypto", false],
      ["xls-crypto-1-3", "crypto", true],
      ["xls-crypto-1-4", "crypto", false],
    ]);

    const daWithCoverage: FixtureSheet = {
      name: "Lots",
      rows: [
        ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Box", "Covered"],
        ["BTC-1", "01/02/2025", "03/04/2025", 1000, 800, "", "Covered"],
        ["BTC-2", "01/02/2025", "03/04/2025", 1000, 800, "", "Noncovered"],
        ["BTC-3", "01/02/2025", "03/04/2025", 1000, 800, "", ""],
        ["AAPL", "01/02/2025", "03/04/2025", 1000, 800, "", "Box A"],
        ["ETH-1", "01/02/2025", "03/04/2025", 2000, 1500, "H", ""],
      ],
    };
    const resCov = await parseExcel1099(makeXlsx([daWithCoverage]), { broker: "Broker" });
    expect(resCov.capitalLots.map((l) => [l.id, l.source, l.covered])).toEqual([
      ["xls-crypto-1-2", "crypto", true],
      ["xls-crypto-1-3", "crypto", false],
      ["xls-crypto-1-4", "crypto", false],
      ["xls-lot-1-5", "1099-b", true],
      ["xls-crypto-1-6", "crypto", false],
    ]);

    const daWithNoncovered: FixtureSheet = {
      name: "Lots",
      rows: [
        ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Box", "Noncovered"],
        ["BTC-A", "01/02/2025", "03/04/2025", 1000, 800, "", "No"],
        ["BTC-B", "01/02/2025", "03/04/2025", 1000, 800, "", "Yes"],
        ["BTC-C", "01/02/2025", "03/04/2025", 1000, 800, "", ""],
        ["ETH-A", "01/02/2025", "03/04/2025", 2000, 1500, "J", ""],
      ],
    };
    const resNoncov = await parseExcel1099(makeXlsx([daWithNoncovered]), { broker: "Broker" });
    expect(resNoncov.capitalLots.map((l) => [l.id, l.source, l.covered])).toEqual([
      ["xls-crypto-1-2", "crypto", true],
      ["xls-crypto-1-3", "crypto", false],
      ["xls-crypto-1-4", "crypto", false],
      ["xls-crypto-1-5", "crypto", true],
    ]);

    const blank1099B: FixtureSheet = {
      name: "Lots",
      rows: [
        ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Box"],
        ["AAPL", "01/02/2025", "03/04/2025", 1000, 800, ""],
        ["MSFT", "01/03/2025", "03/05/2025", 2000, 1500, "B"],
      ],
    };
    const res1099B = await parseExcel1099(makeXlsx([blank1099B]), { broker: "Broker" });
    expect(res1099B.capitalLots.map((l) => [l.id, l.source, l.covered])).toEqual([
      ["xls-lot-1-2", "1099-b", true],
      ["xls-lot-1-3", "1099-b", false],
    ]);
  });

  it("Property: Excel blank-box promotion matches parseCapitalCsv oracle across randomized box and coverage columns", async () => {
    const boxes = ["", "", "", "A", "B", "G", "H", "J"] as const;
    const covVals = ["", "Covered", "Noncovered", "Yes", "No"] as const;
    await runAsyncProperty({
      name: "Excel blank-box promotion matches CSV oracle",
      runs: 40,
      baseSeed: 0x1099_e003,
      generate: (rng) => {
        const mode = rng.pick(["none", "covered", "noncovered"] as const);
        const count = rng.int(2, 8);
        const rows = Array.from({ length: count }, (_, idx) => {
          const box = rng.pick(boxes);
          const extra = mode === "none" ? [] : [rng.pick(covVals)];
          const soldDate = box === "J" ? "03/04/2025" : "03/04/2025";
          const acqDate = box === "J" ? "01/02/2023" : "01/02/2025";
          return [`ASSET-${idx + 1}`, acqDate, soldDate, 1000 + idx * 100, 800 + idx * 50, box, ...extra];
        });
        return { mode, rows };
      },
      check: async ({ mode, rows }) => {
        const header =
          mode === "none"
            ? ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Box"]
            : ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Box", mode === "covered" ? "Covered" : "Noncovered"];
        const csv = [header.join(","), ...rows.map((r) => r.join(","))].join("\n");
        const csvResult = parseCapitalCsv(csv, "Broker", "lots.csv");
        const xlsxResult = await parseExcel1099(makeXlsx([{ name: "Lots", rows: [header, ...rows] }]), { broker: "Broker" });
        const summary = (lots: typeof csvResult.capitalLots) =>
          lots.map((l) => [l.description, l.source, l.covered, l.proceedsCents, l.costBasisCents]);
        expect(summary(xlsxResult.capitalLots)).toEqual(summary(csvResult.capitalLots));
      },
    });
  });
});
