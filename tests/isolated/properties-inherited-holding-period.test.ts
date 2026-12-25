import { describe, expect, it } from "vitest";
import { parseCapitalCsv, parseCapitalRows } from "../../src/parsers/broker-csv.js";
import { parseExcel1099 } from "../../src/parsers/excel.js";
import { parseTxf } from "../../src/parsers/txf.js";
import { capitalDateWarnings } from "../../src/tax/capital-warnings.js";
import { inferHoldingPeriod } from "../../src/tax/holding-period.js";
import { type FixtureSheet, makeXlsx } from "../helpers/excel-fixtures.js";
import { txfFile, txfRecord } from "../helpers/import-fixtures.js";
import { runProperty } from "../helpers/property-harness.js";

describe("inherited lot holding-period inference (IRC 1223(9))", () => {
  it("infers long term for INHERITED regardless of casing, padding, or sale date while leaving VARIOUS and invalid dates undefined", () => {
    for (const acquired of ["INHERITED", "Inherited", "inherited", " INHERITED ", "\tInherited\n"]) {
      expect(inferHoldingPeriod(acquired, "2025-06-15")).toBe("long");
      expect(inferHoldingPeriod(acquired, "06/15/2025")).toBe("long");
      expect(inferHoldingPeriod(acquired, "")).toBe("long");
      expect(inferHoldingPeriod(acquired, "not-a-date")).toBe("long");
    }

    for (const acquired of ["VARIOUS", "Various", " UNKNOWN ", "", "not-a-date", "INHERITED 2020"]) {
      expect(inferHoldingPeriod(acquired, "2025-06-15")).toBeUndefined();
    }
  });

  it("classifies INHERITED lots as long term across parseCapitalCsv, parseCapitalRows, and Excel without unknown-term warnings", async () => {
    const header = ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Covered"];
    const rows = [
      header,
      ["VTI", "INHERITED", "2025-06-15", "1500.00", "1000.00", "No"],
      ["VXUS", " Inherited ", "06/20/2025", "2000.00", "1800.00", "No"],
      ["BND", "VARIOUS", "2025-06-15", "500.00", "450.00", "No"],
    ];
    const csv = rows.map((row) => row.join(",")).join("\n");
    const sheet: FixtureSheet = { name: "Inherited", rows };

    const fromCsv = parseCapitalCsv(csv, "Fidelity", "lots.csv");
    const fromRows = parseCapitalRows(rows, "Fidelity", "lots.csv");
    const fromXlsx = await parseExcel1099(makeXlsx([sheet]), { broker: "Fidelity" });

    for (const result of [fromCsv, fromRows, fromXlsx]) {
      expect(result.capitalLots.map((lot) => [lot.description, lot.term, lot.dateAcquired])).toEqual([
        ["VTI", "long", "INHERITED"],
        ["VXUS", "long", "Inherited"],
        ["BND", "short", "VARIOUS"],
      ]);
      expect(result.warnings.filter((w) => w.includes("unknown holding period"))).toHaveLength(1);
      expect(result.warnings.some((w) => w.includes("invalid acquired date"))).toBe(false);
    }
  });

  it("preserves explicit boxTerm, explicitTerm, and invalid sale-date warnings for INHERITED lots", () => {
    const explicitCsv = [
      "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Form 8949 Box,Term",
      "BOX_SHORT,INHERITED,2025-06-15,100.00,80.00,A,",
      "TERM_SHORT,INHERITED,2025-06-15,100.00,80.00,,Short-term",
      "BAD_SOLD,INHERITED,not-a-date,100.00,80.00,,",
    ].join("\n");

    const parsed = parseCapitalCsv(explicitCsv, "Broker", "explicit.csv");
    expect(parsed.capitalLots.map((lot) => [lot.description, lot.term])).toEqual([
      ["BOX_SHORT", "short"],
      ["TERM_SHORT", "short"],
      ["BAD_SOLD", "long"],
    ]);
    expect(parsed.warnings.some((w) => w.includes("invalid acquired date"))).toBe(false);
    expect(parsed.warnings.some((w) => w.includes("invalid sold date"))).toBe(true);

    const dateWarnings = capitalDateWarnings(parsed.capitalLots[2]!);
    expect(dateWarnings.map((w) => w.code)).toEqual(["CAPITAL_LOT_INVALID_DATE"]);
    expect(dateWarnings[0]?.message).toContain("invalid sold date");
  });

  it("classifies INHERITED lots as long term for term-less TXF codes while preserving explicit TXF term codes and VARIOUS fallback", () => {
    const records = [
      txfRecord(673, ["PFund 673", "DINHERITED", "D06/15/2025", "$100.00", "$150.00", "$0.00"]),
      txfRecord(682, ["PFund 682", "D Inherited ", "D06/15/2025", "$100.00", "$150.00"]),
      txfRecord(715, ["PFund 715", "Dinherited", "D06/15/2025", "$100.00", "$150.00"]),
      txfRecord(716, ["PFund 716", "DINHERITED", "D", "$100.00", "$150.00"]),
      txfRecord(321, ["PExplicit ST", "DINHERITED", "D06/15/2025", "$100.00", "$150.00"]),
      txfRecord(711, ["PExplicit ST NC", "DINHERITED", "D06/15/2025", "$100.00", "$150.00"]),
      txfRecord(712, ["PExplicit ST Unrep", "DINHERITED", "D06/15/2025", "$100.00", "$150.00"]),
      txfRecord(323, ["PExplicit LT", "DINHERITED", "D06/15/2025", "$100.00", "$150.00"]),
      txfRecord(713, ["PExplicit LT NC", "DINHERITED", "D06/15/2025", "$100.00", "$150.00"]),
      txfRecord(714, ["PExplicit LT Unrep", "DINHERITED", "D06/15/2025", "$100.00", "$150.00"]),
      txfRecord(673, ["PVarious Fallback", "DVARIOUS", "D06/15/2025", "$100.00", "$150.00"]),
    ];

    const result = parseTxf(txfFile(records));
    expect(result.capitalLots.map((lot) => [lot.description, lot.term])).toEqual([
      ["Fund 673", "long"],
      ["Fund 682", "long"],
      ["Fund 715", "long"],
      ["Fund 716", "long"],
      ["Explicit ST", "short"],
      ["Explicit ST NC", "short"],
      ["Explicit ST Unrep", "short"],
      ["Explicit LT", "long"],
      ["Explicit LT NC", "long"],
      ["Explicit LT Unrep", "long"],
      ["Various Fallback", "short"],
    ]);
    expect(result.warnings).toEqual(["TXF record 11 (N673): unknown holding period, uses short term"]);
  });

  it("satisfies the IRC 1223(9) property across random casing, whitespace, sale dates, and import formats", () => {
    const baseWord = "inherited";
    runProperty({
      name: "INHERITED always infers long term across inferHoldingPeriod, CSV, rows, and term-less TXF",
      runs: 40,
      baseSeed: 0x1223_0009,
      generate: (rng) => {
        const cased = baseWord
          .split("")
          .map((ch) => (rng.bool() ? ch.toUpperCase() : ch))
          .join("");
        const leftPad = " ".repeat(rng.int(0, 2));
        const rightPad = " ".repeat(rng.int(0, 2));
        const month = String(rng.int(1, 12)).padStart(2, "0");
        const day = String(rng.int(1, 28)).padStart(2, "0");
        const sold = rng.bool() ? `2025-${month}-${day}` : `${month}/${day}/2025`;
        const txfCode = rng.pick([673, 682, 715, 716] as const);
        return { acquired: `${leftPad}${cased}${rightPad}`, sold, txfCode };
      },
      check: ({ acquired, sold, txfCode }) => {
        expect(inferHoldingPeriod(acquired, sold)).toBe("long");
        const rows = [
          ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Covered"],
          ["PROP", acquired, sold, "250.00", "200.00", "No"],
        ];
        const fromRows = parseCapitalRows(rows, "Broker", "prop.csv");
        expect(fromRows.capitalLots[0]?.term).toBe("long");
        expect(fromRows.warnings).toEqual([]);

        const fromTxf = parseTxf(txfFile([txfRecord(txfCode, ["PPROP", `D${acquired}`, `D${sold}`, "$200.00", "$250.00"])]));
        expect(fromTxf.capitalLots[0]?.term).toBe("long");
        expect(fromTxf.warnings).toEqual([]);
      },
    });
  });
});
