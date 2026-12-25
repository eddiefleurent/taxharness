import { describe, expect, it } from "vitest";
import { parseExcel1099 } from "../../src/parsers/excel.js";
import { type FixtureCell, type FixtureSheet, makeXls, makeXlsx } from "../helpers/excel-fixtures.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

const UNSUPPORTED_TAGS = ["MISC", "OID", "R", "K", "NEC", "Q", "SA", "G"] as const;
const LOT_HEADER = ["Security", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Wash Sale Loss Disallowed"];

describe("Excel multi-cell section and box banners", () => {
  it("recognizes multi-cell 1099-DIV banners with text and numeric tax years", async () => {
    for (const yearCell of ["Tax Year 2025", 2025] as const) {
      const sheets: FixtureSheet[] = [
        {
          name: "Summary",
          rows: [
            ["Form 1099-DIV", yearCell],
            ["Box 1a Total ordinary dividends", 125.5],
            ["Box 7 Foreign tax paid", 10],
          ],
        },
      ];
      for (const bytes of [makeXlsx(sheets), makeXls(sheets)]) {
        const result = await parseExcel1099(bytes, { broker: "Example Brokerage" });
        expect(result.form1099Divs).toHaveLength(1);
        expect(result.form1099Divs[0]?.box1aOrdinaryDividendsCents).toBe(12550);
        expect(result.form1099Divs[0]?.box7ForeignTaxPaidCents).toBe(1000);
        expect(result.warnings).toEqual([]);
      }
    }
  });

  it("recognizes multi-cell 1099-B noncovered box banners as short-term box B lots", async () => {
    for (const banner of [
      ["Short-Term Transactions", "Box B - Noncovered"],
      ["Short-Term Transactions", "Noncovered"],
    ] as const) {
      const sheets: FixtureSheet[] = [
        { name: "Summary", rows: [[...banner], LOT_HEADER, ["AAPL", { date: "2025-01-02" }, { date: "2025-03-04" }, 1000, 900, 0]] },
      ];
      for (const bytes of [makeXlsx(sheets), makeXls(sheets)]) {
        const result = await parseExcel1099(bytes, { broker: "Example Brokerage" });
        expect(result.capitalLots).toHaveLength(1);
        expect(result.capitalLots[0]).toMatchObject({
          description: "AAPL",
          term: "short",
          covered: false,
          proceedsCents: 100000,
          costBasisCents: 90000,
        });
        expect(result.warnings).toEqual([]);
      }
    }
  });

  it("warns once on multi-cell unsupported-form banners with extra label cells", async () => {
    for (const tag of UNSUPPORTED_TAGS) {
      const sheets: FixtureSheet[] = [
        {
          name: "Summary",
          rows: [
            ["Form 1099-INT", "Tax Year 2025"],
            ["Box 1 Interest income", 120.25],
            [`Form 1099-${tag}`, "Tax Year 2025"],
            ["Box 3 Other income", 300],
          ],
        },
      ];
      for (const bytes of [makeXlsx(sheets), makeXls(sheets)]) {
        const result = await parseExcel1099(bytes, { broker: "Example Brokerage" });
        expect(result.form1099Ints).toHaveLength(1);
        expect(result.form1099Ints[0]?.box1InterestCents).toBe(12025);
        expect(result.form1099Divs).toHaveLength(0);
        expect(result.warnings).toEqual([`Sheet 1 row 3: unsupported 1099-${tag} section ignored; enter manually if applicable`]);
      }
    }
  });

  it("transitions after 1099-B lots through multi-cell box, dividend, and interest banners without crashing", async () => {
    const sheets: FixtureSheet[] = [
      {
        name: "Summary",
        rows: [
          ["Short-Term Transactions", "Box B - Noncovered"],
          LOT_HEADER,
          ["AAPL", { date: "2025-01-02" }, { date: "2025-03-04" }, 1000, 900, 0],
          ["Long-Term Transactions", "Box D - Covered"],
          LOT_HEADER,
          ["MSFT", { date: "2023-01-05" }, { date: "2025-04-06" }, 2000, 1500, 0],
          ["Form 1099-DIV", "Tax Year 2025"],
          ["Box 1a Total ordinary dividends", 50],
          ["Form 1099-INT", "Tax Year 2025"],
          ["Box 1 Interest income", 12.5],
        ],
      },
    ];
    for (const bytes of [makeXlsx(sheets), makeXls(sheets)]) {
      const result = await parseExcel1099(bytes, { broker: "Example Brokerage" });
      expect(result.capitalLots.map((lot) => [lot.description, lot.term, lot.covered])).toEqual([
        ["AAPL", "short", false],
        ["MSFT", "long", true],
      ]);
      expect(result.form1099Divs[0]?.box1aOrdinaryDividendsCents).toBe(5000);
      expect(result.form1099Ints[0]?.box1InterestCents).toBe(1250);
      expect(result.warnings).toEqual([]);
    }
  });

  it("does not treat real data rows or column header rows as section banners", async () => {
    const sheets: FixtureSheet[] = [
      {
        name: "1099-B",
        rows: [
          ["Security", "Date Acquired", "Date Sold", "Term", "Covered", "Proceeds", "Cost Basis", "Form 8949 Box"],
          ["Short-Term Covered Fund", { date: "2025-01-02" }, { date: "2025-03-04" }, "Short-Term", "Covered", 1000, 900, "B"],
        ],
      },
    ];
    for (const bytes of [makeXlsx(sheets), makeXls(sheets)]) {
      const result = await parseExcel1099(bytes, { broker: "Example Brokerage" });
      expect(result.capitalLots).toHaveLength(1);
      expect(result.capitalLots[0]).toMatchObject({
        description: "Short-Term Covered Fund",
        term: "short",
        covered: false,
        proceedsCents: 100000,
        costBasisCents: 90000,
      });
      expect(result.warnings).toEqual([]);
    }
  });

  it("Property: a single text row does not terminate an active lot block", async () => {
    await runAsyncProperty({
      name: "single text rows preserve active lots",
      runs: 16,
      baseSeed: 0x1245,
      generate: (rng) => rng.cents(100, 50000),
      check: async (proceeds) => {
        const sheets: FixtureSheet[] = [
          {
            name: "1099-B",
            rows: [LOT_HEADER, ["Continued"], ["AAPL", { date: "2025-01-02" }, { date: "2025-03-04" }, proceeds / 100, 50, 0]],
          },
        ];
        for (const bytes of [makeXlsx(sheets), makeXls(sheets)]) {
          const result = await parseExcel1099(bytes, { broker: "Example Brokerage" });
          expect(result.capitalLots).toHaveLength(1);
          expect(result.capitalLots[0]?.proceedsCents).toBe(proceeds);
        }
      },
    });
  });

  it("Property: multi-cell banners preserve lot, dividend, interest, and unsupported warnings across .xlsx and .xls", async () => {
    await runAsyncProperty({
      name: "excel multi-cell banner equivalence",
      runs: 32,
      baseSeed: 0x1099_c011,
      generate: (rng) => {
        const year = rng.int(2024, 2026);
        const yearCell: FixtureCell = rng.bool(0.5) ? `Tax Year ${year}` : year;
        const tag = rng.pick(UNSUPPORTED_TAGS);
        const proceeds = rng.cents(100, 50_000);
        const basis = rng.cents(100, 50_000);
        const dividend = rng.cents(100, 50_000);
        const interest = rng.cents(100, 50_000);
        const extraLabel = rng.pick(["Tax Year 2025", "Account 1234", "Client Copy"]);
        const useXls = rng.bool(0.5);
        return { yearCell, tag, proceeds, basis, dividend, interest, extraLabel, useXls };
      },
      check: async ({ yearCell, tag, proceeds, basis, dividend, interest, extraLabel, useXls }) => {
        const sheets: FixtureSheet[] = [
          {
            name: "Summary",
            rows: [
              ["Form 1099-DIV", yearCell],
              ["Box 1a Total ordinary dividends", dividend / 100],
              ["Short-Term Transactions", "Box B - Noncovered"],
              LOT_HEADER,
              ["AAPL", { date: "2025-01-02" }, { date: "2025-03-04" }, proceeds / 100, basis / 100, 0],
              ["Form 1099-INT", yearCell],
              ["Box 1 Interest income", interest / 100],
              [`Form 1099-${tag}`, extraLabel],
              ["Box 3 Other income", 300],
            ],
          },
        ];
        const bytes = useXls ? makeXls(sheets) : makeXlsx(sheets);
        const result = await parseExcel1099(bytes, { broker: "Example Brokerage" });
        expect(result.form1099Divs).toHaveLength(1);
        expect(result.form1099Divs[0]?.box1aOrdinaryDividendsCents).toBe(dividend);
        expect(result.form1099Ints).toHaveLength(1);
        expect(result.form1099Ints[0]?.box1InterestCents).toBe(interest);
        expect(result.capitalLots).toHaveLength(1);
        expect(result.capitalLots[0]).toMatchObject({
          description: "AAPL",
          term: "short",
          covered: false,
          proceedsCents: proceeds,
          costBasisCents: basis,
        });
        expect(result.warnings).toEqual([`Sheet 1 row 8: unsupported 1099-${tag} section ignored; enter manually if applicable`]);
      },
    });
  });

  it("reopens single-header 1099-B lot blocks across mid-table box banners without repeating headers", async () => {
    const sheets: FixtureSheet[] = [
      {
        name: "Summary",
        rows: [
          ["Short-Term Transactions", "Box B - Noncovered"],
          LOT_HEADER,
          ["AAPL", { date: "2025-01-02" }, { date: "2025-03-04" }, 1000, 900, 0],
          ["Long-Term Transactions", "Box D - Covered"],
          ["MSFT", { date: "2023-01-05" }, { date: "2025-04-06" }, 2000, 1500, 0],
          ["Short-Term Covered Transactions"],
          ["NVDA", { date: "2025-02-01" }, { date: "2025-05-01" }, 3000, 2500, 0],
          ["Form 1099-DIV", "Tax Year 2025"],
          ["Box 1a Total ordinary dividends", 45],
        ],
      },
    ];
    for (const bytes of [makeXlsx(sheets), makeXls(sheets)]) {
      const result = await parseExcel1099(bytes, { broker: "Example Brokerage" });
      expect(result.capitalLots.map((lot) => [lot.description, lot.source, lot.term, lot.covered, lot.proceedsCents])).toEqual([
        ["AAPL", "1099-b", "short", false, 100000],
        ["MSFT", "1099-b", "long", true, 200000],
        ["NVDA", "1099-b", "short", true, 300000],
      ]);
      expect(result.form1099Divs[0]?.box1aOrdinaryDividendsCents).toBe(4500);
      expect(result.warnings).toEqual([]);
    }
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
    for (const bytes of [makeXlsx(sheets), makeXls(sheets)]) {
      const result = await parseExcel1099(bytes, { broker: "Example Brokerage" });
      expect(result.capitalLots.map((lot) => [lot.description, lot.source, lot.term, lot.covered])).toEqual([
        ["AAPL", "1099-b", "short", false],
        ["GOOG", "1099-b", "long", false],
      ]);
      expect(result.warnings).toEqual([]);
    }
  });

  it("reopens single-header 1099-DA lot blocks across mid-table digital asset box banners", async () => {
    const sheets: FixtureSheet[] = [
      {
        name: "1099-DA",
        rows: [
          ["Short-Term Digital Assets", "Box G - Covered"],
          LOT_HEADER,
          ["BTC", { date: "2025-01-10" }, { date: "2025-03-10" }, 5000, 4200, 0],
          ["Short-Term Noncovered"],
          ["ETH", { date: "2025-02-10" }, { date: "2025-04-10" }, 3000, 2800, 0],
          ["Long-Term Digital Assets", "Box J - Covered"],
          ["SOL", { date: "2023-05-01" }, { date: "2025-06-01" }, 4000, 1500, 0],
          ["Long-Term Noncovered"],
          ["AVAX", { date: "2023-01-01" }, { date: "2025-07-01" }, 1200, 900, 0],
        ],
      },
    ];
    for (const bytes of [makeXlsx(sheets), makeXls(sheets)]) {
      const result = await parseExcel1099(bytes, { broker: "Example Exchange" });
      expect(result.capitalLots.map((lot) => [lot.description, lot.source, lot.term, lot.covered])).toEqual([
        ["BTC", "crypto", "short", true],
        ["ETH", "crypto", "short", false],
        ["SOL", "crypto", "long", true],
        ["AVAX", "crypto", "long", false],
      ]);
      expect(result.warnings).toEqual([]);
    }
  });

  it("reopens single-header lot blocks across mid-table 1099-B and 1099-DA form banners", async () => {
    const sheets: FixtureSheet[] = [
      {
        name: "Summary",
        rows: [
          ["Form 1099-B", "Short-Term Box B - Noncovered"],
          LOT_HEADER,
          ["AAPL", { date: "2025-01-02" }, { date: "2025-03-04" }, 1000, 900, 0],
          ["Form 1099-DA", "Box G - Covered"],
          ["BTC", { date: "2025-01-10" }, { date: "2025-03-10" }, 5000, 4200, 0],
          ["Form 1099-B", "Long-Term Box D - Covered"],
          ["MSFT", { date: "2023-01-05" }, { date: "2025-04-06" }, 2000, 1500, 0],
          ["Form 1099-INT", "Tax Year 2025"],
          ["Box 1 Interest income", 25],
        ],
      },
    ];
    for (const bytes of [makeXlsx(sheets), makeXls(sheets)]) {
      const result = await parseExcel1099(bytes, { broker: "Example Brokerage" });
      expect(result.capitalLots.map((lot) => [lot.description, lot.source, lot.term, lot.covered])).toEqual([
        ["AAPL", "1099-b", "short", false],
        ["BTC", "crypto", "short", true],
        ["MSFT", "1099-b", "long", true],
      ]);
      expect(result.form1099Ints[0]?.box1InterestCents).toBe(2500);
      expect(result.warnings).toEqual([]);
    }
  });

  it("handles repeated identical headers and changed headers after a mid-table box banner", async () => {
    const changedHeader = ["Description", "Date Sold", "Date Acquired", "Cost Basis", "Proceeds"];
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
          changedHeader,
          ["VTI", { date: "2025-08-01" }, { date: "2023-01-15" }, 1800, 2400],
        ],
      },
    ];
    for (const bytes of [makeXlsx(sheets), makeXls(sheets)]) {
      const result = await parseExcel1099(bytes, { broker: "Example Brokerage" });
      expect(result.capitalLots.map((lot) => [lot.description, lot.term, lot.covered, lot.proceedsCents, lot.costBasisCents])).toEqual([
        ["AAPL", "short", true, 100000, 80000],
        ["MSFT", "short", false, 150000, 120000],
        ["VTI", "long", true, 240000, 180000],
      ]);
      expect(result.warnings).toEqual([]);
    }
  });

  it("Property: single-header 1099-B and 1099-DA sheets with mid-table box banners parse every section under the right box", async () => {
    type BoxSpec = { readonly banner: readonly string[]; readonly term: "short" | "long"; readonly covered: boolean };
    const B_SPECS: readonly BoxSpec[] = [
      { banner: ["Short-Term Transactions", "Box A - Covered"], term: "short", covered: true },
      { banner: ["Short-Term Transactions", "Box B - Noncovered"], term: "short", covered: false },
      { banner: ["Long-Term Transactions", "Box D - Covered"], term: "long", covered: true },
      { banner: ["Long-Term Noncovered"], term: "long", covered: false },
    ];
    const DA_SPECS: readonly BoxSpec[] = [
      { banner: ["Short-Term Digital Assets", "Box G - Covered"], term: "short", covered: true },
      { banner: ["Short-Term Noncovered"], term: "short", covered: false },
      { banner: ["Long-Term Digital Assets", "Box J - Covered"], term: "long", covered: true },
      { banner: ["Long-Term Noncovered"], term: "long", covered: false },
    ];
    const CHANGED_HEADER = ["Description", "Date Sold", "Date Acquired", "Cost Basis", "Proceeds"];

    await runAsyncProperty({
      name: "single-header mid-table box banner preservation",
      runs: 32,
      baseSeed: 0x8949_b011,
      generate: (rng) => {
        const isDa = rng.bool(0.5);
        const headerFirst = rng.bool(0.5);
        const sectionCount = rng.int(2, 4);
        const specs = isDa ? DA_SPECS : B_SPECS;
        const sections = Array.from({ length: sectionCount }, (_, idx) => {
          const spec = rng.pick(specs);
          const headerMode = idx === 0 ? "none" : rng.pick(["none", "none", "repeat", "changed"] as const);
          const proceeds = rng.cents(100, 50_000);
          const basis = rng.cents(100, 50_000);
          return { spec, headerMode, proceeds, basis, symbol: `SYM${idx + 1}` };
        });
        const useXls = rng.bool(0.5);
        return { isDa, headerFirst, sections, useXls };
      },
      check: async ({ isDa, headerFirst, sections, useXls }) => {
        const rows: FixtureCell[][] = [];
        let activeChanged = false;
        if (headerFirst) rows.push(LOT_HEADER);
        for (let i = 0; i < sections.length; i++) {
          const sec = sections[i];
          if (!sec) continue;
          rows.push([...sec.spec.banner]);
          if (i === 0 && !headerFirst) {
            rows.push(LOT_HEADER);
            activeChanged = false;
          } else if (sec.headerMode === "repeat") {
            rows.push(activeChanged ? CHANGED_HEADER : LOT_HEADER);
          } else if (sec.headerMode === "changed") {
            activeChanged = !activeChanged;
            rows.push(activeChanged ? CHANGED_HEADER : LOT_HEADER);
          }
          const acquired = sec.spec.term === "short" ? "2025-01-15" : "2023-01-15";
          const sold = "2025-06-15";
          if (activeChanged) {
            rows.push([sec.symbol, { date: sold }, { date: acquired }, sec.basis / 100, sec.proceeds / 100]);
          } else {
            rows.push([sec.symbol, { date: acquired }, { date: sold }, sec.proceeds / 100, sec.basis / 100, 0]);
          }
        }
        const sheets: FixtureSheet[] = [{ name: isDa ? "1099-DA" : "1099-B", rows }];
        const bytes = useXls ? makeXls(sheets) : makeXlsx(sheets);
        const result = await parseExcel1099(bytes, { broker: "Example Brokerage" });
        const expected = sections.map((sec) => [
          sec.symbol,
          isDa ? "crypto" : "1099-b",
          sec.spec.term,
          sec.spec.covered,
          sec.proceeds,
          sec.basis,
        ]);
        expect(
          result.capitalLots.map((lot) => [lot.description, lot.source, lot.term, lot.covered, lot.proceedsCents, lot.costBasisCents]),
        ).toEqual(expected);
        expect(result.warnings).toEqual([]);
      },
    });
  });
});
