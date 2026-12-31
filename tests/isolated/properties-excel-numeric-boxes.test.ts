import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseExcel1099 } from "../../src/parsers/excel.js";
import { type FixtureCell, type FixtureSheet, makeXls, makeXlsx } from "../helpers/excel-fixtures.js";

const centsArb = fc.integer({ min: 0, max: 500_000 });
const nonzeroCentsArb = fc.integer({ min: 1, max: 500_000 });

function boxCell(box: number, asString: boolean, padSpaces: boolean): FixtureCell {
  if (!asString) return box;
  return padSpaces ? ` ${box} ` : String(box);
}

function makeIncomeRow(
  box: FixtureCell,
  desc: string | undefined,
  amountCents: number,
  spacerBeforeDesc: boolean,
  spacerBeforeAmount: boolean,
): FixtureCell[] {
  const row: FixtureCell[] = [box];
  if (desc !== undefined) {
    if (spacerBeforeDesc) row.push("");
    row.push(desc);
  }
  if (spacerBeforeAmount) row.push("");
  row.push(amountCents / 100);
  return row;
}

describe("Excel numeric box identifier properties", () => {
  it("preserves exact cent amounts across 2-column and 3-column 1099-DIV numeric box layouts", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          box1a: centsArb,
          box4: centsArb,
          box5: centsArb,
          box7: centsArb,
          box12: centsArb,
          box13: centsArb,
          asString: fc.boolean(),
          padSpaces: fc.boolean(),
          withDesc: fc.boolean(),
          spacerBeforeDesc: fc.boolean(),
          spacerBeforeAmount: fc.boolean(),
          useXls: fc.boolean(),
        }),
        async (g) => {
          const rows: FixtureCell[][] = [
            ["Tax Year", 2025],
            makeIncomeRow("1a", g.withDesc ? "Ord" : undefined, g.box1a, g.spacerBeforeDesc, g.spacerBeforeAmount),
            makeIncomeRow(
              boxCell(4, g.asString, g.padSpaces),
              g.withDesc ? "WH" : undefined,
              g.box4,
              g.spacerBeforeDesc,
              g.spacerBeforeAmount,
            ),
            makeIncomeRow(
              boxCell(5, g.asString, g.padSpaces),
              g.withDesc ? "199A" : undefined,
              g.box5,
              g.spacerBeforeDesc,
              g.spacerBeforeAmount,
            ),
            makeIncomeRow(
              boxCell(7, g.asString, g.padSpaces),
              g.withDesc ? "FT" : undefined,
              g.box7,
              g.spacerBeforeDesc,
              g.spacerBeforeAmount,
            ),
            makeIncomeRow(
              boxCell(12, g.asString, g.padSpaces),
              g.withDesc ? "Ex" : undefined,
              g.box12,
              g.spacerBeforeDesc,
              g.spacerBeforeAmount,
            ),
            makeIncomeRow(
              boxCell(13, g.asString, g.padSpaces),
              g.withDesc ? "PAB" : undefined,
              g.box13,
              g.spacerBeforeDesc,
              g.spacerBeforeAmount,
            ),
          ];
          const bytes = g.useXls ? makeXls([{ name: "1099-DIV", rows }]) : makeXlsx([{ name: "1099-DIV", rows }]);
          const result = await parseExcel1099(bytes, { broker: "Prop Bank" });
          expect(result.form1099Divs).toHaveLength(1);
          const div = result.form1099Divs[0];
          expect(div?.box1aOrdinaryDividendsCents).toBe(g.box1a);
          expect(div?.box4FedWithheldCents).toBe(g.box4);
          expect(div?.section199aDividendsCents).toBe(g.box5);
          expect(div?.box7ForeignTaxPaidCents).toBe(g.box7);
          expect(div?.exemptInterestDividendsCents).toBe(g.box12);
          expect(div?.box13SpecifiedPrivateActivityBondInterestCents).toBe(g.box13);
          expect(result.warnings).toEqual([]);
        },
      ),
      { numRuns: 30 },
    );
  });

  it("preserves exact 1099-INT numeric box amounts including Box 9 and emits a review warning iff Box 5 is nonzero", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          box1: centsArb,
          box3: centsArb,
          box4: centsArb,
          box5: fc.oneof(fc.constant(0), nonzeroCentsArb),
          box8: centsArb,
          box9: fc.oneof(fc.constant(0), nonzeroCentsArb),
          asString: fc.boolean(),
          withDesc: fc.boolean(),
          spacer: fc.boolean(),
          useXls: fc.boolean(),
        }),
        async (g) => {
          const rows: FixtureCell[][] = [
            makeIncomeRow(boxCell(1, g.asString, false), g.withDesc ? "Int" : undefined, g.box1, g.spacer, g.spacer),
            makeIncomeRow(boxCell(3, g.asString, false), g.withDesc ? "UST" : undefined, g.box3, g.spacer, g.spacer),
            makeIncomeRow(boxCell(4, g.asString, false), g.withDesc ? "WH" : undefined, g.box4, g.spacer, g.spacer),
            makeIncomeRow(boxCell(8, g.asString, false), g.withDesc ? "Exempt" : undefined, g.box8, g.spacer, g.spacer),
            makeIncomeRow(boxCell(9, g.asString, false), g.withDesc ? "PAB" : undefined, g.box9, g.spacer, g.spacer),
            makeIncomeRow(boxCell(5, g.asString, false), g.withDesc ? "InvExp" : undefined, g.box5, g.spacer, g.spacer),
          ];
          const bytes = g.useXls ? makeXls([{ name: "1099-INT", rows }]) : makeXlsx([{ name: "1099-INT", rows }]);
          const result = await parseExcel1099(bytes, { broker: "Prop Bank" });
          expect(result.form1099Ints).toHaveLength(1);
          const form = result.form1099Ints[0];
          expect(form?.box1InterestCents).toBe(g.box1);
          expect(form?.box3UsTreasuryInterestCents).toBe(g.box3);
          expect(form?.box4FedWithheldCents).toBe(g.box4);
          expect(form?.box8TaxExemptInterestCents).toBe(g.box8);
          expect(form?.box9PrivateActivityBondInterestCents).toBe(g.box9);
          expect(result.warnings).toEqual(g.box5 > 0 ? ["Sheet 1 row 6: unsupported 1099-INT box requires review"] : []);
        },
      ),
      { numRuns: 30 },
    );
  });

  it("parses 2-column and 3-column 1099-DIV / 1099-INT rows with numeric cells, string digits, concise descriptions, and box warnings", async () => {
    const sheets: FixtureSheet[] = [
      {
        name: "1099-DIV",
        rows: [
          ["Payer", "Example Bank"],
          ["Account Number", "99887766"],
          ["Tax Year", 2025],
          [2025, 999.99],
          [0, 12.34],
          [-4, 56.78],
          [4.5, 90.12],
          ["$4", 34.56],
          [4],
          ["1a", "Ordinary", 1500.25],
          ["1b", "Qualified", 1200],
          ["2a", "Cap gain", 30],
          [4, "Withholding", 45.1],
          ["5", "Sec 199A", 12.5],
          [7, "", "Foreign tax", "", 3.21],
          ["12", "Exempt", 87.65],
          [13, 4],
          ["Total", 2882.71],
        ],
      },
      {
        name: "1099-INT Concise 3-Col",
        rows: [
          ["Box", "Desc", "Amount"],
          [1, "Interest", 100.5],
          ["3", "Treasury", 40.25],
          [4, "Fed WH", 15],
          ["8", "Muni", 22.75],
          [9, "PAB", 18.5],
          [5, "Inv exp", 6.25],
          ["Box 18", "Other", 9.25],
          ["Box 19", "Zero other", 0],
        ],
      },
      {
        name: "1099-INT 2-Col",
        rows: [
          [1, 250],
          ["3", 75.5],
          [4, 10],
          ["8", "-"],
          [9, 0],
        ],
      },
    ];
    for (const bytes of [makeXlsx(sheets), makeXls(sheets)]) {
      const result = await parseExcel1099(bytes, { broker: "Example Bank" });
      expect(result.form1099Divs).toEqual([
        {
          id: "xls-div-1-10",
          payer: "Example Bank",
          box1aOrdinaryDividendsCents: 150025,
          box1bQualifiedDividendsCents: 120000,
          box2aCapitalGainDistCents: 3000,
          box4FedWithheldCents: 4510,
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
          payer: "Example Bank",
          box1InterestCents: 10050,
          box3UsTreasuryInterestCents: 4025,
          box4FedWithheldCents: 1500,
          box8TaxExemptInterestCents: 2275,
          box9PrivateActivityBondInterestCents: 1850,
        },
        {
          id: "xls-int-3-1",
          payer: "Example Bank",
          box1InterestCents: 25000,
          box3UsTreasuryInterestCents: 7550,
          box4FedWithheldCents: 1000,
          box8TaxExemptInterestCents: 0,
          box9PrivateActivityBondInterestCents: 0,
        },
      ]);
      expect(result.warnings).toEqual([
        "Sheet 2 row 7: unsupported 1099-INT box requires review",
        "Sheet 2 row 8: unrecognized 1099-INT box requires review",
      ]);
    }
  });
  it("populates all seven newly mapped boxes, box-less brokerage labels, and detected payer across .xlsx and .xls", async () => {
    const sheets: FixtureSheet[] = [
      {
        name: "1099-DIV",
        rows: [
          ["Payer", "Vanguard Brokerage"],
          ["Tax Year", 2025],
          ["Ordinary Dividends", 1200.5],
          ["Capital Gain Distributions", 300],
          ["Box 2b Unrecap. Sec. 1250 gain", 45.25],
          ["Box 2d Collectibles (28%) gain", 19.75],
          ["Box 3 Nondividend distributions", 80.1],
          ["Box 16 State tax withheld", "($12.34)"],
          ["Total", 1657.94],
        ],
      },
      {
        name: "1099-INT",
        rows: [
          ["Payer: TreasuryDirect Bank"],
          ["Account Number", "12345678"],
          ["Interest Income", 410.0],
          ["US Treasury Interest", 250],
          ["Box 6 Foreign tax paid", "($8.50)"],
          ["Box 9 Specified private activity bond interest", 33.4],
          ["Box 17 State tax withheld", 14.25],
        ],
      },
      {
        name: "1099-INT US Dotted",
        rows: [
          ["Payer's Name", "Fidelity Investments"],
          ["U.S. Treasury Interest", 125.75],
        ],
      },
    ];
    for (const bytes of [makeXlsx(sheets), makeXls(sheets)]) {
      const result = await parseExcel1099(bytes);
      expect(result.warnings).toEqual([]);
      expect(result.form1099Divs).toEqual([
        {
          id: "xls-div-1-3",
          payer: "Vanguard Brokerage",
          box1aOrdinaryDividendsCents: 120050,
          box1bQualifiedDividendsCents: 0,
          box2aCapitalGainDistCents: 30000,
          box2bUnrecap1250GainCents: 4525,
          box2dCollectiblesGainCents: 1975,
          box3NondividendDistributionsCents: 8010,
          box4FedWithheldCents: 0,
          section199aDividendsCents: 0,
          box7ForeignTaxPaidCents: 0,
          exemptInterestDividendsCents: 0,
          box13SpecifiedPrivateActivityBondInterestCents: 0,
          usTreasuryDividendCents: 0,
          box16StateWithholdingCents: 1234,
        },
      ]);
      expect(result.form1099Ints).toEqual([
        {
          id: "xls-int-2-3",
          payer: "TreasuryDirect Bank",
          box1InterestCents: 41000,
          box3UsTreasuryInterestCents: 25000,
          box4FedWithheldCents: 0,
          box6ForeignTaxPaidCents: 850,
          box8TaxExemptInterestCents: 0,
          box9PrivateActivityBondInterestCents: 3340,
          box17StateWithholdingCents: 1425,
        },
        {
          id: "xls-int-3-2",
          payer: "Fidelity Investments",
          box1InterestCents: 0,
          box3UsTreasuryInterestCents: 12575,
          box4FedWithheldCents: 0,
          box8TaxExemptInterestCents: 0,
        },
      ]);
    }
  });
});
