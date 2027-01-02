import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import * as fc from "fast-check";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { loadFormManifest } from "../../scripts/dev/form-manifest.js";
import { acroformToFiledPacket } from "../../src/export/acroform-to-filed-packet.js";
import { planStateAmendmentEntries } from "../../src/export/amendments/state-amendment-plans.js";
import { verifyReconciliation } from "../../src/export/amendments/state-amendment-verify.js";
import type { FormFieldValues } from "../../src/export/field-format.js";
import { fillTemplateDocument, readFormFieldValues } from "../../src/export/pdf/pdf-merge.js";
import { planStatePdfExports, reconcileStateReadback } from "../../src/export/states/state-acroform-registry.js";
import { applyFilerToStateDocument } from "../../src/mcp/filer/fields.js";
import type { FilerIdentity } from "../../src/mcp/filer/input.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { calculateAmendment } from "../../src/tax/index.js";

const residentPdf = "assets/forms/2026/states/de_pit_res.pdf";
const nonresidentPdf = "assets/forms/2026/states/de_200_02.pdf";

const SAMPLE_FILER: FilerIdentity = {
  primary: { first: "Alex", last: "Rivera", ssn: "900112222" },
  spouse: { first: "Sam", last: "Example", ssn: "900334444" },
  streetAddress: "123 Market St",
  apt: "Apt 4B",
  city: "Wilmington",
  state: "DE",
  zip: "19801",
};

const PIT_RES_2025_FIELDS = [
  "firstName",
  "lastName",
  "taxPayerID",
  "spouseFirstName",
  "spouseLastName",
  "spouseTaxpayerID",
  "homeAddress",
  "city",
  "state",
  "zip",
  "tpName",
  "tpID",
] as const;

const PIT_RES_2026_FIELDS = [
  "PITRES_PrimaryFirstName",
  "PITRES_PrimaryLastName",
  "PITRES_PrimaryId",
  "PITRES_SpouseFirstName",
  "PITRES_SpouseLastName",
  "PITRES_SpouseId",
  "PITRES_HeaderAddress",
  "PITRES_HeaderCity",
  "PITRES_HeaderState",
  "PITRES_HeaderZip",
  "PITRES_PrimaryName",
  "PITRES_PrimaryIdPg2",
] as const;

const PIT_NON_2025_FIELDS = [
  "taxpayerFirstName",
  "taxpayerLastName",
  "taxpayerID",
  "spouseFirstName",
  "spouseLastName",
  "spouseTaxpayerID",
  "taxpayerAddress",
  "taxpayerCity",
  "taxpayerState",
  "taxpayerZipCode",
] as const;

const PIT_NON_2026_FIELDS = [
  "PITNON_PrimaryFirstName",
  "PITNON_PrimaryLastName",
  "PITNON_PrimaryId",
  "PITNON_SpouseFirstName",
  "PITNON_spouseLastName",
  "PITNON_SpouseId",
  "PITNON_taxpayerAddress",
  "PITNON_taxpayerCity",
  "PITNON_taxpayerState",
  "PITNON_taxpayerZipCode",
  "PITNON_tpName",
  "PITNON_taxpayerID",
] as const;

async function createSyntheticPdf(fieldNames: readonly string[]): Promise<PDFDocument> {
  const doc = await PDFDocument.create();
  doc.addPage();
  const form = doc.getForm();
  for (const name of fieldNames) form.createTextField(name);
  return doc;
}

function readText(doc: PDFDocument, fieldName: string): string {
  return doc.getForm().getTextField(fieldName).getText() ?? "";
}

function expectFilledIdentity(doc: PDFDocument, fields: readonly string[], filingStatus: FilingStatus, includePage2Name: boolean): void {
  const [first, last, ssn, spFirst, spLast, spSsn, streetApt, city, state, zip, name, pg2Ssn] = fields;
  const includeSpouse = filingStatus === "mfj" || filingStatus === "mfs";
  expect(readText(doc, first!)).toBe(SAMPLE_FILER.primary.first);
  expect(readText(doc, last!)).toBe(SAMPLE_FILER.primary.last);
  expect(readText(doc, ssn!).replaceAll("-", "")).toBe(SAMPLE_FILER.primary.ssn);
  expect(readText(doc, spFirst!)).toBe(includeSpouse ? SAMPLE_FILER.spouse!.first : "");
  expect(readText(doc, spLast!)).toBe(includeSpouse ? SAMPLE_FILER.spouse!.last : "");
  expect(readText(doc, spSsn!).replaceAll("-", "")).toBe(includeSpouse ? SAMPLE_FILER.spouse!.ssn : "");
  expect(readText(doc, streetApt!)).toBe(`${SAMPLE_FILER.streetAddress} ${SAMPLE_FILER.apt}`);
  expect(readText(doc, city!)).toBe(SAMPLE_FILER.city);
  expect(readText(doc, state!)).toBe(SAMPLE_FILER.state);
  expect(readText(doc, zip!)).toBe(SAMPLE_FILER.zip);
  if (includePage2Name) {
    const expectedName =
      filingStatus === "mfj"
        ? `${SAMPLE_FILER.primary.first} ${SAMPLE_FILER.primary.last} & ${SAMPLE_FILER.spouse!.first} ${SAMPLE_FILER.spouse!.last}`
        : `${SAMPLE_FILER.primary.first} ${SAMPLE_FILER.primary.last}`;
    expect(readText(doc, name!)).toBe(expectedName);
    expect(readText(doc, pg2Ssn!).replaceAll("-", "")).toBe(SAMPLE_FILER.primary.ssn);
  }
}

function draft(wages: number, withheld: number, residency?: "part_year" | "nonresident"): TaxReturnInputDraft {
  return {
    taxYear: 2026,
    state: "DE",
    filingStatus: "single",
    roundingMode: "wholeDollar",
    w2s: wages
      ? [
          {
            id: "w",
            owner: "primary",
            employer: "Synthetic",
            state: "DE",
            box1WagesCents: wages * 100,
            box2FedWithheldCents: 0,
            box16StateWagesCents: wages * 100,
            box17StateWithheldCents: withheld * 100,
          },
        ]
      : [],
    ...(residency
      ? {
          partYearStates: [
            {
              state: "DE",
              residency,
              stateSourceIncomeCents: wages * 50,
              ...(residency === "part_year" ? { startDate: "2026-01-01", endDate: "2026-06-30" } : {}),
            },
          ],
        }
      : {}),
  };
}

function mapped(input: TaxReturnInputDraft) {
  const result = calculateReturn(input);
  const plan = planStatePdfExports(input, result).find((p) => p.code === "DE");
  const spec = plan?.specs[0];
  if (!plan || !spec) throw new Error("Missing Delaware PDF spec");
  const values = spec.mapFields(input, plan.stateReturn, result, plan.residency);
  return {
    spec,
    values,
    reconcile: (readback: FormFieldValues) => reconcileStateReadback(spec, readback, input, plan.stateReturn, result, plan.residency),
  };
}

async function fillOfficial(key: "de_pit_res" | "de_200_02", values: FormFieldValues) {
  const bytes = readFileSync(key === "de_pit_res" ? residentPdf : nonresidentPdf);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(loadFormManifest(2026).downloads[key]?.sha256);
  const filled = await fillTemplateDocument(bytes, key, values, false, true);
  expect(filled.diagnostics).toEqual([]);
  const saved = await filled.doc.save();
  const reloaded = await PDFDocument.load(saved);
  return { saved, form: reloaded.getForm(), readback: readFormFieldValues(reloaded) };
}

describe("Delaware TY2026 PIT-RES and PIT-NON AcroForms", () => {
  it("preserves the 2025 layout while mapping the 2026 empty return to the new fields", () => {
    const legacy = mapped({ ...draft(0, 0), taxYear: 2025 });
    const current = mapped(draft(0, 0));
    expect(legacy.values.text).toMatchObject({ ln01ColB: "0", ln23ColB: "0", ln35ColB: "0" });
    expect(current.values.text).toMatchObject({ PITRES_ColBFederalAGI: "0", PITRES_ColBTaxableIncome: "0", PITRES_ColBDETaxWithheld: "0" });
    expect(current.values.text.ln01ColB).toBeUndefined();
    legacy.reconcile(legacy.values);
    current.reconcile(current.values);
  });

  it("populates 2026 Delaware filer identity fields on PDFs while preserving 2025 fields", async () => {
    const cases = [
      { key: "de_pit_res", fields2025: PIT_RES_2025_FIELDS, fields2026: PIT_RES_2026_FIELDS, page22025: true },
      { key: "de_200_02", fields2025: PIT_NON_2025_FIELDS, fields2026: PIT_NON_2026_FIELDS, page22025: false },
    ] as const;
    for (const { key, fields2025, fields2026, page22025 } of cases) {
      const allFields = [...fields2025, ...fields2026];
      for (const filingStatus of ["single", "mfj", "mfs"] as const) {
        const doc2025 = await createSyntheticPdf(allFields);
        const summary2025 = applyFilerToStateDocument(doc2025, key, SAMPLE_FILER, filingStatus === "mfj", filingStatus, 2025);
        expect(summary2025.filledFields).toBeGreaterThan(0);
        if (filingStatus === "mfs") expect(summary2025.mfsSpouseStatus).toBe("filled");
        const reloaded2025 = await PDFDocument.load(await doc2025.save());
        expectFilledIdentity(reloaded2025, fields2025, filingStatus, page22025);
        for (const fieldName of fields2026) expect(readText(reloaded2025, fieldName), `${key} 2025 ${fieldName}`).toBe("");

        for (const year of [2026, 2027]) {
          const doc = await createSyntheticPdf(allFields);
          const summary = applyFilerToStateDocument(doc, key, SAMPLE_FILER, filingStatus === "mfj", filingStatus, year);
          expect(summary.filledFields).toBeGreaterThan(0);
          if (filingStatus === "mfs") expect(summary.mfsSpouseStatus).toBe("filled");
          const reloaded = await PDFDocument.load(await doc.save());
          expectFilledIdentity(reloaded, fields2026, filingStatus, true);
          for (const fieldName of fields2025) expect(readText(reloaded, fieldName), `${key} ${year} ${fieldName}`).toBe("");
        }
      }
    }
  });

  it.skipIf(!existsSync(residentPdf) || !existsSync(nonresidentPdf))(
    "populates filer identity fields directly on official 2026 Delaware PDFs",
    async () => {
      for (const [key, path, fields] of [
        ["de_pit_res", residentPdf, PIT_RES_2026_FIELDS],
        ["de_200_02", nonresidentPdf, PIT_NON_2026_FIELDS],
      ] as const) {
        const doc = await PDFDocument.load(readFileSync(path), { ignoreEncryption: true });
        const summary = applyFilerToStateDocument(doc, key, SAMPLE_FILER, true, "mfj", 2026);
        expect(summary.filledFields).toBe(fields.length);
        const reloaded = await PDFDocument.load(await doc.save(), { ignoreEncryption: true });
        expectFilledIdentity(reloaded, fields, "mfj", true);
      }
    },
  );

  it.skipIf(!existsSync(residentPdf))("fills, imports, and reconciles the official resident PDF", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 30_000, max: 95_000 }), fc.integer({ min: 400, max: 6_000 }), async (wages, withheld) => {
        const { spec, values, reconcile } = mapped(draft(wages, withheld));
        expect(spec.key).toBe("de_pit_res");
        const { saved, form, readback } = await fillOfficial("de_pit_res", values);
        expect(form.getTextField("PITRES_ColBFederalAGI").getText()).toBe(String(wages));
        expect(form.getTextField("PITRES_ColBTaxableIncome").getText()).toBe(String(wages - 3250));
        expect(form.getTextField("PITRES_ColBDETaxWithheld").getText()).toBe(String(withheld));
        expect(form.getRadioGroup("PITRES_FS").getSelected()).toBe("SINGLE");
        reconcile(readback);
        expect(() => reconcile({ ...readback, text: { ...readback.text, PITRES_ColBDETaxWithheld: "0" } })).toThrow(/line_mismatch/);
        const imported = await acroformToFiledPacket(saved);
        expect(imported).toMatchObject({
          ok: true,
          packet: {
            taxYear: 2026,
            lines: expect.arrayContaining([
              { form: "State", line: "1", state: "DE", amountCents: wages * 100 },
              { form: "State", line: "21", state: "DE", amountCents: (wages - 3250) * 100 },
            ]),
          },
        });
      }),
      { numRuns: 5 },
    );
  });

  it.skipIf(!existsSync(nonresidentPdf))("fills, imports, and reconciles official part-year and nonresident PDFs", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 25_000, max: 45_000 }), fc.integer({ min: 600, max: 3_000 }), async (source, withheld) => {
        for (const residency of ["part_year", "nonresident"] as const) {
          const { spec, values, reconcile } = mapped(draft(source * 2, withheld, residency));
          expect(spec.key).toBe("de_200_02");
          const { saved, form, readback } = await fillOfficial("de_200_02", values);
          expect(form.getTextField("PITNON_ln30aColB").getText()).toBe(String(source));
          expect(form.getTextField("PITNON_lln42ColA").getText()).toBe(String(source * 2 - 3250));
          expect(form.getTextField("PITNON_ln49ColA").getText()).toBe(String(withheld));
          expect(form.getCheckBox("PITNON_fullYearNonResident").isChecked()).toBe(residency === "nonresident");
          expect(form.getRadioGroup("PITNON_FS").getSelected()).toBe("Choice1");
          if (residency === "part_year") expect(form.getTextField("PITNON_partYearEnd").getText()).toBe("06-30-2026");
          reconcile(readback);
          expect(() => reconcile({ ...readback, text: { ...readback.text, PITNON_lln42ColA: "0" } })).toThrow(/line_mismatch/);
          expect(await acroformToFiledPacket(saved)).toMatchObject({
            ok: true,
            packet: {
              taxYear: 2026,
              lines: expect.arrayContaining([{ form: "State", line: "1", state: "DE", amountCents: source * 100 }]),
            },
          });
        }
      }),
      { numRuns: 3 },
    );
  });

  it.skipIf(!existsSync(residentPdf))(
    "files amended resident values into the 2026 amendment fields and verifies their arithmetic",
    async () => {
      const original = TaxReturnInputSchema.parse(draft(70_000, 3_000));
      const input = TaxReturnInputSchema.parse(draft(80_000, 4_000));
      const before = calculateReturn(original);
      const after = calculateReturn(input);
      const report = calculateAmendment(
        input,
        {
          original,
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          statePayments: { DE: { paidCents: 12_300, overpaymentCents: 0 } },
          reason: "income",
          confirmed: true,
        },
        calculateReturn,
      );
      const stateReport = report.states.find((state) => state.code === "DE");
      if (!stateReport) throw new Error("Missing Delaware amendment report");
      const [entry] =
        planStateAmendmentEntries({
          code: "DE",
          input,
          before,
          after,
          beforeState: before.state,
          afterState: after.state,
          stateReport,
          report,
          amendInput: { isAmended: true, priorPaidCents: 12_300, priorOverpaymentCents: 0, explanation: report.explanation },
        }) ?? [];
      if (!entry) throw new Error("Missing PIT-RES amendment");
      expect(entry.expectedTemplateSha256).toBe(loadFormManifest(2026).downloads.de_pit_res?.sha256);
      const { form, readback } = await fillOfficial("de_pit_res", entry.values);
      expect(form.getCheckBox("PITRES_Amended").isChecked()).toBe(true);
      expect(form.getTextField("PITRES_AmdColBAmountPaid").getText()).toBe("123");
      expect(form.getTextField("PITRES_AmdColBStartingSubtotal").getText()).toBe("4123");
      expect(verifyReconciliation(entry, readback)).toBeUndefined();
    },
  );
});
