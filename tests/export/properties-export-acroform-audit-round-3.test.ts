import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as fc from "fast-check";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { SCHEDULE_1_FIELDS } from "../../src/export/federal/f1040s1-fields.js";
import { SCHEDULE_2_FIELDS } from "../../src/export/federal/f1040s2-fields.js";
import { mapScheduleEFields, SCHEDULE_E_PROPERTY_COLUMNS } from "../../src/export/federal/f1040se-fields.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");
const HAS_S1 = existsSync(resolve(FORMS_DIR, "f1040s1.pdf"));
const HAS_S2 = existsSync(resolve(FORMS_DIR, "f1040s2.pdf"));
const HAS_SE = existsSync(resolve(FORMS_DIR, "f1040se.pdf")) && existsSync(resolve(FORMS_DIR, "f1040.pdf"));

function loadTemplate(key: string): Uint8Array {
  return new Uint8Array(readFileSync(resolve(FORMS_DIR, `${key}.pdf`)));
}

describe.skipIf(!HAS_S1)("2025 Schedule 1 line 7 field geometry", () => {
  it("maps line7Unemployment to the right-column amount field rather than Line7_ReadOrder", async () => {
    const doc = await PDFDocument.load(loadTemplate("f1040s1"));
    const field = doc.getForm().getTextField(SCHEDULE_1_FIELDS.line7Unemployment);
    const rect = field.acroField.getWidgets()[0]?.getRectangle();
    if (!rect) throw new Error("missing Schedule 1 line 7 widget");
    expect(SCHEDULE_1_FIELDS.line7Unemployment).toBe("topmostSubform[0].Page1[0].f1_12[0]");
    expect(SCHEDULE_1_FIELDS.line7Unemployment).not.toContain("Line7_ReadOrder");
    expect(rect.x).toBeGreaterThan(400);
  });
});

describe.skipIf(!HAS_S2)("2025 Schedule 2 HSA tax field geometry", () => {
  it("maps line 17c and line 17d to distinct stacked amount fields", async () => {
    const doc = await PDFDocument.load(loadTemplate("f1040s2"));
    const form = doc.getForm();
    const distribution = form.getTextField(SCHEDULE_2_FIELDS.line17cHsaDistributionTax);
    const eligibility = form.getTextField(SCHEDULE_2_FIELDS.line17dHsaEligibilityTax);
    const distributionRect = distribution.acroField.getWidgets()[0]?.getRectangle();
    const eligibilityRect = eligibility.acroField.getWidgets()[0]?.getRectangle();
    if (!distributionRect || !eligibilityRect) throw new Error("missing Schedule 2 HSA tax widgets");
    expect(SCHEDULE_2_FIELDS.line17cHsaDistributionTax.endsWith("f2_04[0]")).toBe(true);
    expect(SCHEDULE_2_FIELDS.line17dHsaEligibilityTax.endsWith("f2_05[0]")).toBe(true);
    expect(distributionRect.x).toBeGreaterThan(400);
    expect(eligibilityRect.x).toBeGreaterThan(400);
    expect(distributionRect.y).toBeGreaterThan(eligibilityRect.y);
  });
});

describe.skipIf(!HAS_SE)("Schedule E continuation PDF pages", () => {
  it("Property: appends only rental continuation pages for 4+ rentals with no K-1s", async () => {
    const f1040Template = loadTemplate("f1040");
    const f1040seTemplate = loadTemplate("f1040se");
    const templates: OfficialIrsTemplates = { f1040: f1040Template, f1040se: f1040seTemplate };
    const f1040Pages = (await PDFDocument.load(f1040Template)).getPageCount();
    const sePages = (await PDFDocument.load(f1040seTemplate)).getPageCount();
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 4, max: 10 }), async (count) => {
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "wholeDollar",
          state: "none",
          federalDependentCredits: { dependents: [] },
          w2s: [{ id: "w", owner: "primary", employer: "Acme", box1WagesCents: 8_000_000, box2FedWithheldCents: 0 }],
          passiveActivities: Array.from({ length: count }, (_, index) => ({
            name: `Rental ${index + 1}`,
            currentIncomeOrLossCents: (index + 1) * 12_000,
            activeRentalParticipation: true,
          })),
        };
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        const mapped = mapScheduleEFields(input, result);
        const expectedContinuations = Math.max(0, Math.ceil(count / SCHEDULE_E_PROPERTY_COLUMNS.length) - 1);
        expect(mapped.extraCopies?.length).toBe(expectedContinuations);
        for (const copy of mapped.extraCopies ?? []) expect(copy.pageIndices).toEqual([0]);
        const filled = await fillOfficialIrsForms(input, result, templates);
        expect(filled.attachedForms).toContain("f1040se");
        const pdf = await PDFDocument.load(filled.pdf);
        expect(pdf.getPageCount()).toBe(f1040Pages + sePages + expectedContinuations);
      }),
      { numRuns: 5 },
    );
  }, 60_000);
});
