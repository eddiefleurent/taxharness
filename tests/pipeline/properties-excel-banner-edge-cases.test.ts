import { describe, expect, it } from "vitest";
import { parseExcel1099, readWorkbook } from "../../src/parsers/excel.js";
import { createExcelWorkbookConsumer } from "../../src/parsers/excel-stream.js";
import { type FixtureSheet, makeXls, makeXlsx } from "../helpers/excel-fixtures.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

const LOT_HEADER = ["Security", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Wash Sale Loss Disallowed"];
const BOX_TERM_HEADER = ["Security", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Box", "Term"];

async function parseAllModes(sheets: FixtureSheet[], broker = "Example Brokerage") {
  const xlsxBytes = makeXlsx(sheets);
  const xlsBytes = makeXls(sheets);
  const streamedXlsx = await parseExcel1099(xlsxBytes, { broker });
  const materializedXls = await parseExcel1099(xlsBytes, { broker });
  const workbook = await readWorkbook(xlsxBytes);
  const consumer = createExcelWorkbookConsumer({ broker });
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
  const materializedXlsx = consumer.finish();
  expect(materializedXls).toEqual(streamedXlsx);
  expect(materializedXlsx).toEqual(streamedXlsx);
  return streamedXlsx;
}

describe("Excel banner fallback, prose note, digital composition, and partial-conflict properties", () => {
  it("Property: blank Box cells respect explicit conflicting row Term without aborting import", async () => {
    const sectionSpecs = [
      {
        banner: "Long-Term Transactions — Box E",
        source: "1099-b" as const,
        covered: false,
        rowTerm: "Short-Term",
        expectedTerm: "short" as const,
      },
      {
        banner: "Short-Term Transactions — Box B",
        source: "1099-b" as const,
        covered: false,
        rowTerm: "Long-Term",
        expectedTerm: "long" as const,
      },
      {
        banner: "Long-Term Transactions — Box D",
        source: "1099-b" as const,
        covered: true,
        rowTerm: "Short-Term",
        expectedTerm: "short" as const,
      },
      {
        banner: "Long-Term Digital Assets — Box K",
        source: "crypto" as const,
        covered: false,
        rowTerm: "Short-Term",
        expectedTerm: "short" as const,
      },
      {
        banner: "Short-Term Transactions — Box B",
        source: "1099-b" as const,
        covered: false,
        rowTerm: "Inherited",
        expectedTerm: "long" as const,
      },
    ];
    await runAsyncProperty({
      name: "blank box fallback honors explicit row term",
      runs: 25,
      baseSeed: 0x8949_e101,
      generate: (rng) => ({ spec: rng.pick(sectionSpecs), proceeds: rng.cents(100, 50_000), basis: rng.cents(100, 50_000) }),
      check: async ({ spec, proceeds, basis }) => {
        const acquired = spec.rowTerm === "Inherited" ? "INHERITED" : spec.expectedTerm === "short" ? "2025-01-10" : "2022-01-10";
        const sheets: FixtureSheet[] = [
          {
            name: "Summary",
            rows: [
              [spec.banner],
              BOX_TERM_HEADER,
              [
                "TEST",
                acquired === "INHERITED" ? "INHERITED" : { date: acquired },
                { date: "2025-06-15" },
                proceeds / 100,
                basis / 100,
                "",
                spec.rowTerm,
              ],
            ],
          },
        ];
        const result = await parseAllModes(sheets);
        expect(result.capitalLots).toHaveLength(1);
        expect(result.capitalLots[0]).toMatchObject({
          description: "TEST",
          source: spec.source,
          term: spec.expectedTerm,
          covered: spec.covered,
          proceedsCents: proceeds,
          costBasisCents: basis,
        });
        expect(result.warnings).toEqual([]);
      },
    });
  });

  it("Property: prose notes mentioning digital assets never reclassify subsequent stock sales as crypto", async () => {
    const proseNotes = [
      ["Digital assets held in your account are not reported on this statement."],
      ["Crypto transactions are reported on a separate statement."],
      ["Digital assets are not included here"],
      ["Digital assets held in your account", "are not reported on this statement."],
      ["Please refer to your separate statement for cryptocurrency activity."],
    ];
    await runAsyncProperty({
      name: "digital asset prose notes preserve 1099-b box context",
      runs: 25,
      baseSeed: 0x8949_e102,
      generate: (rng) => ({
        note: rng.pick(proseNotes),
        boxBanner: rng.pick([
          { text: "Short-Term Transactions — Box B", term: "short" as const, covered: false },
          { text: "Long-Term Transactions — Box D", term: "long" as const, covered: true },
        ]),
        proceeds: rng.cents(100, 50_000),
        basis: rng.cents(100, 50_000),
      }),
      check: async ({ note, boxBanner, proceeds, basis }) => {
        const acquired = boxBanner.term === "short" ? "2025-01-15" : "2022-01-15";
        const sheets: FixtureSheet[] = [
          {
            name: "Summary",
            rows: [
              [boxBanner.text],
              LOT_HEADER,
              ["AAPL", { date: acquired }, { date: "2025-05-15" }, proceeds / 100, basis / 100, 0],
              [...note],
              ["MSFT", { date: acquired }, { date: "2025-06-15" }, proceeds / 100, basis / 100, 0],
            ],
          },
        ];
        const result = await parseAllModes(sheets);
        expect(result.capitalLots.map((lot) => [lot.description, lot.source, lot.term, lot.covered])).toEqual([
          ["AAPL", "1099-b", boxBanner.term, boxBanner.covered],
          ["MSFT", "1099-b", boxBanner.term, boxBanner.covered],
        ]);
        expect(result.warnings).toEqual([]);
      },
    });
  });

  it("Property: standalone Digital Assets headings preserve pending coverage and term from neutral tabs", async () => {
    const orderings = [
      (cov: string, term: string) => [[cov], ["Digital Assets"], [term]],
      (cov: string, term: string) => [[term], ["Digital Assets"], [cov]],
      (cov: string, term: string) => [["Digital Assets"], [cov], [term]],
      (cov: string, term: string) => [["Digital Assets"], [term], [cov]],
    ];
    await runAsyncProperty({
      name: "digital assets heading preserves pending coverage and term",
      runs: 24,
      baseSeed: 0x8949_e103,
      generate: (rng) => ({
        order: rng.pick(orderings),
        covered: rng.bool(0.5),
        term: rng.pick(["short", "long"] as const),
        proceeds: rng.cents(100, 50_000),
        basis: rng.cents(100, 50_000),
      }),
      check: async ({ order, covered, term, proceeds, basis }) => {
        const covLabel = covered ? "Covered" : "Noncovered";
        const termLabel = term === "short" ? "Short-Term Transactions" : "Long-Term Transactions";
        const acquired = term === "short" ? "2025-01-10" : "2022-01-10";
        const sheets: FixtureSheet[] = [
          {
            name: "Summary",
            rows: [
              ...order(covLabel, termLabel),
              LOT_HEADER,
              ["BTC", { date: acquired }, { date: "2025-06-10" }, proceeds / 100, basis / 100, 0],
            ],
          },
        ];
        const result = await parseAllModes(sheets, "Example Exchange");
        expect(result.capitalLots.map((lot) => [lot.description, lot.source, lot.term, lot.covered])).toEqual([
          ["BTC", "crypto", term, covered],
        ]);
        expect(result.warnings).toEqual([]);
      },
    });
  });

  it("Property: conflicting coverage phrases with a clear new holding period still update term and clear stale box", async () => {
    const conflictingLongHeadings = [
      ["Long-Term Noncovered — 1099-B not received"],
      ["Long-Term Transactions", "Covered and Noncovered"],
      ["Long-Term", "Box D / Box E"],
    ];
    await runAsyncProperty({
      name: "coverage conflict with unambiguous long-term heading clears stale short-term box",
      runs: 24,
      baseSeed: 0x8949_e104,
      generate: (rng) => ({ heading: rng.pick(conflictingLongHeadings), proceeds: rng.cents(100, 50_000), basis: rng.cents(100, 50_000) }),
      check: async ({ heading, proceeds, basis }) => {
        const sheets: FixtureSheet[] = [
          {
            name: "1099-B",
            rows: [
              ["Short-Term Transactions — Box A"],
              LOT_HEADER,
              ["AAPL", { date: "2025-01-10" }, { date: "2025-03-10" }, proceeds / 100, basis / 100, 0],
              [...heading],
              ["VTI", "Various", { date: "2025-06-15" }, proceeds / 100, basis / 100, 0],
            ],
          },
        ];
        const result = await parseAllModes(sheets);
        expect(result.capitalLots.map((lot) => [lot.description, lot.term, lot.covered])).toEqual([
          ["AAPL", "short", true],
          ["VTI", "long", true],
        ]);
        expect(result.warnings).toEqual([
          "Sheet 1 row 2: no coverage column; lots use covered (Form 8949 box A or D). Check the 1099-B box.",
        ]);
      },
    });
  });

  it("Property: ambiguous banners clear stale box, term, and coverage across headers, multi-year lots, and 1099-DA context", async () => {
    const DISTINCT_HEADER = ["Description", "Date Acquired", "Sale Date", "Proceeds", "Cost Basis", "Wash Sale"];
    const ambiguousHeadings: readonly (readonly string[])[] = [
      ["Short-Term and Long-Term Transactions"],
      ["Box A and Box D"],
      ["Covered and Noncovered Securities"],
      ["Long-Term", "Box A"],
      ["Short-Term and Long-Term", "Covered"],
    ];
    const initialSections = [
      { banner: "Short-Term Transactions — Box A", covered: true },
      { banner: "Short-Term Transactions — Box B", covered: false },
    ];
    const placements = ["midtable", "repeatedHeader", "distinctHeader", "preHeader"] as const;
    const holdingOracle = (acquiredIso: string, soldIso: string): "short" | "long" => {
      const [ay, am, ad] = acquiredIso.split("-").map(Number);
      const [sy, sm, sd] = soldIso.split("-").map(Number);
      if (ay === undefined || am === undefined || ad === undefined || sy === undefined || sm === undefined || sd === undefined) {
        throw new Error("Invalid ISO date");
      }
      const oneYearLater = Date.UTC(ay + 1, am - 1, ad);
      const soldUtc = Date.UTC(sy, sm - 1, sd);
      return soldUtc > oneYearLater ? "long" : "short";
    };
    await runAsyncProperty({
      name: "ambiguous banners clear stale box and infer holding period from dates",
      runs: 40,
      baseSeed: 0x8949_e105,
      generate: (rng) => ({
        heading: rng.pick(ambiguousHeadings),
        initial: rng.pick(initialSections),
        placement: rng.pick(placements),
        multiYear: rng.bool(0.75),
        acquiredYear: rng.int(2019, 2023),
        proceeds: rng.cents(100, 50_000),
        basis: rng.cents(100, 50_000),
      }),
      check: async ({ heading, initial, placement, multiYear, acquiredYear, proceeds, basis }) => {
        const secondAcquired = multiYear ? `${acquiredYear}-01-10` : "2025-02-10";
        const secondSold = "2025-06-15";
        const expectedSecondTerm = holdingOracle(secondAcquired, secondSold);
        const rows: FixtureSheet["rows"] =
          placement === "preHeader"
            ? [
                [initial.banner],
                [...heading],
                LOT_HEADER,
                ["VTI", { date: secondAcquired }, { date: secondSold }, proceeds / 100, basis / 100, 0],
              ]
            : [
                [initial.banner],
                LOT_HEADER,
                ["AAPL", { date: "2025-01-10" }, { date: "2025-03-10" }, proceeds / 100, basis / 100, 0],
                [...heading],
                ...(placement === "repeatedHeader" ? [LOT_HEADER] : placement === "distinctHeader" ? [DISTINCT_HEADER] : []),
                ["VTI", { date: secondAcquired }, { date: secondSold }, proceeds / 100, basis / 100, 0],
              ];
        const result = await parseAllModes([{ name: "1099-B", rows }]);
        const expectedLots =
          placement === "preHeader"
            ? [["VTI", "1099-b", expectedSecondTerm, true]]
            : [
                ["AAPL", "1099-b", "short", initial.covered],
                ["VTI", "1099-b", expectedSecondTerm, true],
              ];
        expect(result.capitalLots.map((lot) => [lot.description, lot.source, lot.term, lot.covered])).toEqual(expectedLots);
        const warningRow = placement === "midtable" ? 2 : placement === "preHeader" ? 3 : 5;
        expect(result.warnings).toEqual([
          `Sheet 1 row ${warningRow}: no coverage column; lots use covered (Form 8949 box A or D). Check the 1099-B box.`,
        ]);
      },
    });

    await runAsyncProperty({
      name: "ambiguous banners preserve 1099-DA context and empty reopened blocks emit no spurious warnings",
      runs: 20,
      baseSeed: 0x8949_e106,
      generate: (rng) => ({
        heading: rng.pick(ambiguousHeadings),
        withDistinctHeader: rng.bool(0.5),
        proceeds: rng.cents(100, 50_000),
        basis: rng.cents(100, 50_000),
      }),
      check: async ({ heading, withDistinctHeader, proceeds, basis }) => {
        const daResult = await parseAllModes(
          [
            {
              name: "Summary",
              rows: [
                ["Form 1099-DA", "Short-Term Covered — Box G"],
                LOT_HEADER,
                ["BTC", { date: "2025-01-10" }, { date: "2025-03-10" }, proceeds / 100, basis / 100, 0],
                [...heading],
                ["ETH", { date: "2020-01-10" }, { date: "2025-06-15" }, proceeds / 100, basis / 100, 0],
              ],
            },
          ],
          "Example Exchange",
        );
        expect(daResult.capitalLots.map((lot) => [lot.description, lot.source, lot.term, lot.covered])).toEqual([
          ["BTC", "crypto", "short", true],
          ["ETH", "crypto", "long", false],
        ]);
        expect(daResult.warnings).toEqual([]);

        const recoveredResult = await parseAllModes([
          {
            name: "1099-B",
            rows: [
              ["Short-Term Transactions — Box A"],
              LOT_HEADER,
              ["AAPL", { date: "2025-01-10" }, { date: "2025-03-10" }, proceeds / 100, basis / 100, 0],
              [...heading],
              ["Long-Term Transactions — Box E"],
              ...(withDistinctHeader ? [DISTINCT_HEADER] : []),
              ["MSFT", { date: "2020-01-10" }, { date: "2025-06-15" }, proceeds / 100, basis / 100, 0],
            ],
          },
        ]);
        expect(recoveredResult.capitalLots.map((lot) => [lot.description, lot.source, lot.term, lot.covered])).toEqual([
          ["AAPL", "1099-b", "short", true],
          ["MSFT", "1099-b", "long", false],
        ]);
        expect(recoveredResult.warnings).toEqual([]);
      },
    });
  });

  it("Property: term-only ambiguous dividers preserve standing outer coverage while coverage-bearing ambiguous banners clear it", async () => {
    const coverageHeaders = [
      { label: "Noncovered Securities", covered: false },
      { label: "Covered Securities", covered: true },
    ];
    const termTargets = [
      { label: "Long-Term Transactions", term: "long" as const, acquired: "2022-01-10" },
      { label: "Short-Term Transactions", term: "short" as const, acquired: "2025-01-10" },
    ];
    const coverageClearingAmbiguous: readonly (readonly string[])[] = [
      ["Box A and Box D"],
      ["Covered and Noncovered Securities"],
      ["Long-Term", "Box A"],
      ["Short-Term and Long-Term", "Covered"],
    ];

    await runAsyncProperty({
      name: "term-only ambiguous divider preserves outer coverage",
      runs: 24,
      baseSeed: 0x8949_e107,
      generate: (rng) => ({
        outer: rng.pick(coverageHeaders),
        target: rng.pick(termTargets),
        withPriorLot: rng.bool(0.5),
        proceeds: rng.cents(100, 50_000),
        basis: rng.cents(100, 50_000),
      }),
      check: async ({ outer, target, withPriorLot, proceeds, basis }) => {
        const priorRows: FixtureSheet["rows"] = withPriorLot
          ? [
              ["Short-Term Transactions"],
              LOT_HEADER,
              ["AAPL", { date: "2025-01-10" }, { date: "2025-03-10" }, proceeds / 100, basis / 100, 0],
            ]
          : [];
        const rows: FixtureSheet["rows"] = [
          [outer.label],
          ...priorRows,
          ["Short-Term and Long-Term Transactions"],
          [target.label],
          ...(withPriorLot ? [] : [LOT_HEADER]),
          ["VTI", { date: target.acquired }, { date: "2025-06-15" }, proceeds / 100, basis / 100, 0],
        ];
        const result = await parseAllModes([{ name: "1099-B", rows }]);
        const expected = withPriorLot
          ? [
              ["AAPL", "1099-b", "short", outer.covered],
              ["VTI", "1099-b", target.term, outer.covered],
            ]
          : [["VTI", "1099-b", target.term, outer.covered]];
        expect(result.capitalLots.map((lot) => [lot.description, lot.source, lot.term, lot.covered])).toEqual(expected);
        expect(result.warnings).toEqual([]);
      },
    });

    await runAsyncProperty({
      name: "coverage-bearing ambiguous banners clear outer noncovered status",
      runs: 20,
      baseSeed: 0x8949_e108,
      generate: (rng) => ({
        heading: rng.pick(coverageClearingAmbiguous),
        proceeds: rng.cents(100, 50_000),
        basis: rng.cents(100, 50_000),
      }),
      check: async ({ heading, proceeds, basis }) => {
        const rows: FixtureSheet["rows"] = [
          ["Noncovered Securities"],
          [...heading],
          ["Long-Term Transactions"],
          LOT_HEADER,
          ["VTI", { date: "2022-01-10" }, { date: "2025-06-15" }, proceeds / 100, basis / 100, 0],
        ];
        const result = await parseAllModes([{ name: "1099-B", rows }]);
        expect(result.capitalLots.map((lot) => [lot.description, lot.source, lot.term, lot.covered])).toEqual([
          ["VTI", "1099-b", "long", true],
        ]);
        expect(result.warnings).toEqual([
          "Sheet 1 row 4: no coverage column; lots use covered (Form 8949 box A or D). Check the 1099-B box.",
        ]);
      },
    });
  });
});
