import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import * as fc from "fast-check";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { loadFormManifest } from "../../scripts/dev/form-manifest.js";
import { acroformToFiledPacket } from "../../src/export/acroform-to-filed-packet.js";
import { resolveSelectedAmendmentPages } from "../../src/export/amendments/state-amendment-page-manifests.js";
import { planStateAmendmentEntries } from "../../src/export/amendments/state-amendment-plans.js";
import { verifyReconciliation } from "../../src/export/amendments/state-amendment-verify.js";
import { appendDocumentPages, fillSingleTemplate } from "../../src/export/pdf/pdf-merge.js";
import { ExportReconciliationError } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { planStatePdfExports, reconcileStateReadback } from "../../src/export/states/state-acroform-registry.js";
import { applyFilerToPrefixedStatePacket, applyFilerToStateDocument } from "../../src/mcp/filer/fields.js";
import { type StateResidency, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { calculateAmendment } from "../../src/tax/index.js";
import { skipsWithoutOfficialForms } from "../helpers/official-forms.js";

const templatesRoot = "assets/forms/2026/states";
const withMo1040 = it.skipIf(skipsWithoutOfficialForms([`${templatesRoot}/mo_1040.pdf`].filter((file) => !existsSync(file))));
const withBothForms = it.skipIf(
  skipsWithoutOfficialForms(["mo_1040", "mo_nri"].map((key) => `${templatesRoot}/${key}.pdf`).filter((file) => !existsSync(file))),
);

function draft(wages: number, withholding: number, residency?: StateResidency): TaxReturnInputDraft {
  return {
    taxYear: 2026,
    state: "MO",
    filingStatus: "single",
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w",
        owner: "primary",
        employer: "Synthetic",
        box1WagesCents: wages * 100,
        box2FedWithheldCents: 0,
        state: "MO",
        box16StateWagesCents: residency?.stateSourceIncomeCents ?? wages * 100,
        box17StateWithheldCents: withholding * 100,
      },
    ],
    ...(residency ? { partYearStates: [residency] } : {}),
  };
}

function template(key: string) {
  const bytes = readFileSync(`${templatesRoot}/${key}.pdf`);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(loadFormManifest(2026).downloads[key]?.sha256);
  return bytes;
}

async function fillMissouri(input: TaxReturnInputDraft) {
  const result = calculateReturn(input);
  const plan = planStatePdfExports(input, result).find(({ code }) => code === "MO");
  if (!plan) throw new Error("Missing Missouri export plan");
  return Promise.all(
    plan.specs.map(async (spec) => {
      const filled = await fillSingleTemplate(
        template(spec.key),
        spec.label,
        spec.mapFields(input, plan.stateReturn, result, plan.residency),
        false,
        true,
      );
      expect(filled.diagnostics).toEqual([]);
      const reconcile = (readback: typeof filled.readback) =>
        reconcileStateReadback(spec, readback, input, plan.stateReturn, result, plan.residency);
      reconcile(filled.readback);
      const doc = await PDFDocument.load(filled.savedBytes);
      return { ...filled, doc, key: spec.key, form: doc.getForm(), reconcile };
    }),
  );
}

describe("Missouri TY2026 MO-1040 and MO-NRI", () => {
  withMo1040(
    "fills and imports the standalone MO-1040 with the correct settlement",
    async () => {
      await fc.assert(
        fc.asyncProperty(fc.integer({ min: 55000, max: 120000 }), fc.integer({ min: 0, max: 6500 }), async (wages, withholding) => {
          const [main, ...other] = await fillMissouri(draft(wages, withholding));
          if (!main) throw new Error("Missing MO-1040");
          expect(other).toEqual([]);
          const read = (name: string) => Number(main.form.getTextField(name).getText() ?? "0");
          const taxable = wages - read("Total Deductions 2");
          const tax = Math.round(263 + ((taxable - 9436) * 47) / 1000);
          expect(main.form.getCheckBox("Check Box 6").isChecked()).toBe(true);
          expect(read("FAGI Yourself 1")).toBe(wages);
          expect(read("Taxable income yourself 2")).toBe(taxable);
          expect(read("Total tax 2")).toBe(tax);
          expect(read("Missouri withholding 2")).toBe(withholding);
          expect(read("Refund 1")).toBe(Math.max(0, withholding - tax));
          expect(read("Amount Due")).toBe(Math.max(0, tax - withholding));
          expect(await acroformToFiledPacket(main.savedBytes)).toMatchObject({
            ok: true,
            packet: {
              taxYear: 2026,
              lines: expect.arrayContaining([
                { form: "State", state: "MO", line: "1", amountCents: wages * 100 },
                { form: "State", state: "MO", line: "6", amountCents: taxable * 100 },
                { form: "State", state: "MO", line: "7", amountCents: tax * 100 },
              ]),
            },
          });
        }),
        { numRuns: 8 },
      );
    },
    25000,
  );

  withBothForms(
    "fills MO-NRI and imports part-year and nonresident amounts from a prefixed packet",
    async () => {
      await fc.assert(
        fc.asyncProperty(fc.integer({ min: 28000, max: 48000 }), async (missouriWages) => {
          for (const residency of ["part_year", "nonresident"] as const) {
            const [main, nri] = await fillMissouri(
              draft(missouriWages * 2, 0, {
                state: "MO",
                residency,
                stateSourceIncomeCents: missouriWages * 100,
                ...(residency === "part_year" ? { startDate: "2026-01-01", endDate: "2026-06-30" } : {}),
              }),
            );
            if (!main || !nri) throw new Error("Missing Missouri return or MO-NRI");
            expect(nri.form.getCheckBox(residency === "part_year" ? "Check Box2" : "Check Box1").isChecked()).toBe(true);
            expect(nri.form.getTextField("Part C 1Y").getText()).toBe(String(missouriWages));
            expect(nri.form.getTextField("2Y").getText()).toBe(String(missouriWages * 2));
            expect(nri.form.getTextField("3Y").getText()).toBe("50");
            expect(main.form.getTextField("MO income percent yourself 2").getText()).toBe("50");
            const tax = Number(main.form.getTextField("Total tax 2").getText());
            const packet = await PDFDocument.create();
            packet.setTitle("2026 Missouri individual income tax return");
            for (const { doc, key } of [main, nri])
              await appendDocumentPages(packet, doc, doc.getPageIndices(), { flatten: false, fieldPrefix: key });
            expect(await acroformToFiledPacket(await packet.save({ updateFieldAppearances: false }))).toMatchObject({
              ok: true,
              packet: {
                taxYear: 2026,
                lines: expect.arrayContaining([
                  { form: "State", state: "MO", line: "Ratio", amountCents: missouriWages * 100 },
                  { form: "State", state: "MO", line: "Tax", amountCents: tax * 100 },
                ]),
              },
            });
          }
        }),
        { numRuns: 4 },
      );
    },
    25000,
  );

  withMo1040("reads zero amounts and rejects changed direct and arithmetic fields", async () => {
    const [main] = await fillMissouri(draft(0, 0));
    if (!main) throw new Error("Missing MO-1040");
    expect(main.form.getTextField("Amount Due").getText()).toBe("0");
    expect(Number(main.form.getTextField("Refund 1").getText() ?? "0")).toBe(0);
    for (const field of ["Amount Due", "Total Income Yourself 1"]) {
      expect(() => main.reconcile({ ...main.readback, text: { ...main.readback.text, [field]: "10" } })).toThrow(ExportReconciliationError);
    }
  });

  withMo1040("fills renamed primary and separate-spouse identity fields", async () => {
    const input = TaxReturnInputSchema.parse({ ...draft(60000, 0), filingStatus: "mfs", spouseItemizes: false });
    const [main] = await fillMissouri(input);
    if (!main) throw new Error("Missing MO-1040");
    const filer = {
      primary: { first: "Tess", last: "Example", ssn: "900112222" },
      spouse: { first: "Sam", last: "Sample", ssn: "900334444" },
      streetAddress: "100 Sample Rd",
      city: "Jefferson City",
      state: "MO",
      zip: "65101",
    };
    expect(applyFilerToStateDocument(main.doc, "mo_1040", filer, false, "mfs", 2026).mfsSpouseStatus).toBe("filled");
    const packet = await PDFDocument.create();
    const source = await PDFDocument.load(main.savedBytes);
    await appendDocumentPages(packet, source, source.getPageIndices(), { flatten: false, fieldPrefix: "mo_1040" });
    const bytes = await applyFilerToPrefixedStatePacket(await packet.save({ updateFieldAppearances: false }), ["mo_1040"], filer, input);
    for (const [form, prefix] of [
      [main.form, ""],
      [(await PDFDocument.load(bytes)).getForm(), "mo_1040."],
    ] as const) {
      expect(form.getCheckBox(`${prefix}Married Filing Separately`).isChecked()).toBe(true);
      expect(form.getTextField(`${prefix}Primary First Name`).getText()).toBe("Tess");
      expect(form.getTextField(`${prefix}Primary SSN- Last`).getText()).toBe("2222");
      expect(form.getTextField(`${prefix}Spouse Last name`).getText()).toBe("Sam");
      expect(form.getTextField(`${prefix}spouse last name`).getText()).toBe("Sample");
      expect(form.getTextField(`${prefix}Spouse SSN-Last`).getText()).toBe("4444");
      expect(form.getTextField(`${prefix}Ciity`).getText()).toBe("Jefferson City");
    }
  });

  withMo1040("uses the five-page amended layout and reconciles the prior payment", async () => {
    const original = TaxReturnInputSchema.parse(draft(65000, 0));
    const input = TaxReturnInputSchema.parse(draft(85000, 0));
    const report = calculateAmendment(
      input,
      {
        original,
        previouslyAdjusted: false,
        paidCents: 0,
        overpaymentCents: 0,
        statePayments: { MO: { paidCents: 125000, overpaymentCents: 0 } },
        reason: "income",
        confirmed: true,
      },
      calculateReturn,
    );
    const stateReport = report.states.find(({ code }) => code === "MO");
    if (!stateReport) throw new Error("Missing Missouri amendment report");
    const before = calculateReturn(original);
    const after = calculateReturn(input);
    const [amended] =
      planStateAmendmentEntries({
        code: "MO",
        input,
        before,
        after,
        beforeState: before.state,
        afterState: after.state,
        stateReport,
        report,
        amendInput: { isAmended: true, priorPaidCents: 125000, priorOverpaymentCents: 0, explanation: report.explanation },
      }) ?? [];
    if (!amended) throw new Error("Missing Missouri amended packet");
    expect(amended.expectedTemplateSha256).toBe(loadFormManifest(2026).downloads.mo_1040?.sha256);
    const { doc, diagnostics, readback, warnings } = await fillSingleTemplate(
      template("mo_1040"),
      amended.label,
      amended.values,
      false,
      true,
    );
    expect(diagnostics).toEqual([]);
    expect(verifyReconciliation(amended, readback)).toBeUndefined();
    expect(resolveSelectedAmendmentPages(doc, amended)).toEqual({ ok: true, pageIndices: [0, 1, 2, 3, 4] });
    expect(warnings).toContain("The 2026 MO-1040 has no fillable amendment explanation field; include the explanation separately.");
    const form = doc.getForm();
    expect(doc.getPageCount()).toBe(5);
    expect(form.getCheckBox("Amended").isChecked()).toBe(true);
    expect(form.getTextField("Amount paid 1").getText()).toBe("1250");
    expect(form.getTextField("Amended total payments 1").getText()).toBe("1250");
  });
});
