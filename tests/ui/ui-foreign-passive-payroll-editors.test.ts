import { describe, expect, it } from "vitest";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { updateRowField } from "../../src/ui/review/review-edits.js";
import {
  ADVANCED_FORMS_SECTION_ID,
  FOREIGN_QDCG_ANCHOR,
  FORM_1116_ANCHOR,
  FORM_1116_FTC_ANCHOR,
  FORM_4137_ANCHOR,
  FORM_8582_ANCHOR,
  FORM_8582_PASSIVE_ANCHOR,
  FORM_8919_ANCHOR,
  sectionFieldAnchorId,
  warningAnchor,
} from "../../src/ui/shared/review-targets.js";

const BASE: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "cents",
  w2s: [{ id: "w2-base", employer: "Acme", owner: "primary", box1WagesCents: 10_000_000, box2FedWithheldCents: 1_000_000 }],
};

const FOREIGN: TaxReturnInputDraft = {
  ...BASE,
  form1099Divs: [{ id: "div-ftc", payer: "Foreign Fund", box1aOrdinaryDividendsCents: 50_000, box7ForeignTaxPaidCents: 500_000 }],
};

describe("W-2 Box 7 row edits", () => {
  it("clamps a negative Box 7 Social Security tips edit to zero and stays schema-valid", () => {
    const input: TaxReturnInputDraft = {
      ...BASE,
      w2s: [
        {
          id: "w2-high",
          employer: "HighCo",
          owner: "primary",
          box1WagesCents: 17_000_000,
          box2FedWithheldCents: 2_000_000,
          box3SsWagesCents: 17_000_000,
          box7SocialSecurityTipsCents: 0,
        },
      ],
    };
    const clamped = updateRowField(input, "w2s", 0, "box7SocialSecurityTipsCents", -500);
    expect(clamped.w2s?.[0]?.box7SocialSecurityTipsCents).toBe(0);
    expect(() => TaxReturnInputSchema.parse(clamped)).not.toThrow();
  });
});

describe("Foreign, passive, and payroll review anchors", () => {
  it("resolves warning codes to advanced-form anchors while preserving QDCG routing", () => {
    expect(FORM_1116_ANCHOR).toBe(sectionFieldAnchorId(ADVANCED_FORMS_SECTION_ID, "form1116"));
    expect(FORM_1116_FTC_ANCHOR).toBe(FORM_1116_ANCHOR);
    expect(FORM_8582_ANCHOR).toBe(sectionFieldAnchorId(ADVANCED_FORMS_SECTION_ID, "form8582"));
    expect(FORM_8582_PASSIVE_ANCHOR).toBe(FORM_8582_ANCHOR);
    expect(FORM_4137_ANCHOR).toBe(sectionFieldAnchorId(ADVANCED_FORMS_SECTION_ID, "form4137"));
    expect(FORM_8919_ANCHOR).toBe(sectionFieldAnchorId(ADVANCED_FORMS_SECTION_ID, "form8919"));
    expect(warningAnchor("FORM_1116_ATTACHMENT_REQUIRED", FOREIGN)).toBe(FORM_1116_ANCHOR);
    expect(warningAnchor("FORM_1116_FUTURE_CODE", FOREIGN)).toBe(FORM_1116_ANCHOR);
    expect(warningAnchor("FTC_FORM_1116_REQUIRED", FOREIGN)).toBe(FORM_1116_ANCHOR);
    expect(warningAnchor("FTC_FORM_1116_CARRYFORWARD", FOREIGN)).toBe(FORM_1116_ANCHOR);
    expect(warningAnchor("FTC_FORM_1116_QDCG_ADJUSTMENT", FOREIGN)).toBe(FOREIGN_QDCG_ANCHOR);
    expect(warningAnchor("FORM_8582_REQUIRED", FOREIGN)).toBe(FORM_8582_ANCHOR);
    expect(warningAnchor("FORM_8582_FUTURE_CODE", FOREIGN)).toBe(FORM_8582_ANCHOR);
    expect(warningAnchor("PASSIVE_LOSS_LIMITED_FORM_8582", FOREIGN)).toBe(FORM_8582_ANCHOR);
    expect(warningAnchor("PASSIVE_DISPOSITION_SECTION_469G", FOREIGN)).toBe(FORM_8582_ANCHOR);
    expect(warningAnchor("PASSIVE_FUTURE_CODE", FOREIGN)).toBe(FORM_8582_ANCHOR);
    expect(warningAnchor("FORM_4137_FUTURE_CODE", FOREIGN)).toBe(FORM_4137_ANCHOR);
    expect(warningAnchor("FORM_8919_FUTURE_CODE", FOREIGN)).toBe(FORM_8919_ANCHOR);
  });
});
