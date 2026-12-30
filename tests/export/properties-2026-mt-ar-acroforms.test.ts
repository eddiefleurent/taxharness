import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as fc from "fast-check";
import { PDFCheckBox, PDFDict, PDFDocument, PDFName, PDFRadioGroup, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { applyFieldValuesToDocument } from "../../src/export/acroform-filler.js";
import { SUPPORTED_ACROFORM_YEARS } from "../../src/export/acroform-years.js";
import type { FormFieldValues } from "../../src/export/field-format.js";
import { decryptPdfIfEncrypted } from "../../src/export/pdf/pdf-decrypt.js";
import {
  MT_FORM2_2026_EXTRA_OVERRIDES,
  MT_FORM2_2026_FIELD_OVERRIDES,
  MT_FORM2_FIELDS,
  mapMtForm2Fields,
  mtForm2FieldsForYear,
} from "../../src/export/states/mt-form2-field-map.js";
import { AR_AR1000NR_FIELDS, mapArAr1000nrFields } from "../../src/export/states/pynr-ar-ms-field-maps.js";
import { MT_FORM2_2026_STATUS_RADIOS, MT_FORM2_SCH2_FIELDS, mapMtForm2FieldsPyNr } from "../../src/export/states/pynr-mt-ne-field-maps.js";
import { fillStatePlanSpecs, type OfficialStateTemplates, planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { AR_AR1000F_FIELDS, mapArAr1000fFields } from "../../src/export/states/ut-ar-field-maps.js";
import { STATE_IDENTITY_TAGS_AL_IN } from "../../src/mcp/filer/state-tags-al-in.js";
import { STATE_IDENTITY_TAGS_KS_NY } from "../../src/mcp/filer/state-tags-ks-ny.js";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const FORMS_2026_STATES_DIR = resolve(process.cwd(), "assets/forms/2026/states");
const MT_AR_2026_PDFS = ["mt_form2.pdf", "ar_ar1000f.pdf", "ar_ar1000nr.pdf"] as const;
const HAS_ALL_2026_MT_AR_PDFS = MT_AR_2026_PDFS.every((file) => existsSync(resolve(FORMS_2026_STATES_DIR, file)));

const FILING_STATUSES: readonly FilingStatus[] = ["single", "mfj", "hoh", "mfs"];
const REMOVED_MT_2025_FIELDS = ["Page 1 Line 11a", "Page 1 Line 11c", "Page 1 Line 15 EIC", "Filing Status", "Residency Status"] as const;

async function loadDecrypted2026Pdf(filename: string): Promise<PDFDocument> {
  const raw = new Uint8Array(readFileSync(resolve(FORMS_2026_STATES_DIR, filename)));
  const usable = await decryptPdfIfEncrypted(raw, { cache: false });
  const doc = await PDFDocument.load(usable, { ignoreEncryption: true });
  doc.catalog.lookupMaybe(PDFName.of("AcroForm"), PDFDict)?.delete(PDFName.of("XFA"));
  return doc;
}

async function fillAndReadBack(filename: string, values: FormFieldValues): Promise<void> {
  const doc = await loadDecrypted2026Pdf(filename);
  const applied = applyFieldValuesToDocument(doc, filename, values);
  expect(applied.diagnostics, filename).toEqual([]);
  const expectedCount = Object.keys(values.text).length + Object.keys(values.checkboxes).length + Object.keys(values.radios ?? {}).length;
  expect(applied.appliedCount, filename).toBe(expectedCount);
  const saved = await doc.save();
  const reloaded = await PDFDocument.load(saved, { ignoreEncryption: true });
  const form = reloaded.getForm();
  for (const [name, expected] of Object.entries(values.text)) {
    const field = form.getField(name);
    expect(field, `${filename}:${name}`).toBeInstanceOf(PDFTextField);
    if (field instanceof PDFTextField) expect(field.getText(), `${filename}:${name}`).toBe(expected);
  }
  for (const [name, expected] of Object.entries(values.checkboxes)) {
    const field = form.getField(name);
    expect(field, `${filename}:${name}`).toBeInstanceOf(PDFCheckBox);
    if (field instanceof PDFCheckBox && typeof expected === "boolean") expect(field.isChecked(), `${filename}:${name}`).toBe(expected);
  }
  for (const [name, expected] of Object.entries(values.radios ?? {})) {
    const field = form.getField(name);
    expect(field, `${filename}:${name}`).toBeInstanceOf(PDFRadioGroup);
    if (field instanceof PDFRadioGroup && typeof expected === "string") expect(field.getSelected(), `${filename}:${name}`).toBe(expected);
  }
}

function loadTemplates2026(): OfficialStateTemplates {
  return {
    mt_form2: new Uint8Array(readFileSync(resolve(FORMS_2026_STATES_DIR, "mt_form2.pdf"))),
    ar_ar1000f: new Uint8Array(readFileSync(resolve(FORMS_2026_STATES_DIR, "ar_ar1000f.pdf"))),
    ar_ar1000nr: new Uint8Array(readFileSync(resolve(FORMS_2026_STATES_DIR, "ar_ar1000nr.pdf"))),
  };
}

const MT_2026_RESOLVED = { ...mtForm2FieldsForYear(2026), ...MT_FORM2_2026_EXTRA_OVERRIDES } as const;

describe("2026 MT and AR State AcroForm Maps & Fill-and-Readback Verification", () => {
  it("keeps SUPPORTED_ACROFORM_YEARS at [2025] and preserves 2025 MT field map while routing 2026 overrides", () => {
    expect([...SUPPORTED_ACROFORM_YEARS]).toEqual([2025]);
    expect(mtForm2FieldsForYear(2025)).toBe(MT_FORM2_FIELDS);
    expect(mtForm2FieldsForYear(2026)).toEqual(MT_2026_RESOLVED);
    expect(MT_FORM2_FIELDS.startingBase).toBe("Page 1 Line 3");
    expect(MT_FORM2_FIELDS.withholdingW2).toBe("Page 1 Line 11a");
    expect(MT_FORM2_FIELDS.refund).toBe("Page 1 Line 26");
    expect(MT_FORM2_2026_FIELD_OVERRIDES.startingBase).toBe("Page 1 Line 4");
    expect(MT_FORM2_2026_FIELD_OVERRIDES.withholdingW2).toBe("Page 1 Line 12a");
    expect(MT_FORM2_2026_FIELD_OVERRIDES.refund).toBe("Page 1 Line 27");
    expect(MT_FORM2_2026_EXTRA_OVERRIDES.additionalDeductions).toBe("Page 1 Line 3");
  });

  it("routes 2025 vs 2026 MT full-year field maps cleanly across filing statuses, wages, and LTCG", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...FILING_STATUSES),
        fc.integer({ min: 2_500_000, max: 25_000_000 }),
        fc.integer({ min: 0, max: 5_000_000 }),
        fc.integer({ min: 0, max: 1_500_000 }),
        (filingStatus, wages, ltcg, withholding) => {
          const baseDraft: TaxReturnInputDraft = {
            taxYear: 2025,
            filingStatus,
            state: "MT",
            roundingMode: "wholeDollar",
            w2s: [
              {
                id: "w1",
                employer: "Co",
                owner: "primary",
                box1WagesCents: wages,
                box2FedWithheldCents: Math.round(wages * 0.15),
                state: "MT",
                box17StateWithheldCents: withholding,
              },
            ],
            ...(ltcg > 0
              ? {
                  capitalLots: [
                    {
                      id: "cap-1",
                      source: "1099-b" as const,
                      broker: "Broker",
                      description: "ETF",
                      term: "long" as const,
                      covered: true,
                      proceedsCents: ltcg + 100_000,
                      costBasisCents: 100_000,
                    },
                  ],
                }
              : {}),
          };

          const r25 = calculateReturn(baseDraft);
          expect(r25.state.status).toBe("calculated");
          if (r25.state.status !== "calculated") return;
          const m25 = mapMtForm2Fields(baseDraft, r25.state, r25);
          const expectedWithholding = String(Math.round(withholding / 100));
          expect(m25.text[MT_FORM2_FIELDS.withholdingW2]).toBe(expectedWithholding);
          expect(m25.text[MT_FORM2_FIELDS.federalEic]).toBe(String(Math.round((r25.federal.earnedIncomeCreditCents ?? 0) / 100)));
          expect(m25.text[MT_FORM2_FIELDS.refund]).toBe(String(Math.round(r25.state.refundCents / 100)));
          expect(m25.text[MT_2026_RESOLVED.refund]).toBeUndefined();
          expect(m25.text[MT_2026_RESOLVED.p2OrdinaryTax]).toBeUndefined();
          expect(m25.text[MT_2026_RESOLVED.p2ResidentTax]).toBeUndefined();

          const draft26: TaxReturnInputDraft = { ...baseDraft, taxYear: 2026 };
          const r26 = calculateReturn(draft26);
          expect(r26.state.status).toBe("calculated");
          if (r26.state.status !== "calculated") return;
          const m26 = mapMtForm2Fields(draft26, r26.state, r26);
          for (const removed of REMOVED_MT_2025_FIELDS) {
            expect(m26.text[removed]).toBeUndefined();
            expect(m26.checkboxes[removed]).toBeUndefined();
          }
          expect(m26.text[MT_2026_RESOLVED.withholdingW2]).toBe(expectedWithholding);
          expect(m26.text[MT_2026_RESOLVED.federalEic]).toBe(String(Math.round((r26.federal.earnedIncomeCreditCents ?? 0) / 100)));
          expect(m26.text[MT_2026_RESOLVED.refund]).toBe(String(Math.round(r26.state.refundCents / 100)));
          expect(Number(m26.text[MT_2026_RESOLVED.deductionPlusQbi]) + Number(m26.text[MT_2026_RESOLVED.additionalDeductions])).toBe(
            Math.max(0, Number(m26.text[MT_2026_RESOLVED.federalAgi]) - Number(m26.text[MT_2026_RESOLVED.startingBase])),
          );
          expect(m26.text[MT_2026_RESOLVED.p2EntrepreneurMagnetGains]).toBe("0");
          expect(m26.text[MT_2026_RESOLVED.p2NetLtcgAfterMagnet]).toBe(m26.text[MT_2026_RESOLVED.p2LesserLtcg]);
          const expectedThreshold = filingStatus === "mfj" ? "95000" : filingStatus === "hoh" ? "71250" : "47500";
          expect(m26.text[MT_2026_RESOLVED.p2Threshold]).toBe(expectedThreshold);
        },
      ),
      { numRuns: 24, seed: 202601 },
    );
  });

  it("routes 2025 vs 2026 MT PY/NR status checkboxes vs radios and Schedule II fields cleanly", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...FILING_STATUSES),
        fc.constantFrom("part_year" as const, "nonresident" as const),
        fc.integer({ min: 4_000_000, max: 18_000_000 }),
        (filingStatus, residency, wages) => {
          const mtSource = Math.round(wages * 0.5);
          const makeDraft = (taxYear: 2025 | 2026): TaxReturnInputDraft => ({
            taxYear,
            filingStatus,
            state: "MT",
            roundingMode: "wholeDollar",
            w2s: [
              {
                id: "w1",
                employer: "Co",
                owner: "primary",
                box1WagesCents: wages,
                box2FedWithheldCents: Math.round(wages * 0.15),
                state: "MT",
                box17StateWithheldCents: Math.round(mtSource * 0.05),
              },
            ],
            partYearStates: [
              {
                state: "MT",
                residency,
                ...(residency === "part_year" ? { startDate: `${taxYear}-01-01`, endDate: `${taxYear}-06-30` } : {}),
                stateSourceIncomeCents: mtSource,
              },
            ],
          });

          const d25 = makeDraft(2025);
          const r25 = calculateReturn(d25);
          const s25 = r25.stateReturns?.find((s) => s.code === "MT") ?? r25.state;
          expect(s25.status).toBe("calculated");
          if (s25.status !== "calculated") return;
          const m25 = mapMtForm2FieldsPyNr(d25, s25, r25, d25.partYearStates?.[0]);
          const expectedStatus25 =
            filingStatus === "mfj"
              ? "2a"
              : filingStatus === "mfs"
                ? "Married#20Filing#20Separately"
                : filingStatus === "hoh"
                  ? "Head#20of#20Household"
                  : "Single";
          expect(m25.checkboxes[MT_FORM2_SCH2_FIELDS.filingStatusCheckbox]).toBe(expectedStatus25);
          expect(m25.checkboxes[MT_FORM2_SCH2_FIELDS.residencyStatusCheckbox]).toBe(
            residency === "part_year" ? "Part-year#20Resident" : "Nonresident",
          );
          expect(m25.text[MT_FORM2_FIELDS.p2ResidentTax]).toBeUndefined();

          const d26 = makeDraft(2026);
          const r26 = calculateReturn(d26);
          const s26 = r26.stateReturns?.find((s) => s.code === "MT") ?? r26.state;
          expect(s26.status).toBe("calculated");
          if (s26.status !== "calculated") return;
          const m26 = mapMtForm2FieldsPyNr(d26, s26, r26, d26.partYearStates?.[0]);
          expect(m26.checkboxes).toEqual({});
          const expectedRes = residency === "part_year" ? MT_FORM2_2026_STATUS_RADIOS.partYear : MT_FORM2_2026_STATUS_RADIOS.nonresident;
          const expectedStatus26 = MT_FORM2_2026_STATUS_RADIOS[filingStatus];
          expect(m26.radios?.[expectedStatus26.field]).toBe(expectedStatus26.value);
          expect(m26.radios?.[expectedRes.field]).toBe(expectedRes.value);
          expect(m26.text[MT_2026_RESOLVED.p2ResidentTax]).toBeUndefined();
          expect(m26.text[MT_FORM2_SCH2_FIELDS.sch2TotalMtTax25]).toBe(String(Math.round(s26.totalTaxCents / 100)));
          for (const removed of REMOVED_MT_2025_FIELDS) {
            expect(m26.text[removed]).toBeUndefined();
            expect(m26.checkboxes[removed]).toBeUndefined();
          }
        },
      ),
      { numRuns: 24, seed: 202602 },
    );
  });

  it("maps 2026 AR full-year and PY/NR returns to stable AcroForm fields and radio selections", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...FILING_STATUSES),
        fc.constantFrom("full_year" as const, "part_year" as const, "nonresident" as const),
        fc.integer({ min: 3_000_000, max: 16_000_000 }),
        (filingStatus, residency, wages) => {
          const draft: TaxReturnInputDraft = {
            taxYear: 2026,
            filingStatus,
            state: "AR",
            roundingMode: "wholeDollar",
            w2s: [
              {
                id: "w1",
                employer: "Co",
                owner: "primary",
                box1WagesCents: wages,
                box2FedWithheldCents: Math.round(wages * 0.14),
                state: "AR",
                box17StateWithheldCents: Math.round(wages * 0.03),
              },
            ],
            ...(residency !== "full_year"
              ? {
                  partYearStates: [
                    {
                      state: "AR",
                      residency,
                      ...(residency === "part_year" ? { startDate: "2026-02-01", endDate: "2026-08-31" } : {}),
                      stateSourceIncomeCents: Math.round(wages * 0.6),
                    },
                  ],
                }
              : {}),
          };
          const res = calculateReturn(draft);
          const ar = res.stateReturns?.find((s) => s.code === "AR") ?? res.state;
          expect(ar.status).toBe("calculated");
          if (ar.status !== "calculated") return;
          const expectedArStatus = filingStatus === "mfj" ? "2" : filingStatus === "hoh" ? "3" : filingStatus === "mfs" ? "5" : "1";
          if (residency === "full_year") {
            const mapped = mapArAr1000fFields(draft, ar, res);
            expect(mapped.text[AR_AR1000F_FIELDS.taxableIncome28]).toBe(String(Math.round(ar.taxableIncomeCents / 100)));
            expect(mapped.text[AR_AR1000F_FIELDS.netTax38]).toBe(String(Math.round(ar.totalTaxCents / 100)));
            expect(mapped.radios?.["F_NR-1-33"]).toBe(expectedArStatus);
          } else {
            const mapped = mapArAr1000nrFields(draft, ar, res, draft.partYearStates?.[0]);
            expect(mapped.text[AR_AR1000NR_FIELDS.apportionedTax38D]).toBe(String(Math.round(ar.totalTaxCents / 100)));
            expect(mapped.radios?.["ARNR-21"]).toBe(residency === "part_year" ? "Part" : "Non");
            expect(mapped.radios?.["ARNR-34"]).toBe(expectedArStatus);
          }
        },
      ),
      { numRuns: 24, seed: 202603 },
    );
  });

  it.skipIf(!HAS_ALL_2026_MT_AR_PDFS)("decrypts and verifies all mapped fields and PII tags on real 2026 MT and AR PDFs", async () => {
    const mtDoc = await loadDecrypted2026Pdf("mt_form2.pdf");
    const mtFieldNames = new Set(
      mtDoc
        .getForm()
        .getFields()
        .map((f) => f.getName()),
    );
    for (const name of Object.values(MT_2026_RESOLVED)) {
      expect(mtFieldNames.has(name), `mt_form2 missing ${name}`).toBe(true);
    }
    for (const radio of Object.values(MT_FORM2_2026_STATUS_RADIOS)) {
      expect(mtFieldNames.has(radio.field), `mt_form2 missing radio ${radio.field}`).toBe(true);
      const rg = mtDoc.getForm().getRadioGroup(radio.field);
      expect(rg.getOptions(), `mt_form2 radio options ${radio.field}`).toContain(radio.value);
    }
    for (const piiField of Object.keys(STATE_IDENTITY_TAGS_KS_NY.mt_form2 ?? {})) {
      expect(mtFieldNames.has(piiField), `mt_form2 missing PII ${piiField}`).toBe(true);
    }

    const arFDoc = await loadDecrypted2026Pdf("ar_ar1000f.pdf");
    const arFFields = new Set(
      arFDoc
        .getForm()
        .getFields()
        .map((f) => f.getName()),
    );
    for (const name of Object.values(AR_AR1000F_FIELDS)) {
      expect(arFFields.has(name), `ar_ar1000f missing ${name}`).toBe(true);
    }
    for (const piiField of Object.keys(STATE_IDENTITY_TAGS_AL_IN.ar_ar1000f ?? {})) {
      expect(arFFields.has(piiField), `ar_ar1000f missing PII ${piiField}`).toBe(true);
    }

    const arNrDoc = await loadDecrypted2026Pdf("ar_ar1000nr.pdf");
    const arNrFields = new Set(
      arNrDoc
        .getForm()
        .getFields()
        .map((f) => f.getName()),
    );
    for (const name of Object.values(AR_AR1000NR_FIELDS)) {
      expect(arNrFields.has(name), `ar_ar1000nr missing ${name}`).toBe(true);
    }
    for (const piiField of Object.keys(STATE_IDENTITY_TAGS_AL_IN.ar_ar1000nr ?? {})) {
      expect(arNrFields.has(piiField), `ar_ar1000nr missing PII ${piiField}`).toBe(true);
    }
  });

  it.skipIf(!HAS_ALL_2026_MT_AR_PDFS)(
    "fills all 3 real 2026 MT and AR PDFs cleanly with strict reconciliation and pre-flatten readback",
    async () => {
      const templates = loadTemplates2026();
      const scenarios: readonly { label: string; draft: TaxReturnInputDraft }[] = [
        {
          label: "MT full-year resident with LTCG",
          draft: {
            taxYear: 2026,
            filingStatus: "mfj",
            state: "MT",
            roundingMode: "wholeDollar",
            w2s: [
              {
                id: "w1",
                employer: "Co",
                owner: "primary",
                box1WagesCents: 12_000_000,
                box2FedWithheldCents: 1_800_000,
                state: "MT",
                box17StateWithheldCents: 450_000,
              },
            ],
            capitalLots: [
              {
                id: "cap-26",
                source: "1099-b",
                broker: "Broker",
                description: "Index Fund",
                term: "long",
                covered: true,
                proceedsCents: 3_000_000,
                costBasisCents: 1_000_000,
              },
            ],
            stateEstimatedPaymentsCents: { MT: 100_000 },
          },
        },
        {
          label: "MT part-year resident",
          draft: {
            taxYear: 2026,
            filingStatus: "single",
            state: "MT",
            roundingMode: "wholeDollar",
            w2s: [
              {
                id: "w1",
                employer: "Co",
                owner: "primary",
                box1WagesCents: 10_000_000,
                box2FedWithheldCents: 1_500_000,
                state: "MT",
                box17StateWithheldCents: 250_000,
              },
            ],
            partYearStates: [
              { state: "MT", residency: "part_year", startDate: "2026-01-01", endDate: "2026-06-30", stateSourceIncomeCents: 5_000_000 },
            ],
          },
        },
        {
          label: "MT nonresident",
          draft: {
            taxYear: 2026,
            filingStatus: "hoh",
            state: "MT",
            roundingMode: "wholeDollar",
            w2s: [
              {
                id: "w1",
                employer: "Co",
                owner: "primary",
                box1WagesCents: 11_000_000,
                box2FedWithheldCents: 1_600_000,
                state: "MT",
                box17StateWithheldCents: 200_000,
              },
            ],
            partYearStates: [{ state: "MT", residency: "nonresident", stateSourceIncomeCents: 4_000_000 }],
          },
        },
        {
          label: "AR full-year resident",
          draft: {
            taxYear: 2026,
            filingStatus: "mfj",
            state: "AR",
            roundingMode: "wholeDollar",
            w2s: [
              {
                id: "w1",
                employer: "Co",
                owner: "primary",
                box1WagesCents: 11_000_000,
                box2FedWithheldCents: 1_500_000,
                state: "AR",
                box17StateWithheldCents: 400_000,
              },
            ],
            stateEstimatedPaymentsCents: { AR: 50_000 },
          },
        },
        {
          label: "AR part-year resident",
          draft: {
            taxYear: 2026,
            filingStatus: "single",
            state: "AR",
            roundingMode: "wholeDollar",
            w2s: [
              {
                id: "w1",
                employer: "Co",
                owner: "primary",
                box1WagesCents: 9_000_000,
                box2FedWithheldCents: 1_200_000,
                state: "AR",
                box17StateWithheldCents: 200_000,
              },
            ],
            partYearStates: [
              { state: "AR", residency: "part_year", startDate: "2026-03-01", endDate: "2026-09-30", stateSourceIncomeCents: 5_000_000 },
            ],
          },
        },
        {
          label: "AR nonresident",
          draft: {
            taxYear: 2026,
            filingStatus: "hoh",
            state: "AR",
            roundingMode: "wholeDollar",
            w2s: [
              {
                id: "w1",
                employer: "Co",
                owner: "primary",
                box1WagesCents: 12_000_000,
                box2FedWithheldCents: 1_700_000,
                state: "AR",
                box17StateWithheldCents: 180_000,
              },
            ],
            partYearStates: [{ state: "AR", residency: "nonresident", stateSourceIncomeCents: 4_500_000 }],
          },
        },
      ];

      for (const { label, draft } of scenarios) {
        const result = calculateReturn(draft);
        const plans = planStatePdfExports(draft, result);
        expect(plans, label).toHaveLength(1);
        const plan = plans[0];
        if (!plan) throw new Error(`Missing plan for ${label}`);
        const filled = await fillStatePlanSpecs(plan, draft, result, templates, { includeForms: true, flatten: false, strict: true });
        expect(filled.unmappedFields, label).toEqual([]);
        expect(filled.entries, label).toHaveLength(1);
        const entry = filled.entries[0];
        if (!entry) throw new Error(`Missing filled entry for ${label}`);
        expect(entry.diagnostics, label).toEqual([]);

        if (entry.key === "mt_form2") {
          const mapped =
            plan.residency && plan.residency.residency !== "full_year"
              ? mapMtForm2FieldsPyNr(draft, plan.stateReturn, result, plan.residency)
              : mapMtForm2Fields(draft, plan.stateReturn, result);
          await fillAndReadBack("mt_form2.pdf", mapped);
        } else if (entry.key === "ar_ar1000f") {
          const mapped = mapArAr1000fFields(draft, plan.stateReturn, result);
          await fillAndReadBack("ar_ar1000f.pdf", mapped);
        } else if (entry.key === "ar_ar1000nr") {
          const mapped = mapArAr1000nrFields(draft, plan.stateReturn, result, plan.residency);
          await fillAndReadBack("ar_ar1000nr.pdf", mapped);
        }
      }
    },
  );
});
