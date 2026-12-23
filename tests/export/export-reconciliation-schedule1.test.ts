import { describe, expect, it } from "vitest";
import { mapSchedule1Fields, SCHEDULE_1_FIELDS } from "../../src/export/federal/f1040s1-fields.js";
import { reconcileSupportingForms } from "../../src/export/reconcile/runtime-reconcile-supporting.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

describe("Schedule 1 line 8b and 8f reconciliation", () => {
  it("flags independent mutations of gambling line 8b and Form 8889 line 8f", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 8_000_000, box2FedWithheldCents: 0 }],
      gamblingWinningsCents: 300_000,
      hsa: { coverage: "self", eligibleMonths: 12, lastMonthRuleFailureCents: 90_000, qhfdFailureCents: 40_000 },
    };
    const parsed = TaxReturnInputSchema.parse(input);
    const result = calculateReturn(parsed);
    expect(result.invariants).toEqual([]);
    expect(result.federal.gamblingWinningsCents).toBe(300_000);
    expect(result.federal.hsa?.part3TotalIncomeCents).toBe(130_000);
    const mapped = mapSchedule1Fields(parsed, result);
    expect(mapped.text[SCHEDULE_1_FIELDS.line8bGambling]).toContain("3,000");
    expect(mapped.text[SCHEDULE_1_FIELDS.line8fForm8889]).toContain("1,300");
    const clean: Parameters<typeof reconcileSupportingForms>[2] = [];
    reconcileSupportingForms(result, { f1040s1: mapped }, clean);
    expect(clean).toEqual([]);
    for (const field of [SCHEDULE_1_FIELDS.line8bGambling, SCHEDULE_1_FIELDS.line8fForm8889]) {
      const issues: Parameters<typeof reconcileSupportingForms>[2] = [];
      reconcileSupportingForms(result, { f1040s1: { ...mapped, text: { ...mapped.text, [field]: "1.00" } } }, issues);
      expect(issues).toEqual([{ scope: "supporting", code: "line_mismatch", field }]);
    }
  });
});
