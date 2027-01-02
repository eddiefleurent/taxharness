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
import { STATE_IDENTITY_TAGS, stateIdentityTagsFor } from "../../src/mcp/filer/state-tags.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { calculateAmendment } from "../../src/tax/index.js";

const residentPdf = "assets/forms/2026/states/de_pit_res.pdf";
const nonresidentPdf = "assets/forms/2026/states/de_200_02.pdf";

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

  it("maps 2026 Delaware filer identity tags cleanly while preserving 2025 tags", () => {
    expect(stateIdentityTagsFor("de_pit_res", 2025)).toBe(STATE_IDENTITY_TAGS.de_pit_res);
    expect(stateIdentityTagsFor("de_200_02", 2025)).toBe(STATE_IDENTITY_TAGS.de_200_02);
    const expectedPitRes = {
      PITRES_PrimaryFirstName: "first",
      PITRES_PrimaryLastName: "last",
      PITRES_PrimaryId: "ssn",
      PITRES_SpouseFirstName: "spFirst",
      PITRES_SpouseLastName: "spLast",
      PITRES_SpouseId: "spSsn",
      PITRES_HeaderAddress: "streetApt",
      PITRES_HeaderCity: "city",
      PITRES_HeaderState: "state",
      PITRES_HeaderZip: "zip",
      PITRES_PrimaryName: "name",
      PITRES_PrimaryIdPg2: "ssn",
    };
    const expectedPitNon = {
      PITNON_PrimaryFirstName: "first",
      PITNON_PrimaryLastName: "last",
      PITNON_PrimaryId: "ssn",
      PITNON_SpouseFirstName: "spFirst",
      PITNON_spouseLastName: "spLast",
      PITNON_SpouseId: "spSsn",
      PITNON_taxpayerAddress: "streetApt",
      PITNON_taxpayerCity: "city",
      PITNON_taxpayerState: "state",
      PITNON_taxpayerZipCode: "zip",
      PITNON_tpName: "name",
      PITNON_taxpayerID: "ssn",
    };
    for (const year of [2026, 2027]) {
      expect(stateIdentityTagsFor("de_pit_res", year)).toEqual(expectedPitRes);
      expect(stateIdentityTagsFor("de_200_02", year)).toEqual(expectedPitNon);
    }
  });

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
