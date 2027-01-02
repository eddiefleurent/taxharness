import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseExcel1099 } from "../../src/parsers/excel.js";
import type { IncomeIdentity } from "../../src/parsers/income-identity.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { type FixtureCell, type FixtureSheet, makeXls, makeXlsx } from "../helpers/excel-fixtures.js";

const STATE_CODES = ["CA", "NY", "MA", "IL", "NJ", "PA", "OR", "VA", "MD", "NC", "GA", "CO", "MN", "WI", "AZ"] as const;
const stateCodeArb = fc.constantFrom(...STATE_CODES);
const centsArb = fc.integer({ min: 100_000, max: 1_500_000 });
const withheldArb = fc.integer({ min: 500, max: 80_000 });

describe("Excel 1099 state box review-fix properties", () => {
  it("Property: 1099-INT Box 15 withholding state never exempts Box 8 muni interest in CA while preserving Box 17 withholding", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          interestCents: centsArb,
          taxExemptCents: fc.integer({ min: 100_000, max: 1_000_000 }),
          withheldCents: fc.oneof(fc.constant(0), withheldArb),
          useXls: fc.boolean(),
        }),
        async (g) => {
          const rows: FixtureCell[][] = [
            ["Payer", "Muni Brokerage"],
            ["Account Number", "12345678"],
            ["1", "Interest income", g.interestCents / 100],
            ["8", "Tax-exempt interest", g.taxExemptCents / 100],
            ["15", "State", "CA"],
            ...(g.withheldCents > 0 ? [["17", "State tax withheld", g.withheldCents / 100]] : []),
          ];
          const sheets: FixtureSheet[] = [{ name: "1099-INT", rows }];
          const identities = new WeakMap<object, IncomeIdentity>();
          const bytes = g.useXls ? makeXls(sheets) : makeXlsx(sheets);
          const imported = await parseExcel1099(bytes, { incomeIdentities: identities });
          expect(imported.form1099Ints).toHaveLength(1);
          const record = imported.form1099Ints[0]!;
          expect(record.state).toBeUndefined();
          expect(identities.has(record)).toBe(false);
          expect(imported.warnings.some((w) => w.includes("Box 15 withholding state"))).toBe(true);

          const importedInput: TaxReturnInputDraft = {
            taxYear: 2025,
            filingStatus: "single",
            state: "CA",
            w2s: [{ id: "w1", employer: "Acme", owner: "primary", box1WagesCents: 12_000_000, box2FedWithheldCents: 0 }],
            form1099Ints: imported.form1099Ints,
          };
          const oracleInput: TaxReturnInputDraft = {
            taxYear: 2025,
            filingStatus: "single",
            state: "CA",
            w2s: [{ id: "w1", employer: "Acme", owner: "primary", box1WagesCents: 12_000_000, box2FedWithheldCents: 0 }],
            form1099Ints: [
              {
                id: "oracle-int",
                payer: "Muni Brokerage",
                box1InterestCents: g.interestCents,
                box8TaxExemptInterestCents: g.taxExemptCents,
                ...(g.withheldCents > 0 ? { additionalStates: [{ state: "CA", withheldCents: g.withheldCents }] } : {}),
              },
            ],
          };
          const importedResult = calculateReturn(importedInput);
          const oracleResult = calculateReturn(oracleInput);
          expect(importedResult.state?.taxableIncomeCents).toBe(oracleResult.state?.taxableIncomeCents);
          expect(importedResult.state?.totalTaxCents).toBe(oracleResult.state?.totalTaxCents);
          expect(importedResult.state?.withholdingCents).toBe(g.withheldCents);
          expect(importedResult.state?.warnings.some((w) => w.code === "STATE_MUNI_BOND_STATE_REVIEW")).toBe(true);
          expect(importedResult.warnings.some((w) => w.code === "FORM_1099_STATE_MISSING")).toBe(false);
        },
      ),
      { numRuns: 16 },
    );
  });

  it("Property: dual-state forms pair state-2-only withholding to the second state and leave ambiguous layouts unallocated", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("div" as const, "int" as const),
        stateCodeArb,
        stateCodeArb,
        centsArb,
        withheldArb,
        fc.constantFrom("interleaved" as const, "numbered" as const, "parallel" as const, "ambiguous" as const),
        fc.boolean(),
        async (form, firstState, secondState, incomeCents, withheldCents, layout, useXls) => {
          fc.pre(firstState !== secondState);
          const isDiv = form === "div";
          const stateBox = isDiv ? "14" : "15";
          const withheldBox = isDiv ? "16" : "17";
          const stateRows: FixtureCell[][] =
            layout === "interleaved"
              ? [
                  [stateBox, "State", firstState],
                  [withheldBox, "State tax withheld", "-"],
                  [stateBox, "State", secondState],
                  [withheldBox, "State tax withheld", withheldCents / 100],
                ]
              : layout === "numbered"
                ? [
                    ["State code 1", firstState],
                    ["State code 2", secondState],
                    ["State tax withheld 2", withheldCents / 100],
                  ]
                : layout === "parallel"
                  ? [
                      [stateBox, "State", firstState],
                      [stateBox, "State", secondState],
                      [withheldBox, "State tax withheld", "-"],
                      [withheldBox, "State tax withheld", withheldCents / 100],
                    ]
                  : [
                      [stateBox, "State", firstState],
                      [stateBox, "State", secondState],
                      [withheldBox, "State tax withheld", withheldCents / 100],
                    ];
          const sheets: FixtureSheet[] = [
            {
              name: isDiv ? "1099-DIV" : "1099-INT",
              rows: [["Payer", "Dual State Bank"], [isDiv ? "1a" : "1", (incomeCents + withheldCents) / 100], ...stateRows],
            },
          ];
          const bytes = useXls ? makeXls(sheets) : makeXlsx(sheets);
          const imported = await parseExcel1099(bytes);
          expect(imported.warnings.some((w) => w.includes("multiple"))).toBe(true);

          const baseDraft = (state: "CA" | "NY"): TaxReturnInputDraft => ({
            taxYear: 2025,
            filingStatus: "single",
            state,
            ...(isDiv ? { form1099Divs: imported.form1099Divs } : { form1099Ints: imported.form1099Ints }),
          });
          const firstRes = calculateReturn(
            baseDraft(firstState === "NY" ? "NY" : "CA").state === firstState
              ? baseDraft(firstState as "CA" | "NY")
              : {
                  taxYear: 2025,
                  filingStatus: "single",
                  state: firstState as TaxReturnInputDraft["state"],
                  ...(isDiv ? { form1099Divs: imported.form1099Divs } : { form1099Ints: imported.form1099Ints }),
                },
          );
          const secondRes = calculateReturn({
            taxYear: 2025,
            filingStatus: "single",
            state: secondState as TaxReturnInputDraft["state"],
            ...(isDiv ? { form1099Divs: imported.form1099Divs } : { form1099Ints: imported.form1099Ints }),
          });

          expect(firstRes.state?.withholdingCents).toBe(0);
          if (layout === "ambiguous") {
            expect(secondRes.state?.withholdingCents).toBe(0);
            expect(firstRes.warnings.some((w) => w.code === "FORM_1099_STATE_MISSING")).toBe(true);
            expect(secondRes.warnings.some((w) => w.code === "FORM_1099_STATE_MISSING")).toBe(true);
          } else {
            expect(secondRes.state?.withholdingCents).toBe(withheldCents);
            expect(firstRes.warnings.some((w) => w.code === "FORM_1099_STATE_MISSING")).toBe(false);
            expect(secondRes.warnings.some((w) => w.code === "FORM_1099_STATE_MISSING")).toBe(false);
          }
        },
      ),
      { numRuns: 32 },
    );
  });

  it("Property: state-only and malformed-amount sheets never emit zero-dollar forms and flag malformed amounts", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("div" as const, "int" as const),
        stateCodeArb,
        fc.constantFrom("$12.345", "12.345", "($12.345)", "1,23.45"),
        fc.boolean(),
        async (form, stateCode, badAmount, useXls) => {
          const isDiv = form === "div";
          const stateOnlySheets: FixtureSheet[] = [
            {
              name: isDiv ? "1099-DIV" : "1099-INT",
              rows: [
                ["Payer", "Empty State Bank"],
                ["State", stateCode],
              ],
            },
          ];
          await expect(parseExcel1099(useXls ? makeXls(stateOnlySheets) : makeXlsx(stateOnlySheets))).rejects.toThrow(
            /no 1099-DIV or 1099-INT box rows/i,
          );

          const badSheets: FixtureSheet[] = [
            {
              name: isDiv ? "1099-DIV" : "1099-INT",
              rows: [
                ["Payer", "Malformed Bank"],
                [isDiv ? "1a" : "1", badAmount],
                [isDiv ? "14" : "15", "State", stateCode],
              ],
            },
          ];
          await expect(parseExcel1099(useXls ? makeXls(badSheets) : makeXlsx(badSheets))).rejects.toThrow(
            /invalid 1099-(?:DIV|INT) amount/i,
          );

          const mixedWorkbook: FixtureSheet[] = [
            badSheets[0]!,
            {
              name: isDiv ? "1099-INT" : "1099-DIV",
              rows: [
                ["Payer", "Valid Bank"],
                [isDiv ? "1" : "1a", 250],
              ],
            },
          ];
          const mixedResult = await parseExcel1099(useXls ? makeXls(mixedWorkbook) : makeXlsx(mixedWorkbook));
          expect(isDiv ? mixedResult.form1099Divs : mixedResult.form1099Ints).toEqual([]);
          expect(isDiv ? mixedResult.form1099Ints : mixedResult.form1099Divs).toHaveLength(1);
          expect(mixedResult.warnings.some((w) => w.includes(`invalid 1099-${form.toUpperCase()} amount`))).toBe(true);
        },
      ),
      { numRuns: 20 },
    );
  });

  it("Property: numbered state code labels and punctuated box numbers extract state codes without warnings", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("div" as const, "int" as const),
        stateCodeArb,
        fc.constantFrom("State code 1", "State code 2", "State 1", "State 2"),
        fc.constantFrom(".", ":", ")", "-"),
        centsArb,
        fc.boolean(),
        async (form, stateCode, numberedLabel, punct, incomeCents, useXls) => {
          const isDiv = form === "div";
          const boxNum = isDiv ? "14" : "15";
          const numberedSheets: FixtureSheet[] = [
            {
              name: isDiv ? "1099-DIV" : "1099-INT",
              rows: [
                ["Payer", "Numbered Bank"],
                ["Account Number", "10203040"],
                [isDiv ? "1a" : "1", incomeCents / 100],
                [numberedLabel, stateCode],
              ],
            },
          ];
          const punctuatedSheets: FixtureSheet[] = [
            {
              name: isDiv ? "1099-DIV" : "1099-INT",
              rows: [
                ["Payer", "Punctuated Bank"],
                ["Account Number", "50607080"],
                [isDiv ? "1a" : "1", incomeCents / 100],
                [`${boxNum}${punct}`, "State", stateCode],
              ],
            },
          ];
          const numberedId = new WeakMap<object, IncomeIdentity>();
          const punctuatedId = new WeakMap<object, IncomeIdentity>();
          const numberedRes = await parseExcel1099(useXls ? makeXls(numberedSheets) : makeXlsx(numberedSheets), {
            incomeIdentities: numberedId,
          });
          const punctuatedRes = await parseExcel1099(useXls ? makeXls(punctuatedSheets) : makeXlsx(punctuatedSheets), {
            incomeIdentities: punctuatedId,
          });
          const recA = isDiv ? numberedRes.form1099Divs[0]! : numberedRes.form1099Ints[0]!;
          const recB = isDiv ? punctuatedRes.form1099Divs[0]! : punctuatedRes.form1099Ints[0]!;
          expect(numberedRes.warnings).toEqual([]);
          expect(punctuatedRes.warnings).toEqual([]);
          expect(recA.state).toBe(stateCode);
          expect(recB.state).toBe(stateCode);
          expect(numberedId.has(recA)).toBe(true);
          expect(punctuatedId.has(recB)).toBe(true);
        },
      ),
      { numRuns: 24 },
    );
  });
});
