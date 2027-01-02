import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import * as fc from "fast-check";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { loadFormManifest } from "../../scripts/dev/form-manifest.js";
import { applyFieldValuesToDocument } from "../../src/export/acroform-filler.js";
import { acroformToFiledPacket } from "../../src/export/acroform-to-filed-packet.js";
import { residentAmendment } from "../../src/export/amendments/state-amendment-resident-maps.js";
import type { FormFieldValues } from "../../src/export/field-format.js";
import { ExportReconciliationError } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { residencyFormSourcesForYear } from "../../src/export/states/acroform-packet-residency-sources.js";
import { planStatePdfExports, reconcileStateReadback } from "../../src/export/states/state-acroform-registry.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { buildReturnProvenance, calculateReturn } from "../../src/tax/engine.js";
import { buildCalculationReceipts, calculateAmendment } from "../../src/tax/index.js";

const pdf500 = "assets/forms/2026/states/ga_500.pdf";
const pdf500x = "assets/forms/2026/states/ga_500x.pdf";

function draft(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2026,
    filingStatus: "single",
    state: "GA",
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "ga",
        owner: "primary",
        employer: "Example",
        state: "GA",
        box1WagesCents: 10_000_000,
        box2FedWithheldCents: 0,
        box16StateWagesCents: 10_000_000,
        box17StateWithheldCents: 500_000,
      },
    ],
    ...overrides,
  };
}

function schedule3(itemized: boolean, count: number, partYear: boolean, taxYear: 2025 | 2026 = 2026) {
  return draft({
    taxYear,
    partYearStates: [
      partYear
        ? {
            state: "GA",
            residency: "part_year",
            residentDays: 180,
            startDate: `${taxYear}-01-01`,
            endDate: `${taxYear}-06-29`,
            apportionmentRatio: 0.5,
          }
        : { state: "GA", residency: "nonresident", apportionmentRatio: 0.5 },
    ],
    ...(itemized ? { scheduleA: { stateAndLocalTaxesCents: 1_500_000, mortgageInterestCents: 2_000_000 } } : {}),
    federalDependentCredits: {
      primaryTin: "work_ssn",
      dependents: Array.from({ length: count }, () => ({
        age: 12,
        qualifyingChildUnder17: true,
        meetsCitizenshipRequirement: true,
        tin: "work_ssn" as const,
      })),
    },
  });
}

function mapped(input: TaxReturnInputDraft) {
  const result = calculateReturn(input);
  const plan = planStatePdfExports(input, result).find((p) => p.code === "GA");
  const spec = plan?.specs[0];
  if (!plan || !spec) throw new Error("Missing Georgia Form 500");
  expect(spec.key).toBe("ga_500");
  const values = spec.mapFields(input, plan.stateReturn, result, plan.residency);
  reconcileStateReadback(spec, values, input, plan.stateReturn, result, plan.residency);
  return values;
}

function amendment(contribution: number) {
  const original = TaxReturnInputSchema.parse(draft());
  const input = TaxReturnInputSchema.parse(draft({ ga529ContributionCents: contribution * 100 }));
  const before = calculateReturn(original);
  const after = calculateReturn(input);
  const report = calculateAmendment(
    input,
    {
      original,
      previouslyAdjusted: false,
      paidCents: 0,
      overpaymentCents: 0,
      statePayments: { GA: { paidCents: 0, overpaymentCents: before.state.refundCents } },
      reason: "deductions",
      confirmed: true,
    },
    calculateReturn,
  );
  const stateReport = report.states.find((s) => s.code === "GA");
  if (!stateReport) throw new Error("Missing GA amendment");
  const entry = residentAmendment({
    code: "GA",
    input,
    before,
    after,
    beforeState: before.state,
    afterState: after.state,
    stateReport,
    report,
    amendInput: { isAmended: true, priorPaidCents: 0, priorOverpaymentCents: before.state.refundCents, explanation: report.explanation },
  });
  if (!entry) throw new Error("Missing GA Form 500X");
  return entry;
}

async function readback(key: "ga_500" | "ga_500x", values: FormFieldValues) {
  const bytes = readFileSync(key === "ga_500" ? pdf500 : pdf500x);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(loadFormManifest(2026).downloads[key]?.sha256);
  const doc = await PDFDocument.load(bytes);
  expect(applyFieldValuesToDocument(doc, key, values).diagnostics).toEqual([]);
  const saved = await PDFDocument.load(await doc.save());
  return saved.getForm();
}

describe("Georgia 2026 approved Form 500 and 500X", () => {
  it("places Path2College on Schedule 1 line 10 only in 2026", () => {
    fc.assert(
      fc.property(fc.integer({ min: 100, max: 4000 }), (amount) => {
        const current = mapped(draft({ ga529ContributionCents: amount * 100 })).text;
        expect(current).toMatchObject({ S1L10: String(amount), S1L14: String(-amount), L11: "15000", L15C: String(85000 - amount) });
        expect(current.S1L9).toBeUndefined();
        const prior = mapped(draft({ taxYear: 2025, ga529ContributionCents: amount * 100 })).text;
        expect(prior.S1L9).toBe(String(amount));
        expect(prior.S1L10).toBeUndefined();
      }),
      { numRuns: 10 },
    );
  });

  it("carries half of deductions and exemptions to Schedule 3 line 14 and income to Form 500 line 15a", () => {
    fc.assert(
      fc.property(fc.boolean(), fc.integer({ min: 0, max: 4 }), fc.boolean(), (itemized, count, partYear) => {
        const { text, checkboxes } = mapped(schedule3(itemized, count, partYear));
        const total = (itemized ? 30000 : 15000) + count * 5000;
        const taxable = String(50000 - total / 2);
        expect(text).toMatchObject({
          L4_RESIDENCY_STATUS: partYear ? "2" : "3",
          S3L8C: "50000",
          S3L12_7C: String(count),
          S3L12: String(count * 5000),
          S3L13: String(total),
          S3L14: String(total / 2),
          S3L15: taxable,
          L15A: taxable,
          L15C: taxable,
        });
        expect(text.S3L11).toBeUndefined();
        expect(text.S3L11_7C).toBeUndefined();
        expect(checkboxes.CB_DEDUCTION_TYPE).toBe(itemized ? "I" : "S");
        if (itemized) {
          expect(text.S3L10).toBeUndefined();
          expect(text).toMatchObject({ S3L11A: "35000", S3L11B: "5000", S3L11C: "30000" });
        } else {
          expect(text.S3L10).toBe("15000");
          expect(text.S3L11C).toBeUndefined();
        }
      }),
      { numRuns: 20 },
    );
  });

  it("keeps Schedule 3 lines 11a/11b non-negative and aligned with full-year Form 500 under Section 68 and SALT caps", () => {
    for (const partYear of [true, false]) {
      const base = draft({
        w2s: [
          {
            id: "ga",
            owner: "primary",
            employer: "Example",
            state: "GA",
            box1WagesCents: 80_000_000,
            box2FedWithheldCents: 0,
            box16StateWagesCents: 80_000_000,
            box17StateWithheldCents: 0,
          },
        ],
        scheduleA: { stateAndLocalTaxesCents: 0, mortgageInterestCents: 6_000_000 },
      });
      const fullYear = mapped(base).text;
      const pyNr = mapped({
        ...base,
        partYearStates: [
          partYear
            ? {
                state: "GA",
                residency: "part_year",
                residentDays: 180,
                startDate: "2026-01-01",
                endDate: "2026-06-29",
                apportionmentRatio: 0.5,
              }
            : { state: "GA", residency: "nonresident", apportionmentRatio: 0.5 },
        ],
      }).text;
      expect(fullYear).toMatchObject({ L12A: "60000", L12B: "0", L12C: "60000" });
      expect(pyNr).toMatchObject({ S3L11A: "60000", S3L11B: "0", S3L11C: "60000" });
    }
    fc.assert(
      fc.property(
        fc.oneof(fc.integer({ min: 150_000, max: 450_000 }), fc.integer({ min: 650_000, max: 1_200_000 })),
        fc.integer({ min: 45_000, max: 90_000 }),
        fc.integer({ min: 0, max: 45_000 }),
        fc.boolean(),
        (wages, mortgage, salt, partYear) => {
          const base = draft({
            w2s: [
              {
                id: "ga",
                owner: "primary",
                employer: "Example",
                state: "GA",
                box1WagesCents: wages * 100,
                box2FedWithheldCents: 0,
                box16StateWagesCents: wages * 100,
                box17StateWithheldCents: 0,
              },
            ],
            scheduleA: { stateAndLocalTaxesCents: salt * 100, mortgageInterestCents: mortgage * 100 },
          });
          const fullYear = mapped(base).text;
          const pyNr = mapped({
            ...base,
            partYearStates: [
              partYear
                ? {
                    state: "GA",
                    residency: "part_year",
                    residentDays: 180,
                    startDate: "2026-01-01",
                    endDate: "2026-06-29",
                    apportionmentRatio: 0.5,
                  }
                : { state: "GA", residency: "nonresident", apportionmentRatio: 0.5 },
            ],
          }).text;
          const fedSaltCap = wages >= 650_000 ? 10_000 : 40_400;
          const expectedFed = mortgage + Math.min(salt, fedSaltCap);
          const expectedGa = mortgage + Math.min(salt, 10_000);
          const expectedAdj = expectedFed - expectedGa;
          expect(Number(pyNr.S3L11B)).toBeGreaterThanOrEqual(0);
          expect(Number(pyNr.S3L11A) - Number(pyNr.S3L11B)).toBe(Number(pyNr.S3L11C));
          expect(pyNr).toMatchObject({ S3L11A: String(expectedFed), S3L11B: String(expectedAdj), S3L11C: String(expectedGa) });
          expect(fullYear).toMatchObject({ L12A: pyNr.S3L11A, L12B: pyNr.S3L11B, L12C: pyNr.S3L11C });
        },
      ),
      { numRuns: 24 },
    );
  });

  it("preserves full Schedule 3 dependent count without clamping in 2026 and 2025", () => {
    const current = mapped(schedule3(false, 10, false)).text;
    expect(current.S3L12_7C).toBe("10");
    expect(current.S3L12).toBe("50000");
    const prior = mapped(schedule3(false, 10, false, 2025)).text;
    expect(prior.S3L11_7C).toBe("10");
    expect(prior.S3L11).toBe("40000");
  });

  it("verifies S3L15 on 2026 GA residency readback and S3L14 on 2025", async () => {
    const fieldsFor = (taxYear: number) =>
      new Map(
        residencyFormSourcesForYear(taxYear)
          .find((source) => source.key === "ga_500")!
          .lines.map((entry) => [entry.line, entry.field]),
      );
    expect(fieldsFor(2026).get("Sch 3 12")).toBe("S3L14");
    expect(fieldsFor(2026).get("Sch 3 13")).toBe("S3L15");
    expect(fieldsFor(2025).get("Sch 3 12")).toBe("S3L13");
    expect(fieldsFor(2025).get("Sch 3 13")).toBe("S3L14");

    await fc.assert(
      fc.asyncProperty(fc.constantFrom<2025 | 2026>(2025, 2026), fc.boolean(), fc.boolean(), async (taxYear, itemized, partYear) => {
        const input = schedule3(itemized, 1, partYear, taxYear);
        const result = calculateReturn(input);
        const plan = planStatePdfExports(input, result).find((p) => p.code === "GA")!;
        const spec = plan.specs[0]!;
        const values = spec.mapFields(input, plan.stateReturn, result, plan.residency);
        const taxableField = taxYear === 2026 ? "S3L15" : "S3L14";
        const tampered = { ...values, text: { ...values.text, [taxableField]: String(Number(values.text[taxableField]) + 100) } };
        expect(() => reconcileStateReadback(spec, values, input, plan.stateReturn, result, plan.residency)).not.toThrow();
        try {
          reconcileStateReadback(spec, tampered, input, plan.stateReturn, result, plan.residency);
          throw new Error("Expected ExportReconciliationError");
        } catch (error) {
          expect(error).toBeInstanceOf(ExportReconciliationError);
          expect((error as ExportReconciliationError).issues.some((issue) => issue.field === `ga_500:${taxableField}`)).toBe(true);
        }

        const doc = await PDFDocument.create();
        doc.setTitle(`Form 500 ${taxYear}`);
        const page = doc.addPage();
        const form = doc.getForm();
        for (const [name, value] of Object.entries(values.text)) {
          const field = form.createTextField(`ga_500.${name}`);
          field.addToPage(page, { x: 10, y: 10, width: 50, height: 12 });
          field.setText(value);
        }
        const extracted = await acroformToFiledPacket(await doc.save(), { taxYear });
        expect(extracted.ok).toBe(true);
        if (!extracted.ok) return;
        const lineOf = (line: string) => extracted.packet.lines.find((row) => row.state === "GA" && row.line === line)?.amountCents;
        const expectedDed = Number(values.text[taxYear === 2026 ? "S3L14" : "S3L13"]) * 100;
        const expectedTaxable = Number(values.text[taxableField]) * 100;
        expect(lineOf("Sch 3 12")).toBe(expectedDed);
        expect(lineOf("Sch 3 13")).toBe(expectedTaxable);
      }),
      { numRuns: 8 },
    );
  });

  it("cites Schedule 1 line 10 in 2026 and line 9 in 2025 for Path2College receipt and provenance", () => {
    fc.assert(
      fc.property(fc.constantFrom<2025 | 2026>(2025, 2026), fc.integer({ min: 100, max: 4000 }), (taxYear, amount) => {
        const expectedLine = taxYear === 2026 ? 10 : 9;
        const input = TaxReturnInputSchema.parse(draft({ taxYear, ga529ContributionCents: amount * 100 }));
        const result = calculateReturn(input);
        const receipt = buildCalculationReceipts(input, result).receipts.find((item) => item.id === "state.GA")!;
        expect(receipt.inputs.find((item) => item.factId === "state.GA.path2college_529")?.label).toBe(
          `Path2College 529 plan deduction (Schedule 1 Line ${expectedLine})`,
        );
        expect(receipt.notes.some((note) => note.includes(`Schedule 1 Line ${expectedLine}`))).toBe(true);
        const prov = buildReturnProvenance(input, result);
        const s1Line = prov.states.GA?.find((row) => row.line === "S1 9");
        expect(s1Line?.steps.at(-1)?.citation).toContain(`Schedule 1 line ${expectedLine}`);
      }),
      { numRuns: 8 },
    );
  });

  it("omits Sch 3 11a and 11b on 2025 GA PY/NR returns while emitting them in 2026", () => {
    fc.assert(
      fc.property(fc.constantFrom<2025 | 2026>(2025, 2026), fc.boolean(), (taxYear, partYear) => {
        const input = schedule3(true, 1, partYear, taxYear);
        const result = calculateReturn(input);
        const ga = result.stateReturns?.find((row) => row.code === "GA") ?? result.state;
        const has11a = ga.lines.some((row) => row.line === "Sch 3 11a");
        const has11b = ga.lines.some((row) => row.line === "Sch 3 11b");
        expect(has11a).toBe(taxYear === 2026);
        expect(has11b).toBe(taxYear === 2026);
      }),
      { numRuns: 8 },
    );
  });

  it("reports only the additional refund from a corrected Path2College deduction", () => {
    for (const [amount, refund] of [
      [1000, "50"],
      [2000, "100"],
      [4000, "200"],
    ] as const) {
      const entry = amendment(amount);
      expect(entry.expectedTemplateSha256).toBe(loadFormManifest(2026).downloads.ga_500x?.sha256);
      expect(entry.values.text).toMatchObject({ L29: "5000", L30: "758", L31: "4242", L33: refund, L39: refund });
      expect(entry.values.text.S1L10).toBeUndefined();
    }
  });

  it.skipIf(!existsSync(pdf500))("round trips resident and Schedule 3 fields through the official PDF", async () => {
    const resident = await readback("ga_500", mapped(draft({ ga529ContributionCents: 200_000 })));
    expect(resident.getTextField("S1L10").getText()).toBe("2000");
    for (const itemized of [false, true]) {
      const form = await readback("ga_500", mapped(schedule3(itemized, 1, false)));
      expect(form.getTextField("S3L15").getText()).toBe(itemized ? "32500" : "40000");
      expect(form.getTextField(itemized ? "S3L11C" : "S3L10").getText()).toBe(itemized ? "30000" : "15000");
      expect(form.getCheckBox("CB_DEDUCTION_TYPE").acroField.getValue().asString()).toBe(itemized ? "/I" : "/S");
    }
  });
  it.skipIf(!existsSync(pdf500x))("round trips corrected payments and refund on the approved 500X", async () => {
    const form = await readback("ga_500x", amendment(2000).values);
    expect(form.getTextField("L31").getText()).toBe("4242");
    expect(form.getTextField("L39").getText()).toBe("100");
  });
});
