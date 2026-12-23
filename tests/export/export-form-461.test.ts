import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { FORM_461_FIELDS, form461Triggered, mapForm461Fields } from "../../src/export/federal/f461-fields.js";
import { planSupportingForms } from "../../src/export/federal/supporting-forms.js";
import { generateValidatedFilingPacket } from "../../src/export/filing-pack.js";
import { reconcileBusinessInvestorBreaks } from "../../src/export/reconcile/runtime-reconcile-breaks.js";
import {
  ExportReconciliationError,
  type ExportReconciliationIssue,
  reconcileTransferSheet,
} from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const FENCE_CODE = "FORM_461_EXCESS_BUSINESS_LOSS_REVIEW";

function dollars(value: number): number {
  return value * 100;
}

function base2025Single(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: dollars(1_000_000), box2FedWithheldCents: dollars(250_000) }],
    federalDependentCredits: { dependents: [] },
    ...overrides,
  };
}

describe("Form 461 AcroForm export, transfer sheet, and strict reconciliation", () => {
  it("maps Form 461 fields, transfer sheet rows, and strict reconciliation for the 2025 reproduction", () => {
    const input = base2025Single({ scheduleCOwner: "primary", scheduleCNetProfitCents: -dollars(400_000) });
    const parsed = TaxReturnInputSchema.parse(input);
    const result = calculateReturn(input);

    expect(form461Triggered(parsed, result)).toBe(true);
    const mapped = mapForm461Fields(parsed, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[FORM_461_FIELDS.line2ScheduleC]).toBe("-400,000");
    expect(mapped.text[FORM_461_FIELDS.line9TotalIncomeLoss]).toBe("-400,000");
    expect(mapped.text[FORM_461_FIELDS.line12NetNonBusiness]).toBe("0");
    expect(mapped.text[FORM_461_FIELDS.line13Adjustment]).toBe("0");
    expect(mapped.text[FORM_461_FIELDS.line14NetBusinessIncomeLoss]).toBe("-400,000");
    expect(mapped.text[FORM_461_FIELDS.line15Threshold]).toBe("313,000");
    expect(mapped.text[FORM_461_FIELDS.line16ExcessBusinessLoss]).toBe("-87,000");

    const sheet = buildFilingTransferSheet(result);
    expect(sheet.find((row) => row.form === "Form 1040" && row.line === "Sch 1 L8p")?.amountCents).toBe(dollars(87_000));
    expect(sheet.find((row) => row.form === "Form 1040" && row.line === "Sch 1 L8z")).toBeUndefined();
    expect(sheet.find((row) => row.form === "Form 461" && row.line === "14")?.amountCents).toBe(dollars(-400_000));
    expect(sheet.find((row) => row.form === "Form 461" && row.line === "15")?.amountCents).toBe(dollars(313_000));
    expect(sheet.find((row) => row.form === "Form 461" && row.line === "16")?.amountCents).toBe(dollars(-87_000));
    expect(sheet.find((row) => row.form === "Form 461" && row.line === "Carryfwd")?.amountCents).toBe(dollars(87_000));
    expect(() => reconcileTransferSheet(result, sheet)).not.toThrow();

    const badL8p = sheet.map((row) =>
      row.form === "Form 1040" && row.line === "Sch 1 L8p" ? { ...row, amountCents: dollars(80_000) } : row,
    );
    expect(() => reconcileTransferSheet(result, badL8p)).toThrow(ExportReconciliationError);

    const injectedL8z = [...sheet, { form: "Form 1040", line: "Sch 1 L8z", label: "Other income", amountCents: dollars(87_000) }];
    expect(() => reconcileTransferSheet(result, injectedL8z)).toThrow(ExportReconciliationError);

    const validIssues: ExportReconciliationIssue[] = [];
    reconcileBusinessInvestorBreaks(result, { f461: [mapped] }, validIssues);
    expect(validIssues).toEqual([]);

    const badPdfIssues: ExportReconciliationIssue[] = [];
    reconcileBusinessInvestorBreaks(
      result,
      { f461: [{ ...mapped, text: { ...mapped.text, [FORM_461_FIELDS.line16ExcessBusinessLoss]: "-80,000" } }] },
      badPdfIssues,
    );
    expect(badPdfIssues.length).toBeGreaterThan(0);

    const divergedResult = {
      ...result,
      federal: {
        ...result.federal,
        form461: result.federal.form461 ? { ...result.federal.form461, schedule1Line8pCents: dollars(80_000) } : undefined,
      },
    };
    expect(mapForm461Fields(parsed, divergedResult).divergence?.code).toBe("FORM_461_MISMATCH");
  });

  it("attaches official 2025 f461.pdf in strict filing packets and fails closed when the template is omitted", async () => {
    const input = base2025Single({ scheduleCOwner: "primary", scheduleCNetProfitCents: -dollars(400_000) });
    const result = calculateReturn(input);
    const formsDir = resolve(process.cwd(), "assets/forms/2025");
    const requiredTemplates = ["f1040", "f1040s1", "f1040s2", "f1040sc", "f461", "f8959", "f8960", "f8995"] as const;
    if (requiredTemplates.every((key) => existsSync(resolve(formsDir, `${key}.pdf`)))) {
      const load = (key: string) => new Uint8Array(readFileSync(resolve(formsDir, `${key}.pdf`)));
      const reproSupporting = {
        f1040s1: load("f1040s1"),
        f1040s2: load("f1040s2"),
        f1040sc: load("f1040sc"),
        f461: load("f461"),
        f8959: load("f8959"),
        f8960: load("f8960"),
      };
      const reproPlan = planSupportingForms(input, result, reproSupporting);
      expect(reproPlan.attached.has("f461")).toBe(true);
      expect(reproPlan.reasons.map((r) => r.code)).not.toContain("SUPPORTING_TEMPLATE_MISSING_F461");

      const reproPacket = await generateValidatedFilingPacket(result, {
        input,
        officialTemplates: { f1040: load("f1040") },
        supportingTemplates: reproSupporting,
        strict: true,
      });
      expect(reproPacket.attachedForms).toContain("f461");
      expect(reproPacket.diagnostics).toEqual([]);
      expect(reproPacket.warnings.some((w) => /Form 461|f461/i.test(w) && /not attached|missing|skipped|could not/i.test(w))).toBe(false);

      const readyInput = base2025Single({
        w2s: [
          { id: "w1", owner: "primary", employer: "Employer", box1WagesCents: dollars(450_000), box2FedWithheldCents: dollars(50_000) },
        ],
        scheduleCOwner: "primary",
        scheduleCNetProfitCents: -dollars(400_000),
      });
      const readyResult = calculateReturn(readyInput);
      const readySupporting = {
        f1040s1: load("f1040s1"),
        f1040s2: load("f1040s2"),
        f1040sc: load("f1040sc"),
        f461: load("f461"),
        f8959: load("f8959"),
        f8995: load("f8995"),
      };
      const readyPlan = planSupportingForms(readyInput, readyResult, readySupporting);
      expect(readyPlan.attached.has("f461")).toBe(true);
      expect(readyPlan.reasons).toEqual([]);

      const readyPacket = await generateValidatedFilingPacket(readyResult, {
        input: readyInput,
        officialTemplates: { f1040: load("f1040") },
        supportingTemplates: readySupporting,
        strict: true,
      });
      expect(readyPacket.attachedForms).toContain("f461");
      expect(readyPacket.readiness.status).toBe("ready");
      expect(readyPacket.diagnostics).toEqual([]);

      const { f461: _omitted, ...withoutF461 } = readySupporting;
      const missingPlan = planSupportingForms(readyInput, readyResult, withoutF461);
      expect(missingPlan.attached.has("f461")).toBe(false);
      expect(missingPlan.reasons.map((r) => r.code)).toContain("SUPPORTING_TEMPLATE_MISSING_F461");

      const missingPacket = await generateValidatedFilingPacket(readyResult, {
        input: readyInput,
        officialTemplates: { f1040: load("f1040") },
        supportingTemplates: withoutF461,
        strict: true,
      });
      expect(missingPacket.readiness.status).toBe("draft");
      expect(missingPacket.readiness.reasons.map((r) => r.code)).toContain("SUPPORTING_TEMPLATE_MISSING_F461");
      expect(missingPacket.readiness.manualSteps.map((s) => s.code)).toContain(FENCE_CODE);

      const loadedPdf = await PDFDocument.load(readyPacket.pdf, { parseSpeed: ParseSpeeds.Fastest });
      expect(loadedPdf.getPageCount()).toBeGreaterThanOrEqual(4);
    }
  }, 15_000);

  it("handles Part II non-business capital gains and royalties cleanly on Form 461", () => {
    const input = base2025Single({
      scheduleCOwner: "primary",
      scheduleCNetProfitCents: -dollars(400_000),
      capitalLots: [
        {
          id: "lot-1",
          source: "1099-b",
          broker: "Broker",
          term: "long",
          description: "Stock",
          dateAcquired: "2020-01-01",
          dateSold: "2025-06-01",
          proceedsCents: dollars(50_000),
          costBasisCents: dollars(10_000),
        },
      ],
      form1099Miscs: [{ id: "m1", payer: "Royalty Trust", box2RoyaltiesCents: dollars(12_000) }],
    });
    const parsed = TaxReturnInputSchema.parse(input);
    const result = calculateReturn(input);
    const mapped = mapForm461Fields(parsed, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[FORM_461_FIELDS.line2ScheduleC]).toBe("-400,000");
    expect(mapped.text[FORM_461_FIELDS.line3CapitalGainLoss]).toBe("40,000");
    expect(mapped.text[FORM_461_FIELDS.line5ScheduleE]).toBe("12,000");
    expect(mapped.text[FORM_461_FIELDS.line9TotalIncomeLoss]).toBe("-348,000");
    expect(mapped.text[FORM_461_FIELDS.line10NonBusinessIncome]).toBe("52,000");
    expect(mapped.text[FORM_461_FIELDS.line12NetNonBusiness]).toBe("52,000");
    expect(mapped.text[FORM_461_FIELDS.line13Adjustment]).toBe("-52,000");
    expect(mapped.text[FORM_461_FIELDS.line14NetBusinessIncomeLoss]).toBe("-400,000");
    expect(mapped.text[FORM_461_FIELDS.line15Threshold]).toBe("313,000");
    expect(mapped.text[FORM_461_FIELDS.line16ExcessBusinessLoss]).toBe("-87,000");
  });
});
