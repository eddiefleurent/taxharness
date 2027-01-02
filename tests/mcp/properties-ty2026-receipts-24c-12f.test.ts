import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchCrossCheck } from "../../src/mcp/core/cross-check-tool.js";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { parseFiled1040LinesFromText, secondOpinion } from "../../src/tax/index.js";

const dollars = (amount: number): number => amount * 100;
const money = (cents: number): string => (cents / 100).toFixed(2);

interface ReceiptStep {
  label: string;
  amountCents: number;
  statute?: string;
}

interface ReceiptItem {
  id: string;
  line: string;
  label: string;
  amountCents: number;
  citation: string;
  statute?: string;
  steps?: ReceiptStep[];
}

interface ContainedLine {
  requested: string;
  receiptId: string;
  factId: string;
  amountCents: number;
}

interface ReceiptsPayload {
  receipts: ReceiptItem[];
  containedLines?: ContainedLine[];
  unmatchedLines?: string[];
}

interface CrossCheckPayload {
  rows: Array<{ line: string; taxHarnessCents: number; filedCents: number | null; status: string }>;
  summary: { matchedCount: number; mismatchCount: number; missingCount: number };
}

function ok<T>(result: McpToolCallResult): T {
  expect(result.isError, result.content[0]?.text).toBeUndefined();
  return JSON.parse(result.content[0]?.text ?? "{}") as T;
}

function baseReturn(
  taxYear: 2024 | 2025 | 2026,
  filingStatus: FilingStatus,
  wagesDollars: number,
  extra?: Partial<TaxReturnInputDraft>,
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    state: "none",
    roundingMode: "cents",
    w2s: [{ id: "w2-1", owner: "primary", employer: "Synthetic Co", box1WagesCents: dollars(wagesDollars), box2FedWithheldCents: 0 }],
    ...extra,
  };
}

describe("TY2026 Form 1040 line 24c and line 12f receipts, cross-check, and filed text", () => {
  it("resolves 24c and 24 on 2026 returns and preserves line 24 and unmatched 12f on 2024-2025 returns", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(2024 as const, 2025 as const, 2026 as const),
        fc.constantFrom("single" as const, "mfj" as const, "hoh" as const, "mfs" as const),
        fc.integer({ min: 25_000, max: 200_000 }),
        (taxYear, filingStatus, wagesDollars) => {
          const input = baseReturn(taxYear, filingStatus, wagesDollars);
          const expectedTotalTaxCents = calculateReturn(input).federal.totalTaxCents;
          const expectedLine = taxYear >= 2026 ? "24c" : "24";

          const by24 = ok<ReceiptsPayload>(dispatchToolCall("taxharness_receipts", { input, lines: ["24"] }));
          expect(by24.unmatchedLines).toBeUndefined();
          expect(by24.receipts).toHaveLength(1);
          expect(by24.receipts[0]).toMatchObject({ id: "f1040.24", line: expectedLine, amountCents: expectedTotalTaxCents });
          expect(by24.receipts[0]?.citation).toContain(`Form 1040, line ${expectedLine}`);

          if (taxYear >= 2026) {
            for (const selector of ["24c", "f1040.24c", "f1040.24"]) {
              const res = ok<ReceiptsPayload>(dispatchToolCall("taxharness_receipts", { input, lines: [selector] }));
              expect(res.unmatchedLines).toBeUndefined();
              expect(res.receipts).toHaveLength(1);
              expect(res.receipts[0]).toMatchObject({ id: "f1040.24", line: "24c", amountCents: expectedTotalTaxCents });
            }
          } else {
            const by12f = ok<ReceiptsPayload>(dispatchToolCall("taxharness_receipts", { input, lines: ["12f"] }));
            expect(by12f.unmatchedLines).toEqual(["12f"]);
            expect(by12f.receipts).toEqual([]);
          }
        },
      ),
      { numRuns: 30, seed: 202624 },
    );
  });

  it("emits a dedicated f1040.12f receipt matching an independent statutory cap and 60% AGI oracle on 2026 returns", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("single" as const, "mfj" as const, "hoh" as const, "mfs" as const),
        fc.integer({ min: 100, max: 50_000 }),
        fc.integer({ min: 1, max: 4_000 }),
        (filingStatus, wagesDollars, cashDollars) => {
          const input = baseReturn(2026, filingStatus, wagesDollars, {
            obbbDeductions: { nonItemizerCharitableCashCents: dollars(cashDollars) },
          });
          const statutoryCapCents = filingStatus === "mfj" ? 200_000 : 100_000;
          const agiLimitCents = wagesDollars * 60;
          const cashCents = dollars(cashDollars);
          const expectedDeductionCents = Math.min(cashCents, statutoryCapCents, agiLimitCents);

          const res = ok<ReceiptsPayload>(dispatchToolCall("taxharness_receipts", { input, lines: ["12f"], detail: "full" }));
          expect(res.unmatchedLines).toBeUndefined();
          expect(res.containedLines).toBeUndefined();
          expect(res.receipts).toHaveLength(1);
          const receipt = res.receipts[0]!;
          expect(receipt.id).toBe("f1040.12f");
          expect(receipt.line).toBe("12f");
          expect(receipt.amountCents).toBe(expectedDeductionCents);
          expect(receipt.statute).toBe("IRC § 170(p)");
          expect(receipt.citation).toContain("IRC § 170(p)");
          expect(receipt.citation).toContain("Form 1040, line 12f");
          expect(receipt.steps?.map((step) => step.amountCents)).toEqual([
            cashCents,
            statutoryCapCents,
            agiLimitCents,
            expectedDeductionCents,
          ]);
          for (const step of receipt.steps ?? []) {
            expect(step.statute).toMatch(/^IRC §/);
          }
        },
      ),
      { numRuns: 40, seed: 202612 },
    );
  });

  it("resolves line 12f via containedLines on f1040.15 with amountCents 0 when non-itemizer charity is zero on 2026 returns", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("single" as const, "mfj" as const),
        fc.boolean(),
        fc.integer({ min: 40_000, max: 150_000 }),
        fc.integer({ min: 500, max: 3_000 }),
        (filingStatus, itemizes, wagesDollars, cashDollars) => {
          const input = itemizes
            ? baseReturn(2026, filingStatus, wagesDollars, {
                electItemized: true,
                itemizedDeductionsCents: dollars(40_000),
                obbbDeductions: { nonItemizerCharitableCashCents: dollars(cashDollars) },
              })
            : baseReturn(2026, filingStatus, wagesDollars);

          for (const selector of ["12f", "f1040.12f"]) {
            const res = ok<ReceiptsPayload>(dispatchToolCall("taxharness_receipts", { input, lines: [selector] }));
            expect(res.unmatchedLines).toBeUndefined();
            expect(res.receipts.map((receipt) => receipt.id)).toEqual(["f1040.15"]);
            expect(res.containedLines).toEqual([
              { requested: selector, receiptId: "f1040.15", factId: "f1040.non_itemizer_charitable", amountCents: 0 },
            ]);
          }
        },
      ),
      { numRuns: 24, seed: 202615 },
    );
  });

  it("emits line 24c in 2026 cross-check and accepts 24, 24c, line24TotalTaxCents, and filedText with 24 or 24c", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(2024 as const, 2025 as const, 2026 as const),
        fc.integer({ min: 30_000, max: 180_000 }),
        (taxYear, wagesDollars) => {
          const input = baseReturn(taxYear, "single", wagesDollars);
          const totalTaxCents = calculateReturn(input).federal.totalTaxCents;
          const expectedLine = taxYear >= 2026 ? "24c" : "24";

          for (const filedKey of ["24", "24c", "line24TotalTaxCents"]) {
            const payload = ok<CrossCheckPayload>(dispatchCrossCheck({ input, filedLines: { [filedKey]: totalTaxCents } }));
            expect(payload.summary).toMatchObject({ matchedCount: 1, mismatchCount: 0 });
            expect(payload.rows).toEqual([
              expect.objectContaining({ line: expectedLine, taxHarnessCents: totalTaxCents, filedCents: totalTaxCents, status: "match" }),
            ]);
          }

          const lineTag = taxYear >= 2026 ? "24c" : "24";
          const filedText = `Form 1040 ${taxYear}\n${lineTag} Add lines 22 and 23. This is your total tax . . . ${lineTag} ${money(totalTaxCents)}`;
          const parsed = parseFiled1040LinesFromText(filedText);
          expect(parsed.line24TotalTaxCents).toBe(totalTaxCents);

          const textPayload = ok<CrossCheckPayload>(dispatchCrossCheck({ input, filedText }));
          expect(textPayload.rows).toContainEqual(
            expect.objectContaining({ line: expectedLine, taxHarnessCents: totalTaxCents, filedCents: totalTaxCents, status: "match" }),
          );
        },
      ),
      { numRuns: 30, seed: 2426 },
    );
  });

  it("parses both line 24 and line 24c snippets in parseFiled1040LinesFromText", () => {
    fc.assert(
      fc.property(fc.constantFrom("24", "24c"), fc.integer({ min: dollars(500), max: dollars(120_000) }), (lineTag, cents) => {
        const snippet = `Line ${lineTag} Total tax: ${money(cents)}`;
        expect(parseFiled1040LinesFromText(snippet)).toEqual({ line24TotalTaxCents: cents });
      }),
      { numRuns: 24, seed: 2400 },
    );
  });

  it("parses printed 2026 line 24c excerpts with 'Add lines 24a and 24b' and prefers 24c over 24a", () => {
    fc.assert(
      fc.property(fc.integer({ min: 30_000, max: 160_000 }), fc.integer({ min: 100, max: 5_000 }), (wagesDollars, form1062Dollars) => {
        const input = baseReturn(2026, "single", wagesDollars);
        const totalTaxCents = calculateReturn(input).federal.totalTaxCents;
        const subtotal24aCents = Math.max(0, totalTaxCents - dollars(form1062Dollars));

        const singleRow = `Line 24c Add lines 24a and 24b: $${money(totalTaxCents)}`;
        expect(parseFiled1040LinesFromText(singleRow)).toEqual({ line24TotalTaxCents: totalTaxCents });
        const singlePayload = ok<CrossCheckPayload>(dispatchCrossCheck({ input, filedText: singleRow }));
        expect(singlePayload.rows).toContainEqual(
          expect.objectContaining({ line: "24c", taxHarnessCents: totalTaxCents, filedCents: totalTaxCents, status: "match" }),
        );

        const printedLayout = [
          "Form 1040 2026",
          `24a Add lines 22 and 23. This is your total tax . . . 24a ${money(subtotal24aCents)}`,
          `24b Tax from Form 1062 . . . 24b ${money(dollars(form1062Dollars))}`,
          `24c Add lines 24a and 24b . . . 24c ${money(totalTaxCents)}`,
        ].join("\n");
        expect(parseFiled1040LinesFromText(printedLayout).line24TotalTaxCents).toBe(totalTaxCents);

        const colonLayout = [
          "Form 1040 2026",
          `Line 24a Total tax: $${money(subtotal24aCents)}`,
          `Line 24c Add lines 24a and 24b: $${money(totalTaxCents)}`,
        ].join("\n");
        expect(parseFiled1040LinesFromText(colonLayout).line24TotalTaxCents).toBe(totalTaxCents);

        const labelOnlyLayout = [
          "Form 1040 2026",
          `Total tax (line 24a): $${money(subtotal24aCents)}`,
          `Add lines 24a and 24b: $${money(totalTaxCents)}`,
        ].join("\n");
        expect(parseFiled1040LinesFromText(labelOnlyLayout).line24TotalTaxCents).toBe(totalTaxCents);

        expect(parseFiled1040LinesFromText("Line 24c Add lines 24a and 24b")).toEqual({});
      }),
      { numRuns: 24, seed: 242426 },
    );
  });

  it("canonicalizes legacy line 24 to 24c in 2026 secondOpinion comparisons, worksheets, and penalty reconciliation", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 40_000, max: 180_000 }),
        fc.integer({ min: 500, max: 2_000 }),
        fc.constantFrom("24", "24c"),
        (wagesDollars, deltaDollars, filedTotalTaxLine) => {
          const parsedInput = TaxReturnInputSchema.parse({
            ...baseReturn(2026, "single", wagesDollars),
            roundingMode: "wholeDollar",
            w2s: [
              {
                id: "w2-1",
                owner: "primary",
                employer: "Synthetic Co",
                box1WagesCents: dollars(wagesDollars),
                box2FedWithheldCents: dollars(1_000),
              },
            ],
          });
          const result = calculateReturn(parsedInput);
          const totalTaxCents = result.federal.totalTaxCents;
          const totalPaymentsCents = result.federal.totalPaymentsCents;
          const filedTaxCents = Math.max(0, totalTaxCents - dollars(deltaDollars));
          const wrongOwedCents = Math.max(0, totalTaxCents - totalPaymentsCents) + dollars(100);

          const report = secondOpinion(
            parsedInput,
            result,
            {
              taxYear: 2026,
              input: parsedInput,
              inputsConfirmed: true,
              lines: [
                { form: "Form 1040", line: filedTotalTaxLine, amountCents: filedTaxCents },
                { form: "Form 1040", line: "33", amountCents: totalPaymentsCents },
                { form: "Form 1040", line: "37", amountCents: wrongOwedCents },
                { form: "Form 1040", line: "38", amountCents: 0 },
              ],
            },
            calculateReturn,
          );
          const taxRow = report.rows.find((row) => row.form === "Form 1040" && row.line === "24c");
          expect(taxRow).toMatchObject({
            status: "computation_disagreement",
            workspaceCents: totalTaxCents,
            filedCents: filedTaxCents,
            deltaCents: totalTaxCents - filedTaxCents,
          });
          const owedRow = report.rows.find((row) => row.form === "Form 1040" && row.line === "37");
          expect(owedRow?.status).toBe("computation_disagreement");

          const worksheetReport = secondOpinion(
            parsedInput,
            result,
            {
              taxYear: 2026,
              input: parsedInput,
              inputsConfirmed: true,
              lines: [
                { form: "Form 1040", line: filedTotalTaxLine, amountCents: totalTaxCents },
                { form: "Form 1040", line: "33", amountCents: totalPaymentsCents },
                { form: "Form 1040", line: "37", amountCents: wrongOwedCents },
                { form: "Form 1040", line: "38", amountCents: 0 },
              ],
            },
            calculateReturn,
          );
          const wsRow = worksheetReport.rows.find((row) => row.form === "Form 1040" && row.line === "37");
          expect(wsRow).toMatchObject({ status: "computation_disagreement", worksheet: "Form 1040 24c − 33" });

          const penaltyCents = dollars(75);
          const penaltyReport = secondOpinion(
            parsedInput,
            result,
            {
              taxYear: 2026,
              input: parsedInput,
              inputsConfirmed: true,
              lines: [
                { form: "Form 1040", line: filedTotalTaxLine, amountCents: totalTaxCents },
                { form: "Form 1040", line: "33", amountCents: totalPaymentsCents },
                { form: "Form 1040", line: "37", amountCents: Math.max(0, totalTaxCents - totalPaymentsCents) + penaltyCents },
                { form: "Form 1040", line: "38", amountCents: penaltyCents },
              ],
            },
            calculateReturn,
          );
          expect(penaltyReport.warnings).toContain(
            "Filed Form 1040 line 37 reconciles after the reported line 38 penalty. Replay does not verify that penalty.",
          );
        },
      ),
      { numRuns: 18, seed: 242637 },
    );
  });

  it("reports full K-1 cash gifts and post-QCD eligible cash in the 2026 f1040.12f receipt", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1_500, max: 8_000 }),
        fc.integer({ min: 300, max: 900 }),
        fc.integer({ min: 200, max: 800 }),
        (k1CashDollars, qcdDollars, extraCashDollars) => {
          const k1CashCents = dollars(k1CashDollars);
          const k1Input = baseReturn(2026, "single", 100_000, {
            scheduleK1s: [
              {
                id: "k1-1",
                form: "1065",
                entityName: "Synthetic LP",
                owner: "primary",
                materialParticipation: true,
                ordinaryBusinessCents: dollars(5_000),
                charitableCashCents: k1CashCents,
              },
            ],
          });
          const k1Res = ok<ReceiptsPayload>(dispatchToolCall("taxharness_receipts", { input: k1Input, lines: ["12f"], detail: "full" }));
          expect(k1Res.receipts).toHaveLength(1);
          const k1Receipt = k1Res.receipts[0]!;
          expect(k1Receipt.amountCents).toBe(100_000);
          expect(k1Receipt.steps?.[0]?.amountCents).toBe(k1CashCents);
          expect(k1Receipt.steps?.[3]?.amountCents).toBe(100_000);

          const enteredCashCents = dollars(qcdDollars + extraCashDollars);
          const qcdCents = dollars(qcdDollars);
          const expectedPostQcdCashCents = enteredCashCents - qcdCents;
          const expectedQcdDeductionCents = Math.min(expectedPostQcdCashCents, 100_000);
          const qcdInput = baseReturn(2026, "single", 100_000, {
            primaryAge: 72,
            form1099Rs: [
              {
                id: "r1",
                owner: "primary",
                payer: "Synthetic IRA",
                box1GrossDistributionCents: qcdCents + dollars(1_000),
                box2aTaxableAmountCents: qcdCents + dollars(1_000),
                box4FedWithheldCents: 0,
                box7DistributionCode: "7",
                iraSepSimple: true,
              },
            ],
            qcd: { primary: { distributionCents: qcdCents, age70HalfOrOlder: true } },
            obbbDeductions: { nonItemizerCharitableCashCents: enteredCashCents },
          });
          const qcdRes = ok<ReceiptsPayload>(dispatchToolCall("taxharness_receipts", { input: qcdInput, lines: ["12f"], detail: "full" }));
          expect(qcdRes.receipts).toHaveLength(1);
          const qcdReceipt = qcdRes.receipts[0]!;
          expect(qcdReceipt.amountCents).toBe(expectedQcdDeductionCents);
          expect(qcdReceipt.steps?.[0]?.amountCents).toBe(expectedPostQcdCashCents);
          expect(qcdReceipt.steps?.[3]?.amountCents).toBe(expectedQcdDeductionCents);
        },
      ),
      { numRuns: 20, seed: 121226 },
    );
  });
});
