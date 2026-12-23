import { PDFDocument, PDFForm } from "pdf-lib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assembleOfficialIrsDocument } from "../../src/export/acroform-filler.js";
import { OFFICIAL_STATE_FORM_TEMPLATE_KEYS, type OfficialStateTemplateKey } from "../../src/export/acroform-manifest.js";
import { FORM_1040ES_VOUCHER_FIELDS, mapForm1040ESFields } from "../../src/export/federal/f1040es-fields.js";
import { mapScheduleEicFields, scheduleEicChildFields } from "../../src/export/federal/f1040sei-fields.js";
import { FORM_1040V_FIELDS, mapForm1040VFields } from "../../src/export/federal/f1040v-fields.js";
import { FORM_4868_FIELDS, mapForm4868Fields } from "../../src/export/federal/f4868-fields.js";
import { FORM_8958_FIELDS, form8958OtherItemRowFields, mapForm8958Fields } from "../../src/export/federal/f8958-fields.js";
import { FORM_8959_FIELDS } from "../../src/export/federal/f8959-fields.js";
import * as irsFieldMaps from "../../src/export/federal/irs-field-maps.js";
import { buildForm8949 } from "../../src/export/pdf/form-8949-pdf.js";
import { buildPaymentVouchersPacket, fillForm1040ESPdf, fillForm1040VPdf, fillForm4868Pdf } from "../../src/export/pdf/payment-vouchers.js";
import { fillTemplateDocument } from "../../src/export/pdf/pdf-merge.js";
import {
  ExportReconciliationError,
  reconcileOfficialPdfFields,
  reconcilePaymentVoucherFields,
} from "../../src/export/reconcile/runtime-reconcile.js";
import { NJ_1040_DIGIT_BOXES } from "../../src/export/states/nj-1040-digit-boxes.js";
import {
  fillStatePlanSpecs,
  planStatePdfExports,
  reconcileStateReadback,
  STATE_ACROFORM_REGISTRY,
  STATE_RECONCILE_DESCRIPTORS,
} from "../../src/export/states/state-acroform-registry.js";
import { type StateResidency, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { FilingStateCode, PriorityOfficialStateCode } from "../../src/tax/states/client.js";

async function makeSyntheticTemplate(
  textFields: readonly string[],
  checkboxFields: readonly string[] = [],
  radioFields: Readonly<Record<string, string | number>> = {},
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const form = doc.getForm();
  textFields.forEach((name, idx) => {
    const field = form.createTextField(name);
    field.addToPage(page, { x: 20, y: 740 - (idx % 30) * 20, width: 200, height: 14 });
  });
  checkboxFields.forEach((name, idx) => {
    const cb = form.createCheckBox(name);
    cb.addToPage(page, { x: 240, y: 740 - (idx % 30) * 20, width: 12, height: 12 });
  });
  Object.entries(radioFields).forEach(([name, selection], idx) => {
    const group = form.createRadioGroup(name);
    const option = typeof selection === "string" ? selection : `Choice${selection}`;
    group.addOptionToPage(option, page, { x: 280, y: 740 - (idx % 30) * 20, width: 12, height: 12 });
  });
  return doc.save();
}

function baseReturn(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "none",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme Corp",
        box1WagesCents: 9_000_000,
        box2FedWithheldCents: 1_000_000,
        box16StateWagesCents: 9_000_000,
        box17StateWithheldCents: 350_000,
      },
    ],
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("pre-flatten widget readback and unified reconciler", () => {
  it("reads widget values before flattening and fails strict mode when updateFieldAppearances mutates a field", async () => {
    const template = await makeSyntheticTemplate(["amount", "note"], ["flag"]);
    const values = { text: { amount: "1,234.56", note: "ok" }, checkboxes: { flag: true }, warnings: [] };

    const filled = await fillTemplateDocument(template, "Form 1040", values, true, true);
    expect(filled.readback.text.amount).toBe("1,234.56");
    expect(filled.readback.checkboxes.flag).toBe(true);
    expect(filled.doc.getForm().getFields().length).toBe(0);

    const origUpdate = PDFForm.prototype.updateFieldAppearances;
    vi.spyOn(PDFForm.prototype, "updateFieldAppearances").mockImplementation(function (this: PDFForm, ...args) {
      origUpdate.apply(this, args);
      this.getTextField("amount").setText("9,999.99");
    });

    await expect(fillTemplateDocument(template, "Form 1040", values, true, true)).rejects.toThrow(ExportReconciliationError);
    const nonStrict = await fillTemplateDocument(template, "Form 1040", values, true, false);
    expect(nonStrict.readback.text.amount).toBe("9,999.99");
    expect(nonStrict.warnings.some((w) => w.includes("readback mismatch"))).toBe(true);
  });

  it("reconciles post-8949 supporting forms from readback in assembleOfficialIrsDocument", async () => {
    const draft = baseReturn({
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Acme",
          box1WagesCents: 26_000_000,
          box2FedWithheldCents: 5_000_000,
          box5MedicareWagesCents: 26_000_000,
          box6MedicareWithheldCents: 431_000,
        },
      ],
    });
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(input);
    expect(result.federal.additionalMedicareTaxCents).toBeGreaterThan(0);

    const f1040Values = irsFieldMaps.mapForm1040Fields(input, result, new Set(["f8959"]));
    const f1040Template = await makeSyntheticTemplate(Object.keys(f1040Values.text), Object.keys(f1040Values.checkboxes));
    const f8959Template = await makeSyntheticTemplate([
      FORM_8959_FIELDS.line1MedicareWages,
      FORM_8959_FIELDS.line4TotalWages,
      FORM_8959_FIELDS.line5Threshold,
      FORM_8959_FIELDS.line6Excess,
      FORM_8959_FIELDS.line7WageTax,
      FORM_8959_FIELDS.line18TotalTax,
      FORM_8959_FIELDS.line19MedicareWithheld,
      FORM_8959_FIELDS.line20MedicareWages,
      FORM_8959_FIELDS.line21RegularWithholding,
      FORM_8959_FIELDS.line22AdditionalWithholding,
      FORM_8959_FIELDS.line24TotalWithholding,
    ]);

    const clean = await assembleOfficialIrsDocument(
      draft,
      result,
      { f1040: f1040Template, f8959: f8959Template },
      { strict: true, flatten: true, includeStates: false },
    );
    expect(clean.attachedForms).toContain("f8959");

    const origUpdate = PDFForm.prototype.updateFieldAppearances;
    vi.spyOn(PDFForm.prototype, "updateFieldAppearances").mockImplementation(function (this: PDFForm, ...args) {
      origUpdate.apply(this, args);
      const names = new Set(this.getFields().map((f) => f.getName()));
      if (names.has(FORM_8959_FIELDS.line18TotalTax)) {
        this.getTextField(FORM_8959_FIELDS.line18TotalTax).setText("1.00");
      }
    });

    await expect(
      assembleOfficialIrsDocument(
        draft,
        result,
        { f1040: f1040Template, f8959: f8959Template },
        { strict: true, flatten: true, includeStates: false },
      ),
    ).rejects.toThrow(ExportReconciliationError);
  });

  it("reconciles f1040sei qualifying child fields and detects text and checkbox mismatches", () => {
    const draft = baseReturn({
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 2_500_000, box2FedWithheldCents: 100_000 }],
      earnedIncomeCredit: { qualifyingChildrenCount: 1 },
      federalDependentCredits: {
        dependents: [
          {
            qualifyingChildUnder17: true,
            meetsCitizenshipRequirement: true,
            tin: "work_ssn",
            eicDetails: {
              qualifyingForEic: true,
              firstName: "Maya",
              lastName: "Lin",
              ssn: "123-45-6789",
              birthYear: 2005,
              relationship: "Daughter",
              monthsInUs: 12,
              youngerChild: false,
              studentUnder24: true,
            },
          },
        ],
      },
    });
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(input);
    const mapped = mapScheduleEicFields(input, result);
    const child0 = scheduleEicChildFields(0);

    expect(() => reconcileOfficialPdfFields(draft, result, { supportingForms: { f1040sei: mapped } })).not.toThrow();

    const mutatedName = { ...mapped, text: { ...mapped.text, [child0.name]: "Wrong Name" } };
    expect(() => reconcileOfficialPdfFields(draft, result, { supportingForms: { f1040sei: mutatedName } })).toThrow(
      ExportReconciliationError,
    );

    const mutatedYear = { ...mapped, text: { ...mapped.text, [child0.birthYearDigits[3]]: "9" } };
    expect(() => reconcileOfficialPdfFields(draft, result, { supportingForms: { f1040sei: mutatedYear } })).toThrow(
      ExportReconciliationError,
    );

    const mutatedCheckbox = { ...mapped, checkboxes: { ...mapped.checkboxes, [child0.studentYes]: false } };
    expect(() => reconcileOfficialPdfFields(draft, result, { supportingForms: { f1040sei: mutatedCheckbox } })).toThrow(
      ExportReconciliationError,
    );
  });

  it("reconciles f8958 allocation rows and balance rules and detects discrepancies", () => {
    const draft = baseReturn({
      filingStatus: "mfs",
      state: "CA",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 6_000_000, box2FedWithheldCents: 800_000 }],
      form8958: {
        wages: { label: "Wages", totalCents: 12_000_000, taxpayerCents: 6_000_000, spouseCents: 6_000_000 },
        otherItems: [{ label: "Bonus", totalCents: 500_000, taxpayerCents: 250_000, spouseCents: 250_000 }],
      },
    });
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(input);
    expect(result.federal.form8958 !== undefined).toBe(true);
    const mapped = mapForm8958Fields(input, result);

    expect(() => reconcileOfficialPdfFields(draft, result, { supportingForms: { f8958: mapped } })).not.toThrow();

    const mutatedTaxpayer = { ...mapped, text: { ...mapped.text, [FORM_8958_FIELDS.wages.taxpayer]: "50,000.00" } };
    expect(() => reconcileOfficialPdfFields(draft, result, { supportingForms: { f8958: mutatedTaxpayer } })).toThrow(
      ExportReconciliationError,
    );

    const otherRow = form8958OtherItemRowFields(0);
    const mutatedOther = { ...mapped, text: { ...mapped.text, [otherRow.spouse]: "1,000.00" } };
    expect(() => reconcileOfficialPdfFields(draft, result, { supportingForms: { f8958: mutatedOther } })).toThrow(
      ExportReconciliationError,
    );
  });

  it("reconciles all 3 payment vouchers in strict mode and rejects discrepancies with voucher scope", async () => {
    const draft = baseReturn({
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 12_000_000, box2FedWithheldCents: 100_000 }],
    });
    const result = calculateReturn(draft);

    const v1040v = mapForm1040VFields(result);
    const v4868 = mapForm4868Fields(result);
    const v1040es = mapForm1040ESFields(result);
    expect(v1040v !== null).toBe(true);
    expect(v1040es !== null).toBe(true);
    if (!v1040v || !v1040es) return;

    const tpl1040v = await makeSyntheticTemplate(Object.keys(v1040v.text));
    const tpl4868 = await makeSyntheticTemplate(Object.keys(v4868.text));
    const tpl1040es = await makeSyntheticTemplate(Object.keys(v1040es.text));

    const packet = await buildPaymentVouchersPacket(
      draft,
      result,
      { f1040v: tpl1040v, f4868: tpl4868, f1040es: tpl1040es },
      { strict: true, flatten: true },
    );
    expect(packet.generatedForms).toEqual(["f1040v", "f4868", "f1040es"]);

    expect(() =>
      reconcilePaymentVoucherFields("f1040v", result, { ...v1040v, text: { ...v1040v.text, [FORM_1040V_FIELDS.amount]: "1.00" } }),
    ).toThrow(ExportReconciliationError);
    expect(() =>
      reconcilePaymentVoucherFields("f4868", result, { ...v4868, text: { ...v4868.text, [FORM_4868_FIELDS.line6BalanceDue]: "1.00" } }),
    ).toThrow(ExportReconciliationError);
    expect(() =>
      reconcilePaymentVoucherFields("f1040es", result, {
        ...v1040es,
        text: { ...v1040es.text, [FORM_1040ES_VOUCHER_FIELDS[0].amount]: "1.00" },
      }),
    ).toThrow(ExportReconciliationError);

    const origUpdate = PDFForm.prototype.updateFieldAppearances;
    vi.spyOn(PDFForm.prototype, "updateFieldAppearances").mockImplementation(function (this: PDFForm, ...args) {
      origUpdate.apply(this, args);
      for (const field of this.getFields()) {
        if (field.getName() === FORM_1040V_FIELDS.amount) this.getTextField(FORM_1040V_FIELDS.amount).setText("1.00");
        if (field.getName() === FORM_4868_FIELDS.line7AmountPaying) this.getTextField(FORM_4868_FIELDS.line7AmountPaying).setText("1.00");
        if (field.getName() === FORM_1040ES_VOUCHER_FIELDS[0].amount)
          this.getTextField(FORM_1040ES_VOUCHER_FIELDS[0].amount).setText("1.00");
      }
    });

    await expect(fillForm1040VPdf(result, tpl1040v, undefined, { strict: true })).rejects.toThrow(ExportReconciliationError);
    await expect(fillForm4868Pdf(result, tpl4868, undefined, { strict: true })).rejects.toThrow(ExportReconciliationError);
    await expect(fillForm1040ESPdf(result, tpl1040es, undefined, { strict: true })).rejects.toThrow(ExportReconciliationError);
  });

  it("covers all 61 official state templates with declarative descriptors and reconciles NJ-1040 digit boxes", async () => {
    expect(Object.keys(STATE_RECONCILE_DESCRIPTORS).sort()).toEqual([...OFFICIAL_STATE_FORM_TEMPLATE_KEYS].sort());

    const seenKeys = new Set<OfficialStateTemplateKey>();
    const residencies: Array<StateResidency | undefined> = [
      undefined,
      { state: "CA", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", apportionmentRatio: 0.5 },
      { state: "CA", residency: "nonresident", apportionmentRatio: 0.4 },
    ];

    for (const stateCode of Object.keys(STATE_ACROFORM_REGISTRY) as PriorityOfficialStateCode[]) {
      for (const templateRes of residencies) {
        const residency: StateResidency | undefined = templateRes ? { ...templateRes, state: stateCode as FilingStateCode } : undefined;
        const specs = STATE_ACROFORM_REGISTRY[stateCode](residency);
        const draft = baseReturn({ state: stateCode as FilingStateCode, ...(residency ? { partYearStates: [residency] } : {}) });
        const result = calculateReturn(draft);
        const stateReturn = result.stateReturns?.find((s) => s.code === stateCode) ?? result.state;
        if (stateReturn.status !== "calculated") continue;

        for (const spec of specs) {
          seenKeys.add(spec.key);
          const mapped = spec.mapFields(draft, stateReturn, result, residency);
          expect(() => reconcileStateReadback(spec, mapped, draft, stateReturn, result, residency)).not.toThrow();

          const firstField = spec.reconcile.fields?.[0]?.field;
          const firstDigitBox = spec.reconcile.digitBoxes?.[0]?.boxes[spec.reconcile.digitBoxes[0].boxes.length - 1];
          const firstPairField = spec.reconcile.dollarCentPairs?.[0]?.dollarsField;
          const targetField = firstField ?? firstDigitBox ?? firstPairField;
          expect(typeof targetField).toBe("string");
          if (targetField) {
            const mutatedVal = firstDigitBox ? (mapped.text[targetField] === "9" ? "8" : "9") : "99999999";
            const mutated = { ...mapped, text: { ...mapped.text, [targetField]: mutatedVal } };
            let caught: unknown;
            try {
              reconcileStateReadback(spec, mutated, draft, stateReturn, result, residency);
            } catch (error) {
              caught = error;
            }
            expect(caught instanceof ExportReconciliationError).toBe(true);
            if (caught instanceof ExportReconciliationError) {
              expect(caught.issues[0]?.scope).toBe("state");
            }
          }
        }
      }
    }
    expect([...seenKeys].sort()).toEqual([...OFFICIAL_STATE_FORM_TEMPLATE_KEYS].sort());

    const njDraft = baseReturn({ state: "NJ" });
    const njResult = calculateReturn(njDraft);
    const [njPlan] = planStatePdfExports(njDraft, njResult);
    expect(njPlan !== undefined).toBe(true);
    if (!njPlan) return;
    const njSpec = njPlan.specs[0];
    expect(njSpec !== undefined).toBe(true);
    if (!njSpec) return;
    const njMapped = njSpec.mapFields(njDraft, njPlan.stateReturn, njResult, njPlan.residency);
    const njTemplate = await makeSyntheticTemplate(Object.keys(njMapped.text), Object.keys(njMapped.checkboxes), njMapped.radios);

    const okFill = await fillStatePlanSpecs(
      njPlan,
      njDraft,
      njResult,
      { nj_1040: njTemplate },
      { includeForms: false, flatten: true, strict: true },
    );
    expect(okFill.unmappedFields).toEqual([]);

    const origUpdate = PDFForm.prototype.updateFieldAppearances;
    vi.spyOn(PDFForm.prototype, "updateFieldAppearances").mockImplementation(function (this: PDFForm, ...args) {
      origUpdate.apply(this, args);
      const box = NJ_1040_DIGIT_BOXES.totalTax[NJ_1040_DIGIT_BOXES.totalTax.length - 1];
      if (box) {
        const field = this.getTextField(box);
        field.setText(field.getText() === "9" ? "8" : "9");
      }
    });
    await expect(
      fillStatePlanSpecs(njPlan, njDraft, njResult, { nj_1040: njTemplate }, { includeForms: false, flatten: true, strict: true }),
    ).rejects.toThrow(ExportReconciliationError);

    vi.restoreAllMocks();
    const incompleteTemplate = await makeSyntheticTemplate([]);
    const f1040Vals = irsFieldMaps.mapForm1040Fields(njDraft, njResult);
    const f1040Tpl = await makeSyntheticTemplate(Object.keys(f1040Vals.text), Object.keys(f1040Vals.checkboxes));
    const fallbackAssembled = await assembleOfficialIrsDocument(
      njDraft,
      njResult,
      { f1040: f1040Tpl, stateTemplates: { nj_1040: incompleteTemplate } },
      { includeForms: false, flatten: true, strict: true, includeStates: true },
    );
    expect(fallbackAssembled.stateExports?.[0]?.tier).toBe("worksheet");
    expect(fallbackAssembled.stateExports?.[0]?.fallback).toBe(true);
  });

  it("throws ExportReconciliationError with lot_count_mismatch on Form 8949 zero-sheet branch when capital lots exist", async () => {
    const draft = baseReturn({
      capitalLots: [
        {
          id: "lot-1",
          source: "1099-b",
          broker: "Broker",
          description: "10 sh ACME",
          dateAcquired: "2024-01-10",
          dateSold: "2025-05-15",
          proceedsCents: 200_000,
          costBasisCents: 150_000,
          term: "long",
          covered: true,
          washSaleDisallowedCents: 0,
        },
      ],
    });
    const result = calculateReturn(draft);
    const emptyTemplate = await makeSyntheticTemplate([]);

    vi.spyOn(irsFieldMaps, "mapForm8949Sheets").mockReturnValueOnce({ sheets: [], warnings: [] });

    let caught: unknown;
    try {
      await buildForm8949(draft, result, emptyTemplate, { flatten: true, strict: true, includeForms: false });
    } catch (error) {
      caught = error;
    }
    expect(caught instanceof ExportReconciliationError).toBe(true);
    if (caught instanceof ExportReconciliationError) {
      expect(caught.code).toBe("lot_count_mismatch");
      expect(caught.issues.some((issue) => issue.scope === "f8949" && issue.code === "lot_count_mismatch")).toBe(true);
    }

    const noLotsDraft = baseReturn();
    const noLotsResult = calculateReturn(noLotsDraft);
    const clean = await buildForm8949(noLotsDraft, noLotsResult, emptyTemplate, { flatten: true, strict: true, includeForms: false });
    expect(clean.fieldCount).toBe(0);
  });
});
