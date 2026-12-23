import { describe, expect, it } from "vitest";
import { parseCapitalCsv, parseCapitalRows } from "../../src/parsers/broker-csv.js";
import { parseExcel1099 } from "../../src/parsers/excel.js";
import { form8949Box } from "../../src/tax/form-8949-boxes.js";
import { type FixtureSheet, makeXls, makeXlsx } from "../helpers/excel-fixtures.js";
import { runProperty } from "../helpers/property-harness.js";

const HEADER = ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Covered", "Form 8949 Box"];
const PLACEHOLDERS = ["--", "N/A", "n/a", "none", "unknown", "not available", "—"] as const;

describe("property: optional Form 8949 box placeholders behave like blanks", () => {
  it("keeps semantic coverage labels and boolean flags alongside blank box placeholders", async () => {
    for (const column of ["Covered", "Noncovered"]) {
      const header = HEADER.map((name) => (name === "Covered" ? column : name));
      const rows = ["Unknown", "Not available", "Yes", "No"].map((label, i) => [
        `Asset ${i}`,
        "2025-01-02",
        "2025-03-04",
        100,
        80,
        label,
        i % 2 ? "--" : "N/A",
      ]);
      const sheet = [{ name: "1099-B", rows: [header, ...rows] }];
      const csv = parseCapitalCsv([header, ...rows].map((row) => row.join(",")).join("\n"), "Broker", "lots.csv");
      for (const result of [csv, await parseExcel1099(makeXlsx(sheet)), await parseExcel1099(makeXls(sheet))]) {
        expect(result.capitalLots.map(form8949Box).join("")).toBe(column === "Covered" ? "BBAB" : "BBBA");
      }
    }
  });

  it("normalizes CSV box and coverage placeholders to blank cells", () => {
    runProperty({
      name: "csv-8949-box-placeholders",
      runs: 40,
      baseSeed: 0x8949_0001,
      generate: (rng) => ({
        box: rng.pick(PLACEHOLDERS),
        covered: rng.pick(["--", "N/A", "n/a", "none", "—"]),
        proceeds: rng.cents(100, 100_000),
        basis: rng.cents(100, 100_000),
      }),
      check: ({ box, covered, proceeds, basis }) => {
        const fmt = (cents: number) => (cents / 100).toFixed(2);
        const csvFor = (boxCell: string, coveredCell: string) =>
          [HEADER.join(","), ["Asset", "2024-01-02", "2025-03-04", fmt(proceeds), fmt(basis), coveredCell, boxCell].join(",")].join("\n");
        const placeholder = parseCapitalCsv(csvFor(box, covered), "Broker", "lots.csv");
        const blank = parseCapitalCsv(csvFor("", ""), "Broker", "lots.csv");
        expect(placeholder.warnings).toEqual(blank.warnings);
        expect(placeholder.capitalLots).toEqual(blank.capitalLots);
        const rows = [HEADER, ["Asset", "2024-01-02", "2025-03-04", fmt(proceeds), fmt(basis), covered, box]];
        const rowPlaceholder = parseCapitalRows(rows, "Broker", "lots.csv");
        expect(rowPlaceholder.capitalLots).toEqual(blank.capitalLots);
      },
    });
  });

  it("normalizes XLSX and XLS box and coverage placeholders to blank cells", async () => {
    const values = ["--", "N/A"] as const;
    for (const box of values) {
      for (const covered of values) {
        const withPlaceholder: FixtureSheet[] = [
          { name: "1099-B", rows: [HEADER, ["Asset", { date: "2024-01-02" }, { date: "2025-03-04" }, 1000, 800, covered, box]] },
        ];
        const withBlank: FixtureSheet[] = [
          { name: "1099-B", rows: [HEADER, ["Asset", { date: "2024-01-02" }, { date: "2025-03-04" }, 1000, 800, "", ""]] },
        ];
        for (const [placeholderBytes, blankBytes] of [
          [makeXlsx(withPlaceholder), makeXlsx(withBlank)],
          [makeXls(withPlaceholder), makeXls(withBlank)],
        ] as const) {
          const placeholder = await parseExcel1099(placeholderBytes, { broker: "Broker" });
          const blank = await parseExcel1099(blankBytes, { broker: "Broker" });
          expect(placeholder.capitalLots).toEqual(blank.capitalLots);
          expect(placeholder.warnings).toEqual(blank.warnings);
        }
      }
    }
  });
});
