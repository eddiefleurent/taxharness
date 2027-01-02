import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import * as fc from "fast-check";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { loadFormManifest } from "../../scripts/dev/form-manifest.js";
import { planStateAmendmentEntries } from "../../src/export/amendments/state-amendment-plans.js";
import { verifyReconciliation } from "../../src/export/amendments/state-amendment-verify.js";
import { FORM_4868_FIELDS, mapForm4868Fields } from "../../src/export/federal/f4868-fields.js";
import { form8915FFieldsForYear, mapForm8915FFields } from "../../src/export/federal/f8915f-fields.js";
import { applyFieldValuesToDocument, readFormFieldValues } from "../../src/export/pdf/pdf-merge.js";
import { reconcileForm8915F } from "../../src/export/reconcile/runtime-reconcile-8915f.js";
import type { ExportReconciliationIssue } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { applyFilerToStateDocument } from "../../src/mcp/filer/fields.js";
import { SUPPORTED_ACROFORM_YEARS } from "../../src/shared/acroform-years.js";
import { type FilingStatus, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { AuditInputSchema, calculateAmendment } from "../../src/tax/index.js";

const MN_M1X_2026 = "assets/forms/2026/states/mn_m1x.pdf";
const F8915F_2026 = "assets/forms/2026/f8915f.pdf";
const F4868_2026 = "assets/forms/2026/f4868.pdf";

async function loadPinned2026(key: string, path: string) {
  const bytes = readFileSync(path);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(loadFormManifest(2026).downloads[key]?.sha256);
  return PDFDocument.load(bytes, { ignoreEncryption: true });
}

function mnInput(filingStatus: FilingStatus, wagesDollars: number, withheldDollars: number, estimatedDollars: number) {
  return AuditInputSchema.parse({
    taxYear: 2026,
    filingStatus,
    state: "MN",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "North Star Payroll LLC",
        box1WagesCents: wagesDollars * 100,
        box2FedWithheldCents: 900_000,
        state: "MN",
        box16StateWagesCents: wagesDollars * 100,
        box17StateWithheldCents: withheldDollars * 100,
      },
    ],
    ...(estimatedDollars > 0 ? { stateEstimatedPaymentsCents: { MN: estimatedDollars * 100 } } : {}),
  });
}

describe("TY2026 MN M1X, Form 8915-F (Rev. Dec 2026), and Form 4868 AcroForm contracts", () => {
  it("keeps 2026 official AcroForm gate disabled until all required templates are staged", () => {
    expect([...SUPPORTED_ACROFORM_YEARS]).toEqual([2025]);
  });

  it.skipIf(!existsSync(MN_M1X_2026))("fills, saves, and reconciles TY2026 MN M1X and rejects tampered arithmetic", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<FilingStatus>("single", "mfj", "hoh"),
        fc.integer({ min: 55_000, max: 110_000 }),
        fc.integer({ min: 1_000, max: 12_000 }),
        fc.integer({ min: 1_000, max: 6_000 }),
        fc.integer({ min: 0, max: 2_000 }),
        async (filingStatus, baseWages, deltaWages, withheld, estimated) => {
          const original = mnInput(filingStatus, baseWages, withheld, 0);
          const corrected = mnInput(filingStatus, baseWages + deltaWages, withheld, estimated);
          const before = calculateReturn(original);
          const after = calculateReturn(corrected);
          const report = calculateAmendment(
            corrected,
            {
              original,
              previouslyAdjusted: false,
              paidCents: 0,
              overpaymentCents: 0,
              statePayments: { MN: { paidCents: 25_000, overpaymentCents: 0 } },
              reason: "income",
              confirmed: true,
            },
            calculateReturn,
          );
          const stateReport = report.states.find((s) => s.code === "MN");
          if (!stateReport) throw new Error("missing MN amendment report");
          const entries = planStateAmendmentEntries({
            code: "MN",
            input: corrected,
            beforeState: before.state,
            before,
            afterState: after.state,
            after,
            stateReport,
            report,
            amendInput: { isAmended: true, priorPaidCents: 25_000, priorOverpaymentCents: 0, explanation: report.explanation },
          });
          const entry = entries?.find((candidate) => candidate.templateKey === "mn_m1x");
          if (!entry) throw new Error("missing mn_m1x amendment entry");
          expect(entry.expectedTemplateSha256).toBe(loadFormManifest(2026).downloads.mn_m1x?.sha256);

          const doc = await loadPinned2026("mn_m1x", MN_M1X_2026);
          expect(verifyReconciliation(entry, readFormFieldValues(doc))).toMatch(/readback mismatch/);
          expect(applyFieldValuesToDocument(doc, "mn_m1x", entry.values).diagnostics).toEqual([]);
          const filerResult = applyFilerToStateDocument(
            doc,
            "mn_m1x",
            {
              primary: { first: "Jane", last: "Example", ssn: "123456789" },
              ...(filingStatus === "mfj" ? { spouse: { first: "John", last: "Example", ssn: "987654321" } } : {}),
              streetAddress: "100 Main St",
              city: "Saint Paul",
              state: "MN",
              zip: "55101",
            },
            filingStatus === "mfj",
            filingStatus,
            2026,
          );
          expect(filerResult.filledFields).toBeGreaterThanOrEqual(7);

          const filled = readFormFieldValues(await PDFDocument.load(await doc.save(), { ignoreEncryption: true }));
          expect(filled.text["Your First Name and Initial"]).toBe("Jane");
          expect(filled.text["Last Name"]).toBe("Example");
          expect(Number(filled.text["1"])).toBe(baseWages);
          expect(Number(filled.text.undefined_2)).toBe(deltaWages);
          expect(Number(filled.text.undefined_3)).toBe(baseWages + deltaWages);
          expect(Number(filled.text.undefined_14)).toBe(estimated);
          expect(verifyReconciliation(entry, filled)).toBeUndefined();

          const tampered = { ...filled, text: { ...filled.text, "24": String(Number(filled.text["24"]) + 50) } };
          expect(verifyReconciliation(entry, tampered)).toMatch(/readback mismatch/);
        },
      ),
      { numRuns: 6 },
    );
  });

  it.skipIf(!existsSync(F8915F_2026))("fills, saves, and reconciles TY2026 Form 8915-F (Rev. December 2026)", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 3_000, max: 21_000 }), fc.boolean(), async (distDollars, electOut) => {
        const input = TaxReturnInputSchema.parse({
          taxYear: 2026,
          filingStatus: "single",
          state: "none",
          roundingMode: "wholeDollar",
          w2s: [{ id: "w1", owner: "primary", employer: "Example Corp", box1WagesCents: 6_000_000, box2FedWithheldCents: 800_000 }],
          form1099Rs: [
            {
              id: "r1",
              payer: "Employer 401k",
              box1GrossDistributionCents: distDollars * 100,
              box2aTaxableAmountCents: distDollars * 100,
              box7DistributionCode: "1",
              iraSepSimple: false,
              qualifiedDisasterRecoveryDistribution: true,
              disasterId: "DR-4827-NC",
              electOutOfThreeYearDisasterSpread: electOut,
            },
          ],
        });
        const result = calculateReturn(input);
        const mapped = mapForm8915FFields(input, result);
        const doc = await loadPinned2026("f8915f", F8915F_2026);
        expect(applyFieldValuesToDocument(doc, "f8915f", mapped).diagnostics).toEqual([]);
        const F = form8915FFieldsForYear(2026);
        const readback = readFormFieldValues(await PDFDocument.load(await doc.save(), { ignoreEncryption: true }));
        const dollars = (field: string) => Number((readback.text[field] ?? "").replaceAll(",", ""));
        expect(readback.checkboxes["topmostSubform[0].Page1[0].c1_1[5]"]).toBe(true);
        expect(readback.checkboxes["topmostSubform[0].Page1[0].c1_2[5]"]).toBe(true);
        expect(readback.checkboxes["topmostSubform[0].Page1[0].c1_2[6]"]).toBe(false);
        expect(readback.checkboxes[F.line8Yes]).toBe(true);
        expect(Boolean(readback.checkboxes[F.line11ElectOut])).toBe(electOut);
        expect(dollars(F.line5aColA)).toBe(distDollars);
        expect(dollars(F.line5cColA)).toBe(distDollars);
        expect(dollars(F.line5cColB)).toBe(distDollars);
        expect(dollars(F.line6TotalQualified)).toBe(distDollars);

        const issues: ExportReconciliationIssue[] = [];
        reconcileForm8915F(result, { f8915f: [readback] }, issues, input);
        expect(issues).toEqual([]);

        const badIssues: ExportReconciliationIssue[] = [];
        const tampered = { ...readback, text: { ...readback.text, [F.line6TotalQualified]: String(distDollars + 100) } };
        reconcileForm8915F(result, { f8915f: [tampered] }, badIssues, input);
        expect(badIssues.length).toBeGreaterThan(0);
      }),
      { numRuns: 6 },
    );
  });

  it.skipIf(!existsSync(F8915F_2026))(
    "maps TY2026 Form 8915-F excess distributions above $22,000 to line 5c col B and line 7",
    async () => {
      await fc.assert(
        fc.asyncProperty(fc.integer({ min: 22_001, max: 50_000 }), async (distDollars) => {
          const input = TaxReturnInputSchema.parse({
            taxYear: 2026,
            filingStatus: "single",
            state: "none",
            roundingMode: "wholeDollar",
            w2s: [{ id: "w1", owner: "primary", employer: "Example Corp", box1WagesCents: 6_000_000, box2FedWithheldCents: 800_000 }],
            form1099Rs: [
              {
                id: "r1",
                payer: "Employer 401k",
                box1GrossDistributionCents: distDollars * 100,
                box2aTaxableAmountCents: distDollars * 100,
                box7DistributionCode: "1",
                iraSepSimple: false,
                qualifiedDisasterRecoveryDistribution: true,
                disasterId: "DR-4827-NC",
                electOutOfThreeYearDisasterSpread: false,
              },
            ],
          });
          const result = calculateReturn(input);
          const mapped = mapForm8915FFields(input, result);
          const doc = await loadPinned2026("f8915f", F8915F_2026);
          expect(applyFieldValuesToDocument(doc, "f8915f", mapped).diagnostics).toEqual([]);
          const F = form8915FFieldsForYear(2026);
          const readback = readFormFieldValues(await PDFDocument.load(await doc.save(), { ignoreEncryption: true }));
          const dollars = (field: string) => Number((readback.text[field] ?? "").replaceAll(",", ""));
          expect(readback.checkboxes["topmostSubform[0].Page1[0].c1_1[5]"]).toBe(true);
          expect(readback.checkboxes["topmostSubform[0].Page1[0].c1_2[5]"]).toBe(true);
          expect(readback.checkboxes["topmostSubform[0].Page1[0].c1_2[6]"]).toBe(false);
          expect(dollars(F.line5cColA)).toBe(distDollars);
          expect(dollars(F.line5cColB)).toBe(22_000);
          expect(dollars(F.line6TotalQualified)).toBe(22_000);
          expect(dollars(F.line7TaxableExcess)).toBe(distDollars - 22_000);
        }),
        { numRuns: 4 },
      );
    },
  );

  it.skipIf(!existsSync(F4868_2026))("fills and reads back TY2026 Form 4868 (Dec 2026 revision) with zero diagnostics", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 60_000, max: 140_000 }), fc.integer({ min: 1_000, max: 8_000 }), async (wages, withheld) => {
        const input = TaxReturnInputSchema.parse({
          taxYear: 2026,
          filingStatus: "single",
          state: "none",
          roundingMode: "wholeDollar",
          w2s: [
            { id: "w1", owner: "primary", employer: "Example Corp", box1WagesCents: wages * 100, box2FedWithheldCents: withheld * 100 },
          ],
        });
        const result = calculateReturn(input);
        const mapped = mapForm4868Fields(result, {
          firstName: "Jane",
          lastName: "Example",
          ssn: "123-45-6789",
          address: "100 Main St",
          city: "Austin",
          state: "TX",
          zipCode: "78701",
        });
        const doc = await loadPinned2026("f4868", F4868_2026);
        expect(applyFieldValuesToDocument(doc, "f4868", mapped).diagnostics).toEqual([]);
        const readback = readFormFieldValues(await PDFDocument.load(await doc.save(), { ignoreEncryption: true }));
        expect(readback.text[FORM_4868_FIELDS.name]).toBe("Jane Example");
        expect(readback.text[FORM_4868_FIELDS.line4EstimateTotalTax]).toBe(mapped.text[FORM_4868_FIELDS.line4EstimateTotalTax]);
        expect(readback.text[FORM_4868_FIELDS.line5TotalPayments]).toBe(mapped.text[FORM_4868_FIELDS.line5TotalPayments]);
        expect(readback.text[FORM_4868_FIELDS.line6BalanceDue]).toBe(mapped.text[FORM_4868_FIELDS.line6BalanceDue]);
      }),
      { numRuns: 5 },
    );
  });
});
