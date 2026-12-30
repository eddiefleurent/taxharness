import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { stateScheduleAttachments } from "../../src/export/states/state-schedule-attachments.js";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { buildReturnProvenance, calculateReturn } from "../../src/tax/engine.js";
import { lineEditTargets } from "../../src/ui/shared/provenance-edit-targets.js";
import { FORM_1099Q_ANCHOR } from "../../src/ui/shared/review-anchor-registry.js";

function parseResult<T>(result: McpToolCallResult): T {
  const text = result.content[0]?.text;
  if (typeof text !== "string") throw new Error("Missing tool response text");
  return JSON.parse(text) as T;
}

interface ExplainLinePayload {
  line: {
    form: string;
    line: string;
    label: string;
    amountCents: number;
    given: Array<{ label: string; source: string; amountCents?: number }>;
    steps: Array<{ statement: string; amountCents: number }>;
  };
  graph?: { transitiveFacts: Array<{ source: string; amountCents?: number }> };
}

describe("explain_line Schedule 1 line 8z 1099-Q provenance and MA Schedule HC export warning", () => {
  it("attributes a 1099-Q-only Schedule 1 line 8z to Form 1099-Q taxable earnings", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 200_000 }), fc.integer({ min: 0, max: 1_000_000 }), (earningsCents, basisCents) => {
        const input = {
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "cents",
          w2s: [{ id: "w2", owner: "primary", employer: "Employer", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 }],
          form1099Qs: [
            {
              id: "q1",
              payerName: "State 529 Plan",
              box1GrossDistributionCents: earningsCents + basisCents,
              box2EarningsCents: earningsCents,
              box3BasisCents: basisCents,
            },
          ],
        };
        const result = dispatchReasoningTool("taxharness_explain_line", { input, form: "Schedule 1", line: "8z" });
        expect(result.isError).toBeUndefined();
        const payload = parseResult<ExplainLinePayload>(result);
        expect(payload.line.amountCents).toBe(earningsCents);
        expect(payload.line.label).toContain("1099-Q");
        expect(payload.line.steps[0]?.statement).not.toContain("1099-MISC");
        expect(payload.line.given.some((fact) => fact.source === "input.form1099Qs")).toBe(true);
        expect(JSON.stringify(payload.line)).not.toContain("Form 1099-MISC");
      }),
      { numRuns: 20 },
    );
  });

  it("keeps 1099-Q-only line 8z attribution when Form 2555 excludes foreign earned income", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 200_000 }), fc.integer({ min: 1, max: 13_000_000 }), (earningsCents, foreignWagesCents) => {
        const input = {
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "cents",
          w2s: [{ id: "w2", owner: "primary", employer: "Employer", box1WagesCents: 20_000_000, box2FedWithheldCents: 1_000_000 }],
          foreignEarnedIncome: [
            {
              owner: "primary",
              qualifyingTest: "bona_fide_residence",
              qualifyingDays: 365,
              foreignEarnedWagesCents: foreignWagesCents,
              electForeignEarnedIncomeExclusion: true,
              electHousingExclusion: false,
            },
          ],
          form1099Qs: [
            {
              id: "q1",
              payerName: "State 529 Plan",
              box1GrossDistributionCents: earningsCents + 100_000,
              box2EarningsCents: earningsCents,
              box3BasisCents: 100_000,
            },
          ],
        };
        const result = dispatchReasoningTool("taxharness_explain_line", { input, form: "Schedule 1", line: "8z" });
        expect(result.isError).toBeUndefined();
        const payload = parseResult<ExplainLinePayload>(result);
        expect(payload.line.amountCents).toBe(earningsCents);
        expect(payload.line.label).toBe("Other income (Form 1099-Q taxable earnings)");
        expect(payload.line.given.some((fact) => fact.source === "input.form1099Qs")).toBe(true);
        expect(JSON.stringify(payload.line)).not.toContain("input.additionalIncomeCents");
      }),
      { numRuns: 15 },
    );
  });

  it("preserves the 1099-MISC edit target on mixed 1099-MISC and 1099-Q line 8z", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 200_000 }), fc.integer({ min: 1, max: 200_000 }), (earningsCents, miscCents) => {
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "cents",
          w2s: [{ id: "w2", owner: "primary", employer: "Employer", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 }],
          form1099Qs: [
            {
              id: "q1",
              payerName: "State 529 Plan",
              box1GrossDistributionCents: earningsCents + 100_000,
              box2EarningsCents: earningsCents,
              box3BasisCents: 100_000,
            },
          ],
          form1099Miscs: [{ id: "m1", payer: "Payer", box3OtherIncomeCents: miscCents, subjectToSeTax: false }],
        });
        const result = calculateReturn(input);
        const provenance = buildReturnProvenance(input, result);
        const line = provenance.federal.find((entry) => entry.form === "Schedule 1" && entry.line === "8z");
        if (!line) throw new Error("Missing Schedule 1 line 8z provenance");
        const targets = lineEditTargets(line, provenance.federal);
        expect(targets.map((target) => target.anchor)).toEqual(["review-section-tech"]);
        expect(targets[0]?.label).toBe("Edit 1099-MISC in Review");
      }),
      { numRuns: 12 },
    );
  });

  it("reconciles a Form 2555 exclusion on Schedule 1 lines 8d and 10 with no other Part I income", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 13_000_000 }), (foreignWagesCents) => {
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "cents",
          w2s: [{ id: "w2", owner: "primary", employer: "Employer", box1WagesCents: 20_000_000, box2FedWithheldCents: 1_000_000 }],
          foreignEarnedIncome: [
            {
              owner: "primary",
              qualifyingTest: "bona_fide_residence",
              qualifyingDays: 365,
              foreignEarnedWagesCents: foreignWagesCents,
              electForeignEarnedIncomeExclusion: true,
              electHousingExclusion: false,
            },
          ],
        });
        const line8dResult = dispatchReasoningTool("taxharness_explain_line", { input, form: "Schedule 1", line: "8d" });
        expect(line8dResult.isError).toBeUndefined();
        const line8d = parseResult<ExplainLinePayload>(line8dResult);
        expect(line8d.line.amountCents).toBe(-foreignWagesCents);
        expect(line8d.line.label).toBe("Foreign earned income exclusion (Form 2555)");
        expect(
          line8d.line.given.some((fact) => fact.source === "input.foreignEarnedIncome" && fact.amountCents === -foreignWagesCents),
        ).toBe(true);
        expect(JSON.stringify(line8d.line)).not.toContain("No Schedule 1 Part I income -> $0");

        const line10Result = dispatchReasoningTool("taxharness_explain_line", { input, form: "Schedule 1", line: "10" });
        expect(line10Result.isError).toBeUndefined();
        const line10 = parseResult<ExplainLinePayload>(line10Result);
        expect(line10.line.amountCents).toBe(-foreignWagesCents);
        expect(JSON.stringify(line10.line)).not.toContain("No Schedule 1 Part I income -> $0");
        expect(line10.graph?.transitiveFacts.some((fact) => fact.source === "input.foreignEarnedIncome")).toBe(true);

        const result = calculateReturn(input);
        const provenance = buildReturnProvenance(input, result);
        const line8dProvenance = provenance.federal.find((entry) => entry.form === "Schedule 1" && entry.line === "8d");
        const line10Provenance = provenance.federal.find((entry) => entry.form === "Schedule 1" && entry.line === "10");
        expect(line8dProvenance?.amountCents).toBe(-foreignWagesCents);
        expect(line10Provenance?.amountCents).toBe(-foreignWagesCents);
        expect(line10Provenance?.steps.at(-1)?.from).toContain(line8dProvenance?.steps.at(-1)?.id);
        expect(line10Provenance?.assumed).toEqual([]);
      }),
      { numRuns: 15 },
    );
  });

  it("attributes 1099-Q income ahead of a 1099-MISC reporting only Schedule E rents", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 200_000 }), fc.integer({ min: 1, max: 2_000_000 }), (earningsCents, rentsCents) => {
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "cents",
          w2s: [{ id: "w2", owner: "primary", employer: "Employer", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 }],
          form1099Qs: [
            {
              id: "q1",
              payerName: "State 529 Plan",
              box1GrossDistributionCents: earningsCents + 100_000,
              box2EarningsCents: earningsCents,
              box3BasisCents: 100_000,
            },
          ],
          form1099Miscs: [{ id: "m1", payer: "Tenant", box1RentsCents: rentsCents }],
        });
        const result = dispatchReasoningTool("taxharness_explain_line", { input, form: "Schedule 1", line: "8z" });
        expect(result.isError).toBeUndefined();
        const payload = parseResult<ExplainLinePayload>(result);
        expect(payload.line.amountCents).toBe(earningsCents);
        expect(payload.line.given[0]?.source).toBe("input.form1099Qs");
        expect(JSON.stringify(payload.line)).not.toContain("1099-MISC");

        const calculation = calculateReturn(input);
        const provenance = buildReturnProvenance(input, calculation);
        const line = provenance.federal.find((entry) => entry.form === "Schedule 1" && entry.line === "8z");
        if (!line) throw new Error("Missing Schedule 1 line 8z provenance");
        const targets = lineEditTargets(line, provenance.federal);
        expect(targets.map((target) => target.anchor)).toEqual([FORM_1099Q_ANCHOR]);
        expect(targets.map((target) => target.label)).not.toContain("Edit 1099-MISC in Review");
      }),
      { numRuns: 12 },
    );
  });

  it("links 1099-Q-only line 8z to the education distribution editor", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 200_000 }), (earningsCents) => {
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "cents",
          w2s: [{ id: "w2", owner: "primary", employer: "Employer", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 }],
          form1099Qs: [
            {
              id: "q1",
              payerName: "State 529 Plan",
              box1GrossDistributionCents: earningsCents + 100_000,
              box2EarningsCents: earningsCents,
              box3BasisCents: 100_000,
            },
          ],
        });
        const result = calculateReturn(input);
        const provenance = buildReturnProvenance(input, result);
        const line = provenance.federal.find((entry) => entry.form === "Schedule 1" && entry.line === "8z");
        if (!line) throw new Error("Missing Schedule 1 line 8z provenance");
        expect(lineEditTargets(line, provenance.federal).map((target) => target.anchor)).toEqual([FORM_1099Q_ANCHOR]);
      }),
      { numRuns: 12 },
    );
  });

  it("uses a mixed Other income label and cites input.form1099Qs when 1099-MISC income also contributes", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 200_000 }), fc.integer({ min: 1, max: 200_000 }), (earningsCents, miscCents) => {
        const input = {
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "cents",
          w2s: [{ id: "w2", owner: "primary", employer: "Employer", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 }],
          form1099Qs: [
            {
              id: "q1",
              payerName: "State 529 Plan",
              box1GrossDistributionCents: earningsCents + 100_000,
              box2EarningsCents: earningsCents,
              box3BasisCents: 100_000,
            },
          ],
          form1099Miscs: [{ id: "m1", payer: "Payer", box3OtherIncomeCents: miscCents, subjectToSeTax: false }],
        };
        const result = dispatchReasoningTool("taxharness_explain_line", { input, form: "Schedule 1", line: "8z" });
        expect(result.isError).toBeUndefined();
        const payload = parseResult<ExplainLinePayload>(result);
        expect(payload.line.amountCents).toBe(earningsCents + miscCents);
        expect(payload.line.label).toBe("Other income");
        expect(payload.line.given.some((fact) => fact.source.includes("input.form1099Qs"))).toBe(true);
        expect(payload.line.given.some((fact) => fact.source.includes("input.form1099Miscs"))).toBe(true);
      }),
      { numRuns: 20 },
    );
  });

  it("does not attribute a whole-dollar rounding residual to input.additionalIncomeCents", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 100, max: 200_000 }), (varyingCents) => {
        for (const miscCents of [5050, varyingCents]) {
          const input = TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "single",
            state: "none",
            roundingMode: "wholeDollar",
            w2s: [{ id: "w2", owner: "primary", employer: "Employer", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 }],
            form1099Miscs: [{ id: "m1", payer: "Payer", box3OtherIncomeCents: miscCents, subjectToSeTax: false }],
          });
          const result = dispatchReasoningTool("taxharness_explain_line", { input, form: "Schedule 1", line: "8z" });
          expect(result.isError).toBeUndefined();
          const payload = parseResult<ExplainLinePayload>(result);
          expect(payload.line.amountCents).toBe(Math.round(miscCents / 100) * 100);
          expect(payload.line.given.some((fact) => fact.source.includes("input.form1099Miscs"))).toBe(true);
          expect(payload.line.given.every((fact) => !fact.source.includes("input.additionalIncomeCents"))).toBe(true);
          expect(JSON.stringify(payload.line)).not.toContain("input.additionalIncomeCents");
        }
      }),
      { numRuns: 8 },
    );
  });

  it("keeps line 8d and line 8z explanations when offsetting manual income makes line 10 zero", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 13_000_000 }), (varyingCents) => {
        for (const offsetCents of [1_000_000, varyingCents]) {
          const input = TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "single",
            state: "none",
            roundingMode: "cents",
            additionalIncomeCents: offsetCents,
            w2s: [{ id: "w2", owner: "primary", employer: "Employer", box1WagesCents: 20_000_000, box2FedWithheldCents: 1_000_000 }],
            foreignEarnedIncome: [
              {
                owner: "primary",
                qualifyingTest: "bona_fide_residence",
                qualifyingDays: 365,
                foreignEarnedWagesCents: offsetCents,
                electForeignEarnedIncomeExclusion: true,
                electHousingExclusion: false,
              },
            ],
          });
          const line8dResult = dispatchReasoningTool("taxharness_explain_line", { input, form: "Schedule 1", line: "8d" });
          expect(line8dResult.isError).toBeUndefined();
          const line8d = parseResult<ExplainLinePayload>(line8dResult);
          expect(line8d.line.amountCents).toBe(-offsetCents);
          expect(line8d.line.label).toBe("Foreign earned income exclusion (Form 2555)");
          expect(line8d.line.given.some((fact) => fact.source === "input.foreignEarnedIncome")).toBe(true);

          const line8zResult = dispatchReasoningTool("taxharness_explain_line", { input, form: "Schedule 1", line: "8z" });
          expect(line8zResult.isError).toBeUndefined();
          const line8z = parseResult<ExplainLinePayload>(line8zResult);
          expect(line8z.line.amountCents).toBe(offsetCents);
          expect(line8z.line.given.some((fact) => fact.source === "input.additionalIncomeCents")).toBe(true);
        }
      }),
      { numRuns: 8 },
    );
  });

  it("includes a Schedule F farm loss on Schedule 1 line 10 when it is the only Part I item", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 2_000_000 }), (lossCents) => {
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "cents",
          w2s: [{ id: "w2", owner: "primary", employer: "Employer", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 }],
          scheduleF: { raisedProductsSalesCents: 0, otherFarmExpensesCents: lossCents },
        });
        const explain = dispatchReasoningTool("taxharness_explain_line", { input, form: "Schedule 1", line: "10" });
        expect(explain.isError).toBeUndefined();
        const payload = parseResult<ExplainLinePayload>(explain);
        expect(payload.line.amountCents).toBe(-lossCents);
        expect(JSON.stringify(payload.line)).not.toContain("No Schedule 1 Part I income -> $0");
        expect(
          payload.graph?.transitiveFacts.some((fact) => fact.source === "input.additionalIncomeCents" && fact.amountCents === -lossCents),
        ).toBe(true);

        const result = calculateReturn(input);
        const provenance = buildReturnProvenance(input, result);
        const line6 = provenance.federal.find((entry) => entry.form === "Schedule 1" && entry.line === "6");
        const line10 = provenance.federal.find((entry) => entry.form === "Schedule 1" && entry.line === "10");
        expect(line6?.amountCents).toBe(-lossCents);
        expect(line10?.amountCents).toBe(-lossCents);
        expect(line10?.steps.at(-1)?.from).toContain(line6?.steps.at(-1)?.id);
        expect(line10?.assumed).toEqual([]);
      }),
      { numRuns: 15 },
    );
  });

  it("routes a canceled-debt-only Schedule 1 line 8z to the contributing canceled-debt input", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 2_000_000 }), (debtCents) => {
        for (const scenario of [
          { extra: { form982: { canceledDebtCents: debtCents } }, source: "input.form982", targetLabel: "Edit Form 982 in Review" },
          {
            extra: { form1099Cs: [{ creditor: "Bank", box2AmountOfDebtDischargedCents: debtCents }] },
            source: "input.form1099Cs",
            targetLabel: "Edit Form 1099-C in Review",
          },
        ]) {
          const input = TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "single",
            state: "none",
            roundingMode: "cents",
            w2s: [{ id: "w2", owner: "primary", employer: "Employer", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 }],
            ...scenario.extra,
          });
          const explain = dispatchReasoningTool("taxharness_explain_line", { input, form: "Schedule 1", line: "8z" });
          expect(explain.isError).toBeUndefined();
          const payload = parseResult<ExplainLinePayload>(explain);
          expect(payload.line.amountCents).toBe(debtCents);
          expect(payload.line.label).toBe("Other income (canceled debt)");
          expect(payload.line.given.some((fact) => fact.source === scenario.source && fact.amountCents === debtCents)).toBe(true);
          expect(JSON.stringify(payload.line)).not.toContain("input.additionalIncomeCents");
          expect(JSON.stringify(payload.line)).not.toContain("1099-MISC");

          const result = calculateReturn(input);
          const provenance = buildReturnProvenance(input, result);
          const line = provenance.federal.find((entry) => entry.form === "Schedule 1" && entry.line === "8z");
          if (!line) throw new Error("Missing Schedule 1 line 8z provenance");
          expect(line.amountCents).toBe(debtCents);
          expect(line.given.some((fact) => fact.source === scenario.source && fact.amountCents === debtCents)).toBe(true);
          expect(JSON.stringify(line)).not.toContain("input.additionalIncomeCents");
          const targets = lineEditTargets(line, provenance.federal);
          expect(targets.map((target) => target.anchor)).toEqual(["review-section-json-fields"]);
          expect(targets[0]?.label).toBe(scenario.targetLabel);
        }
      }),
      { numRuns: 10 },
    );
  });

  it("explains a Schedule 1 line 8a NOL deduction on lines 8a and 10 with no line 8z income", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 100, max: 1_000_000 }), (varyingCents) => {
        for (const nolCents of [1_000_000, varyingCents]) {
          const input = TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "single",
            state: "none",
            roundingMode: "cents",
            w2s: [{ id: "w2", owner: "primary", employer: "Employer", box1WagesCents: 10_000_000, box2FedWithheldCents: 1_000_000 }],
            nolCarryforward: { post2017CarryforwardCents: nolCents },
          });
          const line8aResult = dispatchReasoningTool("taxharness_explain_line", { input, form: "Schedule 1", line: "8a" });
          expect(line8aResult.isError).toBeUndefined();
          const line8a = parseResult<ExplainLinePayload>(line8aResult);
          expect(line8a.line.amountCents).toBe(-nolCents);
          expect(line8a.line.label).toBe("Net operating loss deduction");
          expect(line8a.line.given.some((fact) => fact.source === "input.nolCarryforward" && fact.amountCents === -nolCents)).toBe(true);

          const line10Result = dispatchReasoningTool("taxharness_explain_line", { input, form: "Schedule 1", line: "10" });
          expect(line10Result.isError).toBeUndefined();
          const line10 = parseResult<ExplainLinePayload>(line10Result);
          expect(line10.line.amountCents).toBe(-nolCents);
          expect(JSON.stringify(line10.line)).not.toContain("No Schedule 1 Part I income -> $0");
          expect(line10.graph?.transitiveFacts.some((fact) => fact.source === "input.nolCarryforward")).toBe(true);

          const result = calculateReturn(input);
          const provenance = buildReturnProvenance(input, result);
          const line8aProvenance = provenance.federal.find((entry) => entry.form === "Schedule 1" && entry.line === "8a");
          const line10Provenance = provenance.federal.find((entry) => entry.form === "Schedule 1" && entry.line === "10");
          expect(line8aProvenance?.amountCents).toBe(-nolCents);
          expect(line10Provenance?.amountCents).toBe(-nolCents);
          expect(line10Provenance?.steps.at(-1)?.from).toContain(line8aProvenance?.steps.at(-1)?.id);
          expect(line10Provenance?.assumed).toEqual([]);
        }
      }),
      { numRuns: 8 },
    );
  });

  it("uses the generic Other income label when canceled debt combines with accelerated death benefits", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 2_000_000 }), fc.integer({ min: 1, max: 2_000_000 }), (debtCents, adbCents) => {
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "cents",
          w2s: [{ id: "w2", owner: "primary", employer: "Employer", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 }],
          form1099Cs: [{ creditor: "Bank", box2AmountOfDebtDischargedCents: debtCents }],
          acceleratedDeathBenefits: { grossBenefitsReceivedCents: adbCents },
        });
        const explain = dispatchReasoningTool("taxharness_explain_line", { input, form: "Schedule 1", line: "8z" });
        expect(explain.isError).toBeUndefined();
        const payload = parseResult<ExplainLinePayload>(explain);
        expect(payload.line.amountCents).toBe(debtCents + adbCents);
        expect(payload.line.label).toBe("Other income");
        expect(
          payload.line.given.some(
            (fact) =>
              fact.amountCents === debtCents + adbCents &&
              fact.source.includes("input.form1099Cs") &&
              fact.source.includes("input.acceleratedDeathBenefits"),
          ),
        ).toBe(true);

        const result = calculateReturn(input);
        const provenance = buildReturnProvenance(input, result);
        const line = provenance.federal.find((entry) => entry.form === "Schedule 1" && entry.line === "8z");
        expect(line?.label).toBe("Other income");
        expect(line?.amountCents).toBe(debtCents + adbCents);
      }),
      { numRuns: 8 },
    );
  });

  it("cites input.form1099SAs for standalone code-2 HSA earnings on excess contributions", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 200_000 }), (earningsCents) => {
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "cents",
          w2s: [{ id: "w2", owner: "primary", employer: "Employer", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 }],
          form1099SAs: [
            {
              payerName: "HSA Bank",
              owner: "primary",
              box1GrossDistributionCents: earningsCents,
              box2EarningsOnExcessCents: earningsCents,
              distributionCode: "2",
            },
          ],
        });
        const explain = dispatchReasoningTool("taxharness_explain_line", { input, form: "Schedule 1", line: "8z" });
        expect(explain.isError).toBeUndefined();
        const payload = parseResult<ExplainLinePayload>(explain);
        expect(payload.line.amountCents).toBe(earningsCents);
        expect(payload.line.given.some((fact) => fact.source.includes("input.form1099SAs") && fact.amountCents === earningsCents)).toBe(
          true,
        );
        expect(JSON.stringify(payload.line)).not.toContain("unattributed");
        expect(JSON.stringify(payload.line)).not.toContain("input.w2s");
      }),
      { numRuns: 10 },
    );
  });

  it("emits MA_SCHEDULE_HC_REQUIRED in MA Form 1 export warnings with zero invariants", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1_000_000, max: 20_000_000 }), fc.integer({ min: 0, max: 1_000_000 }), (wagesCents, withheldCents) => {
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          state: "MA",
          roundingMode: "wholeDollar",
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Employer",
              state: "MA",
              box1WagesCents: wagesCents,
              box2FedWithheldCents: Math.min(2_000_000, withheldCents),
              box16StateWagesCents: wagesCents,
              box17StateWithheldCents: withheldCents,
            },
          ],
        });
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        const plan = planStatePdfExports(input, result).find((candidate) => candidate.code === "MA");
        expect(plan?.formName).toBe("Form 1");
        const spec = plan?.specs[0];
        if (!spec) throw new Error("Missing MA Form 1 export spec");
        const mapped = spec.mapFields(input, result.state, result, plan?.residency);
        expect(mapped.warnings).toContain(
          "MA_SCHEDULE_HC_REQUIRED: Complete and attach Massachusetts Schedule HC (Health Care Information) with Form 1.",
        );
        expect(stateScheduleAttachments(result.state, input).map((item) => item.code)).toContain("MA_SCHEDULE_HC_REQUIRED");
      }),
      { numRuns: 12 },
    );
  });
});
