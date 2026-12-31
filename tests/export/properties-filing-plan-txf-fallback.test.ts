import { describe, expect, it } from "vitest";
import { describeTxfCoverage } from "../../src/export/filing-plan/filing-plan.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { runProperty } from "../helpers/property-harness.js";

const LENDER_VARIANTS = ["missing", "empty", "whitespace"] as const;
const FILING_STATUSES: readonly FilingStatus[] = ["single", "mfj", "mfs", "hoh"];

describe("Filing plan TXF partial-draft fallback coverage", () => {
  it("property: draft Form 1098 with positive mortgage interest and missing or blank lender still counts toward Schedule A", () => {
    runProperty({
      name: "draft Form 1098 fallback lender placeholder",
      runs: 60,
      baseSeed: 20261231,
      generate: (rng) => {
        const lenderVariant = rng.pick(LENDER_VARIANTS);
        const box1MortgageInterestCents = rng.cents(100, 5_000);
        const box6PointsPaidCents = rng.bool(0.5) ? rng.cents(0, 500) : 0;
        const box10PropertyTaxesCents = rng.bool(0.5) ? rng.cents(0, 800) : 0;
        const form: Record<string, unknown> = {
          id: "f1098-draft",
          box1MortgageInterestCents,
          box6PointsPaidCents,
          box10PropertyTaxesCents,
        };
        if (lenderVariant === "empty") form.lender = "";
        if (lenderVariant === "whitespace") form.lender = "   ";
        const draft = { taxYear: 2025, filingStatus: rng.pick(FILING_STATUSES), form1098s: [form] } as unknown as TaxReturnInputDraft;
        return { draft, box1MortgageInterestCents, lenderVariant };
      },
      check: ({ draft, box1MortgageInterestCents, lenderVariant }) => {
        if (lenderVariant !== "whitespace") {
          expect(TaxReturnInputSchema.safeParse(draft).success).toBe(false);
        }
        const coverage = describeTxfCoverage(draft);
        const expectScheduleA = box1MortgageInterestCents > 0;
        expect(coverage.hasRecords).toBe(expectScheduleA);
        expect(coverage.categories.includes("schedule_a")).toBe(expectScheduleA);
        expect(coverage.coveredFormStepKeys.includes("schedule-a")).toBe(expectScheduleA);
      },
    });
  });

  it("property: incomplete W-2 fallback preserves confirmed prior-year worksheet so taxable 1099-G Box 2 counts in TXF coverage", () => {
    runProperty({
      name: "incomplete W-2 fallback preserves prior-year state refund worksheet",
      runs: 60,
      baseSeed: 20261232,
      generate: (rng) => {
        const taxYear = rng.pick([2022, 2025, 2026] as const);
        const filingStatus = rng.pick(FILING_STATUSES);
        const saltCapFloorCents = filingStatus === "mfs" ? 500_000 : 1_000_000;
        const box2StateLocalRefundCents = rng.cents(200, 3_500);
        const saltExcessCents = rng.cents(0, 50);
        const priorYearSaltPaidCents = saltCapFloorCents + saltExcessCents;
        const itemizedExcessOverStandardCents = box2StateLocalRefundCents + rng.cents(1, 100);
        const worksheetStyle = rng.pick(["nested", "top_level"] as const);
        const worksheetFields =
          worksheetStyle === "nested"
            ? {
                priorYearStateRefundWorksheet: {
                  itemizedDeductions: true,
                  priorYearSaltPaidCents,
                  priorYearSaltCapCents: saltCapFloorCents,
                  priorYearItemizedExcessOverStandardCents: itemizedExcessOverStandardCents,
                },
              }
            : {
                priorYearItemizedDeductions: true,
                priorYearSaltPaidCents,
                priorYearSaltCapCents: saltCapFloorCents,
                priorYearItemizedExcessOverStandardCents: itemizedExcessOverStandardCents,
              };
        const baseDraft = {
          taxYear,
          filingStatus,
          roundingMode: "cents",
          w2s: [{ id: "bad-w2", owner: "primary" }],
          form1099Gs: [{ id: "g1", owner: "primary", payerName: "State DOR", box2StateLocalRefundCents }],
        };
        const draft = { ...baseDraft, ...worksheetFields } as unknown as TaxReturnInputDraft;
        const unconfirmedDraft = baseDraft as unknown as TaxReturnInputDraft;
        const oracleTaxableCents = Math.min(
          Math.max(0, box2StateLocalRefundCents - saltExcessCents),
          itemizedExcessOverStandardCents,
          box2StateLocalRefundCents,
        );
        return { draft, unconfirmedDraft, oracleTaxableCents, box2StateLocalRefundCents };
      },
      check: ({ draft, unconfirmedDraft, oracleTaxableCents, box2StateLocalRefundCents }) => {
        expect(TaxReturnInputSchema.safeParse(draft).success).toBe(false);
        expect(oracleTaxableCents).toBeGreaterThan(0);
        expect(oracleTaxableCents).toBeLessThan(box2StateLocalRefundCents);
        const coverage = describeTxfCoverage(draft);
        expect(coverage.hasRecords).toBe(true);
        expect(coverage.categories.includes("form_1099_g")).toBe(true);
        expect(coverage.manualEntryNotices.some((notice) => notice.includes("1099-G Box 2") && notice.includes("reduced to"))).toBe(true);
        const unconfirmedCoverage = describeTxfCoverage(unconfirmedDraft);
        expect(unconfirmedCoverage.categories.includes("form_1099_g")).toBe(false);
      },
    });
  });
});
