import { describe, expect, it } from "vitest";
import { mapScheduleBFields, SCHEDULE_B_FIELDS, scheduleBInterestRowFields } from "../../src/export/federal/irs-field-maps.js";
import { ExportReconciliationError, reconcileOfficialPdfFields } from "../../src/export/reconcile/runtime-reconcile.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

function baseDraft(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme Corp", box1WagesCents: 60_000_00, box2FedWithheldCents: 6_000_00 }],
    ...overrides,
  };
}

describe("Schedule B Part I and Form 8815 mapping and strict reconciliation", () => {
  it.each(["wholeDollar", "cents"] as const)(
    "maps partial exclusion across multiple payers and passes strict reconciliation (%s)",
    (roundingMode) => {
      const input = baseDraft({
        roundingMode,
        form1099Ints: [
          { id: "i1", payer: "TreasuryDirect", box1InterestCents: 0, box3UsTreasuryInterestCents: 1_500_40 },
          { id: "i2", payer: "Ally Bank", box1InterestCents: 800_40 },
        ],
        form8815: {
          totalProceedsCents: 4_000_00,
          interestRedeemedCents: 1_500_40,
          qualifiedHigherEducationExpensesCents: 2_000_00,
          ownerAge24BeforeIssue: true,
        },
      });
      const result = calculateReturn(input);
      const sb = mapScheduleBFields(input, result);
      if (roundingMode === "wholeDollar") {
        expect(sb.text[scheduleBInterestRowFields(0).amount]).toBe("1,501");
        expect(sb.text[scheduleBInterestRowFields(1).amount]).toBe("800");
        expect(sb.text[SCHEDULE_B_FIELDS.part1Line2TotalInterest]).toBe("2,301");
        expect(sb.text[SCHEDULE_B_FIELDS.part1Line3ExcludableInterest]).toBe("750");
        expect(sb.text[SCHEDULE_B_FIELDS.part1Line4TaxableInterest]).toBe("1,551");
      } else {
        expect(sb.text[scheduleBInterestRowFields(0).amount]).toBe("1,500.40");
        expect(sb.text[scheduleBInterestRowFields(1).amount]).toBe("800.40");
        expect(sb.text[SCHEDULE_B_FIELDS.part1Line2TotalInterest]).toBe("2,300.80");
        expect(sb.text[SCHEDULE_B_FIELDS.part1Line3ExcludableInterest]).toBe("750.20");
        expect(sb.text[SCHEDULE_B_FIELDS.part1Line4TaxableInterest]).toBe("1,550.60");
      }
      expect(() => reconcileOfficialPdfFields(input, result, { scheduleB: sb })).not.toThrow();
    },
  );

  it.each(["wholeDollar", "cents"] as const)(
    "preserves gross interest on Lines 1 and 2 when Form 8815 fully excludes interest (%s)",
    (roundingMode) => {
      const input = baseDraft({
        roundingMode,
        form1099Ints: [{ id: "i1", payer: "TreasuryDirect", box1InterestCents: 0, box3UsTreasuryInterestCents: 1_200_00 }],
        form8815: {
          totalProceedsCents: 3_000_00,
          interestRedeemedCents: 1_200_00,
          qualifiedHigherEducationExpensesCents: 3_000_00,
          ownerAge24BeforeIssue: true,
        },
      });
      const result = calculateReturn(input);
      expect(result.federal.taxableInterestCents).toBe(0);
      const sb = mapScheduleBFields(input, result);
      const expectedGross = roundingMode === "wholeDollar" ? "1,200" : "1,200.00";
      const expectedZero = roundingMode === "wholeDollar" ? "0" : "0.00";
      expect(sb.text[scheduleBInterestRowFields(0).amount]).toBe(expectedGross);
      expect(sb.text[SCHEDULE_B_FIELDS.part1Line2TotalInterest]).toBe(expectedGross);
      expect(sb.text[SCHEDULE_B_FIELDS.part1Line3ExcludableInterest]).toBe(expectedGross);
      expect(sb.text[SCHEDULE_B_FIELDS.part1Line4TaxableInterest]).toBe(expectedZero);
      expect(() => reconcileOfficialPdfFields(input, result, { scheduleB: sb })).not.toThrow();
    },
  );

  it("caps Line 3 at appliedExclusionCents when uncapped Form 8815 exceeds reported interest", () => {
    const input = baseDraft({
      roundingMode: "cents",
      form1099Ints: [{ id: "i1", payer: "TreasuryDirect", box1InterestCents: 0, box3UsTreasuryInterestCents: 500_00 }],
      form8815: {
        totalProceedsCents: 2_000_00,
        interestRedeemedCents: 900_00,
        qualifiedHigherEducationExpensesCents: 2_000_00,
        ownerAge24BeforeIssue: true,
      },
    });
    const result = calculateReturn(input);
    expect(result.federal.form8815?.excludableInterestCents).toBe(900_00);
    expect(result.federal.form8815?.appliedExclusionCents).toBe(500_00);
    const sb = mapScheduleBFields(input, result);
    expect(sb.text[SCHEDULE_B_FIELDS.part1Line2TotalInterest]).toBe("500.00");
    expect(sb.text[SCHEDULE_B_FIELDS.part1Line3ExcludableInterest]).toBe("500.00");
    expect(sb.text[SCHEDULE_B_FIELDS.part1Line4TaxableInterest]).toBe("0.00");
    expect(() => reconcileOfficialPdfFields(input, result, { scheduleB: sb })).not.toThrow();
  });

  it("leaves Line 3 blank on zero-exclusion and zero-payer returns and reconciles cleanly", () => {
    const input = baseDraft({ roundingMode: "wholeDollar", form1099Ints: [] });
    const result = calculateReturn(input);
    const sb = mapScheduleBFields(input, result);
    expect(sb.text[SCHEDULE_B_FIELDS.part1Line3ExcludableInterest]).toBeUndefined();
    expect(Object.keys(sb.text)).toHaveLength(3);
    expect(() => reconcileOfficialPdfFields(input, result, { scheduleB: sb })).not.toThrow();
  });

  it("rejects Schedule B mutations on Line 1, Line 2, Line 3, or Line 4 during strict reconciliation", () => {
    const input = baseDraft({
      roundingMode: "cents",
      form1099Ints: [
        { id: "i1", payer: "TreasuryDirect", box1InterestCents: 0, box3UsTreasuryInterestCents: 1_000_00 },
        { id: "i2", payer: "Ally Bank", box1InterestCents: 600_00 },
      ],
      form8815: {
        totalProceedsCents: 2_500_00,
        interestRedeemedCents: 1_000_00,
        qualifiedHigherEducationExpensesCents: 2_500_00,
        ownerAge24BeforeIssue: true,
      },
    });
    const result = calculateReturn(input);
    const baseSb = mapScheduleBFields(input, result);
    expect(() => reconcileOfficialPdfFields(input, result, { scheduleB: baseSb })).not.toThrow();

    const mutations: Array<[string, string, string]> = [
      [scheduleBInterestRowFields(0).amount, "999.99", "part1Line1InterestSum"],
      [SCHEDULE_B_FIELDS.part1Line2TotalInterest, "1,599.99", SCHEDULE_B_FIELDS.part1Line2TotalInterest],
      [SCHEDULE_B_FIELDS.part1Line3ExcludableInterest, "999.99", SCHEDULE_B_FIELDS.part1Line3ExcludableInterest],
      [SCHEDULE_B_FIELDS.part1Line4TaxableInterest, "600.01", SCHEDULE_B_FIELDS.part1Line4TaxableInterest],
    ];

    for (const [field, badValue, expectedIssueField] of mutations) {
      const tampered = { ...baseSb, text: { ...baseSb.text, [field]: badValue } };
      let caught: unknown;
      try {
        reconcileOfficialPdfFields(input, result, { scheduleB: tampered });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ExportReconciliationError);
      const issues = caught instanceof ExportReconciliationError ? caught.issues : [];
      expect(issues.some((issue) => issue.field === expectedIssueField)).toBe(true);
    }
  });
});
