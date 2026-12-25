import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms } from "../../src/export/acroform-filler.js";
import { buildPaperPacketAttachments } from "../../src/export/filing-plan/filing-plan-attachments.js";
import { evaluateReturn2026Readiness } from "../../src/export/readiness-matrix-2026.js";
import { IN_IT40PNR_FIELDS } from "../../src/export/states/ne-ky-in-field-maps.js";
import { fillStatePlanSpecs, planStatePdfExports, stateExportManualSteps } from "../../src/export/states/state-acroform-registry.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { defaultSyntheticStateTemplate, defaultSyntheticTemplate } from "../helpers/synthetic-templates.js";

function makeOhInCommuter(extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "OH",
    inNonresidentWorkCounty: "Marion",
    w2s: [
      {
        id: "w-in",
        owner: "primary",
        employer: "Indiana Employer",
        state: "IN",
        box1WagesCents: 10_000_000,
        box2FedWithheldCents: 1_800_000,
        box3SsWagesCents: 0,
        box7SocialSecurityTipsCents: 0,
        socialSecurityTaxWithheldCents: 0,
        box6MedicareWithheldCents: 0,
        box16StateWagesCents: 10_000_000,
        box17StateWithheldCents: 0,
        box19LocalWithheldCents: 200_000,
      },
    ],
    partYearStates: [
      { state: "OH", residency: "full_year" },
      { state: "IN", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
    ],
    ...extra,
  };
}

describe("Indiana Form IT-40RNR PDF export fallback", () => {
  it("never exports a mismatched IT-40PNR AcroForm for a Form IT-40RNR return and falls back to a structured IT-40RNR worksheet", async () => {
    const input = makeOhInCommuter();
    const result = calculateReturn(input);
    const ind = result.stateReturns!.find((r) => r.code === "IN")!;
    expect(ind.formName).toBe("Form IT-40RNR");
    expect(ind.localTaxCents).toBe(202_000);
    expect(ind.totalTaxCents).toBe(202_000);

    const plans = planStatePdfExports(input, result);
    const ohPlan = plans.find((p) => p.code === "OH")!;
    const inPlan = plans.find((p) => p.code === "IN")!;
    expect(ohPlan.tier).toBe("official");
    expect(ohPlan.specs.map((s) => s.key)).toEqual(["oh_it1040"]);
    expect(inPlan.tier).toBe("worksheet");
    expect(inPlan.formName).toBe("Form IT-40RNR");
    expect(inPlan.specs).toEqual([]);
    expect(inPlan.acroformUnavailableCode).toBe("STATE_ACROFORM_RESIDENCY_UNSUPPORTED");
    expect(inPlan.acroformUnavailableReason).toContain("IT-40RNR");

    const f1040 = await defaultSyntheticTemplate("f1040");
    const stateTemplates = { in_it40pnr: await defaultSyntheticStateTemplate("in_it40pnr") };
    const filled = await fillOfficialIrsForms(input, result, { f1040: f1040!, stateTemplates });
    expect(filled.stateForms?.in_it40pnr).toBeUndefined();

    const inExport = filled.stateExports?.find((e) => e.code === "IN");
    expect(inExport).toEqual(
      expect.objectContaining({
        code: "IN",
        tier: "worksheet",
        formName: "Form IT-40RNR",
        templateKeys: [],
        fallback: true,
        fallbackCode: "STATE_ACROFORM_RESIDENCY_UNSUPPORTED",
      }),
    );
    expect(filled.warnings.some((w) => w.includes("IT-40RNR"))).toBe(true);

    const manualSteps = stateExportManualSteps(filled.stateExports);
    expect(manualSteps.some((step) => step.code === "STATE_ACROFORM_RESIDENCY_UNSUPPORTED" && step.message.includes("IT-40RNR"))).toBe(
      true,
    );

    const attachments = buildPaperPacketAttachments(TaxReturnInputSchema.parse(input), result);
    expect(attachments.some((line) => line.includes("IN Form IT-40RNR (worksheet fallback"))).toBe(true);
    expect(attachments.some((line) => line.includes("IN Form IT-40RNR (included in IN state packet)"))).toBe(false);

    const mergedDoc = await PDFDocument.load(filled.pdf);
    expect(mergedDoc.getPageCount()).toBeGreaterThanOrEqual(4);
  });

  it("reports in_it40rnr instead of in_it40pnr in 2026 export readiness for Form IT-40RNR returns", () => {
    const input = makeOhInCommuter({ taxYear: 2026 });
    const result = calculateReturn(input);
    const readiness = evaluateReturn2026Readiness(input, result);
    const inEntries = readiness.requiredForms.filter((entry) => entry.jurisdiction === "IN");
    expect(inEntries.map((entry) => entry.formKey)).toEqual(["in_it40rnr"]);
  });

  it("still exports official Form IT-40PNR AcroForm for mixed-income Indiana reciprocal nonresidents", async () => {
    const input = makeOhInCommuter({
      scheduleEOrdinaryIncomeCents: 2_000_000,
      partYearStates: [
        { state: "OH", residency: "full_year" },
        { state: "IN", residency: "nonresident", stateSourceIncomeCents: 12_000_000 },
      ],
    });
    const result = calculateReturn(input);
    const ind = result.stateReturns!.find((r) => r.code === "IN")!;
    expect(ind.formName).toBe("Form IT-40PNR (Schedule A)");

    const inPlan = planStatePdfExports(input, result).find((p) => p.code === "IN")!;
    expect(inPlan.tier).toBe("official");
    expect(inPlan.specs.map((s) => s.key)).toEqual(["in_it40pnr"]);
    expect(inPlan.acroformUnavailableReason).toBeUndefined();

    const stateTemplates = { in_it40pnr: await defaultSyntheticStateTemplate("in_it40pnr") };
    const { entries, unmappedFields } = await fillStatePlanSpecs(inPlan, input, result, stateTemplates, {
      includeForms: true,
      flatten: false,
      strict: true,
    });
    expect(unmappedFields).toEqual([]);
    expect(entries).toHaveLength(1);
    const entry = entries[0]!;
    expect(entry.key).toBe("in_it40pnr");
    expect(entry.readback.text[IN_IT40PNR_FIELDS.indianaIncome]).toBe("20000");
    expect(entry.readback.text[IN_IT40PNR_FIELDS.countyTax]).toBe(String(Math.round((ind.localTaxCents ?? 0) / 100)));
    expect(entry.readback.text[IN_IT40PNR_FIELDS.totalTaxes]).toBe(String(Math.round(ind.totalTaxCents / 100)));
  });
});
