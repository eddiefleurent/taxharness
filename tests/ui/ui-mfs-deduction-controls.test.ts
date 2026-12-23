import { describe, expect, it } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { BLOCKER_FIELD_ANCHORS, MFS_SPOUSE_ITEMIZING_ANCHOR, warningAnchor } from "../../src/ui/shared/review-targets.js";

const MFS_BASE: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "mfs",
  state: "VA",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
  w2s: [
    {
      id: "w1",
      owner: "primary",
      employer: "Acme Corp",
      box1WagesCents: 8_000_000,
      box2FedWithheldCents: 1_200_000,
      state: "VA",
      box16StateWagesCents: 8_000_000,
      box17StateWithheldCents: 400_000,
    },
  ],
};

const readinessCodes = (input: TaxReturnInputDraft) =>
  filingReadiness(TaxReturnInputSchema.parse(input), calculateReturn(input)).reasons.map((r) => r.code);

describe("MFS spouse-itemizing election", () => {
  it("blocks export until answered and recalculates federal and state deductions for each answer", () => {
    expect(readinessCodes(MFS_BASE)).toContain("MFS_SPOUSE_ITEMIZING_CHECK");
    expect(evaluateExportGate(TaxReturnInputSchema.parse(MFS_BASE), calculateReturn(MFS_BASE)).ok).toBe(false);

    const notItemizing: TaxReturnInputDraft = { ...MFS_BASE, spouseItemizes: false };
    const afterFalse = calculateReturn(notItemizing);
    expect(readinessCodes(notItemizing)).not.toContain("MFS_SPOUSE_ITEMIZING_CHECK");
    expect(afterFalse.federal.deductionUsed).toBe("standard");
    expect(evaluateExportGate(TaxReturnInputSchema.parse(notItemizing), afterFalse).ok).toBe(true);

    const forcedZero = calculateReturn({ ...MFS_BASE, spouseItemizes: true });
    expect(forcedZero.federal.deductionUsed).toBe("itemized");
    expect(forcedZero.federal.deductionCents).toBe(0);
    expect(forcedZero.state.totalTaxCents).toBeGreaterThan(afterFalse.state.totalTaxCents);

    const forcedWithItemized = calculateReturn({ ...MFS_BASE, spouseItemizes: true, itemizedDeductionsCents: 600_000 });
    expect(forcedWithItemized.federal.deductionUsed).toBe("itemized");
    expect(forcedWithItemized.federal.deductionCents).toBe(600_000);
  });

  it("routes MFS_SPOUSE_ITEMIZING_CHECK to MFS_SPOUSE_ITEMIZING_ANCHOR", () => {
    expect(BLOCKER_FIELD_ANCHORS.MFS_SPOUSE_ITEMIZING_CHECK).toBe(MFS_SPOUSE_ITEMIZING_ANCHOR);
    expect(warningAnchor("MFS_SPOUSE_ITEMIZING_CHECK", MFS_BASE)).toBe(MFS_SPOUSE_ITEMIZING_ANCHOR);
  });
});
