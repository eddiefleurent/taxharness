import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseExcel1099 } from "../../src/parsers/excel.js";
import type { IncomeIdentity } from "../../src/parsers/income-identity.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { type FixtureCell, type FixtureSheet, makeXls, makeXlsx } from "../helpers/excel-fixtures.js";

const STATE_CODES = ["CA", "NY", "MA", "IL", "NJ", "PA", "OR", "VA", "MD", "NC", "GA", "CO", "MN", "WI", "AZ"] as const;
const PLACEHOLDERS = ["-", "--", "N/A", "n/a", "None", "—"] as const;
const INVALID_STATES = ["California", "XX", "ZZ", "123", "USA", "CAL"] as const;

const stateCodeArb = fc.constantFrom(...STATE_CODES);
const centsArb = fc.integer({ min: 100, max: 500_000 });
const positiveWithholdingArb = fc.integer({ min: 100, max: 200_000 });

function buildStateRow(
  boxNum: number,
  layout: "two-col-num" | "two-col-box" | "two-col-label" | "three-col" | "three-col-spaced",
  value: FixtureCell,
): FixtureCell[] {
  switch (layout) {
    case "two-col-num":
      return [boxNum, value];
    case "two-col-box":
      return [`Box ${boxNum}`, value];
    case "two-col-label":
      return ["State", value];
    case "three-col":
      return [String(boxNum), "State", value];
    case "three-col-spaced":
      return [`Box ${boxNum}`, "", "State", "", value];
  }
}

function buildStateIdRow(
  boxNum: number,
  layout: "two-col-num" | "two-col-box" | "two-col-label" | "three-col",
  value: FixtureCell,
): FixtureCell[] {
  switch (layout) {
    case "two-col-num":
      return [boxNum, value];
    case "two-col-box":
      return [`Box ${boxNum}`, value];
    case "two-col-label":
      return ["State identification no.", value];
    case "three-col":
      return [String(boxNum), "State identification no.", value];
  }
}

describe("Excel 1099 state code and state ID box properties", () => {
  it("Property: parses 1099-DIV Box 14 and 1099-INT Box 15 state codes and ignores numeric or hyphenated state IDs across .xlsx and .xls", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          form: fc.constantFrom("div" as const, "int" as const),
          stateCode: stateCodeArb,
          lowercaseState: fc.boolean(),
          padState: fc.boolean(),
          stateLayout: fc.constantFrom(
            "two-col-num" as const,
            "two-col-box" as const,
            "two-col-label" as const,
            "three-col" as const,
            "three-col-spaced" as const,
          ),
          stateIdLayout: fc.constantFrom("two-col-num" as const, "two-col-box" as const, "two-col-label" as const, "three-col" as const),
          numericStateId: fc.boolean(),
          stateIdPartA: fc.integer({ min: 100, max: 999 }),
          stateIdPartB: fc.integer({ min: 100_000, max: 999_999 }),
          incomeCents: centsArb,
          withheldCents: positiveWithholdingArb,
          stateBeforeIncome: fc.boolean(),
          useXls: fc.boolean(),
        }),
        async (g) => {
          const isDiv = g.form === "div";
          const stateRaw = g.lowercaseState ? g.stateCode.toLowerCase() : g.stateCode;
          const stateCell = g.padState ? `  ${stateRaw}  ` : stateRaw;
          const stateIdCell: FixtureCell = g.numericStateId
            ? g.stateIdPartA * 1_000_000 + g.stateIdPartB
            : `${g.stateIdPartA}-${g.stateIdPartB}`;
          const incomeRowCells: FixtureCell[] = isDiv
            ? ["1a", "Ordinary dividends", (g.incomeCents + g.withheldCents) / 100]
            : ["1", "Interest income", (g.incomeCents + g.withheldCents) / 100];
          const stateRowCells = buildStateRow(isDiv ? 14 : 15, g.stateLayout, stateCell);
          const stateIdRowCells = buildStateIdRow(isDiv ? 15 : 16, g.stateIdLayout, stateIdCell);
          const withheldRowCells: FixtureCell[] = isDiv
            ? ["16", "State tax withheld", g.withheldCents / 100]
            : ["17", "State tax withheld", g.withheldCents / 100];
          const bodyRows = g.stateBeforeIncome
            ? [stateRowCells, stateIdRowCells, incomeRowCells, withheldRowCells]
            : [incomeRowCells, stateRowCells, stateIdRowCells, withheldRowCells];
          const sheets: FixtureSheet[] = [
            {
              name: isDiv ? "1099-DIV" : "1099-INT",
              rows: [["Payer", "State Box Brokerage"], ["Account Number", "98765432"], ...bodyRows],
            },
          ];
          const identities = new WeakMap<object, IncomeIdentity>();
          const bytes = g.useXls ? makeXls(sheets) : makeXlsx(sheets);
          const result = await parseExcel1099(bytes, { incomeIdentities: identities });
          expect(result.warnings).toEqual([]);
          const records = isDiv ? result.form1099Divs : result.form1099Ints;
          expect(records).toHaveLength(1);
          const record = records[0];
          expect(record?.state).toBe(g.stateCode);
          if (isDiv) {
            expect(result.form1099Divs[0]?.box16StateWithholdingCents).toBe(g.withheldCents);
          } else {
            expect(result.form1099Ints[0]?.box17StateWithholdingCents).toBe(g.withheldCents);
          }
          expect(record ? identities.has(record) : false).toBe(true);
        },
      ),
      { numRuns: 32 },
    );
  });

  it("Property: blank and placeholder state cells leave state undefined with no warnings and keep incomeIdentities", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("div" as const, "int" as const),
        fc.oneof(fc.constant(""), fc.constant("   "), fc.constantFrom(...PLACEHOLDERS)),
        fc.constantFrom("two-col-num" as const, "three-col" as const, "two-col-label" as const),
        centsArb,
        fc.boolean(),
        async (form, placeholder, layout, incomeCents, useXls) => {
          const isDiv = form === "div";
          const sheets: FixtureSheet[] = [
            {
              name: isDiv ? "1099-DIV" : "1099-INT",
              rows: [
                ["Payer", "Placeholder Bank"],
                ["Account Number", "11223344"],
                [isDiv ? "1a" : "1", incomeCents / 100],
                buildStateRow(isDiv ? 14 : 15, layout, placeholder),
              ],
            },
          ];
          const identities = new WeakMap<object, IncomeIdentity>();
          const bytes = useXls ? makeXls(sheets) : makeXlsx(sheets);
          const result = await parseExcel1099(bytes, { incomeIdentities: identities });
          expect(result.warnings).toEqual([]);
          const records = isDiv ? result.form1099Divs : result.form1099Ints;
          expect(records).toHaveLength(1);
          const record = records[0];
          expect(record?.state).toBeUndefined();
          expect(record ? identities.has(record) : false).toBe(true);
        },
      ),
      { numRuns: 24 },
    );
  });

  it("Property: conflicting dual state codes keep the first code, suppress incomeIdentities, and emit a review warning", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("div" as const, "int" as const),
        stateCodeArb,
        stateCodeArb,
        centsArb,
        fc.boolean(),
        async (form, firstState, secondState, incomeCents, useXls) => {
          fc.pre(firstState !== secondState);
          const isDiv = form === "div";
          const stateBox = isDiv ? 14 : 15;
          const sheets: FixtureSheet[] = [
            {
              name: isDiv ? "1099-DIV" : "1099-INT",
              rows: [
                ["Payer", "Multi State Bank"],
                ["Account Number", "44556677"],
                [isDiv ? "1a" : "1", incomeCents / 100],
                [stateBox, "State", firstState],
                [stateBox, "State", secondState],
              ],
            },
          ];
          const identities = new WeakMap<object, IncomeIdentity>();
          const bytes = useXls ? makeXls(sheets) : makeXlsx(sheets);
          const result = await parseExcel1099(bytes, { incomeIdentities: identities });
          const record = isDiv ? result.form1099Divs[0] : result.form1099Ints[0];
          expect(record?.state).toBe(firstState);
          expect(record ? identities.has(record) : true).toBe(false);
          expect(result.warnings).toHaveLength(1);
          expect(result.warnings[0]).toContain("review");
        },
      ),
      { numRuns: 20 },
    );
  });

  it("Property: invalid non-placeholder state cells leave state unset and emit a review warning", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("div" as const, "int" as const),
        fc.constantFrom(...INVALID_STATES),
        fc.constantFrom("two-col-num" as const, "three-col" as const, "two-col-label" as const),
        centsArb,
        fc.boolean(),
        async (form, badState, layout, incomeCents, useXls) => {
          const isDiv = form === "div";
          const sheets: FixtureSheet[] = [
            {
              name: isDiv ? "1099-DIV" : "1099-INT",
              rows: [
                ["Payer", "Invalid State Bank"],
                [isDiv ? "1a" : "1", incomeCents / 100],
                buildStateRow(isDiv ? 14 : 15, layout, badState),
              ],
            },
          ];
          const bytes = useXls ? makeXls(sheets) : makeXlsx(sheets);
          const result = await parseExcel1099(bytes);
          const records = isDiv ? result.form1099Divs : result.form1099Ints;
          expect(records).toHaveLength(1);
          const record = records[0];
          expect(record?.state).toBeUndefined();
          expect(result.warnings).toHaveLength(1);
          expect(result.warnings[0]).toContain("review");
        },
      ),
      { numRuns: 20 },
    );
  });

  it("Property: Excel-imported 1099-DIV and 1099-INT California withholding matches direct TY2025 calculateReturn oracle without FORM_1099_STATE_MISSING", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          divOrdinaryCents: fc.integer({ min: 500_000, max: 2_000_000 }),
          divWithheldCents: fc.integer({ min: 1_000, max: 100_000 }),
          intCents: fc.integer({ min: 500_000, max: 2_000_000 }),
          intWithheldCents: fc.integer({ min: 1_000, max: 100_000 }),
          useXls: fc.boolean(),
        }),
        async (g) => {
          const sheets: FixtureSheet[] = [
            {
              name: "1099-DIV",
              rows: [
                ["Payer", "Pacific Brokerage"],
                ["Account Number", "100200300"],
                ["1a", "Ordinary dividends", g.divOrdinaryCents / 100],
                ["14", "State", "CA"],
                ["15", "State identification no.", "800-123456"],
                ["16", "State tax withheld", g.divWithheldCents / 100],
              ],
            },
            {
              name: "1099-INT",
              rows: [
                ["Payer", "Pacific Bank"],
                ["Account Number", "400500600"],
                ["1", "Interest income", g.intCents / 100],
                ["15", "CA"],
                ["16", 800987654],
                ["17", "State tax withheld", g.intWithheldCents / 100],
              ],
            },
          ];
          const identities = new WeakMap<object, IncomeIdentity>();
          const bytes = g.useXls ? makeXls(sheets) : makeXlsx(sheets);
          const imported = await parseExcel1099(bytes, { incomeIdentities: identities });
          expect(imported.warnings).toEqual([]);
          expect(imported.form1099Divs).toHaveLength(1);
          expect(imported.form1099Ints).toHaveLength(1);
          expect(identities.has(imported.form1099Divs[0]!)).toBe(true);
          expect(identities.has(imported.form1099Ints[0]!)).toBe(true);

          const importedInput: TaxReturnInputDraft = {
            taxYear: 2025,
            filingStatus: "single",
            state: "CA",
            form1099Divs: imported.form1099Divs,
            form1099Ints: imported.form1099Ints,
          };
          const oracleInput: TaxReturnInputDraft = {
            taxYear: 2025,
            filingStatus: "single",
            state: "CA",
            form1099Divs: [
              {
                id: "oracle-div-1",
                payer: "Pacific Brokerage",
                box1aOrdinaryDividendsCents: g.divOrdinaryCents,
                box16StateWithholdingCents: g.divWithheldCents,
                state: "CA",
              },
            ],
            form1099Ints: [
              {
                id: "oracle-int-1",
                payer: "Pacific Bank",
                box1InterestCents: g.intCents,
                box17StateWithholdingCents: g.intWithheldCents,
                state: "CA",
              },
            ],
          };

          const importedResult = calculateReturn(importedInput);
          const oracleResult = calculateReturn(oracleInput);
          expect(importedResult.state?.withholdingCents).toBe(g.divWithheldCents + g.intWithheldCents);
          expect(importedResult.state?.withholdingCents).toBe(oracleResult.state?.withholdingCents);
          expect(importedResult.state?.refundCents).toBe(oracleResult.state?.refundCents);
          expect(importedResult.state?.amountOwedCents).toBe(oracleResult.state?.amountOwedCents);
          expect(importedResult.warnings.some((w) => w.code === "FORM_1099_STATE_MISSING")).toBe(false);
        },
      ),
      { numRuns: 16 },
    );
  });

  it("Property: non-numeric values on monetary, unsupported, and prose rows do not weaken monetary validation", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("div" as const, "int" as const),
        stateCodeArb,
        fc.constantFrom("CA", "TBD", "800-123456", "not-money", "abc"),
        centsArb,
        fc.boolean(),
        async (form, stateCode, nonNumericText, incomeCents, useXls) => {
          const isDiv = form === "div";
          const mixedSheets: FixtureSheet[] = [
            {
              name: isDiv ? "1099-DIV" : "1099-INT",
              rows: [
                ["Payer", "Validation Bank"],
                ["Account Number", "55667788"],
                [isDiv ? "1a" : "1", incomeCents / 100],
                isDiv ? ["1b", "Qualified dividends", nonNumericText] : ["2", "Early withdrawal penalty", nonNumericText],
                isDiv ? ["2c", "Section 1202 gain", nonNumericText] : ["5", "Investment expenses", nonNumericText],
                ["Broker Note", nonNumericText],
                [isDiv ? "14" : "15", "State", stateCode],
                [isDiv ? "15" : "16", "State identification no.", "800-123456"],
              ],
            },
          ];
          const cleanSheets: FixtureSheet[] = [
            {
              name: isDiv ? "1099-DIV" : "1099-INT",
              rows: [
                ["Payer", "Validation Bank"],
                ["Account Number", "55667788"],
                [isDiv ? "1a" : "1", incomeCents / 100],
                [isDiv ? "14" : "15", "State", stateCode],
                [isDiv ? "15" : "16", "State identification no.", "800-123456"],
              ],
            },
          ];
          const identities = new WeakMap<object, IncomeIdentity>();
          const mixedBytes = useXls ? makeXls(mixedSheets) : makeXlsx(mixedSheets);
          const cleanBytes = useXls ? makeXls(cleanSheets) : makeXlsx(cleanSheets);
          const mixedResult = await parseExcel1099(mixedBytes, { incomeIdentities: identities });
          const cleanResult = await parseExcel1099(cleanBytes);
          expect(mixedResult.warnings).toEqual([]);
          if (isDiv) {
            expect(mixedResult.form1099Divs).toHaveLength(1);
            expect(mixedResult.form1099Divs[0]).toEqual(cleanResult.form1099Divs[0]);
            expect(identities.has(mixedResult.form1099Divs[0]!)).toBe(true);
          } else {
            expect(mixedResult.form1099Ints).toHaveLength(1);
            expect(mixedResult.form1099Ints[0]).toEqual(cleanResult.form1099Ints[0]);
            expect(identities.has(mixedResult.form1099Ints[0]!)).toBe(true);
          }

          const invalidOnlySheets: FixtureSheet[] = [
            {
              name: isDiv ? "1099-DIV" : "1099-INT",
              rows: [
                ["Payer", "Validation Bank"],
                [isDiv ? "1a" : "1", nonNumericText],
                [isDiv ? "15" : "16", "State identification no.", "800-123456"],
              ],
            },
          ];
          const invalidOnlyBytes = useXls ? makeXls(invalidOnlySheets) : makeXlsx(invalidOnlySheets);
          await expect(parseExcel1099(invalidOnlyBytes)).rejects.toThrow(/no 1099-DIV or 1099-INT box rows/i);
        },
      ),
      { numRuns: 20 },
    );
  });
});
