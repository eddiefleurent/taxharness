import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import * as fc from "fast-check";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { loadFormManifest } from "../../scripts/dev/form-manifest.js";
import { acroformToFiledPacket } from "../../src/export/acroform-to-filed-packet.js";
import { residentAmendment } from "../../src/export/amendments/state-amendment-resident-maps.js";
import { verifyReconciliation } from "../../src/export/amendments/state-amendment-verify.js";
import { appendDocumentPages, fillSingleTemplate } from "../../src/export/pdf/pdf-merge.js";
import { ExportReconciliationError } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { planStatePdfExports, reconcileStateReadback } from "../../src/export/states/state-acroform-registry.js";
import { applyFilerToPrefixedStatePacket, applyFilerToStateDocument } from "../../src/mcp/filer/fields.js";
import { type StateResidency, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { calculateAmendment } from "../../src/tax/index.js";
import { skipsWithoutOfficialForms } from "../helpers/official-forms.js";

const mainPath = "assets/forms/2026/states/mi_1040.pdf";
const schedulePath = "assets/forms/2026/states/mi_schnr.pdf";
const withMi1040 = it.skipIf(skipsWithoutOfficialForms([mainPath].filter((path) => !existsSync(path))));
const withBothForms = it.skipIf(skipsWithoutOfficialForms([mainPath, schedulePath].filter((path) => !existsSync(path))));

const taxableField = "16. Taxable income. Subtract line 15 from line 14. If line 15 is greater, enter zero";
const taxField = "17. Tax. Multiply kube 16 by 4.25%";
const allowanceField = "15. Exemptions allowance. Enter amount from line 9f or Schedule NR, line 19";
const totalDueField = "39. Add lines 36, 37, and 38";
const refundField = "42. Subtract line 41 from line 40";

function draft(wages: number, withheld: number, residency?: StateResidency): TaxReturnInputDraft {
  const sourced = residency ? wages / 2 : wages;
  return {
    taxYear: 2026,
    filingStatus: "single",
    state: "MI",
    roundingMode: "wholeDollar",
    ...(residency ? { partYearStates: [residency] } : {}),
    w2s: [
      {
        id: "mi",
        owner: "primary",
        employer: "Example",
        state: "MI",
        box1WagesCents: wages * 100,
        box2FedWithheldCents: 0,
        box16StateWagesCents: sourced * 100,
        box17StateWithheldCents: withheld * 100,
      },
    ],
  };
}

function michiganPlan(input: TaxReturnInputDraft) {
  const result = calculateReturn(input);
  const plan = planStatePdfExports(input, result).find(({ code }) => code === "MI");
  if (!plan) throw new Error("Missing Michigan export plan");
  return { plan, result };
}

async function filledMichigan(input: TaxReturnInputDraft) {
  const { plan, result } = michiganPlan(input);
  return Promise.all(
    plan.specs.map(async (spec) => {
      const values = spec.mapFields(input, plan.stateReturn, result, plan.residency);
      const bytes = readFileSync(`assets/forms/2026/states/${spec.key}.pdf`);
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(loadFormManifest(2026).downloads[spec.key]?.sha256);
      const filled = await fillSingleTemplate(bytes, spec.label, values, false, true);
      expect(filled.diagnostics).toEqual([]);
      reconcileStateReadback(spec, filled.readback, input, plan.stateReturn, result, plan.residency);
      const doc = await PDFDocument.load(filled.savedBytes);
      return { ...filled, doc, key: spec.key, form: doc.getForm() };
    }),
  );
}

describe("Michigan 2026 MI-1040 and Schedule NR", () => {
  withMi1040(
    "writes the final Michigan return and recognizes it as a standalone filed packet",
    async () => {
      await fc.assert(
        fc.asyncProperty(fc.integer({ min: 30000, max: 120000 }), fc.integer({ min: 0, max: 6000 }), async (wages, withheld) => {
          const [main, ...other] = await filledMichigan(draft(wages, withheld));
          if (!main) throw new Error("Missing MI-1040");
          expect(other).toEqual([]);
          const taxable = wages - 5900;
          const tax = Math.round((taxable * 425) / 10000);
          expect(main.form.getTextField("10. Adjusted Gross Income from US form 1040").getText()).toBe(String(wages));
          expect(main.form.getTextField(taxableField).getText()).toBe(String(taxable));
          expect(main.form.getTextField(taxField).getText()).toBe(String(tax));
          expect(main.form.getTextField(totalDueField).getText()).toBe(String(Math.max(0, tax - withheld)));
          expect(Number(main.form.getTextField(refundField).getText() ?? "0")).toBe(Math.max(0, withheld - tax));
          expect(main.form.getCheckBox("8a. Residency Status- Resident").isChecked()).toBe(true);
          const extracted = await acroformToFiledPacket(main.savedBytes);
          expect(extracted).toMatchObject({
            ok: true,
            packet: {
              taxYear: 2026,
              lines: expect.arrayContaining([
                { form: "State", state: "MI", line: "1", amountCents: wages * 100 },
                { form: "State", state: "MI", line: "3", amountCents: taxable * 100 },
                { form: "State", state: "MI", line: "4", amountCents: tax * 100 },
              ]),
            },
          });
        }),
        { numRuns: 6 },
      );
    },
    25_000,
  );

  withBothForms(
    "recognizes Michigan partial-year and nonresident exports with the unchanged Schedule NR fields",
    async () => {
      await fc.assert(
        fc.asyncProperty(fc.integer({ min: 20000, max: 60000 }), fc.boolean(), async (miWages, partYear) => {
          const residency: StateResidency = partYear
            ? {
                state: "MI",
                residency: "part_year",
                residentDays: 181,
                startDate: "2026-01-01",
                endDate: "2026-06-30",
                apportionmentRatio: 0.5,
              }
            : { state: "MI", residency: "nonresident", apportionmentRatio: 0.5 };
          const [main, nr] = await filledMichigan(draft(miWages * 2, 0, residency));
          if (!main || !nr) throw new Error("Missing Michigan return or Schedule NR");
          expect(
            main.form.getCheckBox(partYear ? "8c. Residency Status- Part-Year Resident" : "8b. Residency Status- Nonresident").isChecked(),
          ).toBe(true);
          expect(main.form.getTextField(allowanceField).getText()).toBe("2950");
          expect(nr.form.getCheckBox(partYear ? "Check Box6" : "Check Box5").isChecked()).toBe(true);
          expect(nr.form.getTextField("Line 16").getText()).toBe(String(miWages));
          expect(nr.form.getTextField("Line 19").getText()).toBe("2950");
          const packet = await PDFDocument.create();
          packet.setTitle("2026 Michigan individual income tax return");
          for (const entry of [main, nr]) {
            await appendDocumentPages(packet, entry.doc, entry.doc.getPageIndices(), { flatten: false, fieldPrefix: entry.key });
          }
          const extracted = await acroformToFiledPacket(await packet.save({ updateFieldAppearances: false }));
          expect(extracted).toMatchObject({
            ok: true,
            packet: {
              taxYear: 2026,
              lines: expect.arrayContaining([
                { form: "State", state: "MI", line: "NR 18", amountCents: (miWages - 2950) * 100 },
                { form: "State", state: "MI", line: "NR 14A", amountCents: miWages * 100 },
                { form: "State", state: "MI", line: "NR 16", amountCents: 295000 },
              ]),
            },
          });
        }),
        { numRuns: 6 },
      );
    },
    25_000,
  );

  withMi1040("reads back an empty return and rejects a drifted payable line", async () => {
    const input = draft(0, 0);
    const [main] = await filledMichigan(input);
    if (!main) throw new Error("Missing MI-1040");
    expect(main.form.getTextField(taxableField).getText()).toBe("0");
    expect(main.form.getTextField(totalDueField).getText()).toBe("0");
    const { plan, result } = michiganPlan(input);
    const spec = plan.specs[0];
    if (!spec) throw new Error("Missing MI-1040 specification");
    const drifted = { ...main.readback, text: { ...main.readback.text, [totalDueField]: "1" } };
    expect(() => reconcileStateReadback(spec, drifted, input, plan.stateReturn, result, plan.residency)).toThrow(ExportReconciliationError);
  });

  withMi1040("reads amended prior payments and the resulting balance back from MI-1040", async () => {
    const original = TaxReturnInputSchema.parse(draft(60000, 0));
    const input = TaxReturnInputSchema.parse(draft(80000, 0));
    const before = calculateReturn(original);
    const after = calculateReturn(input);
    const report = calculateAmendment(
      input,
      {
        original,
        previouslyAdjusted: false,
        paidCents: 0,
        overpaymentCents: 0,
        statePayments: { MI: { paidCents: 200000, overpaymentCents: 0 } },
        reason: "income",
        confirmed: true,
      },
      calculateReturn,
    );
    const stateReport = report.states.find(({ code }) => code === "MI");
    if (!stateReport) throw new Error("Missing Michigan amendment report");
    const entry = residentAmendment({
      code: "MI",
      input,
      before,
      after,
      beforeState: before.state,
      afterState: after.state,
      stateReport,
      report,
      amendInput: { isAmended: true, priorPaidCents: 200000, priorOverpaymentCents: 0, explanation: report.explanation },
    });
    if (!entry) throw new Error("Missing Michigan amended return");
    expect(entry.expectedTemplateSha256).toBe(loadFormManifest(2026).downloads.mi_1040?.sha256);
    const { doc, readback } = await fillSingleTemplate(readFileSync(mainPath), entry.label, entry.values, false, true);
    const form = doc.getForm();
    expect(verifyReconciliation(entry, readback)).toBeUndefined();
    expect(form.getCheckBox("Amended Return Checkbox").isChecked()).toBe(true);
    expect(form.getCheckBox("33b. Check box if you paid with the original return").isChecked()).toBe(true);
    expect(
      form.getTextField("33c. Enter amount from 33a as a negative amount or amount from line 33b as a positive number").getText(),
    ).toBe("2000");
    expect(form.getTextField(totalDueField).getText()).toBe("1149");
  });

  withMi1040("fills renamed identity fields on standalone and prefixed separate returns", async () => {
    const input = TaxReturnInputSchema.parse({ ...draft(60000, 0), filingStatus: "mfs", spouseItemizes: false });
    const filer = {
      primary: { first: "Tess", last: "Example", ssn: "900112222" },
      spouse: { first: "Sam", last: "Example", ssn: "900334444" },
      streetAddress: "100 Sample Rd",
      city: "Lansing",
      state: "MI",
      zip: "48933",
    };
    const [main] = await filledMichigan(input);
    if (!main) throw new Error("Missing MI-1040");
    const packet = await PDFDocument.create();
    const source = await PDFDocument.load(main.savedBytes);
    await appendDocumentPages(packet, source, source.getPageIndices(), { flatten: false, fieldPrefix: "mi_1040" });
    const prefixed = await applyFilerToPrefixedStatePacket(await packet.save({ updateFieldAppearances: false }), ["mi_1040"], filer, input);
    applyFilerToStateDocument(main.doc, "mi_1040", filer, false, "mfs", 2026);
    const prefixedForm = (await PDFDocument.load(prefixed)).getForm();
    for (const [form, prefix] of [
      [main.form, ""],
      [prefixedForm, "mi_1040."],
    ] as const) {
      expect(form.getTextField(`${prefix}1. Filer's First Name`).getText()).toBe("Tess");
      expect(form.getTextField(`${prefix}2. Filer SSN_3`).getText()).toBe("2222");
      expect(form.getTextField(`${prefix}3. Spouse SSN_3`).getText()).toBe("4444");
      expect(form.getTextField(`${prefix}7c. Married filing separately spouse name`).getText()).toBe("Sam Example");
      expect(form.getTextField(`${prefix}1. Spouse's First Name`).getText() ?? "").toBe("");
    }
  });
});
