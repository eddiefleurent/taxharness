import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { diffReturns } from "../../src/workspace/diff.js";

type CalculatePayload = {
  federal: {
    totalTaxCents: number;
    totalPaymentsCents: number;
    refundOrOwedCents: number;
    estimatedTaxPenaltyCents?: number;
    amountDueWithPenaltyCents?: number;
  };
};

function calculate(input: TaxReturnInputDraft): CalculatePayload {
  const result = dispatchToolCall("taxharness_calculate", { input });
  expect(result.isError, result.content[0]?.text).toBeUndefined();
  return result.structuredContent as CalculatePayload;
}

function penaltyInput(roundingMode: "cents" | "wholeDollar", priorYearDollars: number, withheldDollars: number): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode,
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w2-1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: 150_000_00,
        box2FedWithheldCents: withheldDollars * 100,
      },
    ],
    form2210: {
      priorYearTaxCents: priorYearDollars * 100,
      priorYearAgiCents: 120_000_00,
      penaltyTiming: { estimatedPayments: [], asOfDate: "2026-04-15" },
    },
  };
}

function noPenaltyInput(
  mode: "none" | "letIrs",
  roundingMode: "cents" | "wholeDollar",
  wagesDollars: number,
  withheldDollars: number,
): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode,
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w2-1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: wagesDollars * 100,
        box2FedWithheldCents: withheldDollars * 100,
      },
    ],
    ...(mode === "letIrs"
      ? {
          form2210: {
            priorYearTaxCents: 20_000_00,
            priorYearAgiCents: 120_000_00,
            letIrsCalculatePenalty: true as const,
            penaltyTiming: { estimatedPayments: [], asOfDate: "2026-04-15" },
          },
        }
      : {}),
  };
}

describe("taxharness_calculate Form 2210 penalty summary", () => {
  it("exposes the Form 2210 penalty and the full amount due when a balance is owed", async () => {
    const rounding = fc.constantFrom("cents", "wholeDollar") as fc.Arbitrary<"cents" | "wholeDollar">;
    const caseArb = fc
      .tuple(rounding, fc.integer({ min: 1_000, max: 20_000 }), fc.integer({ min: 0, max: 100 }))
      .map(([mode, priorYearDollars, ratio]) => ({
        mode,
        priorYearDollars,
        withheldDollars: Math.floor((priorYearDollars * ratio) / 200),
      }));
    await fc.assert(
      fc.asyncProperty(caseArb, async ({ mode, priorYearDollars, withheldDollars }) => {
        const input = penaltyInput(mode, priorYearDollars, withheldDollars);
        const federal = calculate(input).federal;
        const engine = calculateReturn(input).federal;
        expect(federal.estimatedTaxPenaltyCents).toBeGreaterThan(0);
        expect(federal.refundOrOwedCents).toBe(
          federal.totalPaymentsCents - federal.totalTaxCents - (federal.estimatedTaxPenaltyCents ?? 0),
        );
        expect(federal.refundOrOwedCents).toBeLessThan(engine.refundOrOwedCents);
        expect(federal.amountDueWithPenaltyCents).toBe(-federal.refundOrOwedCents);
        expect(federal.amountDueWithPenaltyCents).toBeGreaterThan(-engine.refundOrOwedCents);
      }),
      { numRuns: 40 },
    );
  });

  it("omits the penalty and adds no penalty when none applies", async () => {
    const modeArb = fc.constantFrom("none", "letIrs") as fc.Arbitrary<"none" | "letIrs">;
    const roundingArb = fc.constantFrom("cents", "wholeDollar") as fc.Arbitrary<"cents" | "wholeDollar">;
    const caseArb = fc.tuple(modeArb, roundingArb, fc.integer({ min: 10_000, max: 250_000 }), fc.integer({ min: 0, max: 30_000 }));
    await fc.assert(
      fc.asyncProperty(caseArb, async ([mode, rounding, wagesDollars, withheldDollars]) => {
        const input = noPenaltyInput(mode, rounding, wagesDollars, withheldDollars);
        const federal = calculate(input).federal;
        const engine = calculateReturn(input).federal;
        expect(federal.refundOrOwedCents).toBe(engine.refundOrOwedCents);
        expect(federal.refundOrOwedCents).toBe(federal.totalPaymentsCents - federal.totalTaxCents);
        expect(federal.estimatedTaxPenaltyCents ?? 0).toBe(0);
        expect(federal.amountDueWithPenaltyCents).toBeUndefined();
      }),
      { numRuns: 40 },
    );
  });

  it("aligns workspace status, calculate, and compact receipts on post-penalty balance", async () => {
    const root = mkdtempSync(join(tmpdir(), "taxharness-ws-penalty-"));
    try {
      const late = (paymentCents: number): TaxReturnInputDraft => ({
        taxYear: 2025,
        filingStatus: "single",
        state: "none",
        w2s: [{ id: "w2-late", owner: "primary", employer: "Synthetic Co", box1WagesCents: 14_000_000, box2FedWithheldCents: 0 }],
        fedEstimatedPaymentsCents: paymentCents,
        form2210: {
          priorYearTaxCents: 4_000_000,
          priorYearAgiCents: 18_000_000,
          penaltyTiming: { estimatedPayments: [{ date: "2026-04-10", amountCents: paymentCents }], asOfDate: "2026-04-15" },
        },
      });
      const taxCents = calculateReturn(late(0)).federal.totalTaxCents;
      const input = late(taxCents + 10_100);
      const calculated = calculate(input).federal;
      const receipts = dispatchToolCall("taxharness_receipts", { input }).structuredContent as {
        totals: { totalTaxCents: number; totalPaymentsCents: number; estimatedTaxPenaltyCents?: number; refundOrOwedCents: number };
      };
      const opened = await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "penalty-check", input }, { root });
      expect(opened.isError, opened.content[0]?.text).toBeUndefined();
      const statusRes = await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "penalty-check" }, { root });
      expect(statusRes.isError, statusRes.content[0]?.text).toBeUndefined();
      const status = statusRes.structuredContent as {
        totals: {
          federal: { totalTaxCents: number; totalPaymentsCents: number; estimatedTaxPenaltyCents?: number; refundOrOwedCents: number };
        };
      };
      expect(calculated.estimatedTaxPenaltyCents).toBeGreaterThan(0);
      expect(calculated.refundOrOwedCents).toBe(10_100 - (calculated.estimatedTaxPenaltyCents ?? 0));
      expect(calculated.refundOrOwedCents).toBeLessThan(0);
      expect(status.totals.federal.refundOrOwedCents).toBe(calculated.refundOrOwedCents);
      expect(status.totals.federal.refundOrOwedCents).toBe(receipts.totals.refundOrOwedCents);
      expect(status.totals.federal.estimatedTaxPenaltyCents).toBe(calculated.estimatedTaxPenaltyCents);
      expect(status.totals.federal.estimatedTaxPenaltyCents).toBe(receipts.totals.estimatedTaxPenaltyCents);
      expect(
        status.totals.federal.totalPaymentsCents -
          status.totals.federal.totalTaxCents -
          (status.totals.federal.estimatedTaxPenaltyCents ?? 0),
      ).toBe(status.totals.federal.refundOrOwedCents);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reports identical Form 2210 penalty-only balance deltas in Returns Hub diff and taxharness_diff_returns", () => {
    const roundingArb = fc.constantFrom("cents", "wholeDollar") as fc.Arbitrary<"cents" | "wholeDollar">;
    const caseArb = fc.tuple(roundingArb, fc.integer({ min: 80_000, max: 200_000 }), fc.integer({ min: 5_000, max: 35_000 }));
    const withPaymentDate = (
      roundingMode: "cents" | "wholeDollar",
      wagesCents: number,
      paymentCents: number,
      date: string,
    ): TaxReturnInputDraft => ({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode,
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w2-1", owner: "primary", employer: "Synthetic Co", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
      fedEstimatedPaymentsCents: paymentCents,
      form2210: {
        priorYearTaxCents: 4_000_000,
        priorYearAgiCents: 18_000_000,
        penaltyTiming: { estimatedPayments: [{ date, amountCents: paymentCents }], asOfDate: "2026-04-15" },
      },
    });
    fc.assert(
      fc.property(caseArb, ([roundingMode, wagesDollars, paymentDollars]) => {
        const before = withPaymentDate(roundingMode, wagesDollars * 100, paymentDollars * 100, "2025-04-15");
        const after = withPaymentDate(roundingMode, wagesDollars * 100, paymentDollars * 100, "2026-04-10");
        const beforeCalc = calculate(before).federal;
        const afterCalc = calculate(after).federal;
        expect(beforeCalc.totalTaxCents).toBe(afterCalc.totalTaxCents);
        expect(beforeCalc.totalPaymentsCents).toBe(afterCalc.totalPaymentsCents);
        const expectedDelta = (beforeCalc.estimatedTaxPenaltyCents ?? 0) - (afterCalc.estimatedTaxPenaltyCents ?? 0);
        expect(expectedDelta).toBeLessThan(0);

        const hubDiff = diffReturns(before, after);
        expect(hubDiff.ok).toBe(true);
        if (!hubDiff.ok) return;
        const hubRefundLine = hubDiff.value.lines.find((line) => line.key === "refundOrOwed");
        expect(hubRefundLine?.deltaCents).toBe(expectedDelta);
        expect(hubRefundLine?.priorCents).toBe(beforeCalc.refundOrOwedCents);
        expect(hubRefundLine?.currentCents).toBe(afterCalc.refundOrOwedCents);
        expect(hubDiff.value.changed).toBe(1);

        const mcpRes = dispatchReasoningTool("taxharness_diff_returns", { before: { input: before }, after: { input: after } });
        expect(mcpRes.isError, mcpRes.content[0]?.text).toBeUndefined();
        const mcpDiff = mcpRes.structuredContent as {
          federal: Array<{ field: string; beforeCents: number; afterCents: number; deltaCents: number }>;
          refundOrOwedDeltaCents: number;
        };
        const mcpRefundLine = mcpDiff.federal.find((change) => change.field === "refundOrOwedCents");
        expect(mcpRefundLine?.beforeCents).toBe(hubRefundLine?.priorCents);
        expect(mcpRefundLine?.afterCents).toBe(hubRefundLine?.currentCents);
        expect(mcpRefundLine?.deltaCents).toBe(hubRefundLine?.deltaCents);
        expect(mcpDiff.refundOrOwedDeltaCents).toBe(hubRefundLine?.deltaCents);
      }),
      { numRuns: 30 },
    );
  });
});
