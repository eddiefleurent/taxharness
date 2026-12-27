import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { d } from "../../src/tax/core/index.js";

type ExplainLinePayload = {
  line: {
    form: string;
    line: string;
    label: string;
    amountCents: number;
    given: Array<{ source: string; amountCents?: number }>;
    steps: Array<{ outputCents: number }>;
  };
  note?: string;
};

type ExplainListPayload = { lines: Array<{ form: string; line: string; label: string; amountCents: number }> };

function explainLine(args: Record<string, unknown>): ExplainLinePayload {
  const res = dispatchReasoningTool("taxharness_explain_line", args);
  expect(res.isError).not.toBe(true);
  return res.structuredContent as ExplainLinePayload;
}

function explainList(args: Record<string, unknown>): ExplainListPayload {
  const res = dispatchReasoningTool("taxharness_explain_line", args);
  expect(res.isError).not.toBe(true);
  return res.structuredContent as ExplainListPayload;
}

describe("Property: taxharness_explain_line NJ line 29, federal 27 & 12e, and OH BID", () => {
  it("reports post-pension-exclusion New Jersey gross income on NJ line 29 (Line 29 = Line 27 - Line 28c)", () => {
    fc.assert(
      fc.property(fc.integer({ min: 10_000, max: 50_000 }), fc.integer({ min: 5_000, max: 35_000 }), (pensionDollars, wageDollars) => {
        const input = {
          taxYear: 2025,
          filingStatus: "single",
          state: "NJ",
          roundingMode: "wholeDollar",
          primaryAge: 67,
          federalDependentCredits: { dependents: [] },
          w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(wageDollars), box2FedWithheldCents: d(2_000) }],
          form1099Rs: [
            {
              id: "r1",
              payer: "Pension Plan",
              box1GrossDistributionCents: d(pensionDollars),
              box2aTaxableAmountCents: d(pensionDollars),
              box7DistributionCode: "7",
            },
          ],
        };
        const line29 = explainLine({ input, state: "NJ", line: "29" });
        const line28a = explainLine({ input, state: "NJ", line: "28a" });
        const line27 = explainLine({ input, state: "NJ", line: "27" });
        const totalBeforeExclusion = d(pensionDollars + wageDollars);
        expect(line27.line.amountCents).toBe(totalBeforeExclusion);
        expect(line28a.line.amountCents).toBe(d(pensionDollars));
        expect(line29.line.amountCents).toBe(d(wageDollars));
        expect(line29.line.amountCents).toBe(line27.line.amountCents - line28a.line.amountCents);
      }),
      { numRuns: 15 },
    );

    const njCase = explainLine({
      input: {
        taxYear: 2025,
        filingStatus: "single",
        state: "NJ",
        roundingMode: "wholeDollar",
        primaryAge: 68,
        federalDependentCredits: { dependents: [] },
        w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(25_200), box2FedWithheldCents: d(2_000) }],
        form1099Rs: [
          {
            id: "r1",
            payer: "Pension",
            box1GrossDistributionCents: d(42_000),
            box2aTaxableAmountCents: d(42_000),
            box7DistributionCode: "7",
          },
        ],
      },
      state: "NJ",
      line: "29",
    });
    expect(njCase.line.amountCents).toBe(d(25_200));
  });

  it("resolves federal line 27 cleanly to 27a for both positive and $0 evaluated EIC", () => {
    const positiveEic = explainLine({
      input: {
        taxYear: 2025,
        filingStatus: "single",
        state: "none",
        roundingMode: "wholeDollar",
        primaryAge: 35,
        w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(12_000), box2FedWithheldCents: d(500) }],
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
        earnedIncomeCredit: { qualifyingChildrenCount: 0 },
      },
      line: "27",
    });
    expect(positiveEic.line.form).toBe("Form 1040");
    expect(positiveEic.line.line).toBe("27a");
    expect(positiveEic.line.amountCents).toBeGreaterThan(0);

    const zeroEic = explainLine({
      input: {
        taxYear: 2025,
        filingStatus: "single",
        state: "none",
        roundingMode: "wholeDollar",
        primaryAge: 35,
        w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(95_000), box2FedWithheldCents: d(10_000) }],
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
        earnedIncomeCredit: { qualifyingChildrenCount: 0 },
      },
      line: "27",
    });
    expect(zeroEic.line.form).toBe("Form 1040");
    expect(zeroEic.line.line).toBe("27a");
    expect(zeroEic.line.amountCents).toBe(0);
  });

  it("includes Ohio Business Income Deduction in OH line explanations", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<"single" | "mfs">("single", "mfs"),
        fc.integer({ min: 20_000, max: 300_000 }),
        (filingStatus, businessDollars) => {
          const input = {
            taxYear: 2025,
            filingStatus,
            state: "OH",
            roundingMode: "wholeDollar",
            federalDependentCredits: { dependents: [] },
            form1099Necs: [{ id: "nec-1", payer: "Client", owner: "primary", box1NonemployeeCompensationCents: d(businessDollars) }],
          };
          const list = explainList({ input, state: "OH" });
          const bidLine = list.lines.find((entry) => /business income deduction/i.test(entry.label));
          expect(bidLine?.line).toBe("2b");
          const cap = filingStatus === "mfs" ? d(125_000) : d(250_000);
          const federalAgiCents = list.lines.find((entry) => entry.line === "1")?.amountCents ?? 0;
          const deductionCents = Math.min(d(businessDollars), federalAgiCents, cap);
          expect(federalAgiCents).toBeGreaterThan(0);
          expect(bidLine?.amountCents).toBe(deductionCents);

          const explained = explainLine({ input, state: "OH", line: "2b" });
          expect(explained.line.amountCents).toBe(deductionCents);
        },
      ),
      { numRuns: 15 },
    );
  });

  it("reports non-zero Schedule A itemized input on Form 1040 line 12e instead of 0", () => {
    fc.assert(
      fc.property(fc.integer({ min: 5_000, max: 35_000 }), (charityDollars) => {
        const input = {
          taxYear: 2025,
          filingStatus: "mfs",
          spouseItemizes: true,
          state: "OH",
          roundingMode: "wholeDollar",
          federalDependentCredits: { dependents: [] },
          w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(95_000), box2FedWithheldCents: d(12_000) }],
          scheduleA: { charitableCashCents: d(charityDollars) },
        };
        const explained = explainLine({ input, line: "12e" });
        expect(explained.line.amountCents).toBe(d(charityDollars));
        const itemizedFact = explained.line.given.find((g) => g.source.includes("scheduleA") || g.source.includes("itemized"));
        expect(itemizedFact?.amountCents).toBe(d(charityDollars));
      }),
      { numRuns: 15 },
    );
  });
});
