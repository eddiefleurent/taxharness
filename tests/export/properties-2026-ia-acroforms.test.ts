import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import * as fc from "fast-check";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { loadFormManifest } from "../../scripts/dev/form-manifest.js";
import { applyFieldValuesToDocument } from "../../src/export/acroform-filler.js";
import { acroformToFiledPacket } from "../../src/export/acroform-to-filed-packet.js";
import { planWiInIaKsKyOrAmendment } from "../../src/export/amendments/state-amendment-wi-in-ia-ks-ky-or-maps.js";
import type { FormFieldValues } from "../../src/export/field-format.js";
import { planStatePdfExports, reconcileStateReadback } from "../../src/export/states/state-acroform-registry.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { calculateAmendment } from "../../src/tax/index.js";

const pdf1040 = "assets/forms/2026/states/ia_1040.pdf";
const pdf126 = "assets/forms/2026/states/ia_126.pdf";
const pdf102 = "assets/forms/2026/states/ia_102.pdf";

function draft(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2026,
    filingStatus: "single",
    state: "IA",
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "ia",
        owner: "primary",
        employer: "Example",
        state: "IA",
        box1WagesCents: 10_000_000,
        box2FedWithheldCents: 0,
        box16StateWagesCents: 10_000_000,
        box17StateWithheldCents: 400_000,
      },
    ],
    ...overrides,
  };
}

function splitCents(cents: number): readonly [string, string] {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  return [`${neg ? "-" : ""}${Math.trunc(abs / 100)}`, String(abs % 100).padStart(2, "0")];
}

function mapIa(input: TaxReturnInputDraft) {
  const result = calculateReturn(input);
  const plan = planStatePdfExports(input, result).find((p) => p.code === "IA");
  if (!plan) throw new Error("Missing IA plan");
  const mapped = plan.specs.map((spec) => {
    const values = spec.mapFields(input, plan.stateReturn, result, plan.residency);
    reconcileStateReadback(spec, values, input, plan.stateReturn, result, plan.residency);
    return { key: spec.key, values };
  });
  return { result, stateReturn: plan.stateReturn, mapped };
}

function iaAmendment(extraWagesCents: number, taxYear: 2025 | 2026 = 2026) {
  const original = TaxReturnInputSchema.parse(draft({ taxYear }));
  const input = TaxReturnInputSchema.parse(
    draft({
      taxYear,
      w2s: [
        {
          id: "ia",
          owner: "primary",
          employer: "Example",
          state: "IA",
          box1WagesCents: 10_000_000 + extraWagesCents,
          box2FedWithheldCents: 0,
          box16StateWagesCents: 10_000_000 + extraWagesCents,
          box17StateWithheldCents: 400_000,
        },
      ],
    }),
  );
  const before = calculateReturn(original);
  const after = calculateReturn(input);
  const report = calculateAmendment(
    input,
    {
      original,
      previouslyAdjusted: false,
      paidCents: before.state.amountOwedCents,
      overpaymentCents: before.state.refundCents,
      statePayments: { IA: { paidCents: before.state.amountOwedCents, overpaymentCents: before.state.refundCents } },
      reason: "income",
      confirmed: true,
    },
    calculateReturn,
  );
  const stateReport = report.states.find((s) => s.code === "IA");
  if (!stateReport) throw new Error("Missing IA amendment report");
  const entries = planWiInIaKsKyOrAmendment({
    code: "IA",
    input,
    before,
    after,
    beforeState: before.state,
    afterState: after.state,
    stateReport,
    report,
    amendInput: {
      isAmended: true,
      priorPaidCents: before.state.amountOwedCents,
      priorOverpaymentCents: before.state.refundCents,
      explanation: report.explanation,
    },
  });
  if (!entries) throw new Error("Missing IA amendment entries");
  return { entries, before, after, stateReport };
}

async function fillAndReadback(key: "ia_1040" | "ia_126" | "ia_102", values: FormFieldValues) {
  const path = key === "ia_1040" ? pdf1040 : key === "ia_126" ? pdf126 : pdf102;
  const bytes = readFileSync(path);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(loadFormManifest(2026).downloads[key]?.sha256);
  const doc = await PDFDocument.load(bytes);
  applyFieldValuesToDocument(doc, key, values);
  const saved = await doc.save();
  const reloaded = await PDFDocument.load(saved);
  return { form: reloaded.getForm(), saved };
}

describe("Iowa 2026 AcroForms (IA 1040, IA 126, IA 102)", () => {
  it("maps 2026 full-year IA 1040 directly onto printed 2026 field names and dollar/cent pairs", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("single", "mfj", "hoh", "mfs") as fc.Arbitrary<"single" | "mfj" | "hoh" | "mfs">,
        fc.integer({ min: 40_000, max: 200_000 }),
        fc.integer({ min: 0, max: 3 }),
        fc.integer({ min: 1_000, max: 8_000 }),
        (filingStatus, wages, depCount, withholding) => {
          const input = draft({
            filingStatus,
            w2s: [
              {
                id: "ia",
                owner: "primary",
                employer: "Example",
                state: "IA",
                box1WagesCents: wages * 100,
                box2FedWithheldCents: 0,
                box16StateWagesCents: wages * 100,
                box17StateWithheldCents: withholding * 100,
              },
            ],
            ...(depCount > 0
              ? {
                  federalDependentCredits: {
                    primaryTin: "work_ssn",
                    dependents: Array.from({ length: depCount }, () => ({
                      age: 10,
                      qualifyingChildUnder17: true,
                      meetsCitizenshipRequirement: true,
                      tin: "work_ssn" as const,
                    })),
                  },
                }
              : {}),
          });
          const { result, stateReturn, mapped } = mapIa(input);
          expect(mapped).toHaveLength(1);
          expect(mapped[0]?.key).toBe("ia_1040");
          const values = mapped[0]!.values;
          const [agiD, agiC] = splitCents(result.federal.agiCents);
          const [tiD, tiC] = splitCents(stateReturn.taxableIncomeCents);
          const [whD, whC] = splitCents(stateReturn.withholdingCents);
          const [refD, refC] = splitCents(stateReturn.refundCents);
          const [dueD, dueC] = splitCents(stateReturn.amountOwedCents);

          expect(values.text["1c Federal adjusted gross income from federal 1040, line 11"]).toBe(agiD);
          expect(values.text["1c Federal adjusted gross income from federal 1040, line 11 (cents)"]).toBe(agiC);
          expect(values.text["4 Iowa taxable income. Add lines 2 and 3"]).toBe(tiD);
          expect(values.text["4 Iowa taxable income. Add lines 2 and 3 (cents)"]).toBe(tiC);
          expect(values.text["28 Iowa income tax withheld"]).toBe(whD);
          expect(values.text["28 Iowa income tax withheld (cents)"]).toBe(whC);
          expect(values.text["32 Amount of line 31 to be REFUNDED"]).toBe(refD);
          expect(values.text["32 Amount of line 31 to be REFUNDED (cents)"]).toBe(refC);
          expect(values.text["37 TOTAL AMOUNT DUE. ADD lines 34, 35 and 36"]).toBe(dueD);
          expect(values.text["37 TOTAL AMOUNT DUE. ADD lines 34, 35 and 36 (cents)"]).toBe(dueC);
          expect(values.text["IIIc Dependends"]).toBe(String(depCount));
          const expectedStatus =
            filingStatus === "mfj"
              ? "Married#20Joint"
              : filingStatus === "mfs"
                ? "Married#20Sep"
                : filingStatus === "hoh"
                  ? "Head"
                  : "Single";
          expect(values.checkboxes["Filing Status"]).toBe(expectedStatus);
        },
      ),
      { numRuns: 24 },
    );
  });

  it("maps 2026 part-year and nonresident IA 1040 + IA 126 with matching apportionment credit", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("part_year", "nonresident") as fc.Arbitrary<"part_year" | "nonresident">,
        fc.integer({ min: 60_000, max: 180_000 }),
        fc.integer({ min: 20, max: 80 }),
        (residency, wages, pct) => {
          const ratio = pct / 100;
          const input = draft({
            w2s: [
              {
                id: "ia",
                owner: "primary",
                employer: "Example",
                state: "IA",
                box1WagesCents: wages * 100,
                box2FedWithheldCents: 0,
                box16StateWagesCents: wages * 100,
                box17StateWithheldCents: 300_000,
              },
            ],
            partYearStates: [
              residency === "part_year"
                ? {
                    state: "IA",
                    residency: "part_year",
                    residentDays: 180,
                    startDate: "2026-01-01",
                    endDate: "2026-06-29",
                    apportionmentRatio: ratio,
                  }
                : { state: "IA", residency: "nonresident", apportionmentRatio: ratio },
            ],
          });
          const { mapped } = mapIa(input);
          expect(mapped.map((m) => m.key)).toEqual(["ia_1040", "ia_126"]);
          const ia1040 = mapped[0]!.values;
          const ia126 = mapped[1]!.values;

          expect(ia126.checkboxes["Residency Status"]).toBe(residency === "part_year" ? "Part#20Year" : "Nonresident");
          expect(ia126.text["29 Iowa income percentage: Divide line 27 by line 28"]).toBe((ratio * 100).toFixed(1));
          expect(ia126.text["30 Nonresident or part-year resident credit percentage. Subtract the percentage on line 29 from 100.0%"]).toBe(
            ((1 - ratio) * 100).toFixed(1),
          );
          expect(ia1040.text["13 Nonresident or part-year resident credit"]).toBe(
            ia126.text["34 Nonresident or part-year resident credit. Multiply line 33 by line 30"],
          );
          expect(ia1040.text["13 Nonresident or part-year resident credit (cents)"]).toBe(
            ia126.text["34 Nonresident or part-year resident credit. Multiply line 33 by line 30 (cents)"],
          );
        },
      ),
      { numRuns: 16 },
    );
  });

  it("extracts 2026 IA 1040 and IA 126 filed packets cleanly via acroformToFiledPacket", async () => {
    const { stateReturn, mapped } = mapIa(draft());
    const ia1040Values = mapped[0]!.values;
    const doc = await PDFDocument.create();
    doc.addPage();
    doc.setTitle("2026 IA 1040");
    const form = doc.getForm();
    for (const [name, value] of Object.entries(ia1040Values.text)) {
      const f = form.createTextField(`ia_1040.${name}`);
      f.setText(value);
    }
    const packet = await acroformToFiledPacket(await doc.save(), { taxYear: 2026 });
    expect(packet.ok).toBe(true);
    if (!packet.ok) return;
    expect(packet.packet.taxYear).toBe(2026);
    expect(packet.packet.lines.find((l) => l.form === "State" && l.state === "IA" && l.line === "3")?.amountCents).toBe(
      stateReturn.taxableIncomeCents,
    );
    expect(packet.packet.lines.find((l) => l.form === "State" && l.state === "IA" && l.line === "4")?.amountCents).toBe(
      stateReturn.lines.find((l) => l.line === "4")?.amountCents,
    );

    const py = mapIa(
      draft({
        partYearStates: [
          {
            state: "IA",
            residency: "part_year",
            residentDays: 180,
            startDate: "2026-01-01",
            endDate: "2026-06-29",
            apportionmentRatio: 0.5,
          },
        ],
      }),
    );
    const pyDoc = await PDFDocument.create();
    pyDoc.addPage();
    pyDoc.setTitle("2026 IA 1040 + IA 126");
    const pyForm = pyDoc.getForm();
    for (const [name, value] of Object.entries(py.mapped[0]!.values.text)) {
      pyForm.createTextField(`ia_1040.${name}`).setText(value);
    }
    for (const [name, value] of Object.entries(py.mapped[1]!.values.text)) {
      pyForm.createTextField(`ia_126.${name}`).setText(value);
    }
    const pyPacket = await acroformToFiledPacket(await pyDoc.save(), { taxYear: 2026 });
    expect(pyPacket.ok).toBe(true);
    if (!pyPacket.ok) return;
    expect(pyPacket.packet.taxYear).toBe(2026);
    expect(pyPacket.packet.lines.find((l) => l.form === "State" && l.state === "IA" && l.line === "Base")?.amountCents).toBe(
      py.stateReturn.lines.find((l) => l.line === "Base")?.amountCents,
    );
    expect(pyPacket.packet.lines.find((l) => l.form === "State" && l.state === "IA" && l.line === "Full")?.amountCents).toBe(
      py.stateReturn.lines.find((l) => l.line === "Full")?.amountCents,
    );
    expect(pyPacket.packet.lines.find((l) => l.form === "State" && l.state === "IA" && l.line === "Ratio")?.amountCents).toBe(
      py.stateReturn.lines.find((l) => l.line === "Ratio")?.amountCents,
    );
  });

  it("plans 2026 IA 102 and amended IA 1040 with 2026 template SHA-256s without breaking 2025", () => {
    const manifest2026 = loadFormManifest(2026);
    const manifest2025 = loadFormManifest(2025);
    const { entries: entries2026 } = iaAmendment(1_000_000, 2026);
    const { entries: entries2025 } = iaAmendment(1_000_000, 2025);

    const ia102Entry26 = entries2026.find((e) => e.templateKey === "ia_102");
    const ia1040Entry26 = entries2026.find((e) => e.templateKey === "ia_1040");
    expect(ia102Entry26?.expectedTemplateSha256).toBe(manifest2026.downloads.ia_102?.sha256);
    expect(ia1040Entry26?.expectedTemplateSha256).toBe(manifest2026.downloads.ia_1040?.sha256);
    expect(ia102Entry26?.values.text["Tax Period MMDDYYYY"]).toBe("12312026");
    expect(ia1040Entry26?.values.checkboxes["Check the box if - Amended return"]).toBe(true);

    const ia102Entry25 = entries2025.find((e) => e.templateKey === "ia_102");
    const ia1040Entry25 = entries2025.find((e) => e.templateKey === "ia_1040");
    expect(ia102Entry25?.expectedTemplateSha256).toBe(manifest2025.downloads.ia_102?.sha256);
    expect(ia1040Entry25?.expectedTemplateSha256).toBe(manifest2025.downloads.ia_1040?.sha256);
  });

  it.skipIf(!existsSync(pdf1040) || !existsSync(pdf126) || !existsSync(pdf102))(
    "fills and reads back real 2026 IA 1040, IA 126, and IA 102 AcroForm PDFs",
    async () => {
      const resident = mapIa(draft());
      const { form: f1040 } = await fillAndReadback("ia_1040", resident.mapped[0]!.values);
      const [tiD] = splitCents(resident.stateReturn.taxableIncomeCents);
      expect(f1040.getTextField("4 Iowa taxable income. Add lines 2 and 3").getText()).toBe(tiD);

      const py = mapIa(
        draft({
          partYearStates: [
            {
              state: "IA",
              residency: "part_year",
              residentDays: 180,
              startDate: "2026-01-01",
              endDate: "2026-06-29",
              apportionmentRatio: 0.5,
            },
          ],
        }),
      );
      const { form: f126 } = await fillAndReadback("ia_126", py.mapped[1]!.values);
      expect(f126.getTextField("29 Iowa income percentage: Divide line 27 by line 28").getText()).toBe("50.0");

      const { entries } = iaAmendment(1_000_000, 2026);
      const { form: f102 } = await fillAndReadback("ia_102", entries[0]!.values);
      expect(f102.getTextField("Tax Period MMDDYYYY").getText()).toBe("12312026");
      const { form: f1040Am } = await fillAndReadback("ia_1040", entries[1]!.values);
      expect(f1040Am.getCheckBox("Check the box if - Amended return").isChecked()).toBe(true);
    },
  );
});
