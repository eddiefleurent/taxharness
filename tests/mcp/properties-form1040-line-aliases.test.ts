import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";

function payloadOf<T = Record<string, unknown>>(result: McpToolCallResult): T {
  return JSON.parse(result.content[0]?.text ?? "{}") as T;
}

function ok<T = Record<string, unknown>>(result: McpToolCallResult): T {
  expect(result.isError, result.content[0]?.text).toBeUndefined();
  return payloadOf<T>(result);
}

describe("Form 1040 line aliases, fail-closed collisions, and listing warnings", () => {
  it("fails closed on bare line 7 when Schedule D is present across TY2024, TY2025, and TY2026", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(2024, 2025, 2026),
        fc.integer({ min: 1_000, max: 200_000 }),
        fc.integer({ min: 500, max: 50_000 }),
        (taxYear, wagesDollars, ltGainDollars) => {
          const wagesCents = wagesDollars * 100;
          const ltGainCents = ltGainDollars * 100;
          const expectedForm1040Line = taxYear >= 2025 ? "7a" : "7";
          const input = {
            taxYear,
            filingStatus: "single",
            state: "none",
            roundingMode: "wholeDollar",
            federalDependentCredits: { dependents: [] },
            w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
            capitalLots: [
              {
                id: "lot-1",
                owner: "primary",
                source: "1099-b",
                broker: "Brokerage",
                description: "Index Fund",
                dateAcquired: `${taxYear - 2}-01-15`,
                dateSold: `${taxYear}-06-15`,
                quantity: 1,
                proceedsCents: ltGainCents + 100_000,
                costBasisCents: 100_000,
                term: "long",
              },
            ],
          };

          const bare = dispatchReasoningTool("taxharness_explain_line", { input, line: "7" });
          expect(bare.isError).toBe(true);
          const bareBody = payloadOf<{ error: string; available: Array<{ form: string; line: string }> }>(bare);
          expect(bareBody.error).toContain("pass form");
          expect(bareBody.error).toContain("Form 1040");
          expect(bareBody.error).toContain("Schedule D");
          expect(bareBody.available).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ form: "Form 1040", line: expectedForm1040Line }),
              expect.objectContaining({ form: "Schedule D", line: "7" }),
            ]),
          );

          type Explained = { line: { form: string; line: string; amountCents: number }; note?: string };
          const explicitForm = ok<Explained>(dispatchReasoningTool("taxharness_explain_line", { input, form: "Form 1040", line: "7" }));
          expect(explicitForm.line.form).toBe("Form 1040");
          expect(explicitForm.line.line).toBe(expectedForm1040Line);
          expect(explicitForm.line.amountCents).toBe(ltGainCents);

          const prefixed = ok<Explained>(dispatchReasoningTool("taxharness_explain_line", { input, line: "1040.7" }));
          expect(prefixed.line.form).toBe("Form 1040");
          expect(prefixed.line.line).toBe(expectedForm1040Line);
          expect(prefixed.line.amountCents).toBe(ltGainCents);

          const schedD = ok<Explained>(dispatchReasoningTool("taxharness_explain_line", { input, form: "Schedule D", line: "7" }));
          expect(schedD.line.form).toBe("Schedule D");
          expect(schedD.line.line).toBe("7");
          expect(schedD.line.amountCents).toBe(0);
        },
      ),
      { numRuns: 24 },
    );
  });

  it("resolves Form 1040 line 11b consistently in explain_line and receipts on TY2025+ returns", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(2025, 2026),
        fc.integer({ min: 5_000, max: 250_000 }),
        fc.integer({ min: 0, max: 10_000 }),
        fc.integer({ min: 0, max: 3_000 }),
        (taxYear, wagesDollars, interestDollars, adjustmentsDollars) => {
          const wagesCents = wagesDollars * 100;
          const interestCents = interestDollars * 100;
          const adjustmentsCents = adjustmentsDollars * 100;
          const expectedAgiCents = wagesCents + interestCents - adjustmentsCents;
          const input = {
            taxYear,
            filingStatus: "single",
            state: "none",
            roundingMode: "wholeDollar",
            federalDependentCredits: { dependents: [] },
            w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
            form1099Ints: interestCents > 0 ? [{ id: "int-1", payer: "Bank", box1InterestCents: interestCents }] : [],
            adjustmentsToIncomeCents: adjustmentsCents,
          };

          type Explained = { line: { form: string; line: string; amountCents: number }; note?: string };
          for (const args of [
            { input, line: "11b" },
            { input, line: "1040.11b" },
            { input, form: "Form 1040", line: "11b" },
          ]) {
            const res = ok<Explained>(dispatchReasoningTool("taxharness_explain_line", args));
            expect(res.line.form).toBe("Form 1040");
            expect(res.line.line).toBe("11a");
            expect(res.line.amountCents).toBe(expectedAgiCents);
            expect(res.note).toContain("page 2");
            expect(res.note).toContain("11a");
          }

          type ReceiptsPayload = { receipts: Array<{ id: string; line: string; amountCents: number }>; unmatchedLines?: string[] };
          const receipts = ok<ReceiptsPayload>(dispatchToolCall("taxharness_receipts", { input, lines: ["11b", "f1040.11b"] }));
          expect(receipts.unmatchedLines).toBeUndefined();
          expect(receipts.receipts).toHaveLength(1);
          expect(receipts.receipts[0]?.id).toBe("f1040.11");
          expect(receipts.receipts[0]?.line).toBe("11a");
          expect(receipts.receipts[0]?.amountCents).toBe(expectedAgiCents);

          const capGainReceipt = ok<ReceiptsPayload>(dispatchToolCall("taxharness_receipts", { input, lines: ["7"] }));
          expect(capGainReceipt.unmatchedLines).toBeUndefined();
          expect(capGainReceipt.receipts.map((r) => r.id)).toContain("f1040.7");
        },
      ),
      { numRuns: 24 },
    );
  });

  it("returns the same sanitized warnings in explain_line listing mode and single-line mode", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(2024, 2025, 2026),
        fc.integer({ min: 100, max: 5_000 }),
        fc.boolean(),
        (taxYear, adjustmentDollars, withPartYearSupersession) => {
          const secretEmployer = "UniqueSecretEmployerName42";
          const input = {
            taxYear,
            filingStatus: "single",
            state: "CA",
            roundingMode: "wholeDollar",
            federalDependentCredits: { dependents: [] },
            w2s: [{ id: "w2-1", owner: "primary", employer: secretEmployer, box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
            adjustmentsToIncomeCents: adjustmentDollars * 100,
            ...(withPartYearSupersession
              ? {
                  partYearStates: [
                    { state: "NC", residency: "part_year", stateSourceIncomeCents: 5_000_000 },
                    { state: "TX", residency: "part_year", stateSourceIncomeCents: 5_000_000 },
                  ],
                }
              : {}),
          };

          type Warning = { code: string; message: string; confirmable: boolean };
          const listed = ok<{ warnings: Warning[]; lines: unknown[] }>(dispatchReasoningTool("taxharness_explain_line", { input }));
          const single = ok<{ warnings: Warning[] }>(
            dispatchReasoningTool("taxharness_explain_line", { input, form: "Form 1040", line: "9" }),
          );

          expect(listed.warnings).toEqual(single.warnings);
          expect(listed.warnings.map((w) => w.code)).toContain("LUMP_SUM_ADJUSTMENTS_TO_INCOME");
          if (withPartYearSupersession) {
            expect(
              listed.warnings.some((w) => w.code === "STATE_NOT_IN_PART_YEAR_STATES" || w.code === "STATE_SUPERSEDED_BY_PART_YEAR_STATES"),
            ).toBe(true);
          }
          expect(JSON.stringify(listed)).not.toContain(secretEmployer);
        },
      ),
      { numRuns: 18 },
    );
  });
});
