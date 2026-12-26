import { readFileSync } from "node:fs";
import { PDFDocument, PDFForm, PDFTextField, StandardFonts } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import type { OfficialIrsFormKey } from "../../src/export/acroform-filler.js";
import {
  FORM_1040_FIELDS,
  form8949RowFields,
  mapForm1040Fields,
  mapForm1116Fields,
  mapForm8949Sheets,
  mapSchedule8812Fields,
  mapScheduleBFields,
  mapScheduleDFields,
  SCHEDULE_8812_FIELDS,
} from "../../src/export/federal/irs-field-maps.js";
import { loadSupportingTemplates, planSupportingForms } from "../../src/export/federal/supporting-forms.js";
import type { FormFieldValues } from "../../src/export/field-format.js";
import { generateValidatedFilingPacket } from "../../src/export/filing-pack.js";
import { applyFieldValuesToDocument, ExportValidationError, fillTemplateDocument } from "../../src/export/pdf/pdf-merge.js";
import { fitTextToWidget } from "../../src/export/pdf/pdf-text-fit.js";
import {
  ExportReconciliationError,
  reconcileOfficialPdfFields,
  reconcileTransferSheet,
  reconcileTxfExport,
} from "../../src/export/reconcile/runtime-reconcile.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { app, type Env } from "../../src/server/app.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { CALCULATED_STATES } from "../../src/tax/states/registry.js";
import { PDF_EXPORT_ERRORS } from "../../src/ui/shared/api.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";

const PII_NAME = "Alex Secret Taxpayer";
const PII_EMPLOYER = "Confidential Payroll LLC";

const BASE_INPUT: TaxReturnInputDraft = {
  taxYear: 2025,
  state: "NC",
  roundingMode: "wholeDollar",
  w2s: [{ id: "w1", owner: "primary", employer: PII_EMPLOYER, box1WagesCents: 95_000_00, box2FedWithheldCents: 12_000_00 }],
  form1099Ints: [{ id: "i1", payer: "Quiet Bank", box1InterestCents: 2_150_00 }],
  capitalLots: [
    {
      id: "lot1",
      broker: "Brokerage",
      description: "ACME CORP",
      source: "1099-b",
      term: "short",
      covered: false,
      proceedsCents: 3_000_00,
      costBasisCents: 2_200_00,
    },
  ],
};

const realTemplate = (key: OfficialIrsFormKey): Uint8Array => readFileSync(`assets/forms/2025/${key}.pdf`);

async function buildTemplateFromMap(
  fields: FormFieldValues,
  options?: { omit?: string[]; wrongType?: string[]; narrow?: Record<string, number> },
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const form = doc.getForm();
  const omit = new Set(options?.omit ?? []);
  const wrongType = new Set(options?.wrongType ?? []);
  let y = 740;
  for (const name of Object.keys(fields.text)) {
    if (omit.has(name)) continue;
    const width = options?.narrow?.[name] ?? 180;
    if (wrongType.has(name)) {
      form.createCheckBox(name).addToPage(page, { x: 20, y, width: 12, height: 12 });
    } else {
      form.createTextField(name).addToPage(page, { x: 20, y, width, height: 14 });
    }
    y = Math.max(20, y - 16);
  }
  for (const name of Object.keys(fields.checkboxes)) {
    if (omit.has(name)) continue;
    if (wrongType.has(name)) {
      form.createTextField(name).addToPage(page, { x: 20, y, width: 120, height: 14 });
    } else {
      form.createCheckBox(name).addToPage(page, { x: 20, y, width: 12, height: 12 });
    }
    y = Math.max(20, y - 16);
  }
  return doc.save();
}

function postPdf(query: string, env: Env, input: TaxReturnInputDraft = BASE_INPUT): Promise<Response> {
  return Promise.resolve(
    app.request(
      `/api/export/pdf${query}`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) },
      env,
    ),
  );
}

describe("Numeric truncation guard and strict AcroForm validation", () => {
  it("refuses ellipsis truncation on overflowing numeric dollar values", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([612, 792]);
    const font = await doc.embedFont(StandardFonts.Helvetica);

    const f1 = doc.getForm().createTextField("amount_1");
    f1.addToPage(page, { x: 10, y: 700, width: 18, height: 12 });
    const numeric = fitTextToWidget(f1, "123,456,789.00", font);
    expect(numeric.numericTruncation).toBe(true);
    expect(numeric.truncated).toBe(false);
    expect(f1.getText()).toBe("123,456,789.00");
    expect(f1.getText()).not.toContain("...");

    const f2 = doc.getForm().createTextField("amount_2");
    f2.addToPage(page, { x: 10, y: 660, width: 14, height: 12 });
    const parenthesized = fitTextToWidget(f2, "(987,654)", font);
    expect(parenthesized.numericTruncation).toBe(true);
    expect(f2.getText()).toBe("(987,654)");

    const f3 = doc.getForm().createTextField("prose_1");
    f3.addToPage(page, { x: 10, y: 620, width: 32, height: 12 });
    const prose = fitTextToWidget(f3, "Very Long Employer Description That Overflows", font);
    expect(prose.numericTruncation).toBe(false);
    expect(prose.truncated).toBe(true);
    expect(f3.getText()?.endsWith("...")).toBe(true);
  });

  it("throws ExportValidationError in strict mode on numeric truncation, missing field, and wrong field type", async () => {
    const makeDoc = async () => {
      const doc = await PDFDocument.create();
      const page = doc.addPage([612, 792]);
      doc.getForm().createTextField("narrow_amount").addToPage(page, { x: 10, y: 700, width: 12, height: 12 });
      doc.getForm().createCheckBox("wrong_type").addToPage(page, { x: 10, y: 660, width: 12, height: 12 });
      return doc;
    };

    const wrap = (text: Record<string, string>): FormFieldValues => ({ text, checkboxes: {}, warnings: [] });

    const narrowDoc = await makeDoc();
    expect(() => applyFieldValuesToDocument(narrowDoc, "Form 1040", wrap({ narrow_amount: "999,999,999" }), { strict: true })).toThrow(
      expect.objectContaining({ name: "ExportValidationError", code: "numeric_truncation" }),
    );

    const missingDoc = await makeDoc();
    expect(() => applyFieldValuesToDocument(missingDoc, "Form 1040", wrap({ does_not_exist: "100" }), { strict: true })).toThrow(
      expect.objectContaining({ name: "ExportValidationError", code: "missing_field" }),
    );

    const wrongDoc = await makeDoc();
    expect(() => applyFieldValuesToDocument(wrongDoc, "Form 1040", wrap({ wrong_type: "100" }), { strict: true })).toThrow(
      expect.objectContaining({ name: "ExportValidationError", code: "wrong_field_type" }),
    );
  });

  it("fails closed in strict mode when a numeric field has a missing or zero-size widget", async () => {
    const wrap = (text: Record<string, string>): FormFieldValues => ({ text, checkboxes: {}, warnings: [] });
    const makeDoc = async (name: string) => {
      const doc = await PDFDocument.create();
      doc.addPage([612, 792]);
      doc.getForm().createTextField(name);
      return doc;
    };

    const numericDoc = await makeDoc("line4a");
    let caught: unknown;
    try {
      applyFieldValuesToDocument(numericDoc, "Form 1040", wrap({ line4a: "123456.00" }), { strict: true });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ExportValidationError);
    expect(caught).toMatchObject({ name: "ExportValidationError", code: "zero_size_widget" });
    expect(JSON.stringify((caught as ExportValidationError).diagnostics)).not.toContain("123456");

    const laxDoc = await makeDoc("line4a");
    const lax = applyFieldValuesToDocument(laxDoc, "Form 1040", wrap({ line4a: "123456.00" }));
    expect(lax.diagnostics).toContainEqual(expect.objectContaining({ code: "zero_size_widget", fieldName: "line4a", numeric: true }));

    const proseDoc = await makeDoc("note_field");
    expect(() => applyFieldValuesToDocument(proseDoc, "Form 1040", wrap({ note_field: "see statement" }), { strict: true })).not.toThrow();
  });

  it("blocks numeric maxLength overflow without calling setText and wraps pdf-lib field and appearance errors", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([612, 792]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const numField = doc.getForm().createTextField("ssn_num");
    numField.setMaxLength(4);
    numField.addToPage(page, { x: 10, y: 700, width: 120, height: 16 });
    const setSpy = vi.spyOn(numField, "setText");
    const fit = fitTextToWidget(numField, "123456", font);
    expect(fit).toMatchObject({ numericTruncation: true, truncated: false, zeroSizeWidget: false });
    expect(setSpy).not.toHaveBeenCalled();

    const wrap = (text: Record<string, string>): FormFieldValues => ({ text, checkboxes: {}, warnings: [] });
    let caughtMax: unknown;
    try {
      applyFieldValuesToDocument(doc, "Form 1040", wrap({ ssn_num: "123456" }), { strict: true });
    } catch (error) {
      caughtMax = error;
    }
    expect(caughtMax).toBeInstanceOf(ExportValidationError);
    expect(caughtMax).toMatchObject({ code: "numeric_truncation" });
    expect(JSON.stringify((caughtMax as ExportValidationError).diagnostics)).not.toContain("123456");

    const protoSpy = vi.spyOn(PDFTextField.prototype, "setText").mockImplementationOnce(() => {
      throw new Error(`secret ${PII_NAME}`);
    });
    let caughtField: unknown;
    try {
      applyFieldValuesToDocument(doc, "Form 1040", wrap({ ssn_num: "1234" }), { strict: true });
    } catch (error) {
      caughtField = error;
    } finally {
      protoSpy.mockRestore();
    }
    expect(caughtField).toBeInstanceOf(ExportValidationError);
    expect(caughtField).toMatchObject({ code: "pdf_field_error" });
    expect(JSON.stringify((caughtField as ExportValidationError).diagnostics)).not.toContain(PII_NAME);

    const template = await PDFDocument.create();
    const tplPage = template.addPage([200, 100]);
    template.getForm().createTextField("box").addToPage(tplPage, { x: 10, y: 10, width: 100, height: 14 });
    const bytes = await template.save();

    const apSpy = vi.spyOn(PDFForm.prototype, "updateFieldAppearances").mockImplementation(() => {
      throw new Error(`appearance fail ${PII_EMPLOYER}`);
    });
    try {
      await expect(fillTemplateDocument(bytes, "Form 1040", wrap({ box: "100" }), false, true)).rejects.toMatchObject({
        name: "ExportValidationError",
        code: "pdf_field_error",
      });
      const nonStrict = await fillTemplateDocument(bytes, "Form 1040", wrap({ box: "100" }), false, false);
      expect(nonStrict.diagnostics).toContainEqual({ code: "pdf_field_error", formLabel: "Form 1040", fieldName: "" });
      expect(nonStrict.warnings.some((w) => w.includes("appearances"))).toBe(true);
      expect(JSON.stringify(nonStrict.warnings)).not.toContain(PII_EMPLOYER);
    } finally {
      apSpy.mockRestore();
    }
  });

  it("returns HTTP 422 without PDF bytes or PII when templates have missing, mistyped, or narrow numeric fields", async () => {
    const result = calculateReturn(BASE_INPUT);
    const f1040Fields = mapForm1040Fields(BASE_INPUT, result);
    const f8949Fields = mapForm8949Sheets(BASE_INPUT, result).sheets[0]!.part1!.fields;
    const baseTemplates = {
      f1040sb: await buildTemplateFromMap(mapScheduleBFields(BASE_INPUT, result)),
      f1040sd: await buildTemplateFromMap(mapScheduleDFields(BASE_INPUT, result)),
      f8949: await buildTemplateFromMap(f8949Fields),
    };

    const cases: [string, string, OfficialIrsFormKey, Uint8Array][] = [
      ["missing_field", "", "f1040", await buildTemplateFromMap(f1040Fields, { omit: [FORM_1040_FIELDS.line1aWages] })],
      ["wrong_field_type", "", "f1040", await buildTemplateFromMap(f1040Fields, { wrongType: [FORM_1040_FIELDS.line1aWages] })],
      ["numeric_truncation", "", "f1040", await buildTemplateFromMap(f1040Fields, { narrow: { [FORM_1040_FIELDS.line1aWages]: 8 } })],
      ["missing_field", "?form=8949", "f8949", await buildTemplateFromMap(f8949Fields, { omit: [Object.keys(f8949Fields.text)[0]!] })],
    ];

    for (const [expectedCode, query, overriddenKey, brokenBytes] of cases) {
      const env: Env = {
        LOAD_OFFICIAL_IRS_TEMPLATE: async (key) => {
          if (key === overriddenKey) return brokenBytes;
          if (key === "f1040") return buildTemplateFromMap(f1040Fields);
          if (key === "f1040sb") return baseTemplates.f1040sb;
          if (key === "f1040sd") return baseTemplates.f1040sd;
          if (key === "f8949") return baseTemplates.f8949;
          return undefined;
        },
      };
      const res = await postPdf(query, env, {
        ...BASE_INPUT,
        federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      });
      expect(res.status).toBe(422);
      expect(res.headers.get("Content-Type")).toContain("application/json");
      const text = await res.text();
      expect(text).not.toContain("%PDF");
      expect(text).not.toContain(PII_NAME);
      expect(text).not.toContain(PII_EMPLOYER);
      expect(text).not.toContain("95,000");
      expect(JSON.parse(text)).toMatchObject({ error: "export_validation_failed", code: expectedCode });
    }
  });
});

describe("Runtime exact-cent reconciliation", () => {
  it("reconciles valid transfer sheet, TXF, and official PDF maps in both rounding modes", () => {
    for (const roundingMode of ["cents", "wholeDollar"] as const) {
      const input: TaxReturnInputDraft = { ...BASE_INPUT, roundingMode };
      const parsed = TaxReturnInputSchema.parse(input);
      const result = calculateReturn(input);
      const sheet = buildFilingTransferSheet(result);
      expect(() => reconcileTransferSheet(result, sheet)).not.toThrow();

      const txf = exportTxf(parsed, result);
      expect(() => reconcileTxfExport(parsed, result, txf)).not.toThrow();

      expect(() =>
        reconcileOfficialPdfFields(input, result, {
          transferSheet: sheet,
          form1040: mapForm1040Fields(input, result),
          scheduleB: mapScheduleBFields(input, result),
          scheduleD: mapScheduleDFields(input, result),
          form8949Sheets: mapForm8949Sheets(input, result).sheets,
        }),
      ).not.toThrow();
    }
  });

  it("reconciles cents-mode TXF and transfer sheet for a taxable section 121 home sale", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme Corp", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 }],
      homeSale: {
        salePriceCents: 100_000_000,
        adjustedBasisCents: 10_000_000,
        ownershipMonths: 36,
        useMonths: 36,
        partialExclusionReason: "none",
      },
    };
    const parsed = TaxReturnInputSchema.parse(input);
    const result = calculateReturn(input);
    expect(result.federal.scheduleD.homeSaleTaxableGainCents).toBeGreaterThan(0);
    expect(() => reconcileTransferSheet(result, buildFilingTransferSheet(result))).not.toThrow();
    expect(() => reconcileTxfExport(parsed, result, exportTxf(parsed, result))).not.toThrow();
    expect(() => exportTxf(parsed, result)).not.toThrow();
  });

  it("reconciles fractional-cent lots across reporting groups in wholeDollar and cents modes, and rejects tampers", () => {
    const capitalLots: TaxReturnInputDraft["capitalLots"] = [
      {
        id: "delta",
        broker: "Brokerage",
        description: "DELTA CORP",
        source: "1099-b",
        term: "short",
        covered: true,
        proceedsCents: 2000,
        costBasisCents: 1060,
        adjustmentCents: 40,
        adjustmentCode: "B",
      },
      {
        id: "frac-short",
        broker: "Exchange",
        description: "FRAC SHORT",
        source: "crypto",
        term: "short",
        covered: true,
        proceedsCents: 1049,
        costBasisCents: 610,
      },
      {
        id: "wash",
        broker: "Brokerage",
        description: "WASH CORP",
        source: "1099-b",
        term: "short",
        covered: false,
        proceedsCents: 612,
        costBasisCents: 1051,
        washSaleDisallowedCents: 300,
      },
      {
        id: "long-e",
        broker: "Brokerage",
        description: "LONG CORP",
        source: "1099-b",
        term: "long",
        covered: false,
        proceedsCents: 3049,
        costBasisCents: 2951,
        adjustmentCents: -40,
        adjustmentCode: "B",
      },
      {
        id: "frac-long",
        broker: "Exchange",
        description: "FRAC LONG",
        source: "crypto",
        term: "long",
        covered: true,
        proceedsCents: 1051,
        costBasisCents: 949,
      },
    ];
    for (const roundingMode of ["wholeDollar", "cents"] as const) {
      const input: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        roundingMode,
        state: "none",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme Corp", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 }],
        capitalLots,
      };
      const parsed = TaxReturnInputSchema.parse(input);
      const result = calculateReturn(input);
      const txf = exportTxf(parsed, result);
      expect(() => reconcileTxfExport(parsed, result, txf)).not.toThrow();
      expect(() =>
        reconcileOfficialPdfFields(input, result, {
          scheduleD: mapScheduleDFields(input, result),
          form8949Sheets: mapForm8949Sheets(input, result).sheets,
        }),
      ).not.toThrow();

      const tamperedProceeds = roundingMode === "wholeDollar" ? txf.replace("$10.49", "$11.49") : txf.replace("$10.49", "$10.50");
      expect(tamperedProceeds).not.toBe(txf);
      expect(() => reconcileTxfExport(parsed, result, tamperedProceeds)).toThrow(ExportReconciliationError);

      const tamperedBasis = roundingMode === "wholeDollar" ? txf.replace("$11.20", "$12.20") : txf.replace("$10.20", "$10.21");
      expect(tamperedBasis).not.toBe(txf);
      expect(() => reconcileTxfExport(parsed, result, tamperedBasis)).toThrow(ExportReconciliationError);

      const sheets = mapForm8949Sheets(input, result).sheets;
      const proceedsField = form8949RowFields(1, 0).proceeds;
      const current = sheets[0]!.part1!.fields.text[proceedsField]!;
      sheets[0]!.part1!.fields.text[proceedsField] = current.includes(".")
        ? (Number.parseFloat(current.replace(/,/g, "")) + 0.01).toFixed(2)
        : String(Number(current.replace(/,/g, "")) + 1);
      expect(() => reconcileOfficialPdfFields(input, result, { form8949Sheets: sheets })).toThrow(ExportReconciliationError);
    }
  });

  it("rejects a two-basket return when one Form 1116 copy is missing or extra", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 8_500_000, box2FedWithheldCents: 0 }],
      form1099Divs: [
        {
          id: "d",
          payer: "IntlFund",
          box1aOrdinaryDividendsCents: 1_200_000,
          box1bQualifiedDividendsCents: 0,
          box7ForeignTaxPaidCents: 120_000,
          foreignPassiveIncomeCents: 1_200_000,
        },
      ],
      foreignGeneralIncomeCents: 900_000,
      foreignGeneralTaxPaidCents: 150_000,
    };
    const parsed = TaxReturnInputSchema.parse(input);
    const result = calculateReturn(input);
    expect(result.federal.form1116?.foreignTaxPaidCents).toBe(120_000);
    expect(result.federal.form1116General?.foreignTaxPaidCents).toBe(150_000);
    const values = mapForm1116Fields(parsed, result);
    expect(values.divergence).toBeUndefined();
    const copies = [values, ...(values.extraCopies ?? []).map((copy) => copy.values)];
    expect(copies).toHaveLength(2);
    expect(() => reconcileOfficialPdfFields(input, result, { supportingForms: { f1116: copies } })).not.toThrow();
    expect(() => reconcileOfficialPdfFields(input, result, { supportingForms: { f1116: copies.slice(0, 1) } })).toThrow(
      ExportReconciliationError,
    );
    expect(() => reconcileOfficialPdfFields(input, result, { supportingForms: { f1116: [...copies, copies[0]!] } })).toThrow(
      ExportReconciliationError,
    );
  });

  it("rejects 1-cent discrepancies in transfer sheet, TXF, and official PDF maps without leaking PII", () => {
    const input: TaxReturnInputDraft = {
      ...BASE_INPUT,
      roundingMode: "cents",
      federalDependentCredits: {
        primaryTin: "work_ssn",
        spouseTin: "work_ssn",
        specialSituations: false,
        dependents: [{ tin: "work_ssn", qualifyingChildUnder17: true, meetsCitizenshipRequirement: true }],
      },
    };
    const parsed = TaxReturnInputSchema.parse(input);
    const result = calculateReturn(input);

    const badSheet = buildFilingTransferSheet(result).map((row) =>
      row.form === "Form 1040" && row.line === "11a" ? { ...row, amountCents: row.amountCents + 1 } : row,
    );
    let sheetErr: unknown;
    try {
      reconcileTransferSheet(result, badSheet);
    } catch (error) {
      sheetErr = error;
    }
    expect(sheetErr).toBeInstanceOf(ExportReconciliationError);
    expect(JSON.stringify((sheetErr as ExportReconciliationError).issues)).not.toContain(PII_EMPLOYER);

    const badTxf = exportTxf(parsed, result).replace("$2150.00", "$2150.01");
    let txfErr: unknown;
    try {
      reconcileTxfExport(parsed, result, badTxf);
    } catch (error) {
      txfErr = error;
    }
    expect(txfErr).toBeInstanceOf(ExportReconciliationError);

    const f1040 = mapForm1040Fields(input, result);
    f1040.text[FORM_1040_FIELDS.line11aAgi] = "97,950.01";
    expect(() => reconcileOfficialPdfFields(input, result, { form1040: f1040 })).toThrow(ExportReconciliationError);

    const f1040s8 = mapSchedule8812Fields(result.federal);
    f1040s8.text[SCHEDULE_8812_FIELDS[14]] = "999,999.01";
    expect(() => reconcileOfficialPdfFields(input, result, { schedule8812: f1040s8 })).toThrow(ExportReconciliationError);
  });

  it("reconciles all 42 calculated states across residencies and fails fast on duplicate keys", () => {
    const baseInput: TaxReturnInputDraft = {
      ...BASE_INPUT,
      form1099Ints: [{ id: "i1", payer: "Quiet Bank", box1InterestCents: 2_150_00, box3UsTreasuryInterestCents: 500_00 }],
      obbbDeductions: { qualifiedTipsCents: 3_000_00 },
    };
    for (const state of CALCULATED_STATES) {
      for (const residency of ["full_year", "part_year", "nonresident"] as const) {
        const py = residency === "full_year" ? {} : { partYearStates: [{ state, residency, stateSourceIncomeCents: 45_000_00 }] };
        const res = calculateReturn({ ...baseInput, state, stateEstimatedPaymentsCents: { [state]: 1_000_00 }, ...py });
        expect(() => reconcileTransferSheet(res, buildFilingTransferSheet(res))).not.toThrow();
      }
    }
    const base = calculateReturn(BASE_INPUT);
    const dup = [...buildFilingTransferSheet(base), { form: "Form 1040", line: "2a", label: "dup", amountCents: 0 }];
    expect(() => reconcileTransferSheet(base, dup)).toThrow(expect.objectContaining({ code: "duplicate_line" }));
  });
});

describe("Validated filing packet propagation, supporting forms, and UI error mapping", () => {
  test("returns exact readiness, diagnostics, and warnings from generateValidatedFilingPacket", async () => {
    const result = calculateReturn(BASE_INPUT);
    const packet = await generateValidatedFilingPacket(result, {
      input: BASE_INPUT,
      strict: true,
      officialTemplates: {
        f1040: realTemplate("f1040"),
        f1040sb: realTemplate("f1040sb"),
        f1040sd: realTemplate("f1040sd"),
        f8949: realTemplate("f8949"),
      },
    });
    expect(packet.pdf.byteLength).toBeGreaterThan(1000);
    const baseReadiness = filingReadiness(BASE_INPUT, result);
    expect(packet.readiness).toEqual({
      ...baseReadiness,
      manualSteps: [...baseReadiness.manualSteps, { code: "STATE_ACROFORM_TEMPLATE_MISSING", message: expect.stringContaining("D-400") }],
    });
    expect(packet.warnings.some((w) => w.includes("D-400"))).toBe(true);
    expect(packet.diagnostics).toEqual([]);
    expect(packet.attachedForms).toEqual([]);
    expect(packet.fieldCounts.f1040).toBeGreaterThan(0);
  });

  test("surfaces supporting-form loader rejections as blocked export readiness reasons", async () => {
    const hsaInput: TaxReturnInputDraft = {
      ...BASE_INPUT,
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      hsa: { coverage: "self", directContributionsCents: 1_000_00 },
    };
    const hsaResult = calculateReturn(hsaInput);
    const loaded = await loadSupportingTemplates(hsaInput, hsaResult, async () => {
      throw new Error("storage offline");
    });
    expect(loaded.templates.f8889).toBeUndefined();
    expect(loaded.failures).toContainEqual({ key: "f8889", reason: "load_error" });

    const plan = planSupportingForms(hsaInput, hsaResult, {}, loaded.failures);
    expect(plan.reasons.some((r) => r.code === "SUPPORTING_TEMPLATE_LOAD_ERROR_F8889")).toBe(true);

    const env: Env = {
      LOAD_OFFICIAL_IRS_TEMPLATE: async (key) => {
        if (key === "f8889") throw new Error("storage offline");
        if (key === "f1040" || key === "f1040sb" || key === "f1040sd" || key === "f8949") return realTemplate(key);
        return undefined;
      },
    };
    const response = await postPdf("", env, hsaInput);
    expect(response.status).toBe(422);
    expect(response.headers.get("X-TaxHarness-Readiness")).toBe("draft");
    expect(response.headers.get("X-TaxHarness-Readiness-Reasons")).toContain("SUPPORTING_TEMPLATE_LOAD_ERROR_F8889");
    expect(await response.json()).toMatchObject({ error: "export_blocked_not_ready", status: "draft" });
  });

  it("maps all fail-closed export error codes to user-facing messages", () => {
    for (const code of [
      "export_validation_failed",
      "export_reconciliation_failed",
      "irs_template_unavailable",
      "schedule_8812_template_missing",
    ]) {
      expect(typeof PDF_EXPORT_ERRORS[code]).toBe("string");
      expect(PDF_EXPORT_ERRORS[code]!.length).toBeGreaterThan(10);
    }
  });
});
