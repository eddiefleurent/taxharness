import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { buildReviewQueue } from "../../src/ui/review/review-queue.js";
import {
  ADVANCED_FORMS_SECTION_ID,
  FORM_2210_AI_ANCHOR,
  FORM_2210_ANCHOR,
  FORM_2210_SCHEDULE_AI_ANCHOR,
  FORM_8615_ANCHOR,
  FORM_8615_PARENT_ANCHOR,
  FORM_8615_PARENT_INFO_ANCHOR,
  FORM_8962_ADVANCED_ANCHOR,
  FORM_8962_ANCHOR,
  FORM_8962_PARTS_IV_V_ANCHOR,
  isAdvancedFormsAnchor,
  sectionFieldAnchorId,
  warningAnchor,
} from "../../src/ui/shared/review-targets.js";

const BASE: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "cents",
  w2s: [{ id: "w2-base", employer: "Acme", owner: "primary", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 }],
};

const BASE_8962: TaxReturnInputDraft = {
  ...BASE,
  w2s: [{ id: "w2-ptc", employer: "Acme", owner: "primary", box1WagesCents: 3_000_000, box2FedWithheldCents: 300_000 }],
  form8962: { familySize: 1, annual: { enrollmentPremiumsCents: 600_000, slcspCents: 600_000, aptcCents: 0 } },
};

const KIDDIE_CHILD: TaxReturnInputDraft = {
  ...BASE,
  form8615: {
    childSubjectToKiddieTax: true,
    unearnedIncomeCents: 1_000_000,
    parentQualifiedDividendsAndLtcgCents: 0,
    otherChildrenNetUnearnedIncomeCents: 0,
    itemizedDeductionsDirectlyConnectedCents: 0,
  },
};

describe("Advanced forms review anchors", () => {
  it("maps warning codes and aliases to the advanced form anchors without overriding structured targets", () => {
    expect(ADVANCED_FORMS_SECTION_ID).toBe("review-section-advanced-forms");
    expect(FORM_8615_ANCHOR).toBe(sectionFieldAnchorId(ADVANCED_FORMS_SECTION_ID, "form8615"));
    expect(FORM_8615_PARENT_INFO_ANCHOR).toBe(FORM_8615_ANCHOR);
    expect(FORM_8615_PARENT_ANCHOR).toBe(FORM_8615_ANCHOR);
    expect(FORM_8962_ADVANCED_ANCHOR).toBe(sectionFieldAnchorId(ADVANCED_FORMS_SECTION_ID, "form8962Parts"));
    expect(FORM_8962_ANCHOR).toBe(FORM_8962_ADVANCED_ANCHOR);
    expect(FORM_8962_PARTS_IV_V_ANCHOR).toBe(FORM_8962_ADVANCED_ANCHOR);
    expect(FORM_2210_SCHEDULE_AI_ANCHOR).toBe(sectionFieldAnchorId(ADVANCED_FORMS_SECTION_ID, "form2210ScheduleAI"));
    expect(FORM_2210_ANCHOR).toBe(FORM_2210_SCHEDULE_AI_ANCHOR);
    expect(FORM_2210_AI_ANCHOR).toBe(FORM_2210_SCHEDULE_AI_ANCHOR);
    expect(isAdvancedFormsAnchor(FORM_8615_ANCHOR)).toBe(true);
    expect(isAdvancedFormsAnchor(FORM_8962_ADVANCED_ANCHOR)).toBe(true);
    expect(isAdvancedFormsAnchor(FORM_2210_SCHEDULE_AI_ANCHOR)).toBe(true);
    expect(isAdvancedFormsAnchor("review-section-tech")).toBe(false);

    expect(warningAnchor("FORM_8615_PARENT_INFO_MISSING", KIDDIE_CHILD)).toBe(FORM_8615_ANCHOR);
    expect(warningAnchor("FORM_8615_FUTURE_CODE", KIDDIE_CHILD)).toBe(FORM_8615_ANCHOR);
    expect(warningAnchor("FORM_8962_PART_IV_V_UNSUPPORTED", BASE_8962)).toBe(FORM_8962_ADVANCED_ANCHOR);
    expect(warningAnchor("FORM_8962_FUTURE_CODE", BASE_8962)).toBe(FORM_8962_ADVANCED_ANCHOR);
    expect(warningAnchor("FORM_2210_FUTURE_CODE", BASE)).toBe(FORM_2210_SCHEDULE_AI_ANCHOR);
    expect(warningAnchor("FORM_2210_ANNUAL_TOTALS_ONLY", BASE, { section: "review-section-tech" })).toBe("review-section-tech");
    expect(warningAnchor("FORM_2210_ANNUAL_TOTALS_ONLY", BASE)).toBe(FORM_2210_SCHEDULE_AI_ANCHOR);

    const queueInput: TaxReturnInputDraft = {
      ...BASE,
      w2s: [{ id: "w2-ai", employer: "Acme", owner: "primary", box1WagesCents: 8_000_000, box2FedWithheldCents: 0 }],
      form2210: { priorYearTaxCents: 500_000, priorYearAgiCents: 10_000_000 },
    };
    const queue = buildReviewQueue({
      input: queueInput,
      result: calculateReturn(queueInput),
      readiness: null,
      openFindings: [],
      audit: [],
      importWarnings: [],
    });
    expect(queue.items.find((item) => item.code === "FORM_2210_ANNUAL_TOTALS_ONLY")?.anchor).toBe("review-section-tech");
  });
});
