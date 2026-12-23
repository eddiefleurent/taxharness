import { PDFDocument, StandardFonts } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { assembleOfficialIrsDocument } from "../../src/export/acroform-filler.js";
import {
  FORM_8949_PART1_BOX_FIELDS,
  FORM_8949_PART2_BOX_FIELDS,
  FORM_8949_TOTAL_FIELDS,
  form8949RowFields,
} from "../../src/export/federal/irs-field-maps.js";
import type { SupportingFormPlan } from "../../src/export/federal/supporting-forms.js";
import { buildForm8949 } from "../../src/export/pdf/form-8949-pdf.js";
import * as pdfDecrypt from "../../src/export/pdf/pdf-decrypt.js";
import { prepareTemplateDocument, readFormFieldValues } from "../../src/export/pdf/pdf-merge.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

async function createSyntheticForm8949Template(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page1 = doc.addPage([612, 792]);
  const page2 = doc.addPage([612, 792]);
  const form = doc.getForm();

  page1.drawText("Synthetic Form 8949 Part I", { x: 40, y: 760, size: 10, font });
  page2.drawText("Synthetic Form 8949 Part II", { x: 40, y: 760, size: 10, font });

  const addText = (page: typeof page1, name: string, x: number, y: number, width = 80) => {
    const field = form.createTextField(name);
    field.addToPage(page, { x, y, width, height: 14, borderWidth: 0 });
  };

  const addCheck = (page: typeof page1, name: string, x: number, y: number) => {
    const field = form.createCheckBox(name);
    field.addToPage(page, { x, y, width: 10, height: 10, borderWidth: 0 });
  };

  addText(page1, "topmostSubform[0].Page1[0].f1_01[0]", 40, 730, 160);
  addText(page1, "topmostSubform[0].Page1[0].f1_02[0]", 220, 730, 100);
  addText(page2, "topmostSubform[0].Page2[0].f2_01[0]", 40, 730, 160);
  addText(page2, "topmostSubform[0].Page2[0].f2_02[0]", 220, 730, 100);

  let boxIdx = 0;
  for (const fieldName of Object.values(FORM_8949_PART1_BOX_FIELDS)) {
    addCheck(page1, fieldName, 40 + boxIdx * 20, 705);
    boxIdx++;
  }
  boxIdx = 0;
  for (const fieldName of Object.values(FORM_8949_PART2_BOX_FIELDS)) {
    addCheck(page2, fieldName, 40 + boxIdx * 20, 705);
    boxIdx++;
  }

  for (let row = 0; row < 11; row++) {
    const y = 660 - row * 24;
    const p1 = form8949RowFields(1, row);
    addText(page1, p1.description, 40, y, 120);
    addText(page1, p1.dateAcquired, 165, y, 55);
    addText(page1, p1.dateSold, 225, y, 55);
    addText(page1, p1.proceeds, 285, y, 55);
    addText(page1, p1.basis, 345, y, 55);
    addText(page1, p1.code, 405, y, 30);
    addText(page1, p1.adjustment, 440, y, 55);
    addText(page1, p1.gainLoss, 500, y, 60);

    const p2 = form8949RowFields(2, row);
    addText(page2, p2.description, 40, y, 120);
    addText(page2, p2.dateAcquired, 165, y, 55);
    addText(page2, p2.dateSold, 225, y, 55);
    addText(page2, p2.proceeds, 285, y, 55);
    addText(page2, p2.basis, 345, y, 55);
    addText(page2, p2.code, 405, y, 30);
    addText(page2, p2.adjustment, 440, y, 55);
    addText(page2, p2.gainLoss, 500, y, 60);
  }

  addText(page1, FORM_8949_TOTAL_FIELDS.part1Proceeds, 285, 360, 55);
  addText(page1, FORM_8949_TOTAL_FIELDS.part1Basis, 345, 360, 55);
  addText(page1, FORM_8949_TOTAL_FIELDS.part1Adjustments, 440, 360, 55);
  addText(page1, FORM_8949_TOTAL_FIELDS.part1GainLoss, 500, 360, 60);

  addText(page2, FORM_8949_TOTAL_FIELDS.part2Proceeds, 285, 360, 55);
  addText(page2, FORM_8949_TOTAL_FIELDS.part2Basis, 345, 360, 55);
  addText(page2, FORM_8949_TOTAL_FIELDS.part2Adjustments, 440, 360, 55);
  addText(page2, FORM_8949_TOTAL_FIELDS.part2GainLoss, 500, 360, 60);

  return doc.save();
}

async function createSyntheticSupportingTemplate(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const form = doc.getForm();
  const title = form.createTextField("topmostSubform[0].Page1[0].title[0]");
  title.addToPage(page, { x: 40, y: 700, width: 200, height: 18, borderWidth: 0 });
  const detail = form.createTextField("topmostSubform[0].Page1[0].detail[0]");
  detail.addToPage(page, { x: 40, y: 660, width: 200, height: 18, borderWidth: 0 });
  const flag = form.createCheckBox("topmostSubform[0].Page1[0].flag[0]");
  flag.addToPage(page, { x: 40, y: 620, width: 12, height: 12, borderWidth: 0 });
  return doc.save();
}

describe("Prepared PDF template reuse across multi-sheet exports", () => {
  it("parses and decrypts the Form 8949 template only once across 50 sheets", async () => {
    const template = await createSyntheticForm8949Template();
    const lots = Array.from({ length: 550 }, (_, idx) => ({
      id: `lot-${idx}`,
      source: "1099-b" as const,
      broker: "Fidelity",
      description: `LOT ${idx + 1}`,
      term: "short" as const,
      covered: true,
      dateAcquired: "01/15/2025",
      dateSold: "06/10/2025",
      proceedsCents: 1_000_00 + idx * 100,
      costBasisCents: 900_00 + idx * 100,
      washSaleDisallowedCents: 0,
    }));
    const input: TaxReturnInputDraft = { taxYear: 2025, filingStatus: "single", roundingMode: "wholeDollar", capitalLots: lots };
    const result = calculateReturn(input);

    const decryptSpy = vi.spyOn(pdfDecrypt, "decryptPdfIfEncrypted");
    const loadSpy = vi.spyOn(PDFDocument, "load");
    try {
      const merged = await PDFDocument.create();
      const built = await buildForm8949(input, result, template, { flatten: true, strict: true, merged, includeForms: false });
      expect(merged.getPageCount()).toBe(50);
      expect(built.fieldCount).toBeGreaterThan(0);
      expect(decryptSpy).toHaveBeenCalledTimes(1);
      expect(loadSpy).toHaveBeenCalledTimes(1);
    } finally {
      decryptSpy.mockRestore();
      loadSpy.mockRestore();
    }
  }, 30_000);

  it("prevents cross-sheet field leakage across mixed Part 1, Part 2, row counts, and wash-sale codes", async () => {
    const template = await createSyntheticForm8949Template();
    const stBoxALots = Array.from({ length: 13 }, (_, idx) => ({
      id: `st-a-${idx}`,
      source: "1099-b" as const,
      broker: "Fidelity",
      description: idx === 0 ? "VERY LONG DESCRIPTION THAT SHRINKS THE WIDGET FONT SIZE ON SHEET ONE TO VERIFY RESET" : `ST-A-${idx + 1}`,
      term: "short" as const,
      covered: true,
      dateAcquired: "01/10/2025",
      dateSold: "05/10/2025",
      proceedsCents: 2_000_00,
      costBasisCents: 2_200_00,
      washSaleDisallowedCents: idx < 11 ? 100_00 : 0,
    }));
    const stBoxCLots = [
      {
        id: "st-c-0",
        source: "crypto" as const,
        broker: "Coinbase",
        description: "0.5 BTC",
        term: "short" as const,
        covered: false,
        dateAcquired: "02/01/2025",
        dateSold: "08/01/2025",
        proceedsCents: 5_000_00,
        costBasisCents: 4_000_00,
        washSaleDisallowedCents: 0,
      },
    ];
    const ltBoxDLots = [
      {
        id: "lt-d-0",
        source: "1099-b" as const,
        broker: "Vanguard",
        description: "50 sh VTI",
        term: "long" as const,
        covered: true,
        dateAcquired: "01/01/2021",
        dateSold: "10/01/2025",
        proceedsCents: 10_000_00,
        costBasisCents: 7_000_00,
        washSaleDisallowedCents: 0,
      },
    ];
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      capitalLots: [...stBoxALots, ...stBoxCLots, ...ltBoxDLots],
    };
    const result = calculateReturn(input);

    const mergedInteractive = await PDFDocument.create();
    const interactiveBuilt = await buildForm8949(input, result, template, {
      flatten: false,
      strict: true,
      merged: mergedInteractive,
      includeForms: true,
    });
    expect(interactiveBuilt.savedBytes).not.toBeUndefined();
    expect(mergedInteractive.getPageCount()).toBe(4);

    const interactiveReadback = readFormFieldValues(mergedInteractive);
    expect(interactiveReadback.text[`f8949.${form8949RowFields(1, 0).code}`]).toBe("W");
    expect(interactiveReadback.text[`f8949.${form8949RowFields(1, 10).description}`]).toBe("ST-A-11");
    expect(interactiveReadback.checkboxes[`f8949.${FORM_8949_PART1_BOX_FIELDS.A}`]).toBe(true);
    expect(interactiveReadback.checkboxes[`f8949.${FORM_8949_PART2_BOX_FIELDS.D}`]).toBe(true);

    expect(interactiveReadback.text[`f8949_2.${form8949RowFields(1, 0).description}`]).toBe("ST-A-12");
    expect(interactiveReadback.text[`f8949_2.${form8949RowFields(1, 0).code}`]).toBeUndefined();
    expect(interactiveReadback.text[`f8949_2.${form8949RowFields(1, 2).description}`]).toBeUndefined();
    expect(interactiveReadback.text[`f8949_2.${form8949RowFields(1, 10).description}`]).toBeUndefined();
    expect(interactiveReadback.checkboxes[`f8949_2.${FORM_8949_PART1_BOX_FIELDS.A}`]).toBe(true);
    expect(interactiveReadback.checkboxes[`f8949_2.${FORM_8949_PART1_BOX_FIELDS.H}`]).toBe(false);

    expect(interactiveReadback.text[`f8949_3.${form8949RowFields(1, 0).description}`]).toBe("0.5 BTC");
    expect(interactiveReadback.text[`f8949_3.${form8949RowFields(1, 1).description}`]).toBeUndefined();
    expect(interactiveReadback.checkboxes[`f8949_3.${FORM_8949_PART1_BOX_FIELDS.A}`]).toBe(false);
    expect(interactiveReadback.checkboxes[`f8949_3.${FORM_8949_PART1_BOX_FIELDS.H}`]).toBe(true);

    const mergedFlattened = await PDFDocument.create();
    const flattenedBuilt = await buildForm8949(input, result, template, {
      flatten: true,
      strict: true,
      merged: mergedFlattened,
      includeForms: true,
    });
    expect(flattenedBuilt.savedBytes).not.toBeUndefined();
    expect(mergedFlattened.getPageCount()).toBe(4);
    expect(mergedFlattened.getForm().getFields()).toHaveLength(0);
    const reloadedFlat = await PDFDocument.load(flattenedBuilt.savedBytes ?? new Uint8Array());
    expect(reloadedFlat.getPageCount()).toBe(4);
    expect(reloadedFlat.getForm().getFields()).toHaveLength(0);
  });

  it("resets modified fields and font size between sheets in PreparedPdfTemplate", async () => {
    const template = await createSyntheticSupportingTemplate();
    const session = await prepareTemplateDocument(template);

    const first = session.fillSheet(
      "Copy 1",
      {
        text: { "topmostSubform[0].Page1[0].title[0]": "FIRST COPY TITLE", "topmostSubform[0].Page1[0].detail[0]": "ONLY ON FIRST COPY" },
        checkboxes: { "topmostSubform[0].Page1[0].flag[0]": true },
        warnings: [],
      },
      { strict: true, pageIndices: [0] },
    );
    expect(first.readback.text["topmostSubform[0].Page1[0].detail[0]"]).toBe("ONLY ON FIRST COPY");
    expect(first.readback.checkboxes["topmostSubform[0].Page1[0].flag[0]"]).toBe(true);

    const second = session.fillSheet(
      "Copy 2",
      { text: { "topmostSubform[0].Page1[0].title[0]": "SECOND COPY TITLE" }, checkboxes: {}, warnings: [] },
      { strict: true, pageIndices: [0] },
    );
    expect(second.readback.text["topmostSubform[0].Page1[0].title[0]"]).toBe("SECOND COPY TITLE");
    expect(second.readback.text["topmostSubform[0].Page1[0].detail[0]"]).toBeUndefined();
    expect(second.readback.checkboxes["topmostSubform[0].Page1[0].flag[0]"]).toBe(false);
  });

  it("parses multi-copy supporting templates once in assembleOfficialIrsDocument with isolated copies", async () => {
    const supportingTemplate = await createSyntheticSupportingTemplate();
    const input: TaxReturnInputDraft = { taxYear: 2025, filingStatus: "single", roundingMode: "wholeDollar" };
    const result = calculateReturn(input);
    const plan: SupportingFormPlan = {
      attach: [
        {
          key: "f1040sc",
          label: "Schedule C (Copy 1)",
          values: {
            text: { "topmostSubform[0].Page1[0].title[0]": "Business One", "topmostSubform[0].Page1[0].detail[0]": "Copy 1 Only" },
            checkboxes: { "topmostSubform[0].Page1[0].flag[0]": true },
            warnings: [],
            manualSteps: [],
            extraCopies: [
              {
                suffix: "2",
                label: "Schedule C (Copy 2)",
                values: { text: { "topmostSubform[0].Page1[0].title[0]": "Business Two" }, checkboxes: {}, warnings: [] },
              },
              {
                suffix: "3",
                label: "Schedule C (Copy 3)",
                values: {
                  text: { "topmostSubform[0].Page1[0].title[0]": "Business Three" },
                  checkboxes: { "topmostSubform[0].Page1[0].flag[0]": true },
                  warnings: [],
                },
              },
            ],
          },
        },
      ],
      attached: new Set(["f1040sc"]),
      manualSteps: [],
      reasons: [],
    };

    const decryptSpy = vi.spyOn(pdfDecrypt, "decryptPdfIfEncrypted");
    const loadSpy = vi.spyOn(PDFDocument, "load");
    try {
      const assembled = await assembleOfficialIrsDocument(
        input,
        result,
        { f1040sc: supportingTemplate },
        { plan, flatten: false, strict: false, includeForms: true, includeStates: false },
      );
      expect(decryptSpy).toHaveBeenCalledTimes(1);
      expect(loadSpy).toHaveBeenCalledTimes(1);
      expect(assembled.merged.getPageCount()).toBe(3);
      expect(assembled.forms.f1040sc).not.toBeUndefined();

      const mergedReadback = readFormFieldValues(assembled.merged);
      expect(mergedReadback.text["f1040sc.topmostSubform[0].Page1[0].title[0]"]).toBe("Business One");
      expect(mergedReadback.text["f1040sc.topmostSubform[0].Page1[0].detail[0]"]).toBe("Copy 1 Only");
      expect(mergedReadback.checkboxes["f1040sc.topmostSubform[0].Page1[0].flag[0]"]).toBe(true);

      expect(mergedReadback.text["f1040sc_2.topmostSubform[0].Page1[0].title[0]"]).toBe("Business Two");
      expect(mergedReadback.text["f1040sc_2.topmostSubform[0].Page1[0].detail[0]"]).toBeUndefined();
      expect(mergedReadback.checkboxes["f1040sc_2.topmostSubform[0].Page1[0].flag[0]"]).toBe(false);

      expect(mergedReadback.text["f1040sc_3.topmostSubform[0].Page1[0].title[0]"]).toBe("Business Three");
      expect(mergedReadback.checkboxes["f1040sc_3.topmostSubform[0].Page1[0].flag[0]"]).toBe(true);
    } finally {
      decryptSpy.mockRestore();
      loadSpy.mockRestore();
    }
  });
});
