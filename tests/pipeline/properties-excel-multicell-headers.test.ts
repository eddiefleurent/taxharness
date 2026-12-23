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
});
