import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import * as fc from "fast-check";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { loadFormManifest } from "../../scripts/dev/form-manifest.js";
import { acroformToFiledPacket } from "../../src/export/acroform-to-filed-packet.js";
import { resolveSelectedAmendmentPages } from "../../src/export/amendments/state-amendment-page-manifests.js";
import { planStateAmendmentEntries } from "../../src/export/amendments/state-amendment-plans.js";
import { applyFieldValuesToDocument, readFormFieldValues } from "../../src/export/pdf/pdf-merge.js";
import { ExportReconciliationError } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { planStatePdfExports, reconcileStateReadback } from "../../src/export/states/state-acroform-registry.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { calculateAmendment } from "../../src/tax/index.js";

type OregonForm = "or_40" | "or_40p" | "or_40n";
const pathFor = (key: OregonForm) => `assets/forms/2026/states/${key}.pdf`;

function draft(wages: number, withholding: number): TaxReturnInputDraft {
  return {
    taxYear: 2026,
    filingStatus: "single",
    state: "OR",
    roundingMode: "wholeDollar",
    or2024TaxLiabilityCents: 100_000,
    w2s: [
      {
        id: "oregon",
        owner: "primary",
        employer: "Example",
        state: "OR",
        box1WagesCents: wages * 100,
        box2FedWithheldCents: 0,
        box16StateWagesCents: wages * 100,
        box17StateWithheldCents: withholding * 100,
      },
    ],
  };
}

async function officialForm(key: OregonForm) {
  const bytes = readFileSync(pathFor(key));
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(loadFormManifest(2026).downloads[key]?.sha256);
  return PDFDocument.load(bytes);
}

const cases = [
  { key: "or_40", statusPrefix: "or-40-p1-33", withholdingField: "or-40-p5-2", reservedField: "or-40-p5-1" },
  { key: "or_40p", statusPrefix: "or-40-p2-5", withholdingField: "or-40-p9-4", reservedField: "or-40-p9-3" },
  { key: "or_40n", statusPrefix: "or-40-n-p1-35", withholdingField: "or-40-n-p8-3", reservedField: "or-40-n-p8-2" },
] as const;

const statuses = [
  { number: 1, filingStatus: "single" },
  { number: 2, filingStatus: "mfj" },
  { number: 3, filingStatus: "mfs" },
  { number: 4, filingStatus: "hoh" },
  { number: 5, filingStatus: "mfj", qualifyingSurvivingSpouse: true },
] as const;

describe("Oregon TY2026 official AcroForms", () => {
  for (const { key, statusPrefix, withholdingField, reservedField } of cases) {
    it.skipIf(!existsSync(pathFor(key)))(`fills, imports and reconciles ${key}`, async () => {
      await fc.assert(
        fc.asyncProperty(fc.integer({ min: 40_000, max: 100_000 }), fc.integer({ min: 1_000, max: 4_000 }), async (wages, withholding) => {
          for (const status of statuses) {
            const input: TaxReturnInputDraft = {
              ...draft(wages, withholding),
              filingStatus: status.filingStatus,
              ...("qualifyingSurvivingSpouse" in status ? { qualifyingSurvivingSpouse: status.qualifyingSurvivingSpouse } : {}),
              ...(key === "or_40"
                ? {}
                : {
                    partYearStates: [
                      {
                        state: "OR",
                        apportionmentRatio: 0.5,
                        ...(key === "or_40p"
                          ? { residency: "part_year", startDate: "2026-01-01", endDate: "2026-06-30" }
                          : { residency: "nonresident" }),
                      },
                    ],
                  }),
            };
            const result = calculateReturn(input);
            const plan = planStatePdfExports(input, result).find((candidate) => candidate.code === "OR");
            const spec = plan?.specs.find((candidate) => candidate.key === key);
            if (!plan || !spec) throw new Error(`Missing ${key} plan`);
            expect(plan.tier).toBe("worksheet");
            const doc = await officialForm(key);
            const values = spec.mapFields(input, plan.stateReturn, result, plan.residency);
            expect(applyFieldValuesToDocument(doc, key, values).diagnostics).toEqual([]);
            const bytes = await doc.save();
            const saved = await PDFDocument.load(bytes);
            const form = saved.getForm();
            expect(form.getTextField(withholdingField).getText()).toBe(String(withholding));
            expect(form.getFieldMaybe(reservedField)).toBeUndefined();
            for (const { number } of statuses) {
              expect(form.getCheckBox(`${statusPrefix}-B${number}`).isChecked()).toBe(number === status.number);
            }
            if (key === "or_40p") {
              expect(form.getTextField("or-40-p1-13").getText()).toBe("01/01/2026");
            }
            const primaryLine = key === "or_40" ? "7" : "34F";
            expect(await acroformToFiledPacket(bytes)).toMatchObject({
              ok: true,
              packet: {
                taxYear: 2026,
                lines: expect.arrayContaining([{ form: "State", state: "OR", line: primaryLine, amountCents: wages * 100 }]),
              },
            });
            const readback = readFormFieldValues(saved);
            const reconcile = () => reconcileStateReadback(spec, readback, input, plan.stateReturn, result, plan.residency);
            expect(reconcile).not.toThrow();
            const extraOption = status.number === 1 ? 2 : 1;
            readback.checkboxes[`${statusPrefix}-B${extraOption}`] = true;
            expect(reconcile).toThrow(ExportReconciliationError);
          }
        }),
        { numRuns: 3 },
      );
    });

    it.skipIf(!existsSync(pathFor(key)))(`does not import a blank ${key} as a filed return`, async () => {
      const doc = await officialForm(key);
      expect(await acroformToFiledPacket(await doc.save())).toMatchObject({ ok: false });
    });
  }

  const carryforwardCases = [
    { key: "or_40p", line: "55", before: "or-40-p7-17", credit: "or-40-p9-1", after: "or-40-p9-2" },
    { key: "or_40n", line: "56", before: "or-40-n-p7-15", credit: "or-40-n-p7-16", after: "or-40-n-p8-1" },
  ] as const;

  for (const { key, line, before, credit, after } of carryforwardCases) {
    for (const year of [2025, 2026]) {
      const path = `assets/forms/${year}/states/${key}.pdf`;
      it.skipIf(!existsSync(path))(`imports tax after carryforward credits on ${year} ${key} line ${line}`, async () => {
        const doc = await PDFDocument.load(readFileSync(path));
        const form = doc.getForm();
        form.getTextField(before).setText("900");
        form.getTextField(credit).setText("250");
        form.getTextField(after).setText("650");
        expect(await acroformToFiledPacket(await doc.save())).toMatchObject({
          ok: true,
          packet: { taxYear: year, lines: expect.arrayContaining([{ form: "State", state: "OR", line, amountCents: 65_000 }]) },
        });
      });
    }
  }

  it.skipIf(!existsSync(pathFor("or_40")))("uses the TY2026 resident template and selects all eight amendment pages", async () => {
    const original = TaxReturnInputSchema.parse(draft(70_000, 2_000));
    const input = TaxReturnInputSchema.parse(draft(72_000, 2_000));
    const before = calculateReturn(original);
    const after = calculateReturn(input);
    const report = calculateAmendment(
      input,
      { original, previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "income", confirmed: true },
      calculateReturn,
    );
    const stateReport = report.states.find((state) => state.code === "OR");
    if (!stateReport) throw new Error("Missing Oregon amendment report");
    const entry = planStateAmendmentEntries({
      code: "OR",
      input,
      before,
      after,
      beforeState: before.state,
      afterState: after.state,
      stateReport,
      report,
      amendInput: { isAmended: true, priorPaidCents: 0, priorOverpaymentCents: 0, explanation: report.explanation },
    })?.[0];
    if (!entry) throw new Error("Missing Oregon amendment plan");
    const doc = await officialForm("or_40");
    expect(entry.expectedTemplateSha256).toBe(loadFormManifest(2026).downloads.or_40?.sha256);
    expect(resolveSelectedAmendmentPages(doc, entry)).toEqual({ ok: true, pageIndices: [0, 1, 2, 3, 4, 5, 6, 7] });
    expect(applyFieldValuesToDocument(doc, "or_40", entry.values).diagnostics).toEqual([]);
    const form = doc.getForm();
    expect(form.getCheckBox("or-40-p1-2").isChecked()).toBe(true);
    expect(form.getTextField("or-40-p8-1").getText()).toBe(report.explanation.slice(0, 500));
    expect(form.getTextField("or-40-p3-1").getText()).toBe("72000");
  });
});
