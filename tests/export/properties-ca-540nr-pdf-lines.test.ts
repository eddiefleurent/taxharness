import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { CA_540NR_FIELDS as F, mapCa540NrFields } from "../../src/export/states/state-field-maps.js";
import { d } from "../../src/tax/core/params-years.js";
import type { StateResidency, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { testWithOfficialForms } from "../helpers/official-forms.js";
import { runProperty } from "../helpers/property-harness.js";

function printedForm(input: TaxReturnInputDraft, residency: StateResidency) {
  const result = calculateReturn({ ...input, partYearStates: [residency] });
  expect(result.invariants).toEqual([]);
  const row = result.stateReturns?.find((entry) => entry.code === "CA");
  if (!row) throw new Error("Missing California return");
  const { text } = mapCa540NrFields(input, row, result, residency);
  return { text, amount: (field: string) => Number(text[field] ?? 0) };
}

const wage = (id: string, state: string, wages: number) => ({
  id,
  owner: "primary" as const,
  employer: "E",
  state,
  box1WagesCents: d(wages),
  box2FedWithheldCents: 0,
  box16StateWagesCents: d(wages),
});

describe("California Form 540NR PDF lines", () => {
  it("property: the printed lines add up the way the form tells the filer to add them", () => {
    runProperty({
      name: "CA 540NR printed line arithmetic",
      runs: 60,
      baseSeed: 0x5400_0540,
      generate: (rng) => ({
        year: rng.pick([2024, 2025] as const),
        filingStatus: rng.pick(["single", "hoh", "mfj"] as const),
        caWages: rng.int(2_000, 400_000),
        otherWages: rng.pick([0, rng.int(1_000, 200_000)]),
        additions: rng.pick([0, rng.int(1, 50_000)]),
        subtractions: rng.pick([0, rng.int(1, 1_500)]),
        iso: rng.pick([0, rng.int(100_000, 900_000)]),
        child: rng.bool(),
      }),
      check: ({ year, filingStatus, caWages, otherWages, additions, subtractions, iso, child }) => {
        const { amount, text } = printedForm(
          {
            taxYear: year,
            filingStatus,
            state: "CA",
            roundingMode: "wholeDollar",
            primaryAge: 40,
            w2s: [wage("ca", "CA", caWages), ...(otherWages > 0 ? [wage("tx", "TX", otherWages)] : [])],
            caScheduleCaAdditionsCents: d(additions),
            caScheduleCaSubtractionsCents: d(subtractions),
            isoBargainElementCents: d(iso),
            ...(child && {
              federalDependentCredits: {
                primaryTin: "work_ssn",
                spouseTin: "work_ssn",
                specialSituations: false,
                dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn", age: 3 }],
              },
            }),
          },
          { state: "CA", residency: "part_year", residentDays: 250, stateSourceIncomeCents: d(caWages) },
        );
        expect(amount(F.caWages)).toBe(caWages);
        expect(amount(F.subtractions)).toBe(subtractions);
        expect(amount(F.additions)).toBe(additions);
        expect(amount(F.afterSubtractions)).toBe(amount(F.federalAgi) - subtractions);
        expect(amount(F.allSourceAgi)).toBe(amount(F.afterSubtractions) + additions);
        expect(amount(F.totalTaxableIncome)).toBe(Math.max(0, amount(F.allSourceAgi) - amount(F.deduction)));
        expect(amount(F.caAgi)).toBe(caWages);
        const rate = Number(`${text[F.taxRateWhole]}.${text[F.taxRateFrac]}`);
        expect(Math.abs(amount(F.caTaxableIncome) * rate - amount(F.caTaxBeforeExemptions))).toBeLessThanOrEqual(1);
        const share = Number(`${text[F.ratioWhole]}.${text[F.ratioFrac]}`);
        expect(Math.abs(amount(F.exemptionAmount) * share - amount(F.proratedExemptions))).toBeLessThanOrEqual(1);
        const beforeCredits = Math.max(0, amount(F.caTaxBeforeExemptions) - amount(F.proratedExemptions));
        expect(amount(F.regularTaxBeforeCredits)).toBe(beforeCredits);
        expect(amount(F.taxLine42)).toBe(beforeCredits);
        const totalTax = beforeCredits - amount(F.totalCredits) + amount(F.amt) + amount(F.bhstSurtax) + amount(F.otherTaxes);
        expect(Math.abs(amount(F.totalTax) - totalTax)).toBeLessThanOrEqual(1);
        const payments = amount(F.withholding) + amount(F.estimatedPayments) + amount(F.calEitc) + amount(F.yctc);
        expect(amount(F.totalPayments)).toBe(payments);
      },
    });
  });

  it("prints CalEITC and the Young Child Tax Credit on lines 85 and 86", () => {
    const { text } = printedForm(
      {
        taxYear: 2025,
        filingStatus: "hoh",
        state: "CA",
        roundingMode: "wholeDollar",
        primaryAge: 40,
        w2s: [wage("ca", "CA", 16_000)],
        earnedIncomeCredit: { qualifyingChildrenCount: 1 },
        federalDependentCredits: {
          primaryTin: "work_ssn",
          specialSituations: false,
          dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn", age: 3 }],
        },
      },
      { state: "CA", residency: "part_year", residentDays: 300, stateSourceIncomeCents: d(16_000) },
    );
    expect([text[F.calEitc], text[F.yctc], text[F.totalPayments]]).toEqual(["509", "1189", "1698"]);
  });

  it("counts the filer's own California wages on line 12, wherever the W-2 lists California", () => {
    const facts = { taxYear: 2025 as const, state: "CA" as const, roundingMode: "wholeDollar" as const, primaryAge: 40 };
    const residency = { state: "CA" as const, residency: "nonresident" as const, stateSourceIncomeCents: d(40_000) };
    const spouse = { ...wage("s", "CA", 25_000), owner: "spouse" as const };
    const printed = (filingStatus: "mfs" | "mfj") =>
      printedForm({ ...facts, filingStatus, w2s: [wage("ca", "CA", 40_000), spouse] }, residency).amount(F.caWages);
    expect(printed("mfs")).toBe(40_000);
    expect(printed("mfj")).toBe(65_000);
    const secondary = { ...wage("tx", "TX", 90_000), additionalStates: [{ state: "CA", incomeCents: d(40_000), withheldCents: d(5_000) }] };
    const { amount } = printedForm({ ...facts, filingStatus: "single", w2s: [secondary] }, residency);
    expect([amount(F.caWages), amount(F.withholding)]).toEqual([40_000, 5_000]);
  });

  testWithOfficialForms("maps each amount to a text box in the form's own top-to-bottom line order", async () => {
    const doc = await PDFDocument.load(readFileSync(resolve(process.cwd(), "assets/forms/2025/states/ca_540nr.pdf")));
    const form = doc.getForm();
    const sideTwo = [
      F.exemptionAmount,
      F.caWages,
      F.federalAgi,
      F.subtractions,
      F.afterSubtractions,
      F.additions,
      F.allSourceAgi,
      F.deduction,
      F.totalTaxableIncome,
      F.allSourceTax,
      F.caAgi,
      F.caTaxableIncome,
      F.taxRateWhole,
      F.caTaxBeforeExemptions,
      F.ratioWhole,
      F.proratedExemptions,
      F.regularTaxBeforeCredits,
      F.taxLine42,
      F.cdccCredit,
    ];
    const sideThree = [
      F.rentersCredit,
      F.totalCredits,
      F.taxAfterCredits,
      F.amt,
      F.bhstSurtax,
      F.otherTaxes,
      F.totalTax,
      F.withholding,
      F.estimatedPayments,
      F.calEitc,
      F.yctc,
      F.totalPayments,
    ];
    const box = (name: string) => {
      const widget = form.getTextField(name).acroField.getWidgets()[0];
      if (!widget) throw new Error(`No box for ${name}`);
      return widget.getRectangle();
    };
    for (const side of [sideTwo, sideThree]) {
      const tops = side.map((name) => box(name).y);
      expect(tops).toEqual([...tops].sort((left, right) => right - left));
      expect(new Set(tops.map(Math.round)).size).toBe(side.length);
    }
    expect(box(F.taxRateFrac).y).toBeCloseTo(box(F.taxRateWhole).y, 0);
  });
});
