import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseMoneyCents } from "../../src/parsers/amount.js";
import { cellText, parseExcel1099 } from "../../src/parsers/excel.js";
import type { IncomeIdentity } from "../../src/parsers/income-identity.js";
import { type FixtureSheet, makeXls, makeXlsx } from "../helpers/excel-fixtures.js";
import { makeZip } from "../helpers/import-fixtures.js";

const WORKBOOK_XML = `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="1099-DIV" sheetId="1" r:id="rId1"/></sheets></workbook>`;
const WORKBOOK_DA_XML = `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="1099-DA" sheetId="1" r:id="rId1"/></sheets></workbook>`;
const WORKBOOK_B_XML = `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="1099-B" sheetId="1" r:id="rId1"/></sheets></workbook>`;
const RELS_XML = `<?xml version="1.0" encoding="UTF-8"?><Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`;

function paddedRawXlsx(raw: string): Uint8Array<ArrayBuffer> {
  const sheet = `<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>1a</t></is></c><c r="B1" t="inlineStr"><is><t>Ordinary dividends</t></is></c><c r="C1"><v>${raw}</v></c></row></sheetData></worksheet>`;
  return makeZip([
    { name: "xl/workbook.xml", content: WORKBOOK_XML, method: 8 },
    { name: "xl/_rels/workbook.xml.rels", content: RELS_XML, method: 8 },
    { name: "xl/worksheets/sheet1.xml", content: sheet, method: 8 },
  ]);
}

function tinyQuantityDaXlsx(raw: string): Uint8Array<ArrayBuffer> {
  const sheet = `<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Asset</t></is></c><c r="B1" t="inlineStr"><is><t>Quantity</t></is></c><c r="C1" t="inlineStr"><is><t>Date Acquired</t></is></c><c r="D1" t="inlineStr"><is><t>Date Sold</t></is></c><c r="E1" t="inlineStr"><is><t>Proceeds</t></is></c><c r="F1" t="inlineStr"><is><t>Cost Basis</t></is></c><c r="G1" t="inlineStr"><is><t>Box</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>BTC</t></is></c><c r="B2"><v>${raw}</v></c><c r="C2" t="inlineStr"><is><t>01/02/2025</t></is></c><c r="D2" t="inlineStr"><is><t>03/04/2025</t></is></c><c r="E2"><v>1</v></c><c r="F2"><v>0.5</v></c><c r="G2" t="inlineStr"><is><t>G</t></is></c></row></sheetData></worksheet>`;
  return makeZip([
    { name: "xl/workbook.xml", content: WORKBOOK_DA_XML, method: 8 },
    { name: "xl/_rels/workbook.xml.rels", content: RELS_XML, method: 8 },
    { name: "xl/worksheets/sheet1.xml", content: sheet, method: 8 },
  ]);
}

function tinyQuantityAndProceedsBxlsx(raw: string): Uint8Array<ArrayBuffer> {
  const sheet = `<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Description</t></is></c><c r="B1" t="inlineStr"><is><t>Quantity</t></is></c><c r="C1" t="inlineStr"><is><t>Date Acquired</t></is></c><c r="D1" t="inlineStr"><is><t>Date Sold</t></is></c><c r="E1" t="inlineStr"><is><t>Proceeds</t></is></c><c r="F1" t="inlineStr"><is><t>Cost Basis</t></is></c><c r="G1" t="inlineStr"><is><t>Box</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>AAPL</t></is></c><c r="B2"><v>${raw}</v></c><c r="C2" t="inlineStr"><is><t>01/02/2025</t></is></c><c r="D2" t="inlineStr"><is><t>03/04/2025</t></is></c><c r="E2"><v>${raw}</v></c><c r="F2"><v>0.5</v></c><c r="G2" t="inlineStr"><is><t>A</t></is></c></row></sheetData></worksheet>`;
  return makeZip([
    { name: "xl/workbook.xml", content: WORKBOOK_B_XML, method: 8 },
    { name: "xl/_rels/workbook.xml.rels", content: RELS_XML, method: 8 },
    { name: "xl/worksheets/sheet1.xml", content: sheet, method: 8 },
  ]);
}

function dollarText(cents: number): string {
  const whole = Math.floor(cents / 100);
  const fraction = String(cents % 100).padStart(2, "0");
  return `${whole}.${fraction}`;
}

describe("Excel parser review-fix properties", () => {
  it("Property: padded decimal raw amounts import as exact cents instead of failing as fractional cents", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 99_999_999 }), fc.integer({ min: 1, max: 10 }), async (cents, extraZeros) => {
        const raw = `${dollarText(cents)}${"0".repeat(extraZeros)}`;
        const result = await parseExcel1099(paddedRawXlsx(raw), { broker: "Padded Bank" });
        expect(result.form1099Divs).toHaveLength(1);
        expect(result.form1099Divs[0]?.box1aOrdinaryDividendsCents).toBe(cents);
        expect(result.warnings).toEqual([]);
      }),
      { numRuns: 20 },
    );
  });

  it("Property: tiny floating rounding remainders become zero cents in cellText and lot imports", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: -999_999, max: 999_999 }).map((n) => n * 1e-15),
        async (value) => {
          const formatted = cellText({ kind: "number", value, date: false }, false);
          expect(formatted).not.toMatch(/[eE]/);
          expect(parseMoneyCents(formatted)).toBe(0);
          const sheets: FixtureSheet[] = [
            {
              name: "1099-B",
              rows: [
                ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Box"],
                ["AAPL", { date: "2025-01-02" }, { date: "2025-03-04" }, { formulaNumber: value }, 100, "A"],
              ],
            },
          ];
          for (const bytes of [makeXlsx(sheets), makeXls(sheets)]) {
            const result = await parseExcel1099(bytes, { broker: "Formula Broker" });
            expect(result.capitalLots).toHaveLength(1);
            expect(result.capitalLots[0]?.proceedsCents).toBe(0);
          }
        },
      ),
      { numRuns: 16 },
    );
  });

  it("Property: two state withholding rows in one block keep the first and warn on the second without failing import", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("div" as const, "int" as const),
        fc.integer({ min: 1, max: 50_000 }),
        fc.integer({ min: 1, max: 50_000 }),
        fc.boolean(),
        async (form, baseCents, firstStateCents, useXls) => {
          const isDiv = form === "div";
          const sheets: FixtureSheet[] = [
            {
              name: isDiv ? "1099-DIV" : "1099-INT",
              rows: [
                ["Payer", "Dual State Broker"],
                [isDiv ? "Ordinary Dividends" : "Interest Income", (baseCents + firstStateCents) / 100],
                ["CA State tax withheld", firstStateCents / 100],
                ["NY State tax withheld", 12.34],
              ],
            },
          ];
          const bytes = useXls ? makeXls(sheets) : makeXlsx(sheets);
          const result = await parseExcel1099(bytes);
          const records = isDiv ? result.form1099Divs : result.form1099Ints;
          expect(records).toHaveLength(1);
          if (isDiv) expect(result.form1099Divs[0]?.box16StateWithholdingCents).toBe(firstStateCents);
          else expect(result.form1099Ints[0]?.box17StateWithholdingCents).toBe(firstStateCents);
          expect(result.warnings).toEqual([`Sheet 1 row 4: unsupported 1099-${form.toUpperCase()} box requires review`]);
        },
      ),
      { numRuns: 16 },
    );
  });

  it("Property: an unrecognized fee row blocks account identity regardless of whether it precedes or follows the dividend row", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.integer({ min: 1, max: 50_000 }),
        fc.integer({ min: 1, max: 50_000 }),
        async (feeAbove, includeFee, useXls, dividendCents, feeCents) => {
          const metadata = [
            ["Payer", "Order Broker"],
            ["Account Number", "12345678"],
          ];
          const feeRow = ["Advisory Fee", feeCents / 100];
          const dividendRow = ["Ordinary Dividends", dividendCents / 100];
          const rows = includeFee
            ? [...metadata, ...(feeAbove ? [feeRow, dividendRow] : [dividendRow, feeRow])]
            : [...metadata, dividendRow];
          const identities = new WeakMap<object, IncomeIdentity>();
          const bytes = useXls ? makeXls([{ name: "1099-DIV", rows }]) : makeXlsx([{ name: "1099-DIV", rows }]);
          const result = await parseExcel1099(bytes, { incomeIdentities: identities });
          expect(result.form1099Divs).toHaveLength(1);
          const record = result.form1099Divs[0]!;
          expect(identities.has(record)).toBe(!includeFee);
          expect(result.warnings).toHaveLength(includeFee ? 1 : 0);
          if (includeFee) expect(result.warnings[0]).toContain("unrecognized 1099-DIV box requires review");
        },
      ),
      { numRuns: 16 },
    );
  });

  it("Property: colon and whitespace variants of Tax Year metadata rows never warn or suppress identity", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("Tax Year:", "Tax Year :", "Tax Year : ", "Tax Year  :"),
        fc.integer({ min: 1, max: 50_000 }),
        fc.boolean(),
        async (yearLabel, dividendCents, useXls) => {
          const sheets: FixtureSheet[] = [
            {
              name: "1099-DIV",
              rows: [
                ["Payer", "Metadata Broker"],
                ["Account Number", "87654321"],
                ["Ordinary Dividends", dividendCents / 100],
                [yearLabel, 2025],
              ],
            },
          ];
          const identities = new WeakMap<object, IncomeIdentity>();
          const bytes = useXls ? makeXls(sheets) : makeXlsx(sheets);
          const result = await parseExcel1099(bytes, { incomeIdentities: identities });
          expect(result.warnings).toEqual([]);
          expect(result.form1099Divs).toHaveLength(1);
          expect(result.form1099Divs[0]?.box1aOrdinaryDividendsCents).toBe(dividendCents);
          expect(identities.has(result.form1099Divs[0]!)).toBe(true);
        },
      ),
      { numRuns: 16 },
    );
  });

  it("Property: exact tiny 1099-DA quantity decimals survive cellText and spreadsheet import", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 999 }), async (units) => {
        const raw = `0.${String(units).padStart(12, "0")}`;
        const value = Number(raw);
        expect(cellText({ kind: "number", value, raw, date: false }, false)).toBe(raw);
        const result = await parseExcel1099(tinyQuantityDaXlsx(raw), { broker: "Quantity Broker" });
        expect(result.capitalLots).toHaveLength(1);
        expect(result.capitalLots[0]?.quantity).toBe(value);
      }),
      { numRuns: 16 },
    );
  });

  it("Property: tiny 1099-B proceeds cells round to zero cents while tiny quantities stay exact", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 999 }), async (units) => {
        const raw = `0.${String(units).padStart(12, "0")}`;
        const value = Number(raw);
        expect(cellText({ kind: "number", value, raw, date: false }, false)).toBe(raw);
        expect(cellText({ kind: "number", value, raw, date: false }, false, false)).toBe("0.00");
        const result = await parseExcel1099(tinyQuantityAndProceedsBxlsx(raw), { broker: "Tiny Proceeds Broker" });
        expect(result.capitalLots).toHaveLength(1);
        expect(result.capitalLots[0]?.quantity).toBe(value);
        expect(result.capitalLots[0]?.proceedsCents).toBe(0);
        expect(result.capitalLots[0]?.costBasisCents).toBe(50);
        expect(result.warnings).toEqual([]);
      }),
      { numRuns: 16 },
    );
  });

  it("Property: numeric TIN metadata rows above the first box never warn or withhold account identity", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 50_000 }),
        fc.integer({ min: 1, max: 99_999_999 }),
        fc.constantFrom("TIN", "TIN:", "TIN Number", "TIN No.", "TIN #"),
        fc.boolean(),
        async (dividendCents, tin, tinLabel, useXls) => {
          const sheets: FixtureSheet[] = [
            {
              name: "1099-DIV",
              rows: [
                ["Payer", "TIN Broker"],
                ["Account Number", "12345678"],
                [tinLabel, tin],
                ["Ordinary Dividends", dividendCents / 100],
              ],
            },
          ];
          const identities = new WeakMap<object, IncomeIdentity>();
          const bytes = useXls ? makeXls(sheets) : makeXlsx(sheets);
          const result = await parseExcel1099(bytes, { incomeIdentities: identities });
          expect(result.warnings).toEqual([]);
          expect(result.form1099Divs).toHaveLength(1);
          expect(result.form1099Divs[0]?.box1aOrdinaryDividendsCents).toBe(dividendCents);
          expect(identities.has(result.form1099Divs[0]!)).toBe(true);
        },
      ),
      { numRuns: 16 },
    );
  });

  it("Property: adjacent payer column headings never become the payer while real payer values still do", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("Payer's TIN", "Payer's Name", "Payer's ID", "Recipient's TIN", "Account Number", "Tax Year"),
        fc.integer({ min: 1, max: 50_000 }),
        fc.boolean(),
        async (heading, dividendCents, useXls) => {
          const headingSheets: FixtureSheet[] = [
            {
              name: "1099-DIV",
              rows: [
                ["Payer's Name", heading],
                ["Tax Year", 2025],
                ["Ordinary Dividends", dividendCents / 100],
              ],
            },
          ];
          const headingBytes = useXls ? makeXls(headingSheets) : makeXlsx(headingSheets);
          const headingResult = await parseExcel1099(headingBytes);
          expect(headingResult.form1099Divs[0]?.payer).toBe("Brokerage");

          const valueSheets: FixtureSheet[] = [
            {
              name: "1099-DIV",
              rows: [
                ["Payer's Name", "Real Brokerage LLC"],
                ["Ordinary Dividends", dividendCents / 100],
              ],
            },
          ];
          const valueBytes = useXls ? makeXls(valueSheets) : makeXlsx(valueSheets);
          const valueResult = await parseExcel1099(valueBytes);
          expect(valueResult.form1099Divs[0]?.payer).toBe("Real Brokerage LLC");
        },
      ),
      { numRuns: 16 },
    );
  });
});
