import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument, PDFName } from "pdf-lib";
import { describe, expect, it } from "vitest";
import type { OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import type { OfficialStateTemplateKey } from "../../src/export/acroform-manifest.js";
import type { RadioFieldValue } from "../../src/export/field-format.js";
import { generateValidatedFilingPacket } from "../../src/export/filing-pack.js";
import {
  appendDocumentPages,
  applyFieldValuesToDocument,
  ExportValidationError,
  fillTemplateDocument,
  readFormFieldValues,
} from "../../src/export/pdf/pdf-merge.js";
import { verifyReadbackMatchesWritten } from "../../src/export/pdf/pdf-readback.js";
import { fillStatePlanSpecs, type OfficialStateTemplates, planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { type StateResidency, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { FilingStateCode } from "../../src/tax/states/client.js";
import { stateTemplate } from "../helpers/state-only-fill.js";

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");

const RADIO_TEMPLATE_KEYS: readonly OfficialStateTemplateKey[] = [
  "ca_540",
  "ca_540nr",
  "nj_1040",
  "nj_1040nr",
  "ma_form1",
  "ma_form1_nrpy",
  "az_140",
  "az_140nr",
  "az_140py",
  "dc_d40",
  "dc_d40b",
  "ar_ar1000f",
  "co_dr0104",
  "co_dr0104pn",
  "de_pit_res",
  "vt_in111",
  "in_it40",
  "in_it40pnr",
  "mo_1040",
  "ne_1040n",
  "or_40",
  "or_40n",
  "or_40p",
  "va_763",
  "me_1040me",
  "ky_740",
  "ky_740np",
];

const hasRequiredAssets =
  existsSync(resolve(FORMS_DIR, "f1040.pdf")) && RADIO_TEMPLATE_KEYS.every((key) => existsSync(resolve(FORMS_DIR, "states", `${key}.pdf`)));

function loadTemplates(keys: readonly OfficialStateTemplateKey[]): OfficialIrsTemplates {
  const stateTemplates: OfficialStateTemplates = {};
  for (const key of keys) stateTemplates[key] = readFileSync(resolve(FORMS_DIR, "states", `${key}.pdf`));
  return { f1040: readFileSync(resolve(FORMS_DIR, "f1040.pdf")), stateTemplates };
}

async function createSyntheticRadioDoc(): Promise<PDFDocument> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const form = doc.getForm();
  const textField = form.createTextField("TextField1");
  textField.addToPage(page, { x: 20, y: 340, width: 120, height: 20 });
  const checkBox = form.createCheckBox("CheckBox1");
  checkBox.addToPage(page, { x: 20, y: 300, width: 16, height: 16 });
  const uniqueGroup = form.createRadioGroup("FilingStatus");
  uniqueGroup.addOptionToPage("Single", page, { x: 20, y: 260, width: 14, height: 14 });
  uniqueGroup.addOptionToPage("MFJ", page, { x: 20, y: 230, width: 14, height: 14 });
  uniqueGroup.addOptionToPage("HOH", page, { x: 20, y: 200, width: 14, height: 14 });
  const dupGroup = form.createRadioGroup("DupGroup");
  dupGroup.addOptionToPage("Choice1", page, { x: 180, y: 260, width: 14, height: 14 });
  dupGroup.addOptionToPage("Choice1", page, { x: 180, y: 230, width: 14, height: 14 });
  dupGroup.addOptionToPage("Choice3", page, { x: 180, y: 200, width: 14, height: 14 });
  return doc;
}

describe("PDFRadioGroup pipeline unit tests", () => {
  it("writes, reads back, and verifies valid string and widget-index radio selections", async () => {
    const doc = await createSyntheticRadioDoc();
    const res = applyFieldValuesToDocument(
      doc,
      "Test Form",
      { text: { TextField1: "ok" }, checkboxes: { CheckBox1: true }, radios: { FilingStatus: "MFJ", DupGroup: 1 }, warnings: [] },
      { strict: true },
    );
    expect(res.diagnostics).toEqual([]);
    expect(res.writtenRadios).toEqual({ FilingStatus: "MFJ", DupGroup: 1 });
    doc.getForm().updateFieldAppearances();
    const readback = readFormFieldValues(doc);
    expect(readback.radios).toEqual({ FilingStatus: "MFJ", DupGroup: 1 });
    const verified = verifyReadbackMatchesWritten(
      doc,
      "Test Form",
      res.expectedText,
      res.writtenCheckboxes,
      readback,
      "state",
      res.writtenRadios,
    );
    expect(verified.issues).toEqual([]);
    expect(verified.diagnostics).toEqual([]);
  });

  it("emits missing_field, wrong_field_type, and pdf_field_error diagnostics and throws in strict mode", async () => {
    const docMissing = await createSyntheticRadioDoc();
    expect(() =>
      applyFieldValuesToDocument(
        docMissing,
        "Test Form",
        { text: {}, checkboxes: {}, radios: { NoSuchRadio: "Single" }, warnings: [] },
        { strict: true },
      ),
    ).toThrow(ExportValidationError);
    const missingNonStrict = applyFieldValuesToDocument(docMissing, "Test Form", {
      text: {},
      checkboxes: {},
      radios: { NoSuchRadio: "Single" },
      warnings: [],
    });
    expect(missingNonStrict.diagnostics).toEqual([
      { code: "missing_field", formLabel: "Test Form", fieldName: "NoSuchRadio", expectedType: "PDFRadioGroup" },
    ]);

    const docWrongType = await createSyntheticRadioDoc();
    const wrongType = applyFieldValuesToDocument(docWrongType, "Test Form", {
      text: {},
      checkboxes: {},
      radios: { TextField1: "Single", CheckBox1: 0 },
      warnings: [],
    });
    expect(wrongType.diagnostics).toEqual([
      {
        code: "wrong_field_type",
        formLabel: "Test Form",
        fieldName: "TextField1",
        expectedType: "PDFRadioGroup",
        actualType: "PDFTextField",
      },
      {
        code: "wrong_field_type",
        formLabel: "Test Form",
        fieldName: "CheckBox1",
        expectedType: "PDFRadioGroup",
        actualType: "PDFCheckBox",
      },
    ]);

    const docInvalid = await createSyntheticRadioDoc();
    const invalid = applyFieldValuesToDocument(docInvalid, "Test Form", {
      text: {},
      checkboxes: {},
      radios: { FilingStatus: "NonexistentOption", DupGroup: 99 },
      warnings: [],
    });
    expect(invalid.diagnostics).toEqual([
      { code: "pdf_field_error", formLabel: "Test Form", fieldName: "FilingStatus", expectedType: "PDFRadioGroup" },
      { code: "pdf_field_error", formLabel: "Test Form", fieldName: "DupGroup", expectedType: "PDFRadioGroup" },
    ]);

    const docAmbiguous = await createSyntheticRadioDoc();
    expect(() =>
      applyFieldValuesToDocument(
        docAmbiguous,
        "Test Form",
        { text: {}, checkboxes: {}, radios: { DupGroup: "Choice1" }, warnings: [] },
        { strict: true },
      ),
    ).toThrow(ExportValidationError);
  });

  it("detects pre-flatten readback_mismatch when a radio group is cleared or altered", async () => {
    const doc = await createSyntheticRadioDoc();
    const applied = applyFieldValuesToDocument(
      doc,
      "Test Form",
      { text: {}, checkboxes: {}, radios: { FilingStatus: "HOH", DupGroup: 0 }, warnings: [] },
      { strict: true },
    );
    const rg = doc.getForm().getRadioGroup("FilingStatus");
    rg.clear();
    const dup = doc.getForm().getRadioGroup("DupGroup");
    const wrongOn = dup.acroField.getWidgets()[1]?.getOnValue();
    if (wrongOn) dup.acroField.setValue(wrongOn);
    const readback = readFormFieldValues(doc);
    const verified = verifyReadbackMatchesWritten(
      doc,
      "Test Form",
      applied.expectedText,
      applied.writtenCheckboxes,
      readback,
      "state",
      applied.writtenRadios,
    );
    expect(verified.issues).toEqual([
      { scope: "state", code: "readback_mismatch", field: "FilingStatus" },
      { scope: "state", code: "readback_mismatch", field: "DupGroup" },
    ]);
  });

  it.skipIf(!hasRequiredAssets)(
    "selects duplicate-option radio groups deterministically on real nj_1040nr and dc_d40b templates",
    async () => {
      const njBytes = readFileSync(resolve(FORMS_DIR, "states", "nj_1040nr.pdf"));
      for (const idx of [0, 1, 2, 3, 4]) {
        const filled = await fillTemplateDocument(
          njBytes,
          "NJ-1040NR",
          { text: {}, checkboxes: {}, radios: { Group1fs: idx }, warnings: [] },
          false,
          true,
        );
        expect(filled.readback.radios?.Group1fs).toBe(idx);
        const rg = filled.doc.getForm().getRadioGroup("Group1fs");
        const expectedOn = rg.acroField.getWidgets()[idx]?.getOnValue();
        expect(rg.acroField.getValue()).toBe(expectedOn);
        expect(rg.acroField.getWidgets()[idx]?.getAppearanceState()).toBe(expectedOn);
        expect(rg.acroField.getWidgets().every((w, i) => i === idx || w.getAppearanceState() === PDFName.of("Off"))).toBe(true);
      }

      const dcBytes = readFileSync(resolve(FORMS_DIR, "states", "dc_d40b.pdf"));
      for (const idx of [0, 1, 2]) {
        const filled = await fillTemplateDocument(
          dcBytes,
          "DC D-40B",
          { text: {}, checkboxes: {}, radios: { CHOICE: idx }, warnings: [] },
          false,
          true,
        );
        expect(filled.readback.radios?.CHOICE).toBe(idx);
      }
      await expect(
        fillTemplateDocument(dcBytes, "DC D-40B", { text: {}, checkboxes: {}, radios: { CHOICE: "NO" }, warnings: [] }, false, true),
      ).rejects.toThrow(ExportValidationError);
    },
  );
});

interface StatePacketCase {
  label: string;
  state: FilingStateCode;
  filingStatus: "single" | "mfj" | "mfs" | "hoh";
  residency?: StateResidency;
  templateKeys: readonly OfficialStateTemplateKey[];
  expectedRadios: Record<string, RadioFieldValue>;
  expectedCheckboxes?: Record<string, string>;
}

const STATE_PACKET_CASES: readonly StatePacketCase[] = [
  {
    label: "CA resident (ca_540)",
    state: "CA",
    filingStatus: "mfj",
    templateKeys: ["ca_540"],
    expectedRadios: {
      "540_form_1036 RB": "2 . Married/R D P filing jointly (even if only one spouse / R D P had income). See instructions.",
    },
  },
  {
    label: "CA part-year (ca_540nr)",
    state: "CA",
    filingStatus: "single",
    residency: { state: "CA", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", apportionmentRatio: 0.5 },
    templateKeys: ["ca_540nr"],
    expectedRadios: { "540NR_form_1029 RB": "Line 1 . Single." },
  },
  { label: "NJ resident (nj_1040)", state: "NJ", filingStatus: "hoh", templateKeys: ["nj_1040"], expectedRadios: { Group1: "Choice4" } },
  {
    label: "NJ nonresident (nj_1040nr)",
    state: "NJ",
    filingStatus: "mfj",
    residency: { state: "NJ", residency: "nonresident", apportionmentRatio: 0.4 },
    templateKeys: ["nj_1040nr"],
    expectedRadios: { Group1fs: 1 },
  },
  {
    label: "MA resident (ma_form1)",
    state: "MA",
    filingStatus: "single",
    templateKeys: ["ma_form1"],
    expectedRadios: { "line 1 filing status": "Single" },
  },
  {
    label: "MA part-year (ma_form1_nrpy)",
    state: "MA",
    filingStatus: "mfj",
    residency: { state: "MA", residency: "part_year", startDate: "2025-01-01", endDate: "2025-07-01", apportionmentRatio: 0.5 },
    templateKeys: ["ma_form1_nrpy"],
    expectedRadios: { "filing status": "Married filing joint return", "Resident Status": "Part Year Resident" },
  },
  {
    label: "AZ resident (az_140)",
    state: "AZ",
    filingStatus: "mfj",
    templateKeys: ["az_140"],
    expectedRadios: { "Filing Status": "Married Filing Joint Return", "Itemized/Standard": "Standard" },
  },
  {
    label: "AZ nonresident (az_140nr)",
    state: "AZ",
    filingStatus: "single",
    residency: { state: "AZ", residency: "nonresident", apportionmentRatio: 0.5 },
    templateKeys: ["az_140nr"],
    expectedRadios: { "Filing Status": "Single", "Res Status": "Nonresident", "Itemized/Standard": "Standard" },
  },
  {
    label: "AZ part-year (az_140py)",
    state: "AZ",
    filingStatus: "hoh",
    residency: { state: "AZ", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", apportionmentRatio: 0.5 },
    templateKeys: ["az_140py"],
    expectedRadios: {
      "Filing Status": "Head of household",
      "Res Status": "Part-Year resident other than active military",
      "Itemized/Standard": "Choice2",
    },
  },
  {
    label: "DC resident (dc_d40)",
    state: "DC",
    filingStatus: "single",
    templateKeys: ["dc_d40"],
    expectedRadios: { FS: "1", Deduction_Type: "S" },
  },
  {
    label: "DC nonresident (dc_d40b)",
    state: "DC",
    filingStatus: "single",
    residency: { state: "DC", residency: "nonresident", apportionmentRatio: 0.5 },
    templateKeys: ["dc_d40b"],
    expectedRadios: {},
  },
  {
    label: "AR resident (ar_ar1000f)",
    state: "AR",
    filingStatus: "mfj",
    templateKeys: ["ar_ar1000f"],
    expectedRadios: { "F_NR-1-33": "2", "F_NR0-2-59": "Choice2" },
  },
  { label: "CO resident (co_dr0104)", state: "CO", filingStatus: "single", templateKeys: ["co_dr0104"], expectedRadios: { RB1: "1" } },
  {
    label: "CO part-year (co_dr0104 + co_dr0104pn)",
    state: "CO",
    filingStatus: "mfj",
    residency: { state: "CO", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", apportionmentRatio: 0.5 },
    templateKeys: ["co_dr0104", "co_dr0104pn"],
    expectedRadios: { RB2: "2", RB4: "Yes", RB8: "Yes", RB9: "Yes" },
  },
  {
    label: "DE resident (de_pit_res)",
    state: "DE",
    filingStatus: "mfj",
    templateKeys: ["de_pit_res"],
    expectedRadios: { filingStatusRadio: "JOINT", ln20DeductionType: "STANDARD" },
  },
  {
    label: "VT resident (vt_in111)",
    state: "VT",
    filingStatus: "single",
    templateKeys: ["vt_in111"],
    expectedRadios: { "Filing Status": "Single ($7650)", Residency: "Resident" },
  },
  {
    label: "NE resident (ne_1040n)",
    state: "NE",
    filingStatus: "mfj",
    templateKeys: ["ne_1040n"],
    expectedRadios: { "Married, filing jointly": "Choice2", "3_Resident": "Choice12" },
  },
  {
    label: "OR resident (or_40)",
    state: "OR",
    filingStatus: "single",
    templateKeys: ["or_40"],
    expectedRadios: { "or-40_p1_33": "Choice1" },
  },
  {
    label: "OR nonresident (or_40n)",
    state: "OR",
    filingStatus: "mfs",
    residency: { state: "OR", residency: "nonresident", apportionmentRatio: 0.5 },
    templateKeys: ["or_40n"],
    expectedRadios: { "or-40_n_p1_35": "Choice3" },
  },
  {
    label: "OR part-year (or_40p)",
    state: "OR",
    filingStatus: "mfj",
    residency: { state: "OR", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", apportionmentRatio: 0.5 },
    templateKeys: ["or_40p"],
    expectedRadios: { "or-40_p2_1": "Choice2" },
  },
  {
    label: "ME resident (me_1040me)",
    state: "ME",
    filingStatus: "hoh",
    templateKeys: ["me_1040me"],
    expectedRadios: { radStatus: "Qualifying widow(er)", "Residency status": "Resident", "Type of filing": "Standard" },
  },
  {
    label: "KY resident (ky_740)",
    state: "KY",
    filingStatus: "mfj",
    templateKeys: ["ky_740"],
    expectedRadios: {},
    expectedCheckboxes: { "740FilingStatus": "Joint" },
  },
  {
    label: "KY nonresident (ky_740np)",
    state: "KY",
    filingStatus: "mfj",
    residency: { state: "KY", residency: "nonresident", apportionmentRatio: 0.5 },
    templateKeys: ["ky_740np"],
    expectedRadios: {},
    expectedCheckboxes: { "740NPFilingStatus": "Combined", "740NPResidencyStatus": "4" },
  },
  {
    label: "IN resident (in_it40, optional-only radio)",
    state: "IN",
    filingStatus: "single",
    templateKeys: ["in_it40"],
    expectedRadios: {},
  },
  {
    label: "IN part-year (in_it40pnr, optional-only radio)",
    state: "IN",
    filingStatus: "single",
    residency: { state: "IN", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", apportionmentRatio: 0.5 },
    templateKeys: ["in_it40pnr"],
    expectedRadios: {},
  },
  {
    label: "MO resident (mo_1040, optional-only radio)",
    state: "MO",
    filingStatus: "single",
    templateKeys: ["mo_1040"],
    expectedRadios: {},
  },
  {
    label: "VA nonresident (va_763, optional-only radio)",
    state: "VA",
    filingStatus: "single",
    residency: { state: "VA", residency: "nonresident", apportionmentRatio: 0.5 },
    templateKeys: ["va_763"],
    expectedRadios: {},
  },
];

function buildReturnInput(testCase: StatePacketCase): TaxReturnInputDraft {
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: testCase.filingStatus,
    state: testCase.residency ? "TX" : testCase.state,
    ...(testCase.residency ? { partYearStates: [testCase.residency] } : {}),
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: 9_500_000,
        box2FedWithheldCents: 1_500_000,
        state: testCase.state,
        box16StateWagesCents: testCase.residency ? 4_750_000 : 9_500_000,
        box17StateWithheldCents: 350_000,
      },
    ],
  });
}

function findReadbackValue<T>(record: Record<string, T> | undefined, fieldName: string): T | undefined {
  if (!record) return undefined;
  if (fieldName in record) return record[fieldName];
  const suffix = `.${fieldName}`;
  for (const [key, val] of Object.entries(record)) {
    if (key.endsWith(suffix)) return val;
  }
  return undefined;
}

async function fillStateRadios(testCase: StatePacketCase, flatten: boolean) {
  const input = buildReturnInput(testCase);
  const result = calculateReturn(input);
  const plan = planStatePdfExports(input, result).find((candidate) => candidate.code === testCase.state);
  if (!plan) throw new Error(`no ${testCase.state} plan`);
  expect(plan.specs.map((spec) => spec.key)).toEqual([...testCase.templateKeys]);
  const templates: OfficialStateTemplates = Object.fromEntries(testCase.templateKeys.map((key) => [key, stateTemplate(key)]));
  const { entries, unmappedFields } = await fillStatePlanSpecs(plan, input, result, templates, {
    includeForms: false,
    flatten,
    strict: true,
  });
  expect(unmappedFields).toEqual([]);
  return entries;
}

function expectRadiosAndCheckboxes(testCase: StatePacketCase, doc: PDFDocument): void {
  const readback = readFormFieldValues(doc);
  for (const [fieldName, expected] of Object.entries(testCase.expectedRadios)) {
    expect(findReadbackValue(readback.radios, fieldName), `${testCase.label} radio "${fieldName}"`).toBe(expected);
  }
  for (const [fieldName, expected] of Object.entries(testCase.expectedCheckboxes ?? {})) {
    const cbField = doc
      .getForm()
      .getFields()
      .find((f) => f.getName() === fieldName || f.getName().endsWith(`.${fieldName}`));
    const rawV = cbField?.acroField.dict.lookup(PDFName.of("V"));
    expect(rawV instanceof PDFName ? rawV.toString().slice(1) : undefined, `${testCase.label} checkbox "${fieldName}"`).toBe(expected);
  }
}

describe.skipIf(!hasRequiredAssets)("Live strict-mode official state PDFRadioGroup exports", () => {
  const [packetCase, ...stateCases] = STATE_PACKET_CASES;

  it.skipIf(!packetCase)(
    "populates and verifies radio groups through the full filing packet (unflattened and flattened)",
    async () => {
      if (!packetCase) return;
      const testCase = packetCase;
      const input = buildReturnInput(testCase);
      const result = calculateReturn(input);
      const templates = loadTemplates(testCase.templateKeys);
      const unflattened = await generateValidatedFilingPacket(result, {
        input,
        officialTemplates: templates,
        includeTransferSheet: false,
        includeStates: true,
        flatten: false,
        strict: true,
      });
      expect(unflattened.warnings.filter((w) => w.includes("RADIO_NOT_SET"))).toEqual([]);
      expect(unflattened.diagnostics.filter((d) => d.code === "missing_field" || d.code === "wrong_field_type")).toEqual([]);
      expectRadiosAndCheckboxes(
        testCase,
        await PDFDocument.load(unflattened.pdf, { ignoreEncryption: true, parseSpeed: ParseSpeeds.Fastest }),
      );
      const flattened = await generateValidatedFilingPacket(result, {
        input,
        officialTemplates: templates,
        includeTransferSheet: false,
        includeStates: true,
        flatten: true,
        strict: true,
      });
      expect(flattened.pdf.byteLength).toBeGreaterThan(1000);
      expect(flattened.warnings.filter((w) => w.includes("failed to update") || w.includes("failed to flatten"))).toEqual([]);
    },
    30_000,
  );

  it.each(stateCases.map((testCase) => [testCase.label, testCase] as const))(
    "populates and verifies radio groups for %s (unflattened and flattened)",
    async (_label, testCase) => {
      const unflattened = await fillStateRadios(testCase, false);
      const warnings = unflattened.flatMap((entry) => entry.warnings);
      expect(warnings.filter((w) => w.includes("RADIO_NOT_SET"))).toEqual([]);
      const diagnostics = unflattened.flatMap((entry) => entry.diagnostics);
      expect(diagnostics.filter((d) => d.code === "missing_field" || d.code === "wrong_field_type")).toEqual([]);
      const merged = await PDFDocument.create();
      for (const entry of unflattened) {
        await appendDocumentPages(merged, entry.doc, entry.doc.getPageIndices(), { flatten: false, fieldPrefix: entry.key });
      }
      expectRadiosAndCheckboxes(testCase, merged);
      const flattened = await fillStateRadios(testCase, true);
      const flatWarnings = flattened.flatMap((entry) => entry.warnings);
      expect(flatWarnings.filter((w) => w.includes("failed to update") || w.includes("failed to flatten"))).toEqual([]);
    },
    30_000,
  );
});
