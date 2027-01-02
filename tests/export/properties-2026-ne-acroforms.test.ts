import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import * as fc from "fast-check";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { loadFormManifest } from "../../scripts/dev/form-manifest.js";
import { acroformToFiledPacket } from "../../src/export/acroform-to-filed-packet.js";
import { planStateAmendmentEntries } from "../../src/export/amendments/state-amendment-plans.js";
import { verifyReconciliation } from "../../src/export/amendments/state-amendment-verify.js";
import { buildStateAmendmentChecklist } from "../../src/export/amendments/state-amendment-worksheet-pdf.js";
import { appendDocumentPages, fillSingleTemplate } from "../../src/export/pdf/pdf-merge.js";
import { ExportReconciliationError } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { planStatePdfExports, reconcileStateReadback } from "../../src/export/states/state-acroform-registry.js";
import { applyFilerToStateDocument } from "../../src/mcp/filer/fields.js";
import { type StateResidency, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { calculateAmendment } from "../../src/tax/index.js";
import { skipsWithoutOfficialForms } from "../helpers/official-forms.js";

const pathFor = (key: string) => `assets/forms/2026/states/${key}.pdf`;
const missing = ["ne_1040n", "ne_1040n_sch3"].map(pathFor).filter((path) => !existsSync(path));

function expectedNe2026SingleTax(wages: number): number {
  const taxable = wages - 8850;
  const bracketCents = 151458 + Math.round(((taxable - 39900) * 455) / 100);
  return Math.round(bracketCents / 100) - 176;
}

function draft(wages: number, withholding: number, residency?: StateResidency): TaxReturnInputDraft {
  return {
    taxYear: 2026,
    state: "NE",
    filingStatus: "single",
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "ne-wages",
        owner: "primary",
        employer: "Synthetic",
        box1WagesCents: wages * 100,
        box2FedWithheldCents: 0,
        state: "NE",
        box16StateWagesCents: residency?.stateSourceIncomeCents ?? wages * 100,
        box17StateWithheldCents: withholding * 100,
      },
    ],
    ...(residency ? { partYearStates: [residency] } : {}),
  };
}

function template(key: string) {
  const bytes = readFileSync(pathFor(key));
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(loadFormManifest(2026).downloads[key]?.sha256);
  return bytes;
}

async function fillNebraska(input: TaxReturnInputDraft) {
  const result = calculateReturn(input);
  const plan = planStatePdfExports(input, result).find(({ code }) => code === "NE");
  if (!plan) throw new Error("Missing Nebraska export plan");
  return Promise.all(
    plan.specs.map(async (spec) => {
      const values = spec.mapFields(input, plan.stateReturn, result, plan.residency);
      const filled = await fillSingleTemplate(template(spec.key), spec.label, values, false, true);
      expect(filled.diagnostics).toEqual([]);
      const reconcile = (readback: typeof filled.readback) =>
        reconcileStateReadback(spec, readback, input, plan.stateReturn, result, plan.residency);
      reconcile(filled.readback);
      const doc = await PDFDocument.load(filled.savedBytes);
      const read = (name: string) => doc.getForm().getTextField(name).getText() ?? "";
      return { ...filled, doc, key: spec.key, read, reconcile };
    }),
  );
}

describe.skipIf(skipsWithoutOfficialForms(missing))("Nebraska TY2026 1040N and Schedules I–III", () => {
  it("fills and imports a resident return with the shifted payments and settlement fields", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 55000, max: 100000 }), fc.integer({ min: 0, max: 6500 }), async (wages, withholding) => {
        const [main, ...other] = await fillNebraska(draft(wages, withholding));
        if (!main) throw new Error("Missing 1040N");
        expect(other).toEqual([]);
        const tax = Number(main.read("35"));
        expect(tax).toBe(expectedNe2026SingleTax(wages));
        expect(main.read("5")).toBe(String(wages));
        expect(main.read("18")).toBe("176");
        expect(main.read("36")).toBe(String(withholding));
        expect(main.read("52")).toBe("");
        expect(main.read("53")).toBe("");
        expect(main.read("54")).toBe(String(withholding));
        expect(main.read("56")).toBe(String(withholding));
        expect(main.read("58")).toBe(String(tax));
        expect(main.read("60")).toBe(String(Math.max(0, tax - withholding)));
        expect(main.read("64")).toBe(String(Math.max(0, withholding - tax)));
        expect(await acroformToFiledPacket(main.savedBytes)).toMatchObject({
          ok: true,
          packet: { taxYear: 2026, lines: expect.arrayContaining([{ form: "State", state: "NE", line: "1", amountCents: wages * 100 }]) },
        });
      }),
      { numRuns: 5 },
    );
  }, 25000);

  it("fills the renamed Schedule III numerator and imports prefixed part-year and nonresident forms", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 30000, max: 50000 }), async (source) => {
        for (const residency of ["part_year", "nonresident"] as const) {
          const [main, schedule] = await fillNebraska(
            draft(source * 2, 0, {
              state: "NE",
              residency,
              stateSourceIncomeCents: source * 100,
              ...(residency === "part_year" ? { startDate: "2026-01-01", endDate: "2026-06-30" } : {}),
            }),
          );
          if (!main || !schedule) throw new Error("Missing 1040N or Schedule III");
          expect(schedule.doc.getPageCount()).toBe(4);
          expect(schedule.read("1_3")).toBe(String(source));
          expect(schedule.read("4_ratio_schIII")).toBe(String(source));
          expect(schedule.read("text_5")).toBe(String(source * 2));
          expect(schedule.read("4_3a")).toBe("50000");
          expect(schedule.read("7_3")).toBe("176");
          const tax = main.read("35");
          const expectedTax = Math.round(expectedNe2026SingleTax(source * 2) * 0.5);
          expect(tax).toBe(String(expectedTax));
          expect(schedule.read("9_3")).toBe(String(expectedTax));
          expect(() =>
            schedule.reconcile({ ...schedule.readback, text: { ...schedule.readback.text, "4_ratio_schIII": String(source + 10) } }),
          ).toThrow(ExportReconciliationError);
          const filer = {
            primary: { first: "Tess", last: "Example", ssn: "900112222" },
            streetAddress: "100 Sample Rd",
            city: "Lincoln",
            state: "NE",
            zip: "68508",
          };
          applyFilerToStateDocument(schedule.doc, schedule.key, filer, false, "single", 2026);
          expect(schedule.read("ssn1_schIII")).toBe("900");
          expect(schedule.read("ssn2_schIII")).toBe("11");
          expect(schedule.read("ssn3_schIII")).toBe("2222");
          const packet = await PDFDocument.create();
          packet.setTitle("2026 Nebraska individual income tax return");
          for (const { doc, key } of [main, schedule]) {
            await appendDocumentPages(packet, doc, doc.getPageIndices(), { flatten: false, fieldPrefix: key });
          }
          expect(await acroformToFiledPacket(await packet.save({ updateFieldAppearances: false }))).toMatchObject({
            ok: true,
            packet: {
              taxYear: 2026,
              lines: expect.arrayContaining([
                { form: "State", state: "NE", line: "Ratio", amountCents: source * 100 },
                { form: "State", state: "NE", line: "Tax", amountCents: expectedTax * 100 },
              ]),
            },
          });
        }
      }),
      { numRuns: 3 },
    );
  }, 25000);

  it("writes zero settlement and rejects drift in the shifted direct and arithmetic fields", async () => {
    const [main] = await fillNebraska(draft(0, 0));
    if (!main) throw new Error("Missing 1040N");
    expect(main.read("60")).toBe("0");
    expect(main.read("64")).toBe("0");
    for (const field of ["54", "58", "60", "64"]) {
      expect(() => main.reconcile({ ...main.readback, text: { ...main.readback.text, [field]: "10" } })).toThrow(ExportReconciliationError);
    }
  });

  it("fills and reconciles the shifted fields on an amended return", async () => {
    const original = TaxReturnInputSchema.parse(draft(65000, 0));
    const input = TaxReturnInputSchema.parse(draft(85000, 0));
    const report = calculateAmendment(
      input,
      {
        original,
        previouslyAdjusted: false,
        paidCents: 0,
        overpaymentCents: 0,
        statePayments: { NE: { paidCents: 125000, overpaymentCents: 0 } },
        reason: "income",
        confirmed: true,
      },
      calculateReturn,
    );
    const stateReport = report.states.find(({ code }) => code === "NE");
    if (!stateReport) throw new Error("Missing Nebraska amendment report");
    const before = calculateReturn(original);
    const after = calculateReturn(input);
    const [amended] =
      planStateAmendmentEntries({
        code: "NE",
        input,
        before,
        after,
        beforeState: before.state,
        afterState: after.state,
        stateReport,
        report,
        amendInput: { isAmended: true, priorPaidCents: 125000, priorOverpaymentCents: 0, explanation: report.explanation },
      }) ?? [];
    if (!amended) throw new Error("Missing Nebraska amendment plan");
    expect(amended.expectedTemplateSha256).toBe(loadFormManifest(2026).downloads.ne_1040n?.sha256);
    const { doc, diagnostics, readback } = await fillSingleTemplate(template("ne_1040n"), amended.label, amended.values, false, true);
    expect(diagnostics).toEqual([]);
    expect(verifyReconciliation(amended, readback)).toBeUndefined();
    const form = doc.getForm();
    expect(form.getCheckBox("Amended Return").isChecked()).toBe(true);
    expect(form.getTextField("53").getText()).toBe("1250");
    expect(form.getTextField("54").getText()).toBe("1250");
    expect(form.getTextField("55").getText()).toBe("0");
  });
});

describe("Nebraska amendment checklist", () => {
  it("cites year-aware Nebraska payment lines in the amendment checklist", () => {
    const cases = [
      { taxYear: 2026 as const, expected: "Lines 53-56", unexpected: "Lines 52-55" },
      { taxYear: 2025 as const, expected: "Lines 52-55", unexpected: "Lines 53-56" },
    ];
    for (const item of cases) {
      const original = TaxReturnInputSchema.parse({ ...draft(65000, 0), taxYear: item.taxYear });
      const input = TaxReturnInputSchema.parse({ ...draft(85000, 0), taxYear: item.taxYear });
      const report = calculateAmendment(
        input,
        {
          original,
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          statePayments: { NE: { paidCents: 125000, overpaymentCents: 0 } },
          reason: "income",
          confirmed: true,
        },
        calculateReturn,
      );
      const stateReport = report.states.find(({ code }) => code === "NE");
      if (!stateReport) throw new Error("Missing Nebraska amendment report");
      const checklist = buildStateAmendmentChecklist("NE", stateReport, input, true, item.taxYear).join("\n");
      expect(checklist).toContain(item.expected);
      expect(checklist).not.toContain(item.unexpected);
    }
  });
});
