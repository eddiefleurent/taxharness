import { describe, expect, it } from "vitest";
import { parseCapitalCsv, parseExcel1099 } from "../../src/parsers/index.js";
import { form8949Box } from "../../src/tax/form-8949-boxes.js";
import { makeXlsx } from "../helpers/excel-fixtures.js";
import { dollarText, runAsyncProperty } from "../helpers/property-harness.js";

const q = (cell: string): string => `"${cell.replaceAll('"', '""')}"`;

describe("Noncovered column coverage parsing properties", () => {
  it("routes semantic labels and boolean flags in Noncovered columns to exact Form 8949 boxes across 1099-B/1099-DA CSV and XLSX", async () => {
    const noncoveredHeaders = [
      "Noncovered",
      "Noncovered Security",
      "5 Noncovered Security",
      "5 Noncovered",
      "Noncovered Lot",
      "Is Noncovered",
    ] as const;
    const tokenSpecs = [
      { raw: "Noncovered", covered: false },
      { raw: "Not Reported", covered: false },
      { raw: "Basis Not Reported to IRS", covered: false },
      { raw: "Unknown", covered: false },
      { raw: "Not Available", covered: false },
      { raw: "Yes", covered: false },
      { raw: "Y", covered: false },
      { raw: "True", covered: false },
      { raw: "1", covered: false },
      { raw: "Covered", covered: true },
      { raw: "Reported", covered: true },
      { raw: "Basis Reported to IRS", covered: true },
      { raw: "No", covered: true },
      { raw: "N", covered: true },
      { raw: "False", covered: true },
      { raw: "0", covered: true },
    ] as const;

    await runAsyncProperty({
      name: "Noncovered column semantic vs boolean coverage parity",
      runs: 80,
      baseSeed: 0x58_31_0005,
      generate: (rng) => ({
        header: rng.pick(noncoveredHeaders),
        spec: rng.pick(tokenSpecs),
        isLong: rng.bool(),
        isCrypto: rng.bool(),
        proceeds: rng.cents(100, 25_000),
        basis: rng.cents(100, 25_000),
      }),
      check: async ({ header, spec, isLong, isCrypto, proceeds, basis }) => {
        const acquired = isLong ? "2023-01-10" : "2025-01-10";
        const sold = "2025-07-15";
        const expectedBox = isCrypto
          ? spec.covered
            ? isLong
              ? "J"
              : "G"
            : isLong
              ? "K"
              : "H"
          : spec.covered
            ? isLong
              ? "D"
              : "A"
            : isLong
              ? "E"
              : "B";

        const headers = isCrypto
          ? ["Asset", "1d Date Acquired", "1e Date Sold", "1f Proceeds", "1g Cost or Other Basis", header]
          : ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", header];
        const row = ["LOT-X", acquired, sold, dollarText(proceeds, false), dollarText(basis, false), spec.raw];
        const csv = `${headers.map(q).join(",")}\n${row.map(q).join(",")}`;
        const parsedCsv = parseCapitalCsv(csv, "Test Broker", isCrypto ? "da.csv" : "b.csv");
        expect(parsedCsv.warnings).toEqual([]);
        expect(parsedCsv.capitalLots).toHaveLength(1);
        const csvLot = parsedCsv.capitalLots[0];
        expect(csvLot?.covered).toBe(spec.covered);
        expect(csvLot ? form8949Box(csvLot) : undefined).toBe(expectedBox);

        const xlsx = makeXlsx([
          { name: isCrypto ? "1099-DA" : "1099-B", rows: [headers, ["LOT-X", acquired, sold, proceeds / 100, basis / 100, spec.raw]] },
        ]);
        const parsedXlsx = await parseExcel1099(xlsx, { broker: "Test Broker" });
        expect(parsedXlsx.warnings).toEqual([]);
        expect(parsedXlsx.capitalLots).toHaveLength(1);
        const xlsxLot = parsedXlsx.capitalLots[0];
        expect(xlsxLot?.covered).toBe(spec.covered);
        expect(xlsxLot ? form8949Box(xlsxLot) : undefined).toBe(expectedBox);
      },
    });
  });

  it("preserves box/Covered precedence, missing-basis noncovered override, blank defaults, and unknown-coverage warnings", () => {
    const csv = [
      "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Box,Covered,Noncovered",
      "BOX-WINS,01/02/2025,06/02/2025,1000.00,800.00,A,,Noncovered",
      "COV-WINS,01/02/2025,06/02/2025,1000.00,800.00,,Covered,Noncovered",
      "NO-BASIS,01/02/2025,06/02/2025,1000.00,,,,Covered",
      "NOT-AVAIL,01/02/2025,06/02/2025,1000.00,800.00,,,Not Available",
      "UNKNOWN-TXT,01/02/2025,06/02/2025,1000.00,800.00,,,UnrecognizedValue",
    ].join("\n");
    const parsed = parseCapitalCsv(csv, "Example Brokerage", "precedence.csv");
    expect(parsed.capitalLots.map((lot) => [lot.description, lot.covered, form8949Box(lot)])).toEqual([
      ["BOX-WINS", true, "A"],
      ["COV-WINS", true, "A"],
      ["NO-BASIS", false, "B"],
      ["NOT-AVAIL", false, "B"],
      ["UNKNOWN-TXT", false, "B"],
    ]);
    expect(parsed.warnings.filter((w) => w.includes("unknown coverage, uses noncovered"))).toHaveLength(1);
  });
});
