import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { mapSchedule1Fields, SCHEDULE_1_FIELDS } from "../../src/export/federal/f1040s1-fields.js";
import { mapSchedule2Fields, SCHEDULE_2_FIELDS } from "../../src/export/federal/f1040s2-fields.js";
import { mapScheduleBFields, SCHEDULE_B_PART2_MAX_ROWS, scheduleBDividendRowFields } from "../../src/export/federal/f1040sb-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { reconcileOfficialPdfFields } from "../../src/export/reconcile/runtime-reconcile-pdf.js";
import { reconcileScheduleB } from "../../src/export/reconcile/runtime-reconcile-schedule-b.js";
import type { ExportReconciliationIssue as SupportingIssue } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { reconcileSupportingForms } from "../../src/export/reconcile/runtime-reconcile-supporting.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

describe("2025 export audit round 3", () => {
  it("Property: writes Schedule 1 line 7 unemployment to the right-column amount field", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 100_000 }), (dollars) => {
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state: "none",
          form1099Gs: [{ id: "g", payerName: "State", box1UnemploymentCents: dollars * 100 }],
        });
        const result = calculateReturn(input);
        const mapped = mapSchedule1Fields(input, result);
        expect(mapped.text[SCHEDULE_1_FIELDS.line7Unemployment]).toBe(formatIrsDollarString(dollars * 100, "cents"));
        expect(mapped.text["topmostSubform[0].Page1[0].Line7_ReadOrder[0].f1_11[0]"]).toBeUndefined();
      }),
      { numRuns: 20 },
    );
  });

  it("Property: maps Schedule 2 line 17c HSA distribution tax and line 17d eligibility recapture tax separately and reconciles both", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("cents" as const, "wholeDollar" as const),
        fc.integer({ min: 10_000, max: 500_000 }),
        fc.integer({ min: 1_000, max: 200_000 }),
        (roundingMode, grossDistributionCents, failureCents) => {
          const draft: TaxReturnInputDraft = {
            taxYear: 2025,
            filingStatus: "single",
            roundingMode,
            state: "none",
            w2s: [{ id: "w", owner: "primary", employer: "Acme", box1WagesCents: 12_000_000, box2FedWithheldCents: 1_000_000 }],
            form1099SAs: [
              {
                id: "sa",
                owner: "primary",
                box1GrossDistributionCents: grossDistributionCents,
                qualifiedMedicalExpensesCents: 0,
                distributionCode: "1",
              },
            ],
            hsa: { coverage: "self", eligibleMonths: 12, lastMonthRuleFailureCents: failureCents, qhfdFailureCents: 0 },
          };
          const input = TaxReturnInputSchema.parse(draft);
          const result = calculateReturn(input);
          const hsa = result.federal.hsa;
          if (!hsa) throw new Error("missing HSA result");
          expect(hsa.primary.distributionAdditionalTaxCents).toBeGreaterThan(0);
          expect(hsa.primary.part3AdditionalTaxCents).toBeGreaterThan(0);
          const mapped = mapSchedule2Fields(input, result);
          expect(mapped.text[SCHEDULE_2_FIELDS.line17cHsaDistributionTax]).toBe(
            formatIrsDollarString(hsa.primary.distributionAdditionalTaxCents, roundingMode),
          );
          expect(mapped.text[SCHEDULE_2_FIELDS.line17dHsaEligibilityTax]).toBe(
            formatIrsDollarString(hsa.primary.part3AdditionalTaxCents, roundingMode),
          );
          expect(mapped.text[SCHEDULE_2_FIELDS.line18TotalAdditionalTaxes]).toBe(
            formatIrsDollarString(hsa.primary.distributionAdditionalTaxCents + hsa.primary.part3AdditionalTaxCents, roundingMode),
          );
          const clean: SupportingIssue[] = [];
          reconcileSupportingForms(result, { f1040s2: mapped }, clean);
          expect(clean).toEqual([]);
          for (const field of [
            SCHEDULE_2_FIELDS.line17cHsaDistributionTax,
            SCHEDULE_2_FIELDS.line17dHsaEligibilityTax,
            SCHEDULE_2_FIELDS.line18TotalAdditionalTaxes,
          ]) {
            for (const replacement of ["", "999999.99"]) {
              const issues: SupportingIssue[] = [];
              reconcileSupportingForms(result, { f1040s2: { ...mapped, text: { ...mapped.text, [field]: replacement } } }, issues);
              expect(issues.some((issue) => issue.field === field && issue.code === "line_mismatch")).toBe(true);
            }
          }
        },
      ),
      { numRuns: 20 },
    );
  });

  it("Property: reconciles Schedule B Part II dividend rows and rejects tampered or blanked rows", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("cents" as const, "wholeDollar" as const),
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 1, max: 100_000 }),
        fc.integer({ min: 0, max: 50 }),
        (roundingMode, count, baseDollars, rowSeed) => {
          const input = TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "single",
            roundingMode,
            state: "none",
            form1099Divs: Array.from({ length: count }, (_, index) => ({
              id: `d-${index}`,
              payer: `Fund ${index}`,
              box1aOrdinaryDividendsCents: (baseDollars + index + 1) * 100,
            })),
          });
          const result = calculateReturn(input);
          const mapped = mapScheduleBFields(input, result);
          const clean: SupportingIssue[] = [];
          reconcileScheduleB(result.federal, mapped, clean);
          expect(clean).toEqual([]);
          const row = rowSeed % Math.min(count, SCHEDULE_B_PART2_MAX_ROWS);
          const field = scheduleBDividendRowFields(row).amount;
          for (const replacement of ["", "999999.99"]) {
            const issues: SupportingIssue[] = [];
            reconcileScheduleB(result.federal, { ...mapped, text: { ...mapped.text, [field]: replacement } }, issues);
            expect(issues.some((issue) => issue.field === "part2Line5DividendSum" && issue.code === "line_mismatch")).toBe(true);
          }
        },
      ),
      { numRuns: 20 },
    );
  });

  it("Property: strictly reconciles Form 1040 Social Security and withholding lines and rejects line 6b or 25a tampering", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("cents" as const, "wholeDollar" as const),
        fc.integer({ min: 5_000_000, max: 15_000_000 }),
        fc.integer({ min: 100_000, max: 3_000_000 }),
        fc.integer({ min: 1_000_000, max: 4_000_000 }),
        (roundingMode, wagesCents, fedWithheldCents, ssaGrossCents) => {
          const draft: TaxReturnInputDraft = {
            taxYear: 2025,
            filingStatus: "single",
            roundingMode,
            state: "none",
            w2s: [{ id: "w", owner: "primary", employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: fedWithheldCents }],
            ssa1099s: [{ box5NetBenefitsCents: ssaGrossCents, box6FederalTaxWithheldCents: 0 }],
          };
          const input = TaxReturnInputSchema.parse(draft);
          const result = calculateReturn(input);
          expect(result.federal.socialSecurityGrossCents ?? 0).toBeGreaterThan(0);
          expect(result.federal.socialSecurityTaxableCents ?? 0).toBeGreaterThan(0);
          const mapped = mapForm1040Fields(draft, result);
          expect(() => reconcileOfficialPdfFields(draft, result, { form1040: mapped })).not.toThrow();
          for (const field of [FORM_1040_FIELDS.line6bSocialSecurityTaxable, FORM_1040_FIELDS.line25aW2Withholding]) {
            for (const replacement of ["", "999999.99"]) {
              const mutated = mapForm1040Fields(draft, result);
              mutated.text[field] = replacement;
              expect(() => reconcileOfficialPdfFields(draft, result, { form1040: mutated })).toThrow();
            }
          }
        },
      ),
      { numRuns: 20 },
    );
  });
});
