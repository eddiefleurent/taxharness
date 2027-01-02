import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import {
  HSA_FORM_8889_ANCHOR,
  JSON_ONLY_FIELD_ANCHOR,
  MFS_SPOUSE_ITEMIZING_ANCHOR,
  QBI_ANCHOR,
  SCHEDULE_A_ANCHOR,
  warningAnchor,
} from "../../src/ui/shared/review-targets.js";

const BASE: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "mfj",
  state: "none",
  roundingMode: "cents",
  w2s: [{ id: "w2-1", owner: "primary", employer: "Acme Corp", box1WagesCents: 25_000_000, box2FedWithheldCents: 4_000_000 }],
};

describe("Warning anchor mappings for Schedule A, HSA, QSBS, and QBI", () => {
  it("routes warning codes to their dedicated domain editor anchors", () => {
    expect(warningAnchor("LUMP_SUM_ITEMIZED_DEDUCTIONS", BASE)).toBe(SCHEDULE_A_ANCHOR);
    expect(warningAnchor("MFS_SPOUSE_ITEMIZING_CHECK", BASE)).toBe(MFS_SPOUSE_ITEMIZING_ANCHOR);
    expect(warningAnchor("MORTGAGE_MIXED_GRANDFATHERED_DEBT_REVIEW", BASE)).toBe(SCHEDULE_A_ANCHOR);
    expect(warningAnchor("SCHEDULE_A_SALT_REVIEW", BASE)).toBe(SCHEDULE_A_ANCHOR);

    expect(warningAnchor("FORM_8889_HSA_DETAILS", BASE)).toBe(HSA_FORM_8889_ANCHOR);
    expect(warningAnchor("FORM_5329_PART_VII_HSA", BASE)).toBe(HSA_FORM_8889_ANCHOR);
    expect(warningAnchor("HSA_EXCESS_CONTRIBUTION", BASE)).toBe(HSA_FORM_8889_ANCHOR);

    expect(warningAnchor("QSBS_EXCLUSION_REVIEW", BASE)).toBe("review-group-capitalLots");

    expect(warningAnchor("FORM_8995_REQUIRED", BASE)).toBe(QBI_ANCHOR);
    expect(warningAnchor("QBI_AGGREGATION_SSTB_REJECTED", BASE)).toBe(JSON_ONLY_FIELD_ANCHOR);
  });
});
