import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PDFDocument, PDFName } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { auditTemplateBytes } from "../../scripts/verify/audit-pdf-visuals.js";
import { extractWidgets } from "../../scripts/verify/audit-pdf-visuals-extract.js";
import { fillSampleReturn, helveticaMeasure } from "../../scripts/verify/audit-pdf-visuals-fill.js";
import { buildInlineProbeFixtures, probeInlineMapperFunction } from "../../scripts/verify/audit-pdf-visuals-inline-mappers.js";
import { collectMapperSharedFieldEntriesWithFailures, mappedFieldsByTemplate } from "../../scripts/verify/audit-pdf-visuals-mappers.js";
import type { OfficialStateTemplateKey } from "../../src/export/acroform-manifest.js";
import type { RadioFieldValue } from "../../src/export/field-format.js";
import { applyFieldValuesToDocument, fillTemplateDocument, readFormFieldValues } from "../../src/export/pdf/pdf-merge.js";
import { ExportReconciliationError } from "../../src/export/reconcile/runtime-reconcile.js";
import { reconcileStateReadback, STATE_ACROFORM_REGISTRY } from "../../src/export/states/state-acroform-registry.js";
import { MD_505_ITEMIZED_CHECKBOX, MD_505_STANDARD_CHECKBOX } from "../../src/export/states/state-checkbox-maps.js";
import { type StateResidency, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { FilingStateCode, PriorityOfficialStateCode } from "../../src/tax/states/client.js";

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");

const RADIO_MAPPED_STATE_TEMPLATES: readonly OfficialStateTemplateKey[] = [
  "ca_540",
  "ca_540nr",
  "nj_1040",
  "nj_1040nr",
  "ma_form1",
  "ma_form1_nrpy",
  "az_140",
  "az_140py",
  "az_140nr",
  "dc_d40",
  "ar_ar1000f",
  "co_dr0104",
  "co_dr0104pn",
  "de_pit_res",
  "vt_in111",
  "ne_1040n",
  "or_40",
  "or_40p",
  "or_40n",
  "me_1040me",
];

const CHECKBOX_MAPPED_STATE_TEMPLATES: readonly OfficialStateTemplateKey[] = [
  "ky_740",
  "ky_740np",
  "ny_it201",
  "ny_it203",
  "il_1040",
  "pa_40",
  "oh_it1040",
  "md_502",
  "md_505",
  "wi_form1",
  "wi_form1npr",
  "mn_m1nr",
  "ut_tc40b",
  "ia_1040",
  "ok_511",
  "ms_80105",
  "in_it40",
  "va_760",
  "va_760py",
  "va_763",
];

const ALL_18_NEW_CHECKBOX_CASES: readonly StateFormSelectionCase[] = [
  { state: "NY", templateKey: "ny_it201" },
  { state: "NY", templateKey: "ny_it201", itemized: true },
  { state: "NY", templateKey: "ny_it203", residency: { state: "NY", residency: "nonresident", apportionmentRatio: 0.5 } },
  {
    state: "NY",
    templateKey: "ny_it203",
    residency: { state: "NY", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", apportionmentRatio: 0.5 },
    itemized: true,
  },
  { state: "IL", templateKey: "il_1040" },
  { state: "IL", templateKey: "il_1040", residency: { state: "IL", residency: "nonresident", apportionmentRatio: 0.5 } },
  {
    state: "IL",
    templateKey: "il_1040",
    residency: { state: "IL", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", apportionmentRatio: 0.5 },
  },
  { state: "PA", templateKey: "pa_40" },
  { state: "PA", templateKey: "pa_40", residency: { state: "PA", residency: "nonresident", apportionmentRatio: 0.5 } },
  {
    state: "PA",
    templateKey: "pa_40",
    residency: { state: "PA", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", apportionmentRatio: 0.5 },
  },
  { state: "OH", templateKey: "oh_it1040" },
  { state: "OH", templateKey: "oh_it1040", residency: { state: "OH", residency: "nonresident", apportionmentRatio: 0.5 } },
  {
    state: "OH",
    templateKey: "oh_it1040",
    residency: { state: "OH", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", apportionmentRatio: 0.5 },
  },
  { state: "MD", templateKey: "md_502" },
  { state: "MD", templateKey: "md_502", itemized: true },
  { state: "MD", templateKey: "md_505", residency: { state: "MD", residency: "nonresident", apportionmentRatio: 0.5 } },
  { state: "MD", templateKey: "md_505", residency: { state: "MD", residency: "nonresident", apportionmentRatio: 0.5 }, itemized: true },
  { state: "WI", templateKey: "wi_form1" },
  { state: "WI", templateKey: "wi_form1npr", residency: { state: "WI", residency: "nonresident", apportionmentRatio: 0.5 } },
  {
    state: "WI",
    templateKey: "wi_form1npr",
    residency: { state: "WI", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", apportionmentRatio: 0.5 },
  },
  { state: "MN", templateKey: "mn_m1nr", residency: { state: "MN", residency: "nonresident", apportionmentRatio: 0.5 } },
  {
    state: "MN",
    templateKey: "mn_m1nr",
    residency: { state: "MN", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", apportionmentRatio: 0.5 },
  },
  { state: "UT", templateKey: "ut_tc40b", residency: { state: "UT", residency: "nonresident", apportionmentRatio: 0.5 } },
  {
    state: "UT",
    templateKey: "ut_tc40b",
    residency: { state: "UT", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", apportionmentRatio: 0.5 },
  },
  { state: "IA", templateKey: "ia_1040" },
  { state: "OK", templateKey: "ok_511" },
  { state: "MS", templateKey: "ms_80105" },
  { state: "IN", templateKey: "in_it40" },
  { state: "VA", templateKey: "va_760" },
  {
    state: "VA",
    templateKey: "va_760py",
    residency: { state: "VA", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", apportionmentRatio: 0.5 },
  },
  { state: "VA", templateKey: "va_763", residency: { state: "VA", residency: "nonresident", apportionmentRatio: 0.5 } },
];

const EXPECTED_NEW_CHECKBOX_FIELDS: Readonly<Record<string, readonly string[]>> = {
  ny_it201: ["Filing_status", "Itemized", "34Deduction"],
  ny_it203: ["Filing Status", "deduction"],
  il_1040: ["filing_status", "residency"],
  pa_40: ["Filing Status", "Residency Status"],
  oh_it1040: ["CHK_FILING_STATUS", "CHK_PRIM_RES", "CHK_SP_RES"],
  md_502: ["Check Box - 1", "Check Box 34"],
  md_505: ["Check Box 1", MD_505_STANDARD_CHECKBOX, MD_505_ITEMIZED_CHECKBOX],
  wi_form1: ["status"],
  wi_form1npr: ["status", "resident1", "residentsp1"],
  mn_m1nr: ["Fullyear Nonresident of MN", "PartyearMNResidentFrom"],
  ut_tc40b: ["40B Nonesidency status", "40B Residency status"],
  ia_1040: ["Filing Status"],
  ok_511: ["Filing Status"],
  ms_80105: ["Filing St"],
  in_it40: ["Married Filing Separately"],
  va_760: ["Federal Head of household"],
  va_760py: ["Federal head of household  YES"],
  va_763: ["Federal head of household YES"],
};

interface StateFormSelectionCase {
  state: PriorityOfficialStateCode;
  templateKey: OfficialStateTemplateKey;
  residency?: StateResidency;
  itemized?: boolean;
}

const ALL_22_STATE_SELECTION_CASES: readonly StateFormSelectionCase[] = [
  { state: "CA", templateKey: "ca_540" },
  { state: "CA", templateKey: "ca_540nr", residency: { state: "CA", residency: "nonresident", apportionmentRatio: 0.5 } },
  { state: "NJ", templateKey: "nj_1040" },
  { state: "NJ", templateKey: "nj_1040nr", residency: { state: "NJ", residency: "nonresident", apportionmentRatio: 0.5 } },
  { state: "MA", templateKey: "ma_form1" },
  {
    state: "MA",
    templateKey: "ma_form1_nrpy",
    residency: { state: "MA", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", apportionmentRatio: 0.5 },
  },
  { state: "AZ", templateKey: "az_140" },
  { state: "AZ", templateKey: "az_140", itemized: true },
  {
    state: "AZ",
    templateKey: "az_140py",
    residency: { state: "AZ", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", apportionmentRatio: 0.5 },
  },
  { state: "AZ", templateKey: "az_140nr", residency: { state: "AZ", residency: "nonresident", apportionmentRatio: 0.5 } },
  { state: "DC", templateKey: "dc_d40" },
  { state: "DC", templateKey: "dc_d40", itemized: true },
  { state: "AR", templateKey: "ar_ar1000f" },
  { state: "CO", templateKey: "co_dr0104" },
  { state: "CO", templateKey: "co_dr0104", residency: { state: "CO", residency: "nonresident", apportionmentRatio: 0.5 } },
  { state: "CO", templateKey: "co_dr0104pn", residency: { state: "CO", residency: "nonresident", apportionmentRatio: 0.5 } },
  {
    state: "CO",
    templateKey: "co_dr0104pn",
    residency: { state: "CO", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", apportionmentRatio: 0.5 },
  },
  { state: "DE", templateKey: "de_pit_res" },
  { state: "VT", templateKey: "vt_in111" },
  { state: "NE", templateKey: "ne_1040n" },
  { state: "OR", templateKey: "or_40" },
  {
    state: "OR",
    templateKey: "or_40p",
    residency: { state: "OR", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", apportionmentRatio: 0.5 },
  },
  { state: "OR", templateKey: "or_40n", residency: { state: "OR", residency: "nonresident", apportionmentRatio: 0.5 } },
  { state: "ME", templateKey: "me_1040me" },
  { state: "KY", templateKey: "ky_740" },
  {
    state: "KY",
    templateKey: "ky_740np",
    residency: { state: "KY", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", apportionmentRatio: 0.5 },
  },
  { state: "KY", templateKey: "ky_740np", residency: { state: "KY", residency: "nonresident", apportionmentRatio: 0.5 } },
  ...ALL_18_NEW_CHECKBOX_CASES,
];

function makeDraft(
  state: FilingStateCode,
  filingStatus: "single" | "mfj" | "mfs" | "hoh",
  options?: { qss?: boolean; residency?: StateResidency; itemized?: boolean },
): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus,
    ...(options?.qss ? { qualifyingSurvivingSpouse: true } : {}),
    roundingMode: "wholeDollar",
    state,
    ...(options?.residency ? { partYearStates: [options.residency] } : {}),
    ...(options?.itemized
      ? { scheduleA: { mortgageInterestCents: 35_000_00, charitableCashCents: 10_000_00, stateAndLocalTaxesCents: 10_000_00 } }
      : {}),
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme Corp",
        box1WagesCents: 100_000_00,
        box2FedWithheldCents: 12_000_00,
        box16StateWagesCents: 100_000_00,
        box17StateWithheldCents: 4_000_00,
      },
    ],
  };
}

async function createMultiOptionCheckboxDoc(): Promise<PDFDocument> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const form = doc.getForm();
  const cb = form.createCheckBox("740FilingStatus");
  cb.addToPage(page, { x: 20, y: 340, width: 14, height: 14 });
  cb.addToPage(page, { x: 50, y: 340, width: 14, height: 14 });
  cb.addToPage(page, { x: 80, y: 340, width: 14, height: 14 });
  const exportNames = ["Single", "Joint", "Separate"];
  const widgets = cb.acroField.getWidgets();
  widgets.forEach((widget, idx) => {
    const onName = exportNames[idx] ?? "Yes";
    const normalDict = doc.context.obj({ [onName]: doc.context.obj({}), Off: doc.context.obj({}) });
    widget.dict.set(PDFName.of("AP"), doc.context.obj({ N: normalDict }));
    widget.dict.set(PDFName.of("AS"), PDFName.of("Off"));
  });
  const simple = form.createCheckBox("SimpleFlag");
  simple.addToPage(page, { x: 20, y: 300, width: 14, height: 14 });
  const unusedRadio = form.createRadioGroup("UnusedRadio");
  unusedRadio.addOptionToPage("A", page, { x: 20, y: 260, width: 14, height: 14 });
  unusedRadio.addOptionToPage("B", page, { x: 50, y: 260, width: 14, height: 14 });
  const dupRadio = form.createRadioGroup("Group1fs");
  for (let i = 0; i < 5; i++) {
    dupRadio.addOptionToPage(i < 3 ? "Choice1" : `Choice${i + 1}`, page, { x: 20 + i * 24, y: 220, width: 14, height: 14 });
  }
  return doc;
}

describe("readFormFieldValues multi-option checkbox and radio readback", () => {
  it("preserves exact string export values for multi-option checkboxes including the first option and omits unselected radios", async () => {
    for (const statusValue of ["Single", "Joint", "Separate"] as const) {
      const doc = await createMultiOptionCheckboxDoc();
      const applied = applyFieldValuesToDocument(
        doc,
        "KY 740",
        { text: {}, checkboxes: { "740FilingStatus": statusValue, SimpleFlag: true }, radios: { Group1fs: 2 }, warnings: [] },
        { strict: true },
      );
      expect(applied.diagnostics).toEqual([]);
      const readback = readFormFieldValues(doc);
      expect(readback.checkboxes["740FilingStatus"]).toBe(statusValue);
      expect(readback.checkboxes.SimpleFlag).toBe(true);
      expect(readback.radios?.Group1fs).toBe(2);
      expect(readback.radios?.UnusedRadio).toBeUndefined();
    }
  });

  it("reads back exact Kentucky export values on real ky_740 and ky_740np templates when present", async (ctx) => {
    const ky740Path = resolve(FORMS_DIR, "states", "ky_740.pdf");
    const ky740NpPath = resolve(FORMS_DIR, "states", "ky_740np.pdf");
    if (!existsSync(ky740Path) || !existsSync(ky740NpPath)) {
      ctx.skip("Missing Kentucky templates on disk");
      return;
    }
    const filled740 = await fillTemplateDocument(
      readFileSync(ky740Path),
      "KY Form 740",
      { text: {}, checkboxes: { "740FilingStatus": "Single" }, warnings: [] },
      false,
      true,
    );
    expect(filled740.readback.checkboxes["740FilingStatus"]).toBe("Single");

    const filled740Np = await fillTemplateDocument(
      readFileSync(ky740NpPath),
      "KY Form 740-NP",
      { text: {}, checkboxes: { "740NPFilingStatus": "Single", "740NPResidencyStatus": "4" }, warnings: [] },
      false,
      true,
    );
    expect(filled740Np.readback.checkboxes["740NPFilingStatus"]).toBe("Single");
    expect(filled740Np.readback.checkboxes["740NPResidencyStatus"]).toBe("4");
  });

  it("fills, reads back, and reconciles all 18 state checkbox templates across statuses, deductions, and residencies", async (ctx) => {
    const missing = Object.keys(EXPECTED_NEW_CHECKBOX_FIELDS).filter((k) => !existsSync(resolve(FORMS_DIR, "states", `${k}.pdf`)));
    if (missing.length > 0) {
      ctx.skip(`Missing templates on disk: ${missing.join(", ")}`);
      return;
    }
    const statuses: readonly { filingStatus: "single" | "mfj" | "mfs" | "hoh"; qss?: boolean }[] = [
      { filingStatus: "single" },
      { filingStatus: "mfj" },
      { filingStatus: "mfs" },
      { filingStatus: "hoh" },
      { filingStatus: "mfj", qss: true },
    ];
    const pdfCache = new Map<string, Buffer>();
    for (const key of Object.keys(EXPECTED_NEW_CHECKBOX_FIELDS)) {
      pdfCache.set(key, readFileSync(resolve(FORMS_DIR, "states", `${key}.pdf`)));
    }
    for (const item of ALL_18_NEW_CHECKBOX_CASES) {
      const pdfBytes = pdfCache.get(item.templateKey);
      expect(pdfBytes === undefined).toBe(false);
      if (!pdfBytes) continue;
      for (const status of statuses) {
        const draft = makeDraft(item.state, status.filingStatus, { qss: status.qss, residency: item.residency, itemized: item.itemized });
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        const stateReturn = result.stateReturns?.find((s) => s.code === item.state) ?? result.state;
        const spec = STATE_ACROFORM_REGISTRY[item.state](item.residency).find((candidate) => candidate.key === item.templateKey);
        expect(spec === undefined).toBe(false);
        if (!spec || stateReturn.status !== "calculated") continue;
        const mapped = spec.mapFields(draft, stateReturn, result, item.residency);
        if (item.templateKey === "ok_511") {
          expect(mapped.warnings.some((w) => w.includes("OK_FILING_STATUS_NOT_SET"))).toBe(false);
        }
        if (item.templateKey === "ms_80105") {
          expect(mapped.warnings.some((w) => w.includes("MS_FILING_STATUS_NOT_SET"))).toBe(false);
        }
        const filled = await fillTemplateDocument(pdfBytes, spec.label, mapped, false, true);
        expect(filled.diagnostics, `${item.templateKey} ${status.filingStatus}${status.qss ? "_qss" : ""}`).toEqual([]);
        for (const fieldName of EXPECTED_NEW_CHECKBOX_FIELDS[item.templateKey] ?? []) {
          expect(
            filled.readback.checkboxes[fieldName],
            `${item.templateKey}:${fieldName} (${status.filingStatus}${status.qss ? "_qss" : ""})`,
          ).toBe(mapped.checkboxes[fieldName]);
        }
        expect(() => reconcileStateReadback(spec, filled.readback, draft, stateReturn, result, item.residency)).not.toThrow();
      }
    }
  }, 60_000);
});

describe("reconcileStateReadback radio and checkbox verification", () => {
  it("throws ExportReconciliationError with radio_mismatch or checkbox_mismatch on wrong or missing selections across all 22 state forms", () => {
    const statuses: readonly { filingStatus: "single" | "mfj" | "mfs" | "hoh"; qss?: boolean }[] = [
      { filingStatus: "single" },
      { filingStatus: "mfj" },
      { filingStatus: "mfs" },
      { filingStatus: "hoh" },
      { filingStatus: "mfj", qss: true },
    ];

    for (const item of ALL_22_STATE_SELECTION_CASES) {
      for (const status of statuses) {
        const draft = makeDraft(item.state, status.filingStatus, { qss: status.qss, residency: item.residency, itemized: item.itemized });
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        const stateReturn = result.stateReturns?.find((s) => s.code === item.state) ?? result.state;
        const spec = STATE_ACROFORM_REGISTRY[item.state](item.residency).find((candidate) => candidate.key === item.templateKey);
        expect(spec === undefined).toBe(false);
        if (!spec || stateReturn.status !== "calculated") continue;

        const mapped = spec.mapFields(draft, stateReturn, result, item.residency);
        expect(() => reconcileStateReadback(spec, mapped, draft, stateReturn, result, item.residency)).not.toThrow();

        if (CHECKBOX_MAPPED_STATE_TEMPLATES.includes(item.templateKey)) {
          const checkedFields = (spec.reconcile.checkboxes ?? []).map((c) => c.field);
          expect(checkedFields.length).toBeGreaterThan(0);
          for (const fieldName of checkedFields) {
            const currentVal = mapped.checkboxes[fieldName];
            const mutatedWrong = { ...mapped, checkboxes: { ...mapped.checkboxes, [fieldName]: "__WRONG__" } };
            let caught: unknown;
            try {
              reconcileStateReadback(spec, mutatedWrong, draft, stateReturn, result, item.residency);
            } catch (error) {
              caught = error;
            }
            expect(caught instanceof ExportReconciliationError, `${item.templateKey}:${fieldName} wrong`).toBe(true);
            if (caught instanceof ExportReconciliationError) {
              expect(caught.issues.some((issue) => issue.scope === "state" && issue.code === "checkbox_mismatch")).toBe(true);
            }

            const mutatedFlipped = { ...mapped, checkboxes: { ...mapped.checkboxes, [fieldName]: currentVal === false } };
            expect(() => reconcileStateReadback(spec, mutatedFlipped, draft, stateReturn, result, item.residency)).toThrow(
              ExportReconciliationError,
            );
          }
        } else {
          const radioNames = Object.keys(mapped.radios ?? {});
          expect(radioNames.length).toBeGreaterThan(0);
          for (const fieldName of radioNames) {
            const mutatedWrong = { ...mapped, radios: { ...(mapped.radios ?? {}), [fieldName]: "__WRONG__" } };
            let caught: unknown;
            try {
              reconcileStateReadback(spec, mutatedWrong, draft, stateReturn, result, item.residency);
            } catch (error) {
              caught = error;
            }
            expect(caught instanceof ExportReconciliationError).toBe(true);
            if (caught instanceof ExportReconciliationError) {
              expect(caught.issues.some((issue) => issue.scope === "state" && issue.code === "radio_mismatch")).toBe(true);
            }

            const withoutRadio = { ...(mapped.radios ?? {}) };
            delete withoutRadio[fieldName];
            expect(() =>
              reconcileStateReadback(spec, { ...mapped, radios: withoutRadio }, draft, stateReturn, result, item.residency),
            ).toThrow(ExportReconciliationError);
          }
        }
      }
    }
  });

  it("rejects unexpected mutually-exclusive radio groups on co_dr0104 and ne_1040n", () => {
    const coDraft = makeDraft("CO", "single");
    const coResult = calculateReturn(coDraft);
    const coSpec = STATE_ACROFORM_REGISTRY.CO(undefined)[0];
    expect(coSpec === undefined).toBe(false);
    if (coSpec) {
      const coMapped = coSpec.mapFields(coDraft, coResult.state, coResult);
      const bothSelected = { ...coMapped, radios: { ...(coMapped.radios ?? {}), RB2: "2" } };
      expect(() => reconcileStateReadback(coSpec, bothSelected, coDraft, coResult.state, coResult)).toThrow(ExportReconciliationError);
    }

    const neDraft = makeDraft("NE", "single");
    const neResult = calculateReturn(neDraft);
    const neSpec = STATE_ACROFORM_REGISTRY.NE(undefined)[0];
    expect(neSpec === undefined).toBe(false);
    if (neSpec) {
      const neMapped = neSpec.mapFields(neDraft, neResult.state, neResult);
      const extraStatus = { ...neMapped, radios: { ...(neMapped.radios ?? {}), "Married, filing jointly": "Choice2" } };
      expect(() => reconcileStateReadback(neSpec, extraStatus, neDraft, neResult.state, neResult)).toThrow(ExportReconciliationError);
    }
  });
});

describe("visual PDF audit state radio and checkbox verification", () => {
  it("collects radios in probeInlineMapperFunction and discovers all 20 radio-mapped state forms and 2 KY checkbox forms", async () => {
    const inlineOpts = new Map<string, Set<RadioFieldValue>>();
    const inlineLeaves = probeInlineMapperFunction(
      () => ({ text: { a: "1" }, checkboxes: { b: true }, radios: { StatusRadio: "Single" } }),
      "mapSampleFields",
      buildInlineProbeFixtures(),
      1,
      inlineOpts,
    );
    expect(inlineLeaves.some((leaf) => leaf.fieldName === "StatusRadio")).toBe(true);
    expect([...(inlineOpts.get("StatusRadio") ?? [])]).toEqual(["Single"]);

    const { entries, failures, radioOptions } = await collectMapperSharedFieldEntriesWithFailures(process.cwd());
    expect(failures).toEqual([]);
    const byTemplate = mappedFieldsByTemplate(entries);

    for (const key of RADIO_MAPPED_STATE_TEMPLATES) {
      const opts = radioOptions.get(key);
      expect(opts !== undefined && opts.size > 0, `expected discovered radioOptions for ${key}`).toBe(true);
      for (const radioFieldName of opts?.keys() ?? []) {
        expect(byTemplate.get(key)?.has(radioFieldName), `expected ${key}:${radioFieldName} in mapped fields`).toBe(true);
      }
    }

    expect(byTemplate.get("ky_740")?.has("740FilingStatus")).toBe(true);
    expect(byTemplate.get("ky_740np")?.has("740NPFilingStatus")).toBe(true);
    expect(byTemplate.get("ky_740np")?.has("740NPResidencyStatus")).toBe(true);

    for (const [templateKey, expectedFields] of Object.entries(EXPECTED_NEW_CHECKBOX_FIELDS)) {
      for (const fieldName of expectedFields) {
        expect(byTemplate.get(templateKey)?.has(fieldName), `expected ${templateKey}:${fieldName} in mapped fields`).toBe(true);
      }
    }

    for (const key of RADIO_MAPPED_STATE_TEMPLATES) {
      const pdfPath = resolve(FORMS_DIR, "states", `${key}.pdf`);
      if (!existsSync(pdfPath)) continue;
      const doc = await PDFDocument.load(readFileSync(pdfPath), { ignoreEncryption: true });
      const widgets = extractWidgets(doc, key, byTemplate.get(key));
      const mappedRadios = widgets.filter((widget) => widget.kind === "radio" && widget.mapped);
      expect(mappedRadios.length, `expected mapped radio widgets on ${key}`).toBeGreaterThan(0);
    }
  });

  it("fails fatally when a mapped radio group name, option label, or duplicate option breaks, while keeping unmapped radios warnings", async () => {
    const measure = await helveticaMeasure();
    const buildRadioPdf = async (groupName: string, options: readonly string[]): Promise<Uint8Array> => {
      const doc = await PDFDocument.create();
      const page = doc.addPage([400, 400]);
      const rg = doc.getForm().createRadioGroup(groupName);
      options.forEach((opt, idx) => {
        rg.addOptionToPage(opt, page, { x: 20 + idx * 30, y: 300, width: 14, height: 14 });
      });
      return doc.save();
    };

    const validBytes = await buildRadioPdf("FilingStatus", ["Single", "MFJ", "HOH"]);
    const validAudit = await auditTemplateBytes("synthetic_state", validBytes, measure, {
      mappedFieldNames: new Set(["FilingStatus"]),
      mappedRadioOptions: new Map([["FilingStatus", ["Single", "MFJ", "HOH"]]]),
    });
    expect(validAudit.defects.filter((d) => d.severity === "fatal")).toEqual([]);

    const alteredOptionBytes = await buildRadioPdf("FilingStatus", ["Single", "MarriedJoint", "HOH"]);
    const alteredOptionAudit = await auditTemplateBytes("synthetic_state", alteredOptionBytes, measure, {
      mappedFieldNames: new Set(["FilingStatus"]),
      mappedRadioOptions: new Map([["FilingStatus", ["Single", "MFJ", "HOH"]]]),
    });
    const optionFatals = alteredOptionAudit.defects.filter((d) => d.severity === "fatal" && d.kind === "fill_failed");
    expect(optionFatals.length).toBeGreaterThan(0);
    expect(optionFatals[0]?.mapped).toBe(true);

    const renamedGroupBytes = await buildRadioPdf("FilingStatusV2", ["Single", "MFJ", "HOH"]);
    const renamedGroupAudit = await auditTemplateBytes("synthetic_state", renamedGroupBytes, measure, {
      mappedFieldNames: new Set(["FilingStatus"]),
      mappedRadioOptions: new Map([["FilingStatus", ["Single", "MFJ", "HOH"]]]),
    });
    const renameFatals = renamedGroupAudit.defects.filter((d) => d.severity === "fatal" && d.kind === "fill_failed");
    expect(renameFatals.length).toBeGreaterThan(0);
    expect(renameFatals[0]?.fieldName).toBe("FilingStatus");

    const dupBytes = await buildRadioPdf("Group1fs", ["Choice1", "Choice1", "Choice1", "Choice4", "Choice5"]);
    const indexedAudit = await auditTemplateBytes("synthetic_nj", dupBytes, measure, {
      mappedFieldNames: new Set(["Group1fs"]),
      mappedRadioOptions: new Map<string, readonly RadioFieldValue[]>([["Group1fs", [0, 1, 2, 3, 4]]]),
    });
    expect(indexedAudit.defects.filter((d) => d.severity === "fatal")).toEqual([]);

    const ambiguousAudit = await auditTemplateBytes("synthetic_nj", dupBytes, measure, {
      mappedFieldNames: new Set(["Group1fs"]),
      mappedRadioOptions: new Map<string, readonly RadioFieldValue[]>([["Group1fs", ["Choice1"]]]),
    });
    expect(ambiguousAudit.defects.some((d) => d.severity === "fatal" && d.kind === "fill_failed")).toBe(true);

    const unmappedDoc = await PDFDocument.load(dupBytes);
    const filledUnmapped = await fillSampleReturn(unmappedDoc, measure, "synthetic_unmapped", new Set());
    expect(filledUnmapped.defects.filter((d) => d.severity === "fatal")).toEqual([]);
  });
});
