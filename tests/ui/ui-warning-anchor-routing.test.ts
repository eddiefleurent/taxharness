import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { SAMPLE_2025_INPUT } from "../../src/ui/draft/sample-return.js";
import {
  FOREIGN_QDCG_ANCHOR,
  FORM_1116_ANCHOR,
  FORM_5695_ANCHOR,
  HSA_FORM_8889_ANCHOR,
  JSON_ONLY_FIELD_ANCHOR,
  MFS_SPOUSE_ITEMIZING_ANCHOR,
  QBI_ANCHOR,
  SCHEDULE_A_ANCHOR,
  SCHEDULE_C_ANCHOR,
  warningAnchor,
} from "../../src/ui/shared/review-targets.js";

describe("Structured warning targets", () => {
  it("routes confirmable documentation warnings to the editor that holds the flagged entry", () => {
    const expected: Record<string, string> = {
      AUGUSTA_RULE_DOCUMENTATION_MISSING: SCHEDULE_C_ANCHOR,
      FORM_4562_COST_SEG_STUDY_INCOMPLETE: "review-section-breaks-form4562",
      FORM_5695_EXTERIOR_DOORS_UNITEMIZED: FORM_5695_ANCHOR,
      FORM_2441_OVERLAPPING_DEEMED_MONTHS: JSON_ONLY_FIELD_ANCHOR,
      SECTION_83I_ELECTION_WINDOW_EXCEEDED: "review-group-capitalLots",
    };
    for (const [code, anchor] of Object.entries(expected)) {
      expect(warningAnchor(code, SAMPLE_2025_INPUT)).toBe(anchor);
    }
  });

  it("resolves structured Form 1116 and lump-sum engine targets without stale review-section-tech fallbacks", () => {
    expect(warningAnchor("FORM_5329_PART_VII_HSA", SAMPLE_2025_INPUT)).toBe(HSA_FORM_8889_ANCHOR);
    expect(warningAnchor("FORM_8889_HSA_DETAILS", SAMPLE_2025_INPUT)).toBe(HSA_FORM_8889_ANCHOR);
    expect(warningAnchor("HSA_EXCESS_CONTRIBUTION", SAMPLE_2025_INPUT)).toBe(HSA_FORM_8889_ANCHOR);
    expect(warningAnchor("FORM_8995_REQUIRED", SAMPLE_2025_INPUT)).toBe(QBI_ANCHOR);
    expect(warningAnchor("QBI_AGGREGATION_DUPLICATE_ID", SAMPLE_2025_INPUT)).toBe(QBI_ANCHOR);
    expect(warningAnchor("QBI_AGGREGATION_IGNORED", SAMPLE_2025_INPUT)).toBe(JSON_ONLY_FIELD_ANCHOR);
    expect(warningAnchor("MFS_SPOUSE_ITEMIZING_CHECK", SAMPLE_2025_INPUT)).toBe(MFS_SPOUSE_ITEMIZING_ANCHOR);
    expect(warningAnchor("FTC_FORM_1116_QDCG_ADJUSTMENT", SAMPLE_2025_INPUT)).toBe(FOREIGN_QDCG_ANCHOR);

    const lumpInput: TaxReturnInputDraft = {
      ...SAMPLE_2025_INPUT,
      itemizedDeductionsCents: 4_000_000,
      adjustmentsToIncomeCents: 200_000,
      priorForeignTaxCreditCarryforwardCents: 50_000,
    };
    const lumpResult = calculateReturn(lumpInput);

    const lumpItemized = lumpResult.warnings.find((w) => w.code === "LUMP_SUM_ITEMIZED_DEDUCTIONS");
    if (!lumpItemized) throw new Error("LUMP_SUM_ITEMIZED_DEDUCTIONS warning missing");
    expect(lumpItemized.target).toEqual({ section: "review-section-obbb", field: "scheduleA" });
    expect(warningAnchor(lumpItemized.code, lumpInput, lumpItemized.target)).toBe(SCHEDULE_A_ANCHOR);

    const lumpAdj = lumpResult.warnings.find((w) => w.code === "LUMP_SUM_ADJUSTMENTS_TO_INCOME");
    if (!lumpAdj) throw new Error("LUMP_SUM_ADJUSTMENTS_TO_INCOME warning missing");
    expect(lumpAdj.target).toEqual({ section: "review-section-breaks" });
    expect(warningAnchor(lumpAdj.code, lumpInput, lumpAdj.target)).toBe("review-section-breaks");

    const ftcPrior = lumpResult.invariants.find((w) => w.code === "FTC_FORM_1116_REQUIRED");
    if (!ftcPrior) throw new Error("FTC_FORM_1116_REQUIRED invariant missing");
    expect(ftcPrior.target).toEqual({ section: FORM_1116_ANCHOR });
    expect(warningAnchor(ftcPrior.code, lumpInput, ftcPrior.target)).toBe(FORM_1116_ANCHOR);

    const ftcInput: TaxReturnInputDraft = {
      ...SAMPLE_2025_INPUT,
      foreignPassiveIncomeCents: 100_000,
      foreignGeneralIncomeCents: 100_000,
      foreignGeneralTaxPaidCents: 500_000,
      foreignTaxCreditVintages: [
        { basket: "passive", taxYear: 2010, amountCents: 25_000 },
        { basket: "passive", taxYear: 2024, amountCents: 500_000 },
      ],
    };
    const ftcResult = calculateReturn(ftcInput);
    for (const code of ["FTC_FORM_1116_EXPIRED", "FTC_FORM_1116_CARRYFORWARD", "FTC_FORM_1116_GENERAL_CARRYFORWARD"]) {
      const warn = ftcResult.warnings.find((w) => w.code === code);
      if (!warn) throw new Error(`${code} warning missing`);
      expect(warn.target).toEqual({ section: FORM_1116_ANCHOR });
      expect(warningAnchor(warn.code, ftcInput, warn.target)).toBe(FORM_1116_ANCHOR);
    }
  });

  it("maps federal two-letter-prefix warnings to their workbench sections instead of multistate", () => {
    expect(warningAnchor("AT_RISK_LOSS_LIMITED", SAMPLE_2025_INPUT)).toBe("review-section-business-rentals");
    expect(warningAnchor("SE_HEALTH_INSURANCE_PTC_ITERATION_APPLIED", SAMPLE_2025_INPUT)).toBe("review-section-breaks-seHealthInsurance");
    expect(
      warningAnchor("SE_HEALTH_INSURANCE_PTC_ITERATION_APPLIED", SAMPLE_2025_INPUT, { section: "review-section-breaks-seHealthInsurance" }),
    ).toBe("review-section-breaks-seHealthInsurance");
    expect(warningAnchor("SE_RETIREMENT_CONTRIBUTION_LIMITED", SAMPLE_2025_INPUT)).toBe("review-section-breaks-seRetirement");
  });

  it("routes valid state and DC prefixes to multistate and returns undefined for unknown non-state two-letter prefixes", () => {
    expect(warningAnchor("CA_UNMAPPED_WARNING", SAMPLE_2025_INPUT)).toBe("review-section-multistate");
    expect(warningAnchor("DC_UNMAPPED_WARNING", SAMPLE_2025_INPUT)).toBe("review-section-multistate");
    expect(warningAnchor("AT_UNMAPPED_WARNING", SAMPLE_2025_INPUT)).toBeUndefined();
    expect(warningAnchor("SE_UNMAPPED_WARNING", SAMPLE_2025_INPUT)).toBeUndefined();
    expect(warningAnchor("XX_UNMAPPED_WARNING", SAMPLE_2025_INPUT)).toBeUndefined();
    expect(warningAnchor("ZZ_UNMAPPED_WARNING", SAMPLE_2025_INPUT)).toBeUndefined();
  });
});
