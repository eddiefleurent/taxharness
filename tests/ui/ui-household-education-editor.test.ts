import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { buildReviewQueue } from "../../src/ui/review/review-queue.js";
import { FORM_1099Q_ANCHOR, isHouseholdEducationAnchor, SCHEDULE_H_ANCHOR, warningAnchor } from "../../src/ui/shared/review-targets.js";

const BASE: TaxReturnInputDraft = {
  taxYear: 2024,
  filingStatus: "single",
  state: "none",
  roundingMode: "cents",
  w2s: [{ id: "w2-base", employer: "Acme", owner: "primary", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 }],
};

describe("Household and education review anchors", () => {
  it("resolves Schedule H and 1099-Q warning codes to household-education anchors in the review queue", () => {
    const input: TaxReturnInputDraft = {
      ...BASE,
      scheduleH: { cashWagesCents: 2_000_000 },
      form1099Qs: [
        {
          box1GrossDistributionCents: 1_000_000,
          box2EarningsCents: 500_000,
          box3BasisCents: 500_000,
          rothRolloverCents: 1_000_000,
          priorRothRolloverCents: 3_000_000,
        },
      ],
    };
    const result = calculateReturn(input);
    expect(result.warnings.map((warning) => warning.code)).toContain("FORM_1099Q_ROTH_ROLLOVER_CAPPED");
    expect(warningAnchor("FORM_1099Q_ROTH_ROLLOVER_CAPPED", input)).toBe(FORM_1099Q_ANCHOR);
    expect(warningAnchor("FORM_1099Q_FUTURE_CODE", input)).toBe(FORM_1099Q_ANCHOR);
    expect(warningAnchor("SCHEDULE_H_FUTURE_CODE", input)).toBe(SCHEDULE_H_ANCHOR);
    expect(isHouseholdEducationAnchor(FORM_1099Q_ANCHOR)).toBe(true);
    expect(isHouseholdEducationAnchor(SCHEDULE_H_ANCHOR)).toBe(true);
    expect(isHouseholdEducationAnchor("review-section-tech")).toBe(false);

    const queue = buildReviewQueue({ input, result, readiness: null, openFindings: [], audit: [], importWarnings: [] });
    const item = queue.items.find((entry) => entry.code === "FORM_1099Q_ROTH_ROLLOVER_CAPPED");
    expect(item?.anchor).toBe(FORM_1099Q_ANCHOR);
  });
});
