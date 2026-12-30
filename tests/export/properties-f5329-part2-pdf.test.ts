import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as fc from "fast-check";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { mapSchedule2Fields, SCHEDULE_2_FIELDS } from "../../src/export/federal/f1040s2-fields.js";
import { FORM_5329_FIELDS, form5329Triggered, mapForm5329Fields } from "../../src/export/federal/f5329-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { applyFieldValuesToDocument } from "../../src/export/pdf/pdf-merge.js";
import { reconcileOfficialPdfFields } from "../../src/export/reconcile/runtime-reconcile.js";
import type { ExportReconciliationIssue } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { reconcileSupportingForms } from "../../src/export/reconcile/runtime-reconcile-supporting.js";
import { type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const TEMPLATE_PATH = resolve(process.cwd(), "assets/forms/2025/f5329.pdf");
const HAS_TEMPLATE = existsSync(TEMPLATE_PATH);
const TEMPLATE_BYTES = HAS_TEMPLATE ? new Uint8Array(readFileSync(TEMPLATE_PATH)) : undefined;

function parseCents(text: string | undefined): bigint {
  if (!text) return 0n;
  const negative = text.startsWith("-") || text.startsWith("(");
  const [whole = "0", frac = ""] = text.replace(/[-(),]/g, "").split(".");
  const cents = BigInt(whole || "0") * 100n + BigInt(`${frac}00`.slice(0, 2));
  return negative ? -cents : cents;
}

function educationDraft(args: {
  roundingMode: RoundingMode;
  grossDollars: number;
  earningsDollars: number;
  qualifiedDollars: number;
  exceptionPct: number;
  withPartOne?: number;
}): TaxReturnInputDraft {
  const { roundingMode, grossDollars, earningsDollars, qualifiedDollars, exceptionPct, withPartOne } = args;
  const exceptionDollars = Math.floor((earningsDollars * exceptionPct) / 100);
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode,
    state: "none",
    primaryAge: 40,
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 60_000_00, box2FedWithheldCents: 5_000_00 }],
    form1099Rs:
      withPartOne === undefined
        ? []
        : [
            {
              id: "r1",
              owner: "primary",
              payer: "Plan",
              box1GrossDistributionCents: withPartOne * 100,
              box2aTaxableAmountCents: withPartOne * 100,
              box7DistributionCode: "1",
            },
          ],
    form1099Qs: [
      {
        id: "q1",
        owner: "primary",
        accountType: "529",
        box1GrossDistributionCents: grossDollars * 100,
        box2EarningsCents: earningsDollars * 100,
        box3BasisCents: (grossDollars - earningsDollars) * 100,
        qualifiedEducationExpensesCents: qualifiedDollars * 100,
        penaltyExceptionAmountCents: exceptionDollars * 100,
      },
    ],
  };
}

describe("Form 5329 Part II education account additional tax export", () => {
  it("Property: standalone Part II lines 5, 7, and 8 populate and reconcile with Form 1099-Q and Schedule 2 Line 8", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<RoundingMode>("cents", "wholeDollar"),
        fc.integer({ min: 20_000, max: 120_000 }),
        fc.integer({ min: 1_000, max: 15_000 }),
        fc.integer({ min: 0, max: 5_000 }),
        fc.integer({ min: 0, max: 25 }),
        async (roundingMode, grossDollars, earningsDollars, qualifiedDollars, exceptionPct) => {
          const draft = educationDraft({ roundingMode, grossDollars, earningsDollars, qualifiedDollars, exceptionPct });
          const input = TaxReturnInputSchema.parse(draft);
          const result = calculateReturn(input);
          const form1099Q = result.federal.form1099Q;
          if (!form1099Q) throw new Error("Expected Form 1099-Q result");
          const exceptionCents = form1099Q.forms[0]!.penaltyExceptionAmountCents;
          const taxableCents = form1099Q.totalTaxableEarningsCents;
          const additionalTaxCents = form1099Q.totalAdditionalTaxCents;
          expect(additionalTaxCents).toBeGreaterThan(0);
          expect(result.federal.form5329).toBeUndefined();
          expect(form5329Triggered(input, result)).toBe(true);

          const mapped = mapForm5329Fields(input, result);
          expect(mapped.divergence).toBeUndefined();
          expect(mapped.text[FORM_5329_FIELDS.line5EducationDistributions]).toBe(formatIrsDollarString(taxableCents, roundingMode));
          expect(mapped.text[FORM_5329_FIELDS.line6EducationExceptions]).toBe(
            exceptionCents > 0 ? formatIrsDollarString(exceptionCents, roundingMode) : undefined,
          );
          expect(mapped.text[FORM_5329_FIELDS.line7EducationSubjectToTax]).toBe(
            formatIrsDollarString(taxableCents - exceptionCents, roundingMode),
          );
          expect(mapped.text[FORM_5329_FIELDS.line8EducationAdditionalTax]).toBe(formatIrsDollarString(additionalTaxCents, roundingMode));

          const schedule2 = mapSchedule2Fields(input, result);
          expect(schedule2.divergence).toBeUndefined();
          expect(schedule2.text[SCHEDULE_2_FIELDS.line8AdditionalRetirementTax]).toBe(
            formatIrsDollarString(additionalTaxCents, roundingMode),
          );
          const issues: ExportReconciliationIssue[] = [];
          reconcileSupportingForms(result, { f5329: [mapped], f1040s2: [schedule2] }, issues);
          expect(issues).toEqual([]);
          expect(() => reconcileOfficialPdfFields(input, result, { supportingForms: { f5329: [mapped] } })).not.toThrow();
        },
      ),
      { numRuns: 50 },
    );
  });

  it("Property: combined Part I and Part II lines both populate and sum to Schedule 2 Line 8", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<RoundingMode>("cents", "wholeDollar"),
        fc.integer({ min: 20_000, max: 120_000 }),
        fc.integer({ min: 1_000, max: 15_000 }),
        fc.integer({ min: 0, max: 5_000 }),
        fc.integer({ min: 0, max: 25 }),
        fc.integer({ min: 1_000, max: 20_000 }),
        (roundingMode, grossDollars, earningsDollars, qualifiedDollars, exceptionPct, earlyDollars) => {
          const draft = educationDraft({
            roundingMode,
            grossDollars,
            earningsDollars,
            qualifiedDollars,
            exceptionPct,
            withPartOne: earlyDollars,
          });
          const input = TaxReturnInputSchema.parse(draft);
          const result = calculateReturn(input);
          const form1099Q = result.federal.form1099Q!;
          const earlyTaxCents = result.federal.earlyDistributionPenaltyCents;
          const educationTaxCents = form1099Q.totalAdditionalTaxCents;
          const expectedEarlyTaxCents = roundingMode === "wholeDollar" ? Math.round((earlyDollars * 10) / 100) * 100 : earlyDollars * 10;
          expect(earlyTaxCents).toBe(expectedEarlyTaxCents);
          expect(educationTaxCents).toBeGreaterThan(0);
          expect(form5329Triggered(input, result)).toBe(true);

          const mapped = mapForm5329Fields(input, result);
          expect(mapped.divergence).toBeUndefined();
          expect(mapped.text[FORM_5329_FIELDS.line1EarlyDistributions]).toBe(formatIrsDollarString(earlyDollars * 100, roundingMode));
          expect(mapped.text[FORM_5329_FIELDS.line4AdditionalTax]).toBe(formatIrsDollarString(earlyTaxCents, roundingMode));
          expect(mapped.text[FORM_5329_FIELDS.line5EducationDistributions]).toBe(
            formatIrsDollarString(form1099Q.totalTaxableEarningsCents, roundingMode),
          );
          expect(mapped.text[FORM_5329_FIELDS.line7EducationSubjectToTax]).toBe(
            formatIrsDollarString(form1099Q.totalTaxableEarningsCents - form1099Q.forms[0]!.penaltyExceptionAmountCents, roundingMode),
          );
          expect(mapped.text[FORM_5329_FIELDS.line8EducationAdditionalTax]).toBe(formatIrsDollarString(educationTaxCents, roundingMode));

          const schedule2 = mapSchedule2Fields(input, result);
          expect(schedule2.divergence).toBeUndefined();
          expect(schedule2.text[SCHEDULE_2_FIELDS.line8AdditionalRetirementTax]).toBe(
            formatIrsDollarString(earlyTaxCents + educationTaxCents, roundingMode),
          );
          const issues: ExportReconciliationIssue[] = [];
          reconcileSupportingForms(result, { f5329: [mapped], f1040s2: [schedule2] }, issues);
          expect(issues).toEqual([]);
          expect(() => reconcileOfficialPdfFields(input, result, { supportingForms: { f5329: [mapped] } })).not.toThrow();
        },
      ),
      { numRuns: 50 },
    );
  });

  it.skipIf(!HAS_TEMPLATE)(
    "Property: filling the official 2025 f5329.pdf reads back exact Part II printed values standalone and with Part I",
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom<RoundingMode>("cents", "wholeDollar"),
          fc.boolean(),
          fc.integer({ min: 20_000, max: 100_000 }),
          fc.integer({ min: 1_000, max: 12_000 }),
          fc.integer({ min: 0, max: 4_000 }),
          fc.integer({ min: 0, max: 25 }),
          fc.integer({ min: 1_000, max: 15_000 }),
          async (roundingMode, withPartOne, grossDollars, earningsDollars, qualifiedDollars, exceptionPct, earlyDollars) => {
            const draft = educationDraft({
              roundingMode,
              grossDollars,
              earningsDollars,
              qualifiedDollars,
              exceptionPct,
              ...(withPartOne ? { withPartOne: earlyDollars } : {}),
            });
            const input = TaxReturnInputSchema.parse(draft);
            const result = calculateReturn(input);
            const mapped = mapForm5329Fields(input, result);
            expect(mapped.divergence).toBeUndefined();
            const doc = await PDFDocument.load(TEMPLATE_BYTES!, { ignoreEncryption: true });
            const applied = applyFieldValuesToDocument(doc, "f5329", mapped, { strict: true });
            expect(applied.diagnostics).toEqual([]);
            const reloaded = await PDFDocument.load(await doc.save(), { ignoreEncryption: true });
            const form = reloaded.getForm();
            const read = (field: string) => form.getTextField(field).getText();
            expect(read(FORM_5329_FIELDS.line5EducationDistributions)).toBe(mapped.text[FORM_5329_FIELDS.line5EducationDistributions]);
            expect(read(FORM_5329_FIELDS.line6EducationExceptions)).toBe(mapped.text[FORM_5329_FIELDS.line6EducationExceptions]);
            expect(read(FORM_5329_FIELDS.line7EducationSubjectToTax)).toBe(mapped.text[FORM_5329_FIELDS.line7EducationSubjectToTax]);
            expect(read(FORM_5329_FIELDS.line8EducationAdditionalTax)).toBe(mapped.text[FORM_5329_FIELDS.line8EducationAdditionalTax]);
            expect(read(FORM_5329_FIELDS.line4AdditionalTax)).toBe(mapped.text[FORM_5329_FIELDS.line4AdditionalTax]);
            expect(parseCents(read(FORM_5329_FIELDS.line8EducationAdditionalTax))).toBe(
              BigInt(result.federal.form1099Q!.totalAdditionalTaxCents),
            );
            expect(parseCents(read(FORM_5329_FIELDS.line5EducationDistributions))).toBe(
              BigInt(result.federal.form1099Q!.totalTaxableEarningsCents),
            );
          },
        ),
        { numRuns: 18 },
      );
    },
  );
});
