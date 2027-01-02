import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import * as fc from "fast-check";
import { ParseSpeeds, PDFDocument, type PDFForm } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { loadFormManifest, parseSha256File } from "../../scripts/dev/form-manifest.js";
import { md502XLineSumsForYear } from "../../src/export/amendments/state-amendment-md-line-sums.js";
import {
  MD_502X_2026_MARYLAND_TAX_CORRECTED_FIELD,
  MD_502X_FIELDS,
  MD_502X_ROWS,
  md502XRowsForYear,
} from "../../src/export/amendments/state-amendment-md-map.js";
import { MD_502X_2025_TEMPLATE_SHA256, planStateAmendmentEntries } from "../../src/export/amendments/state-amendment-plans.js";
import { verifyReconciliation } from "../../src/export/amendments/state-amendment-verify.js";
import { fillTemplateDocument } from "../../src/export/pdf/pdf-merge.js";
import { SUPPORTED_ACROFORM_YEARS } from "../../src/shared/acroform-years.js";
import { roundToWholeDollarsCents } from "../../src/tax/core/money.js";
import type { FilingStatus } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { AuditInputSchema, calculateAmendment } from "../../src/tax/index.js";

const PDF_2026 = "assets/forms/2026/states/md_502x.pdf";
const PDF_2025 = "assets/forms/2025/states/md_502x.pdf";

function mdInput(
  taxYear: 2025 | 2026,
  filingStatus: FilingStatus,
  interestDollars: number,
  withheldDollars: number,
  estimatedDollars: number,
) {
  return AuditInputSchema.parse({
    taxYear,
    filingStatus,
    state: "MD",
    mdCounty: "Montgomery",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Example Payroll LLC",
        box1WagesCents: 7_500_000,
        box2FedWithheldCents: 1_200_000,
        state: "MD",
        box16StateWagesCents: 7_500_000,
        box17StateWithheldCents: withheldDollars * 100,
      },
    ],
    form1099Ints: interestDollars > 0 ? [{ id: "i1", payer: "Example Bank", box1InterestCents: interestDollars * 100 }] : [],
    ...(estimatedDollars > 0 ? { stateEstimatedPaymentsCents: { MD: estimatedDollars * 100 } } : {}),
  });
}

function planMd(
  taxYear: 2025 | 2026,
  filingStatus: FilingStatus,
  origInterest: number,
  corrInterest: number,
  origEst: number,
  corrEst: number,
  priorPaid: number,
  priorOverpay: number,
) {
  const original = mdInput(taxYear, filingStatus, origInterest, 3_500, origEst);
  const corrected = mdInput(taxYear, filingStatus, corrInterest, 3_500, corrEst);
  const before = calculateReturn(original);
  const after = calculateReturn(corrected);
  const report = calculateAmendment(
    corrected,
    {
      original,
      previouslyAdjusted: false,
      paidCents: 0,
      overpaymentCents: 0,
      statePayments: { MD: { paidCents: priorPaid * 100, overpaymentCents: priorOverpay * 100 } },
      reason: "income",
      confirmed: true,
    },
    calculateReturn,
  );
  const stateReport = report.states.find((s) => s.code === "MD");
  if (!stateReport) throw new Error("missing MD amendment report");
  const entries = planStateAmendmentEntries({
    code: "MD",
    input: corrected,
    beforeState: before.state,
    before,
    afterState: after.state,
    after,
    stateReport,
    report,
    amendInput: {
      isAmended: true,
      priorPaidCents: priorPaid * 100,
      priorOverpaymentCents: priorOverpay * 100,
      explanation: report.explanation,
    },
  });
  const entry = entries?.[0];
  if (!entry) throw new Error("missing MD 502X plan entry");
  return { entry, before, after, report, stateReport };
}

const readInt = (form: PDFForm, name: string): number => {
  const raw = (form.getTextField(name).getText() ?? "").trim();
  expect(raw, `${name} must be an integer dollar string`).toMatch(/^-?\d+$/);
  return Number(raw);
};

describe("TY2026 state amendment AcroForms (MD 502X staged, NJ 1040X skipped)", () => {
  it("stages md_502x with its 2026 hash while omitting discontinued nj_1040x and keeping supported years at [2025]", () => {
    const m2025 = loadFormManifest(2025);
    const m2026 = loadFormManifest(2026);
    const sha2026 = parseSha256File(readFileSync("scripts/dev/forms-2026.sha256", "utf8"));

    expect(SUPPORTED_ACROFORM_YEARS).toEqual([2025]);
    expect(m2026.stateTemplates.amendment.md_502x).toBe("MD");
    expect(m2026.downloads.md_502x?.file).toBe("states/md_502x.pdf");
    expect(m2026.downloads.md_502x?.category).toBe("state_amendment");
    expect(m2026.downloads.md_502x?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(m2026.downloads.md_502x?.sha256).not.toBe(m2025.downloads.md_502x?.sha256);
    expect(sha2026.get("states/md_502x.pdf")).toBe(m2026.downloads.md_502x?.sha256);

    expect(Object.hasOwn(m2026.stateTemplates.amendment, "nj_1040x")).toBe(false);
    expect(Object.hasOwn(m2026.downloads, "nj_1040x")).toBe(false);
    expect(sha2026.has("states/nj_1040x.pdf")).toBe(false);
  });

  it("maps 2026 estimated payments to Text Field 382/381/380 and Line 10 Col C to Text Field 376 while preserving 2025", () => {
    const m2026 = loadFormManifest(2026);
    fc.assert(
      fc.property(
        fc.constantFrom<2025 | 2026>(2025, 2026),
        fc.constantFrom<FilingStatus>("single", "mfj", "mfs", "hoh"),
        fc.integer({ min: 0, max: 3_000 }),
        fc.integer({ min: 100, max: 6_000 }),
        fc.integer({ min: 0, max: 1_500 }),
        fc.integer({ min: 0, max: 2_500 }),
        fc.integer({ min: 0, max: 600 }),
        fc.integer({ min: 0, max: 600 }),
        (taxYear, filingStatus, origInt, addInt, origEst, addEst, priorPaid, priorOverpay) => {
          const corrInt = origInt + addInt;
          const corrEst = origEst + addEst;
          const { entry } = planMd(taxYear, filingStatus, origInt, corrInt, origEst, corrEst, priorPaid, priorOverpay);
          const rows = md502XRowsForYear(taxYear);
          const text = entry.values.text;

          if (taxYear === 2026) {
            expect(entry.expectedTemplateSha256).toBe(m2026.downloads.md_502x?.sha256);
            expect(rows.estimatedPayments).toEqual(["Text Field 382", "Text Field 381", "Text Field 380"]);
            expect(text["Text Field 382"]).toBe(String(origEst));
            expect(text["Text Field 381"]).toBe(String(addEst));
            expect(text["Text Field 380"]).toBe(String(corrEst));
            expect(text["Text Field 92"]).toBeUndefined();
            expect(text["Text Field 93"]).toBeUndefined();
            expect(text["Text Field 94"]).toBeUndefined();
            expect(text[MD_502X_2026_MARYLAND_TAX_CORRECTED_FIELD]).toMatch(/^\d+$/);
            expect(Number(text[MD_502X_2026_MARYLAND_TAX_CORRECTED_FIELD])).toBe(
              Number(text[MD_502X_FIELDS.marylandTaxOriginal]) + Number(text[MD_502X_FIELDS.marylandTaxChange]),
            );
            expect(entry.values.warnings.some((w) => w.startsWith("MD_502X_LINE10_CORRECTED_MANUAL"))).toBe(false);
            expect(entry.values.warnings.some((w) => w.startsWith("MD_502X_ORIGINAL_FILING_STATUS"))).toBe(true);
            expect(entry.reconcileFields.some(([name]) => name === MD_502X_2026_MARYLAND_TAX_CORRECTED_FIELD)).toBe(true);
            expect(entry.reconcileFields.some(([name]) => name === "Text Field 380")).toBe(true);
          } else {
            expect(entry.expectedTemplateSha256).toBe(MD_502X_2025_TEMPLATE_SHA256);
            expect(rows.estimatedPayments).toEqual(MD_502X_ROWS.estimatedPayments);
            expect(text["Text Field 92"]).toBe(String(origEst));
            expect(text["Text Field 93"]).toBe(String(addEst));
            expect(text["Text Field 94"]).toBe(String(corrEst));
            expect(text["Text Field 382"]).toBeUndefined();
            expect(text["Text Field 381"]).toBeUndefined();
            expect(text["Text Field 380"]).toBeUndefined();
            expect(text[MD_502X_2026_MARYLAND_TAX_CORRECTED_FIELD]).toBeUndefined();
            expect(entry.values.warnings.some((w) => w.startsWith("MD_502X_LINE10_CORRECTED_MANUAL"))).toBe(true);
            expect(entry.values.warnings.some((w) => w.startsWith("MD_502X_ORIGINAL_FILING_STATUS"))).toBe(true);
            expect(entry.reconcileFields.some(([name]) => name === MD_502X_2026_MARYLAND_TAX_CORRECTED_FIELD)).toBe(false);
          }
        },
      ),
      { numRuns: 30 },
    );
  });

  it.skipIf(!existsSync(PDF_2026))(
    "fills and reads back the official 2026 MD Form 502X with zero missing-field diagnostics and balanced line sums",
    async () => {
      const bytes = readFileSync(PDF_2026);
      const actualSha = createHash("sha256").update(bytes).digest("hex");
      expect(actualSha).toBe(loadFormManifest(2026).downloads.md_502x?.sha256);

      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom<FilingStatus>("single", "mfj", "mfs", "hoh"),
          fc.integer({ min: 0, max: 2_500 }),
          fc.integer({ min: 250, max: 5_000 }),
          fc.integer({ min: 0, max: 1_200 }),
          fc.integer({ min: 100, max: 1_800 }),
          fc.integer({ min: 0, max: 500 }),
          fc.integer({ min: 0, max: 500 }),
          async (filingStatus, origInt, addInt, origEst, addEst, priorPaid, priorOverpay) => {
            const { entry, after } = planMd(
              2026,
              filingStatus,
              origInt,
              origInt + addInt,
              origEst,
              origEst + addEst,
              priorPaid,
              priorOverpay,
            );
            const filled = await fillTemplateDocument(new Uint8Array(bytes), entry.label, entry.values, false, false, undefined, 2026);
            expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
            expect(filled.diagnostics).toEqual([]);
            expect(verifyReconciliation({ ...entry, reconcileLineSums: md502XLineSumsForYear(2026) }, filled.readback)).toBeUndefined();

            const reloaded = await PDFDocument.load(await filled.doc.save(), { parseSpeed: ParseSpeeds.Fastest });
            const form = reloaded.getForm();
            const rows = md502XRowsForYear(2026);
            expect(readInt(form, rows.estimatedPayments[0])).toBe(origEst);
            expect(readInt(form, rows.estimatedPayments[1])).toBe(addEst);
            expect(readInt(form, rows.estimatedPayments[2])).toBe(origEst + addEst);
            const line10A = readInt(form, MD_502X_FIELDS.marylandTaxOriginal);
            const line10B = readInt(form, MD_502X_FIELDS.marylandTaxChange);
            const line10C = readInt(form, MD_502X_2026_MARYLAND_TAX_CORRECTED_FIELD);
            expect(line10C).toBe(line10A + line10B);
            expect(line10C * 100).toBe(
              roundToWholeDollarsCents(after.state.totalTaxCents - Number(filled.readback.text[rows.localAfterCredits[2]]) * 100),
            );
            expect(filled.readback.text["Text Field 375"] ?? "").toBe("");
          },
        ),
        { numRuns: 10 },
      );
    },
  );

  it.skipIf(!existsSync(PDF_2025))("keeps official 2025 MD Form 502X fill-and-readback intact on legacy fields", async () => {
    const bytes = readFileSync(PDF_2025);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(MD_502X_2025_TEMPLATE_SHA256);
    const { entry } = planMd(2025, "single", 500, 2_000, 200, 600, 100, 50);
    const filled = await fillTemplateDocument(new Uint8Array(bytes), entry.label, entry.values, false, false, undefined, 2025);
    expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
    expect(filled.diagnostics).toEqual([]);
    expect(verifyReconciliation(entry, filled.readback)).toBeUndefined();

    const reloaded = await PDFDocument.load(await filled.doc.save(), { parseSpeed: ParseSpeeds.Fastest });
    const form = reloaded.getForm();
    expect(readInt(form, MD_502X_ROWS.estimatedPayments[0])).toBe(200);
    expect(readInt(form, MD_502X_ROWS.estimatedPayments[1])).toBe(400);
    expect(readInt(form, MD_502X_ROWS.estimatedPayments[2])).toBe(600);
  });
});
