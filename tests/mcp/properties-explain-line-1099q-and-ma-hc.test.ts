import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { stateScheduleAttachments } from "../../src/export/states/state-schedule-attachments.js";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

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
