import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import { FORM_8853_FIELDS, mapForm8853Fields } from "../../src/export/federal/f8853-fields.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { cleanReturn } from "../helpers/warning-readiness-fixtures.js";

const ltcRecord = (
  payer: string,
  box1GrossLtcBenefitsCents: number,
  overrides: Partial<{
    box2AcceleratedDeathBenefitsCents: number;
    box3PerDiem: boolean;
    box3ReimbursedAmount: boolean;
    box4QualifiedContract: boolean;
    box5ChronicallyIll: boolean;
    box5TerminallyIll: boolean;
  }> = {},
) => ({
  payer,
  box1GrossLtcBenefitsCents,
  box2AcceleratedDeathBenefitsCents: 0,
  box3PerDiem: false,
  box3ReimbursedAmount: false,
  box4QualifiedContract: false,
  box5ChronicallyIll: true,
  box5TerminallyIll: false,
  ...overrides,
});

describe("Form 1099-LTC nonqualified readiness and Form 8853 override contract", () => {
  it("property: complete reconciled Form 8853 overrides unblock nonqualified 1099-LTC export only after review and reconcile Form 8853", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 100, max: 50_000 }).map((d) => d * 100),
        fc.integer({ min: 0, max: 20_000 }).map((d) => d * 100),
        fc.integer({ min: 0, max: 50_000 }).map((d) => d * 100),
        fc.integer({ min: 0, max: 20_000 }).map((d) => d * 100),
        fc.integer({ min: 0, max: 20_000 }).map((d) => d * 100),
        fc.boolean(),
        (rawBox1Cents, rawBox2Cents, overrideGrossLtcBase, overrideQualifiedDelta, overrideAdbCents, licensed) => {
          const overrideGrossLtcCents = Math.max(overrideGrossLtcBase, 100);
          const overrideQualifiedLtcCents = Math.min(overrideGrossLtcCents, overrideQualifiedDelta);
          const effectiveQualifiedCents = overrideQualifiedLtcCents + overrideAdbCents > 0 ? overrideQualifiedLtcCents : 100;
          const grossBenefitsReceivedCents = effectiveQualifiedCents + overrideAdbCents;

          const draft = cleanReturn({
            form1099Ltcs: [
              ltcRecord("Nonqual Insurer", rawBox1Cents, {
                box2AcceleratedDeathBenefitsCents: rawBox2Cents,
                box4QualifiedContract: false,
                box5ChronicallyIll: true,
              }),
            ],
            acceleratedDeathBenefits: {
              grossBenefitsReceivedCents,
              grossLtcPaymentsCents: overrideGrossLtcCents,
              qualifiedLtcPaymentsCents: effectiveQualifiedCents,
              acceleratedDeathBenefitsCents: overrideAdbCents,
              illnessStatus: "chronically_ill",
              qualifiedLongTermCareCostsCents: 0,
              reimbursementsCents: 0,
              certifiedDays: 0,
              isPerDiem: false,
              viaticalSettlementProviderLicensed: licensed,
              form1099LtcReceived: true,
            },
          });

          const parsed = TaxReturnInputSchema.parse(draft);
          const result = calculateReturn(parsed);
          expect(result.invariants).toEqual([]);
          expect(result.warnings.some((w) => w.code === "FORM_1099_LTC_NONQUALIFIED_CONTRACT")).toBe(false);
          expect(result.warnings.some((w) => w.code === "FORM_1099_LTC_ADB_MISMATCH")).toBe(true);

          const unreviewedGate = evaluateExportGate(draft, result);
          expect(unreviewedGate.ok).toBe(false);
          expect(unreviewedGate.readiness.status).toBe("draft");
          expect(unreviewedGate.readiness.reasons.map((r) => r.code)).toEqual(["FORM_1099_LTC_ADB_MISMATCH"]);

          const reviewedDraft: TaxReturnInputDraft = { ...draft, reviewedWarnings: ["FORM_1099_LTC_ADB_MISMATCH"] };
          const reviewedGate = evaluateExportGate(reviewedDraft, result);
          expect(reviewedGate.ok).toBe(true);
          expect(reviewedGate.readiness.status).toBe("ready");
          expect(reviewedGate.readiness.reasons).toEqual([]);

          const mapped = mapForm8853Fields(parsed, result);
          expect(mapped.divergence).toBeUndefined();
          const fmtWhole = (cents: number) => Math.round(cents / 100).toLocaleString("en-US");
          expect(mapped.text[FORM_8853_FIELDS.line17GrossLtcPayments]).toBe(fmtWhole(overrideGrossLtcCents));
          expect(mapped.text[FORM_8853_FIELDS.line18QualifiedLtcPayments]).toBe(
            effectiveQualifiedCents > 0 ? fmtWhole(effectiveQualifiedCents) : undefined,
          );
          expect(mapped.text[FORM_8853_FIELDS.line19AcceleratedDeathBenefits]).toBe(
            overrideAdbCents > 0 ? fmtWhole(overrideAdbCents) : undefined,
          );
          expect(mapped.text[FORM_8853_FIELDS.line20TotalLtcAndAdb]).toBe(fmtWhole(grossBenefitsReceivedCents));
          expect(mapped.text[FORM_8853_FIELDS.line26TaxablePayments]).toBe(fmtWhole(grossBenefitsReceivedCents));
          expect(result.federal.individualBreaks?.acceleratedDeathBenefits?.grossBenefitsReceivedCents).toBe(grossBenefitsReceivedCents);
          expect(result.federal.individualBreaks?.acceleratedDeathBenefits?.taxableExcessCents).toBe(grossBenefitsReceivedCents);
        },
      ),
      { numRuns: 30 },
    );
  });

  it("property: unresolved or incomplete Form 8853 overrides keep nonqualified 1099-LTC blocked even with reviewedWarnings", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 100, max: 50_000 }).map((d) => d * 100),
        fc.integer({ min: 0, max: 20_000 }).map((d) => d * 100),
        fc.constantFrom(
          "absent",
          "unresolved_assembled",
          "zero_gross",
          "missing_all_breakdown",
          "missing_gross_ltc",
          "missing_qualified_ltc",
          "missing_adb",
          "qualified_exceeds_gross_ltc",
          "line20_sum_mismatch",
        ),
        (box1Cents, box2Cents, defect) => {
          const totalCents = box1Cents + box2Cents;
          const adbByDefect: Record<string, TaxReturnInputDraft["acceleratedDeathBenefits"]> = {
            absent: undefined,
            unresolved_assembled: {
              grossBenefitsReceivedCents: totalCents,
              grossLtcPaymentsCents: box1Cents,
              qualifiedLtcPaymentsCents: 0,
              acceleratedDeathBenefitsCents: box2Cents,
              illnessStatus: "chronically_ill",
              form1099LtcReceived: true,
            },
            zero_gross: {
              grossBenefitsReceivedCents: 0,
              grossLtcPaymentsCents: box1Cents,
              qualifiedLtcPaymentsCents: 0,
              acceleratedDeathBenefitsCents: 0,
              illnessStatus: "chronically_ill",
              form1099LtcReceived: true,
            },
            missing_all_breakdown: { grossBenefitsReceivedCents: totalCents, illnessStatus: "chronically_ill", form1099LtcReceived: true },
            missing_gross_ltc: {
              grossBenefitsReceivedCents: totalCents,
              qualifiedLtcPaymentsCents: box1Cents,
              acceleratedDeathBenefitsCents: box2Cents,
              illnessStatus: "chronically_ill",
              form1099LtcReceived: true,
            },
            missing_qualified_ltc: {
              grossBenefitsReceivedCents: totalCents,
              grossLtcPaymentsCents: box1Cents,
              acceleratedDeathBenefitsCents: box2Cents,
              illnessStatus: "chronically_ill",
              form1099LtcReceived: true,
            },
            missing_adb: {
              grossBenefitsReceivedCents: box1Cents,
              grossLtcPaymentsCents: box1Cents,
              qualifiedLtcPaymentsCents: box1Cents,
              illnessStatus: "chronically_ill",
              form1099LtcReceived: true,
            },
            qualified_exceeds_gross_ltc: {
              grossBenefitsReceivedCents: totalCents + 100,
              grossLtcPaymentsCents: box1Cents,
              qualifiedLtcPaymentsCents: box1Cents + 100,
              acceleratedDeathBenefitsCents: box2Cents,
              illnessStatus: "chronically_ill",
              form1099LtcReceived: true,
            },
            line20_sum_mismatch: {
              grossBenefitsReceivedCents: totalCents + 100,
              grossLtcPaymentsCents: box1Cents,
              qualifiedLtcPaymentsCents: box1Cents,
              acceleratedDeathBenefitsCents: box2Cents,
              illnessStatus: "chronically_ill",
              form1099LtcReceived: true,
            },
          };

          const adb = adbByDefect[defect];
          const draft = cleanReturn({
            form1099Ltcs: [
              ltcRecord("Nonqual Insurer", box1Cents, {
                box2AcceleratedDeathBenefitsCents: box2Cents,
                box4QualifiedContract: false,
                box5ChronicallyIll: true,
              }),
            ],
            ...(adb !== undefined ? { acceleratedDeathBenefits: adb } : {}),
          });

          const result = calculateReturn(draft);
          expect(result.invariants).toEqual([]);
          expect(
            result.warnings.some((w) => w.code === "FORM_1099_LTC_NONQUALIFIED_CONTRACT"),
            defect,
          ).toBe(true);

          const unreviewedGate = evaluateExportGate(draft, result);
          expect(unreviewedGate.ok, defect).toBe(false);
          expect(unreviewedGate.readiness.status, defect).toBe("draft");
          expect(
            unreviewedGate.readiness.reasons.map((r) => r.code),
            defect,
          ).toContain("FORM_1099_LTC_NONQUALIFIED_CONTRACT");

          const bypassAttempt: TaxReturnInputDraft = {
            ...draft,
            reviewedWarnings: ["FORM_1099_LTC_NONQUALIFIED_CONTRACT", "FORM_1099_LTC_ADB_MISMATCH"],
          };
          const bypassGate = evaluateExportGate(bypassAttempt, result);
          expect(bypassGate.ok, defect).toBe(false);
          expect(bypassGate.readiness.status, defect).toBe("draft");
          expect(
            bypassGate.readiness.reasons.map((r) => r.code),
            defect,
          ).toContain("FORM_1099_LTC_NONQUALIFIED_CONTRACT");
        },
      ),
      { numRuns: 35 },
    );
  });

  it("keeps mixed illness status and mixed payment type hard-blocked even when a complete Form 8853 override is entered", () => {
    const baseOverride = {
      grossBenefitsReceivedCents: 1_500_000,
      grossLtcPaymentsCents: 1_500_000,
      qualifiedLtcPaymentsCents: 1_500_000,
      acceleratedDeathBenefitsCents: 0,
      illnessStatus: "chronically_ill" as const,
      form1099LtcReceived: true,
    };

    const mixedIllness = cleanReturn({
      form1099Ltcs: [
        ltcRecord("Insurer A", 1_000_000, { box4QualifiedContract: false, box5ChronicallyIll: true, box5TerminallyIll: false }),
        ltcRecord("Insurer B", 500_000, { box4QualifiedContract: true, box5ChronicallyIll: false, box5TerminallyIll: true }),
      ],
      acceleratedDeathBenefits: baseOverride,
      reviewedWarnings: ["FORM_1099_LTC_ADB_MISMATCH", "FORM_1099_LTC_MIXED_ILLNESS_STATUS"],
    });
    const illnessRes = calculateReturn(mixedIllness);
    expect(illnessRes.warnings.some((w) => w.code === "FORM_1099_LTC_NONQUALIFIED_CONTRACT")).toBe(false);
    expect(illnessRes.warnings.some((w) => w.code === "FORM_1099_LTC_MIXED_ILLNESS_STATUS")).toBe(true);
    expect(evaluateExportGate(mixedIllness, illnessRes).ok).toBe(false);

    const mixedPay = cleanReturn({
      form1099Ltcs: [
        ltcRecord("Insurer A", 1_000_000, { box3PerDiem: true, box3ReimbursedAmount: false, box4QualifiedContract: false }),
        ltcRecord("Insurer B", 500_000, { box3PerDiem: false, box3ReimbursedAmount: true, box4QualifiedContract: true }),
      ],
      acceleratedDeathBenefits: baseOverride,
      reviewedWarnings: ["FORM_1099_LTC_ADB_MISMATCH", "FORM_1099_LTC_MIXED_PAYMENT_TYPE"],
    });
    const payRes = calculateReturn(mixedPay);
    expect(payRes.warnings.some((w) => w.code === "FORM_1099_LTC_NONQUALIFIED_CONTRACT")).toBe(false);
    expect(payRes.warnings.some((w) => w.code === "FORM_1099_LTC_MIXED_PAYMENT_TYPE")).toBe(true);
    expect(evaluateExportGate(mixedPay, payRes).ok).toBe(false);
  });
});
