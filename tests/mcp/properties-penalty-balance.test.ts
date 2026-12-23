import { describe, expect, it } from "vitest";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { dispatchFilingToolCall } from "../../src/mcp/core/filing-tools.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const TOTAL_TAX = 25_067_00;
const PENALTY = 698_00;

const household = (withheldCents: number, letIrsCalculatePenalty = false): TaxReturnInputDraft => ({
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
  w2s: [{ id: "w1", owner: "primary", employer: "Synthetic Employer", box1WagesCents: 150_000_00, box2FedWithheldCents: withheldCents }],
  form2210: {
    priorYearTaxCents: 20_000_00,
    priorYearAgiCents: 120_000_00,
    ...(letIrsCalculatePenalty ? { letIrsCalculatePenalty } : {}),
    penaltyTiming: { estimatedPayments: [], asOfDate: "2026-04-15" },
  },
});

interface Reconciled {
  matched: boolean;
  federalDiffs: { field: string; diffCents: number; withinTolerance: boolean }[];
  likelyCauses: string[];
}

function reconcile(input: TaxReturnInputDraft, refundOrOwedCents: number, totalTaxCents = TOTAL_TAX): Reconciled {
  const external = { federal: { agiCents: 150_000_00, taxableIncomeCents: 134_250_00, totalTaxCents, refundOrOwedCents } };
  const result = dispatchFilingToolCall("taxharness_reconcile_external", { input, external, toleranceCents: 0 });
  expect(result?.isError, result?.content[0]?.text).toBeUndefined();
  return JSON.parse(result?.content[0]?.text ?? "null");
}

describe("refund or owed checkpoints include the Form 1040 line 38 penalty", () => {
  const underpaid = household(5_000_00);
  const owedOnLine37 = -(TOTAL_TAX - 5_000_00 + PENALTY);

  it("matches the line 37 amount a provider shows, not line 24 minus line 33", () => {
    expect(reconcile(underpaid, owedOnLine37)).toMatchObject({ matched: true, likelyCauses: [] });
    expect(buildFilingPlan(underpaid, calculateReturn(underpaid)).expectedTotals.federal.refundOrOwedCents).toBe(owedOnLine37);
  });

  it("names the penalty when the provider leaves it out, and does not send the user after AMT or credits", () => {
    const { matched, federalDiffs, likelyCauses } = reconcile(underpaid, owedOnLine37 + PENALTY);
    expect(matched).toBe(false);
    expect(federalDiffs.filter((diff) => !diff.withinTolerance)).toMatchObject([{ field: "refundOrOwedCents", diffCents: PENALTY }]);
    expect(likelyCauses).toHaveLength(1);
    expect(likelyCauses[0]).toContain("$698.00 estimated tax penalty");
  });

  it("still points at the tax when total tax differs as well", () => {
    const { likelyCauses } = reconcile(underpaid, owedOnLine37 + PENALTY, TOTAL_TAX + 100_00);
    expect(likelyCauses.some((cause) => cause.includes("AMT"))).toBe(true);
  });

  it("leaves the penalty out when the IRS will bill it", () => {
    const billed = household(5_000_00, true);
    expect(reconcile(billed, -(TOTAL_TAX - 5_000_00)).matched).toBe(true);
    expect(reconcile(billed, owedOnLine37).matched).toBe(false);
  });

  it("keeps a refund without a penalty unchanged", () => {
    expect(reconcile(household(26_000_00), 26_000_00 - TOTAL_TAX).matched).toBe(true);
  });
});
