import { describe, expect, it } from "vitest";
import { parseExcel1099, readWorkbook } from "../../src/parsers/excel.js";
import { createExcelWorkbookConsumer } from "../../src/parsers/excel-stream.js";
import { type FixtureCell, type FixtureSheet, makeXls, makeXlsx } from "../helpers/excel-fixtures.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

const LOT_HEADER = ["Security", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Wash Sale Loss Disallowed"];
const CHANGED_HEADER = ["Description", "Date Sold", "Date Acquired", "Cost Basis", "Proceeds"];

async function parseMaterializedXlsx(bytes: Uint8Array, broker?: string) {
  const workbook = await readWorkbook(bytes);
  const consumer = createExcelWorkbookConsumer(broker ? { broker } : {});
  for (let sheetIndex = 0; sheetIndex < workbook.sheets.length; sheetIndex++) {
    const sheet = workbook.sheets[sheetIndex];
    if (!sheet) continue;
    consumer.onSheetStart({ name: sheet.name, sheetIndex, date1904: workbook.date1904 });
    for (let r = 0; r < sheet.rows.length; r++) {
      const row = sheet.rows[r];
      if (row) consumer.onRow(r, row);
    }
    consumer.onSheetEnd();
  }
  return consumer.finish();
}

async function parseAllModes(sheets: FixtureSheet[], broker = "Example Brokerage") {
  const xlsxBytes = makeXlsx(sheets);
  const xlsBytes = makeXls(sheets);
  const streamedXlsx = await parseExcel1099(xlsxBytes, { broker });
  const materializedXls = await parseExcel1099(xlsBytes, { broker });
  const materializedXlsx = await parseMaterializedXlsx(xlsxBytes, broker);
  expect(materializedXls).toEqual(streamedXlsx);
  expect(materializedXlsx).toEqual(streamedXlsx);
  return streamedXlsx;
}

describe("Excel mid-table banner lot preservation and parity", () => {
  it("preserves capital lots across mid-table box banners without repeating headers and terminates on 1099-DIV", async () => {
    const sheets: FixtureSheet[] = [
      {
        name: "Summary",
        rows: [
          ["Short-Term Transactions — Box A"],
          LOT_HEADER,
          ["AAPL", { date: "2025-01-02" }, { date: "2025-03-04" }, 1000, 900, 0],
          ["Long-Term Transactions — Box D"],
          ["MSFT", { date: "2023-01-05" }, { date: "2025-04-06" }, 2000, 1500, 0],
          ["Short-Term Transactions", "Box B - Noncovered"],
          ["NVDA", { date: "2025-02-01" }, { date: "2025-05-01" }, 3000, 2500, 0],
          ["Form 1099-DIV", "Tax Year 2025"],
          ["Box 1a Total ordinary dividends", 45],
        ],
      },
    ];
    const result = await parseAllModes(sheets);
    expect(result.capitalLots.map((lot) => [lot.description, lot.source, lot.term, lot.covered, lot.proceedsCents])).toEqual([
      ["AAPL", "1099-b", "short", true, 100000],
      ["MSFT", "1099-b", "long", true, 200000],
      ["NVDA", "1099-b", "short", false, 300000],
    ]);
    expect(result.form1099Divs.map((div) => div.box1aOrdinaryDividendsCents)).toEqual([4500]);
    expect(result.warnings).toEqual([]);
  });

  it("handles header-first 1099-B sheets with an immediate box banner and zero prior lots without warnings", async () => {
    const sheets: FixtureSheet[] = [
      {
        name: "1099-B",
        rows: [
          LOT_HEADER,
          ["Short-Term Transactions", "Box B - Noncovered"],
          ["AAPL", { date: "2025-01-02" }, { date: "2025-03-04" }, 1100, 950, 0],
          ["Long-Term Transactions", "Box E - Noncovered"],
          ["GOOG", { date: "2022-06-01" }, { date: "2025-07-01" }, 2200, 1800, 0],
        ],
      },
    ];
    const result = await parseAllModes(sheets);
    expect(result.capitalLots.map((lot) => [lot.description, lot.source, lot.term, lot.covered])).toEqual([
      ["AAPL", "1099-b", "short", false],
      ["GOOG", "1099-b", "long", false],
    ]);
    expect(result.warnings).toEqual([]);
  });

  it("updates active box across standalone Covered, Noncovered, and split Term banners without repeating headers", async () => {
    const termOuter: FixtureSheet[] = [
      {
        name: "1099-B",
        rows: [
          ["Short-Term Transactions"],
          ["Covered"],
          LOT_HEADER,
          ["AAPL", { date: "2025-01-02" }, { date: "2025-03-04" }, 1000, 800, 0],
          ["Noncovered"],
          ["MSFT", { date: "2025-02-01" }, { date: "2025-04-01" }, 1500, 1200, 0],
          ["Long-Term Transactions"],
          ["Covered"],
          ["VTI", { date: "2022-01-10" }, { date: "2025-06-15" }, 2400, 1800, 0],
          ["Noncovered"],
          ["NVDA", { date: "2021-05-01" }, { date: "2025-07-01" }, 3100, 2000, 0],
        ],
      },
    ];
    const termOuterRes = await parseAllModes(termOuter);
    expect(termOuterRes.capitalLots.map((lot) => [lot.description, lot.term, lot.covered])).toEqual([
      ["AAPL", "short", true],
      ["MSFT", "short", false],
      ["VTI", "long", true],
      ["NVDA", "long", false],
    ]);
    expect(termOuterRes.warnings).toEqual([]);

    const coverageOuter: FixtureSheet[] = [
      {
        name: "1099-B",
        rows: [
          ["Noncovered Securities"],
          ["Short-Term Transactions"],
          LOT_HEADER,
          ["AAPL", { date: "2025-01-02" }, { date: "2025-03-04" }, 1000, 800, 0],
          ["Long-Term Transactions"],
          ["MSFT", { date: "2022-01-10" }, { date: "2025-06-15" }, 2400, 1800, 0],
          ["Covered Securities"],
          ["Short-Term Transactions"],
          ["VTI", { date: "2025-02-01" }, { date: "2025-04-01" }, 1500, 1200, 0],
          ["Long-Term Transactions"],
          ["NVDA", { date: "2021-05-01" }, { date: "2025-07-01" }, 3100, 2000, 0],
        ],
      },
    ];
    const covOuterRes = await parseAllModes(coverageOuter);
    expect(covOuterRes.capitalLots.map((lot) => [lot.description, lot.term, lot.covered])).toEqual([
      ["AAPL", "short", false],
      ["MSFT", "long", false],
      ["VTI", "short", true],
      ["NVDA", "long", true],
    ]);
    expect(covOuterRes.warnings).toEqual([]);

    const coverageOnly: FixtureSheet[] = [
      {
        name: "1099-B",
        rows: [
          ["Covered"],
          LOT_HEADER,
          ["AAPL", { date: "2025-01-02" }, { date: "2025-03-04" }, 1000, 800, 0],
          ["VTI", { date: "2022-01-10" }, { date: "2025-06-15" }, 2400, 1800, 0],
          ["Noncovered"],
          ["MSFT", { date: "2025-02-01" }, { date: "2025-04-01" }, 1500, 1200, 0],
          ["GOOG", { date: "2021-05-01" }, { date: "2025-07-01" }, 3100, 2000, 0],
        ],
      },
    ];
    const covOnlyRes = await parseAllModes(coverageOnly);
    expect(covOnlyRes.capitalLots.map((lot) => [lot.description, lot.term, lot.covered])).toEqual([
      ["AAPL", "short", true],
      ["VTI", "long", true],
      ["MSFT", "short", false],
      ["GOOG", "long", false],
    ]);
    expect(covOnlyRes.warnings).toEqual([]);
  });

  it("resets stale Box A when a mid-table Long-Term banner has no coverage and warns once", async () => {
    const sheets: FixtureSheet[] = [
      {
        name: "1099-B",
        rows: [
          ["Short-Term Transactions — Box A"],
          LOT_HEADER,
          ["AAPL", { date: "2025-01-02" }, { date: "2025-03-04" }, 1000, 800, 0],
          ["Long-Term Transactions"],
          ["VTI", "Various", { date: "2025-06-15" }, 2400, 1800, 0],
          ["Form 1099-B", "Account 9999"],
          ["MSFT", { date: "2022-01-01" }, { date: "2025-07-01" }, 3000, 2200, 0],
        ],
      },
    ];
    const result = await parseAllModes(sheets);
    expect(result.capitalLots.map((lot) => [lot.description, lot.term, lot.covered])).toEqual([
      ["AAPL", "short", true],
      ["VTI", "long", true],
      ["MSFT", "long", true],
    ]);
    expect(result.warnings).toEqual(["Sheet 1 row 2: no coverage column; lots use covered (Form 8949 box A or D). Check the 1099-B box."]);
  });

  it("propagates 1099-DA digital asset context across mid-table banners even on generic sheet names", async () => {
    const sheets: FixtureSheet[] = [
      {
        name: "Summary",
        rows: [
          ["Short-Term Digital Assets", "Box G - Covered"],
          LOT_HEADER,
          ["BTC", { date: "2025-01-10" }, { date: "2025-03-10" }, 5000, 4200, 0],
          ["Noncovered"],
          ["ETH", { date: "2025-02-10" }, { date: "2025-04-10" }, 3000, 2800, 0],
          ["Long-Term Noncovered"],
          ["SOL", { date: "2023-05-01" }, { date: "2025-06-01" }, 4000, 1500, 0],
          ["Long-Term Transactions — Box D"],
          ["MSFT", { date: "2023-01-05" }, { date: "2025-07-01" }, 2000, 1500, 0],
          ["Short-Term Noncovered"],
          ["AAPL", { date: "2025-02-05" }, { date: "2025-08-01" }, 1200, 900, 0],
          ["Form 1099-INT", "Tax Year 2025"],
          ["Box 1 Interest income", 25],
        ],
      },
    ];
    const result = await parseAllModes(sheets, "Example Exchange");
    expect(result.capitalLots.map((lot) => [lot.description, lot.source, lot.term, lot.covered])).toEqual([
      ["BTC", "crypto", "short", true],
      ["ETH", "crypto", "short", false],
      ["SOL", "crypto", "long", false],
      ["MSFT", "1099-b", "long", true],
      ["AAPL", "1099-b", "short", false],
    ]);
    expect(result.form1099Ints.map((form) => form.box1InterestCents)).toEqual([2500]);
    expect(result.warnings).toEqual([]);
  });

  it("preserves lot blocks across account banners, ignores footnotes and totals, and protects year-valued proceeds", async () => {
    const sheets: FixtureSheet[] = [
      {
        name: "Summary",
        rows: [
          ["Short-Term Transactions — Box B"],
          LOT_HEADER,
          ["Account 1234-5678"],
          ["Account Number", "1234-5678"],
          ["Account: 1234-5678", "Joint Brokerage"],
          ["Form 1099-B ETF", { date: "2025-01-02" }, { date: "2025-03-04" }, 2025, 2024, 0],
          ["Note: Long-term covered lots are reported on Form 8949 Box D."],
          ["Disclaimer:", "See Form 1099-DIV for dividend distributions and Form 1099-MISC for royalties."],
          ["* Box A / Box B summary details follow."],
          ["Total Short-Term Covered Transactions"],
          ["Short-Term Covered Total", "", "", 2025, 2024, 0],
          ["AAPL", { date: "2025-02-01" }, { date: "2025-04-01" }, 1500, 1100, 0],
          ["Form 1099-MISC", "Tax Year 2025"],
          ["Box 3 Other income", 300],
        ],
      },
    ];
    const result = await parseAllModes(sheets);
    expect(result.capitalLots.map((lot) => [lot.description, lot.term, lot.covered, lot.proceedsCents, lot.costBasisCents])).toEqual([
      ["Form 1099-B ETF", "short", false, 202500, 202400],
      ["AAPL", "short", false, 150000, 110000],
    ]);
    expect(result.form1099Divs).toEqual([]);
    expect(result.warnings).toEqual([
      "Sheet 1 row 11: skipped a total row",
      "Sheet 1 row 13: unsupported 1099-MISC section ignored; enter manually if applicable",
    ]);
  });

  it("handles repeated identical headers and changed headers after mid-table box banners", async () => {
    const sheets: FixtureSheet[] = [
      {
        name: "1099-B",
        rows: [
          ["Short-Term Transactions", "Box A - Covered"],
          LOT_HEADER,
          ["AAPL", { date: "2025-01-02" }, { date: "2025-03-04" }, 1000, 800, 0],
          ["Short-Term Transactions", "Box B - Noncovered"],
          LOT_HEADER,
          ["MSFT", { date: "2025-01-05" }, { date: "2025-04-06" }, 1500, 1200, 0],
          ["Long-Term Transactions", "Box D - Covered"],
          CHANGED_HEADER,
          ["VTI", { date: "2025-08-01" }, { date: "2023-01-15" }, 1800, 2400],
        ],
      },
    ];
    const result = await parseAllModes(sheets);
    expect(result.capitalLots.map((lot) => [lot.description, lot.term, lot.covered, lot.proceedsCents, lot.costBasisCents])).toEqual([
      ["AAPL", "short", true, 100000, 80000],
      ["MSFT", "short", false, 150000, 120000],
      ["VTI", "long", true, 240000, 180000],
    ]);
    expect(result.warnings).toEqual([]);
  });

  it("handles standalone Digital Assets headings on generic sheets as 1099-DA context", async () => {
    const sheets: FixtureSheet[] = [
      {
        name: "Summary",
        rows: [
          ["Digital Assets"],
          ["Short-Term Covered"],
          LOT_HEADER,
          ["BTC", { date: "2025-01-10" }, { date: "2025-03-10" }, 5000, 4200, 0],
          ["Digital Assets", "Tax Year 2025"],
          ["Long-Term Noncovered"],
          ["ETH", { date: "2023-02-10" }, { date: "2025-04-10" }, 3000, 2500, 0],
          ["Short-Term Transactions — Box A"],
          ["AAPL", { date: "2025-01-15" }, { date: "2025-05-15" }, 1000, 800, 0],
          ["Digital Assets"],
          ["Short-Term Covered"],
          ["SOL", { date: "2025-02-01" }, { date: "2025-06-01" }, 2000, 1500, 0],
        ],
      },
    ];
    const result = await parseAllModes(sheets, "Example Exchange");
    expect(result.capitalLots.map((lot) => [lot.description, lot.source, lot.term, lot.covered])).toEqual([
      ["BTC", "crypto", "short", true],
      ["ETH", "crypto", "long", false],
      ["AAPL", "1099-b", "short", true],
      ["SOL", "crypto", "short", true],
    ]);
    expect(result.warnings).toEqual([]);
  });

  it("fills blank Box, Covered, and Term cells from active section banners without overwriting explicit per-row values", async () => {
    const boxColSheet: FixtureSheet[] = [
      {
        name: "1099-B",
        rows: [
          ["Long-Term Transactions", "Box E - Noncovered"],
          ["Security", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Box"],
          ["AAPL", { date: "2022-01-10" }, { date: "2025-03-10" }, 2000, 1500, ""],
          ["MSFT", { date: "2022-02-10" }, { date: "2025-04-10" }, 2500, 1800, "--"],
          ["VTI", { date: "2022-03-10" }, { date: "2025-05-10" }, 3000, 2200, "D"],
          ["Short-Term Transactions — Box B"],
          ["NVDA", { date: "2025-01-05" }, { date: "2025-06-05" }, 1200, 900, ""],
        ],
      },
    ];
    const boxColRes = await parseAllModes(boxColSheet);
    expect(boxColRes.capitalLots.map((lot) => [lot.description, lot.term, lot.covered])).toEqual([
      ["AAPL", "long", false],
      ["MSFT", "long", false],
      ["VTI", "long", true],
      ["NVDA", "short", false],
    ]);
    expect(boxColRes.warnings).toEqual([]);

    const covTermSheet: FixtureSheet[] = [
      {
        name: "1099-B",
        rows: [
          ["Long-Term Transactions", "Box E - Noncovered"],
          ["Security", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Covered", "Term"],
          ["GOOG", "Various", { date: "2025-03-10" }, 2000, 1500, "", ""],
          ["AMZN", { date: "2025-01-10" }, { date: "2025-04-10" }, 1800, 1400, "Covered", "Short-Term"],
        ],
      },
    ];
    const covTermRes = await parseAllModes(covTermSheet);
    expect(covTermRes.capitalLots.map((lot) => [lot.description, lot.term, lot.covered])).toEqual([
      ["GOOG", "long", false],
      ["AMZN", "short", true],
    ]);
    expect(covTermRes.warnings).toEqual([]);
  });

  it("preserves Box E coverage across repeated identical-term headings and clears only when term changes", async () => {
    const sheets: FixtureSheet[] = [
      {
        name: "1099-B",
        rows: [
          ["Long-Term Transactions — Box E"],
          LOT_HEADER,
          ["AAPL", { date: "2022-01-02" }, { date: "2025-03-04" }, 2000, 1500, 0],
          ["Long-Term Transactions"],
          ["MSFT", { date: "2021-05-01" }, { date: "2025-04-06" }, 2500, 1800, 0],
          ["Short-Term Transactions"],
          ["NVDA", { date: "2025-01-10" }, { date: "2025-05-10" }, 1200, 900, 0],
        ],
      },
    ];
    const result = await parseAllModes(sheets);
    expect(result.capitalLots.map((lot) => [lot.description, lot.term, lot.covered])).toEqual([
      ["AAPL", "long", false],
      ["MSFT", "long", false],
      ["NVDA", "short", true],
    ]);
    expect(result.warnings).toEqual(["Sheet 1 row 2: no coverage column; lots use covered (Form 8949 box A or D). Check the 1099-B box."]);
  });

  it("clears active Box B coverage on conflicting or ambiguous mid-table headings and emits the missing-coverage warning", async () => {
    const sheets: FixtureSheet[] = [
      {
        name: "1099-B",
        rows: [
          ["Short-Term Transactions — Box B"],
          LOT_HEADER,
          ["AAPL", { date: "2025-01-02" }, { date: "2025-03-04" }, 1000, 800, 0],
          ["Short-Term", "Box A / Box B"],
          ["MSFT", { date: "2025-01-15" }, { date: "2025-04-15" }, 1500, 1200, 0],
          ["Short-Term", "Covered and Noncovered"],
          ["VTI", { date: "2025-02-01" }, { date: "2025-05-01" }, 2000, 1700, 0],
          ["Short-Term and Long-Term", "Covered"],
          ["GOOG", { date: "2025-02-10" }, { date: "2025-05-10" }, 2200, 1900, 0],
          ["Long-Term", "Box A"],
          ["NVDA", { date: "2025-02-20" }, { date: "2025-06-01" }, 1800, 1400, 0],
        ],
      },
    ];
    const result = await parseAllModes(sheets);
    expect(result.capitalLots.map((lot) => [lot.description, lot.term, lot.covered])).toEqual([
      ["AAPL", "short", false],
      ["MSFT", "short", true],
      ["VTI", "short", true],
      ["GOOG", "short", true],
      ["NVDA", "short", true],
    ]);
    expect(result.warnings).toEqual(["Sheet 1 row 2: no coverage column; lots use covered (Form 8949 box A or D). Check the 1099-B box."]);
  });

  it("preserves active box across inline same-form account headings while still switching on a different form context", async () => {
    const sheets: FixtureSheet[] = [
      {
        name: "Summary",
        rows: [
          ["Short-Term Transactions — Box B"],
          LOT_HEADER,
          ["AAPL", { date: "2025-01-02" }, { date: "2025-03-04" }, 1000, 800, 0],
          ["Form 1099-B", "Account 9999"],
          ["MSFT", { date: "2025-01-15" }, { date: "2025-04-15" }, 1500, 1200, 0],
          ["Form 1099-B", "Page 2"],
          ["VTI", { date: "2025-02-01" }, { date: "2025-05-01" }, 2000, 1700, 0],
          ["Form 1099-DA", "Box H - Noncovered"],
          ["BTC", { date: "2025-02-10" }, { date: "2025-05-10" }, 5000, 4200, 0],
          ["Form 1099-DA", "Account 8888"],
          ["ETH", { date: "2025-02-20" }, { date: "2025-06-01" }, 3000, 2600, 0],
        ],
      },
    ];
    const result = await parseAllModes(sheets);
    expect(result.capitalLots.map((lot) => [lot.description, lot.source, lot.term, lot.covered])).toEqual([
      ["AAPL", "1099-b", "short", false],
      ["MSFT", "1099-b", "short", false],
      ["VTI", "1099-b", "short", false],
      ["BTC", "crypto", "short", false],
      ["ETH", "crypto", "short", false],
    ]);
    expect(result.warnings).toEqual([]);
  });

  it("Property: mid-table box, coverage, account, and footnote banners preserve exact lots and streamed/materialized parity", async () => {
    type BoxSpec = { readonly rows: readonly (readonly FixtureCell[])[]; readonly term: "short" | "long"; readonly covered: boolean };
    const B_SPECS: readonly BoxSpec[] = [
      { rows: [["Short-Term Transactions — Box A"]], term: "short", covered: true },
      { rows: [["Short-Term Transactions", "Box B - Noncovered"]], term: "short", covered: false },
      { rows: [["Long-Term Transactions — Box D"]], term: "long", covered: true },
      { rows: [["Long-Term Noncovered"]], term: "long", covered: false },
      { rows: [["Short-Term Transactions"], ["Covered"]], term: "short", covered: true },
      { rows: [["Long-Term Transactions"], ["Noncovered"]], term: "long", covered: false },
    ];
    const DA_SPECS: readonly BoxSpec[] = [
      { rows: [["Short-Term Digital Assets", "Box G - Covered"]], term: "short", covered: true },
      { rows: [["Short-Term Noncovered"]], term: "short", covered: false },
      { rows: [["Long-Term Digital Assets", "Box J - Covered"]], term: "long", covered: true },
      { rows: [["Long-Term Noncovered"]], term: "long", covered: false },
      { rows: [["Long-Term Transactions"], ["Covered"]], term: "long", covered: true },
    ];
    const ACCOUNT_ROWS: readonly (readonly FixtureCell[])[] = [
      ["Account 1234-5678"],
      ["Account Number", "1234-5678"],
      ["Account: 9876-5432", "Taxable Brokerage"],
    ];
    const FOOTNOTE_ROWS: readonly (readonly FixtureCell[])[] = [
      ["* Note: Box A / Box D summary provided for tax reporting."],
      ["Note:", "See Form 1099-DIV for ordinary dividends."],
      ["Disclaimer: Basis for noncovered lots is not reported to IRS."],
    ];

    await runAsyncProperty({
      name: "mid-table banner lot preservation and streamed vs materialized parity",
      runs: 36,
      baseSeed: 0x8949_b029,
      generate: (rng) => {
        const isDa = rng.bool(0.45);
        const headerFirst = rng.bool(0.5);
        const sectionCount = rng.int(2, 4);
        const specs = isDa ? DA_SPECS : B_SPECS;
        const sections = Array.from({ length: sectionCount }, (_, idx) => {
          const spec = rng.pick(specs);
          const headerMode = idx === 0 ? "none" : rng.pick(["none", "none", "repeat", "changed"] as const);
          const flipCoverage = rng.bool(0.35);
          const accountRow = rng.bool(0.4) ? rng.pick(ACCOUNT_ROWS) : undefined;
          const footnoteRow = rng.bool(0.4) ? rng.pick(FOOTNOTE_ROWS) : undefined;
          const proceeds = rng.cents(100, 50_000);
          const basis = rng.cents(100, 50_000);
          const flipProceeds = rng.cents(100, 50_000);
          const flipBasis = rng.cents(100, 50_000);
          return {
            spec,
            headerMode,
            flipCoverage,
            accountRow,
            footnoteRow,
            proceeds,
            basis,
            flipProceeds,
            flipBasis,
            symbol: `SYM${idx + 1}`,
            flipSymbol: `FLP${idx + 1}`,
          };
        });
        const trailingIncome = rng.pick(["none", "div", "int"] as const);
        const incomeCents = rng.cents(100, 25_000);
        return { isDa, headerFirst, sections, trailingIncome, incomeCents };
      },
      check: async ({ isDa, headerFirst, sections, trailingIncome, incomeCents }) => {
        const rows: FixtureCell[][] = [];
        const expectedLots: Array<[string, "1099-b" | "crypto", "short" | "long", boolean, number, number]> = [];
        let activeChanged = false;
        const pushLot = (symbol: string, term: "short" | "long", covered: boolean, proceeds: number, basis: number) => {
          const acquired = term === "short" ? "2025-01-15" : "2023-01-15";
          const sold = "2025-06-15";
          if (activeChanged) {
            rows.push([symbol, { date: sold }, { date: acquired }, basis / 100, proceeds / 100]);
          } else {
            rows.push([symbol, { date: acquired }, { date: sold }, proceeds / 100, basis / 100, 0]);
          }
          expectedLots.push([symbol, isDa ? "crypto" : "1099-b", term, covered, proceeds, basis]);
        };

        if (headerFirst) rows.push(LOT_HEADER);
        for (let i = 0; i < sections.length; i++) {
          const sec = sections[i];
          if (!sec) continue;
          for (const bannerRow of sec.spec.rows) rows.push([...bannerRow]);
          if (i === 0 && !headerFirst) {
            rows.push(LOT_HEADER);
            activeChanged = false;
          } else if (sec.headerMode === "repeat") {
            rows.push(activeChanged ? CHANGED_HEADER : LOT_HEADER);
          } else if (sec.headerMode === "changed") {
            activeChanged = !activeChanged;
            rows.push(activeChanged ? CHANGED_HEADER : LOT_HEADER);
          }
          if (sec.accountRow) rows.push([...sec.accountRow]);
          pushLot(sec.symbol, sec.spec.term, sec.spec.covered, sec.proceeds, sec.basis);
          if (sec.footnoteRow) rows.push([...sec.footnoteRow]);
          if (sec.flipCoverage) {
            const flipped = !sec.spec.covered;
            rows.push([flipped ? "Covered" : "Noncovered"]);
            pushLot(sec.flipSymbol, sec.spec.term, flipped, sec.flipProceeds, sec.flipBasis);
          }
        }
        if (trailingIncome === "div") {
          rows.push(["Form 1099-DIV", "Tax Year 2025"], ["Box 1a Total ordinary dividends", incomeCents / 100]);
        } else if (trailingIncome === "int") {
          rows.push(["Form 1099-INT", "Tax Year 2025"], ["Box 1 Interest income", incomeCents / 100]);
        }

        const sheets: FixtureSheet[] = [{ name: isDa ? "1099-DA" : "1099-B", rows }];
        const result = await parseAllModes(sheets);
        expect(
          result.capitalLots.map((lot) => [lot.description, lot.source, lot.term, lot.covered, lot.proceedsCents, lot.costBasisCents]),
        ).toEqual(expectedLots);
        expect(result.form1099Divs.map((d) => d.box1aOrdinaryDividendsCents)).toEqual(trailingIncome === "div" ? [incomeCents] : []);
        expect(result.form1099Ints.map((n) => n.box1InterestCents)).toEqual(trailingIncome === "int" ? [incomeCents] : []);
        expect(result.warnings).toEqual([]);
      },
    });
  });
});
