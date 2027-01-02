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
import { applyFilerToPrefixedStatePacket, applyFilerToStateDocument } from "../../src/mcp/filer/fields.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { calculateAmendment } from "../../src/tax/index.js";

const pdf511 = "assets/forms/2026/states/ok_511.pdf";
const pdf511nr = "assets/forms/2026/states/ok_511nr.pdf";
const agi511 = "511 Part 1  Line 1 Federal Adjusted Gross Income";

function draft(wages: number, overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2026,
    filingStatus: "single",
    state: "OK",
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "ok",
        owner: "primary",
        employer: "Example",
        state: "OK",
        box1WagesCents: wages * 100,
        box2FedWithheldCents: 0,
        box16StateWagesCents: wages * 100,
        box17StateWithheldCents: 200_000,
      },
    ],
    ...overrides,
  };
}

async function officialForm(key: "ok_511" | "ok_511nr") {
  const bytes = readFileSync(key === "ok_511" ? pdf511 : pdf511nr);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(loadFormManifest(2026).downloads[key]?.sha256);
  return PDFDocument.load(bytes);
}

async function fillOfficial(input: TaxReturnInputDraft, key: "ok_511" | "ok_511nr") {
  const result = calculateReturn(input);
  const plan = planStatePdfExports(input, result).find((candidate) => candidate.code === "OK");
  const spec = plan?.specs.find((candidate) => candidate.key === key);
  if (!plan || !spec) throw new Error(`Missing ${key} plan`);
  expect(plan.tier).toBe("worksheet");
  const doc = await officialForm(key);
  const values = spec.mapFields(input, plan.stateReturn, result, plan.residency);
  expect(applyFieldValuesToDocument(doc, key, values).diagnostics).toEqual([]);
  const bytes = await doc.save();
  const saved = await PDFDocument.load(bytes);
  const readback = readFormFieldValues(saved);
  const reconcile = () => reconcileStateReadback(spec, readback, input, plan.stateReturn, result, plan.residency);
  expect(reconcile).not.toThrow();
  return { bytes, form: saved.getForm(), readback, reconcile };
}

describe("Oklahoma TY2026 official AcroForms", () => {
  it.skipIf(!existsSync(pdf511))("writes and imports resident AGI and the revised exemption and filing-status fields", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 40_000, max: 100_000 }), fc.boolean(), async (wages, joint) => {
        const { bytes, form, readback, reconcile } = await fillOfficial(draft(wages, { filingStatus: joint ? "mfj" : "single" }), "ok_511");
        expect(form.getTextField(agi511).getText()).toBe(String(wages));
        expect(form.getTextField("Exemptions Yourself Regular").getText()).toBe("1");
        expect(form.getTextField("Exemptions Spouse Regular").getText()).toBe(joint ? "1" : "0");
        expect(form.getTextField("Exemptions Add the Totals").getText()).toBe(joint ? "2" : "1");
        expect(form.getTextField("511 Part 2 13").getText()).toBe(String(wages - (joint ? 14_700 : 7_350)));
        expect(form.getCheckBox("Filing Status Single").isChecked()).toBe(!joint);
        expect(form.getCheckBox("Filing Status Married Filing Joint Return").isChecked()).toBe(joint);
        expect(form.getCheckBox("511 65 Yourself").isChecked()).toBe(false);
        expect(await acroformToFiledPacket(bytes)).toMatchObject({
          ok: true,
          packet: { taxYear: 2026, lines: expect.arrayContaining([{ form: "State", state: "OK", line: "1", amountCents: wages * 100 }]) },
        });
        readback.text[agi511] = String(wages + 100);
        expect(reconcile).toThrow(ExportReconciliationError);
      }),
      { numRuns: 8 },
    );
  });

  it.skipIf(!existsSync(pdf511nr))("writes and imports 511-NR source income for both residency types", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 20_000, max: 60_000 }), fc.boolean(), async (sourceWages, partYear) => {
        const input = draft(sourceWages * 2, {
          partYearStates: [
            {
              state: "OK",
              residency: partYear ? "part_year" : "nonresident",
              stateSourceIncomeCents: sourceWages * 100,
              ...(partYear ? { startDate: "2026-01-01", endDate: "2026-06-30" } : {}),
            },
          ],
        });
        const { bytes, form } = await fillOfficial(input, "ok_511nr");
        expect(form.getTextField("511NR B 1").getText()).toBe(String(sourceWages * 2));
        expect(form.getTextField("511NR B 6").getText()).toBe(String(sourceWages));
        expect(form.getTextField("511NR 17").getText()).toBe("50.00");
        expect(form.getTextField("Part Year From").getText() || undefined).toBe(partYear ? "2026-01-01" : undefined);
        expect(await acroformToFiledPacket(bytes)).toMatchObject({
          ok: true,
          packet: {
            taxYear: 2026,
            lines: expect.arrayContaining([{ form: "State", state: "OK", line: "Ratio", amountCents: sourceWages * 100 }]),
          },
        });
      }),
      { numRuns: 8 },
    );
  });

  it.skipIf(!existsSync(pdf511))("does not import a blank resident form as a filed return", async () => {
    const doc = await officialForm("ok_511");
    expect(await acroformToFiledPacket(await doc.save())).toMatchObject({ ok: false });
  });

  it.skipIf(!existsSync(pdf511))("selects the resident amendment pages from the TY2026 standalone template", async () => {
    const original = TaxReturnInputSchema.parse(draft(70_000));
    const input = TaxReturnInputSchema.parse(draft(72_000));
    const before = calculateReturn(original);
    const after = calculateReturn(input);
    const report = calculateAmendment(
      input,
      { original, previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "income", confirmed: true },
      calculateReturn,
    );
    const stateReport = report.states.find((state) => state.code === "OK");
    if (!stateReport) throw new Error("Missing Oklahoma amendment report");
    const entry = planStateAmendmentEntries({
      code: "OK",
      input,
      before,
      after,
      beforeState: before.state,
      afterState: after.state,
      stateReport,
      report,
      amendInput: { isAmended: true, priorPaidCents: 0, priorOverpaymentCents: 0, explanation: report.explanation },
    })?.[0];
    if (!entry) throw new Error("Missing Oklahoma amendment plan");
    const doc = await officialForm("ok_511");
    expect(entry.expectedTemplateSha256).toBe(loadFormManifest(2026).downloads.ok_511?.sha256);
    expect(resolveSelectedAmendmentPages(doc, entry)).toEqual({ ok: true, pageIndices: [0, 1, 2, 7] });
    expect(applyFieldValuesToDocument(doc, "ok_511", entry.values).diagnostics).toEqual([]);
    expect(doc.getForm().getCheckBox("Amended").isChecked()).toBe(true);
    expect(doc.getForm().getTextField(agi511).getText()).toBe("72000");
  });

  it("fills the year-appropriate Oklahoma 511 MFS spouse fields", async () => {
    const filer = {
      primary: { first: "John", last: "Doe", ssn: "123456789" },
      spouse: { first: "Jane", last: "Doe", ssn: "987654321" },
      streetAddress: "123 Main St",
      city: "Oklahoma City",
      state: "OK",
      zip: "73102",
    };
    const buildSynthetic = async () => {
      const doc = await PDFDocument.create();
      doc.addPage();
      const form = doc.getForm();
      for (const name of [
        "511 Your First Name",
        "511 Your Last Name",
        "511 SSN1",
        "Status 3a",
        "Status 3b",
        "Status 3a Married Filing Separate Name",
        "Status 3b Married Filing Separate Social Security Number",
      ]) {
        form.createTextField(name);
      }
      return doc;
    };

    const doc2025 = await buildSynthetic();
    expect(applyFilerToStateDocument(doc2025, "ok_511", filer, false, "mfs", 2025).mfsSpouseStatus).toBe("filled");
    const form2025 = doc2025.getForm();
    expect(form2025.getTextField("Status 3a").getText()).toBe("Jane Doe");
    expect(form2025.getTextField("Status 3b").getText()).toBe("987-65-4321");
    expect(form2025.getTextField("Status 3a Married Filing Separate Name").getText() ?? "").toBe("");
    expect(form2025.getTextField("Status 3b Married Filing Separate Social Security Number").getText() ?? "").toBe("");

    const doc2026 = await buildSynthetic();
    expect(applyFilerToStateDocument(doc2026, "ok_511", filer, false, "mfs", 2026).mfsSpouseStatus).toBe("filled");
    const form2026 = doc2026.getForm();
    expect(form2026.getTextField("Status 3a Married Filing Separate Name").getText()).toBe("Jane Doe");
    expect(form2026.getTextField("Status 3b Married Filing Separate Social Security Number").getText()).toBe("987-65-4321");
    expect(form2026.getTextField("Status 3a").getText() ?? "").toBe("");
    expect(form2026.getTextField("Status 3b").getText() ?? "").toBe("");

    const packetInput = TaxReturnInputSchema.parse(draft(70_000, { filingStatus: "mfs" }));
    const packetBytes = await applyFilerToPrefixedStatePacket(await (await buildSynthetic()).save(), ["ok_511"], filer, packetInput);
    const packetForm = (await PDFDocument.load(packetBytes)).getForm();
    expect(packetForm.getTextField("Status 3a Married Filing Separate Name").getText()).toBe("Jane Doe");
    expect(packetForm.getTextField("Status 3b Married Filing Separate Social Security Number").getText()).toBe("987-65-4321");
    expect(packetForm.getTextField("Status 3a").getText() ?? "").toBe("");
    expect(packetForm.getTextField("Status 3b").getText() ?? "").toBe("");
  });
});
