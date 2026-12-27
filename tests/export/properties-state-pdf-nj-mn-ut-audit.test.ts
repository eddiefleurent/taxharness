import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { NJ_1040_DIGIT_BOXES } from "../../src/export/states/nj-1040-digit-boxes.js";
import { mapMnM1FieldsPyNr } from "../../src/export/states/pynr-mn-ut-field-maps.js";
import { MN_M1NR_FIELDS, mapMnM1NrFields, mapUtTc40BFields, UT_TC40B_FIELDS } from "../../src/export/states/pynr-wi-mn-ut-field-maps.js";
import { fillStatePlanSpecs, planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { mapNj1040Fields } from "../../src/export/states/state-field-maps.js";
import { MN_M1_FIELDS } from "../../src/export/states/wi-mn-field-maps.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";

function readNjBoxesCents(text: Record<string, string>, boxes: readonly string[]): number {
  return Number(boxes.map((box) => text[box] ?? "0").join(""));
}

function onlyState(result: ReturnType<typeof calculateReturn>, code: string) {
  const list = result.stateReturns ?? (result.state ? [result.state] : []);
  const found = list.find((state) => state.code === code);
  if (!found) throw new Error(`Missing state ${code}`);
  return found;
}

describe("NJ-1040, MN M1, and UT TC-40B state PDF export audit", () => {
  test("NJ-1040 real template splits undefined_114 across Line 40 and Line 55 for independent $1M+ digits", async () => {
    const njBytes = new Uint8Array(readFileSync("assets/forms/2025/states/nj_1040.pdf"));
    const doc = await PDFDocument.load(njBytes);
    const field = doc.getForm().getTextField("undefined_114");
    const widgets = field.acroField.getWidgets();
    expect(widgets.length).toBe(2);
    const ys = widgets.map((widget) => Math.round(widget.getRectangle().y)).sort((a, b) => a - b);
    expect(ys).toEqual([334, 677]);

    const underMillionInput = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      primary: { firstName: "Pat", lastName: "Filer", ssn: "123-45-6789", birthDate: "1985-05-01" },
      address: { street: "100 Main St", city: "Trenton", state: "NJ", zip: "08608" },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Garden State Co",
          box1WagesCents: 95_000_000,
          box2FedWithheldCents: 18_000_000,
          state: "NJ",
          box16StateWagesCents: 95_000_000,
          box17StateWithheldCents: 5_000_000,
        },
      ],
      state: "NJ",
    });
    const underResult = calculateReturn(underMillionInput);
    const underState = onlyState(underResult, "NJ");
    expect(underState.taxableIncomeCents).toBeLessThan(100_000_000);
    expect(underState.withholdingCents).toBeLessThan(100_000_000);
    const underMapped = mapNj1040Fields(underMillionInput, underState, underResult);
    expect(underMapped.text.undefined_114_line40).toBeUndefined();
    expect(underMapped.text.undefined_114_line55).toBeUndefined();
    expect(readNjBoxesCents(underMapped.text, NJ_1040_DIGIT_BOXES.taxableIncome)).toBe(underState.taxableIncomeCents);
    expect(readNjBoxesCents(underMapped.text, NJ_1040_DIGIT_BOXES.withholding)).toBe(underState.withholdingCents);

    const overMillionInput = TaxReturnInputSchema.parse({
      ...underMillionInput,
      roundingMode: "wholeDollar",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Garden State Co",
          box1WagesCents: 125_100_000,
          box2FedWithheldCents: 25_000_000,
          state: "NJ",
          box16StateWagesCents: 125_100_000,
          box17StateWithheldCents: 209_000_000,
        },
      ],
    });
    const overResult = calculateReturn(overMillionInput);
    const overPlan = planStatePdfExports(overMillionInput, overResult).find((plan) => plan.code === "NJ");
    expect(overPlan?.tier).toBe("official");
    expect(overPlan?.specs.map((spec) => spec.key)).toEqual(["nj_1040"]);
    if (!overPlan) throw new Error("Missing NJ plan");
    for (const flatten of [false, true]) {
      const filled = await fillStatePlanSpecs(
        overPlan,
        overMillionInput,
        overResult,
        { nj_1040: njBytes },
        { includeForms: true, flatten, strict: true },
      );
      expect(filled.unmappedFields).toEqual([]);
      expect(filled.entries[0]?.readback.text.undefined_114_line40).toBe("1");
      expect(filled.entries[0]?.readback.text.undefined_114_line55).toBe("2");
    }

    const boundaryInput = TaxReturnInputSchema.parse({
      ...underMillionInput,
      roundingMode: "wholeDollar",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Garden State Co",
          box1WagesCents: 100_099_950,
          box2FedWithheldCents: 20_000_000,
          state: "NJ",
          box16StateWagesCents: 100_099_950,
          box17StateWithheldCents: 99_999_950,
        },
      ],
    });
    const boundaryResult = calculateReturn(boundaryInput);
    const boundaryPlan = planStatePdfExports(boundaryInput, boundaryResult).find((plan) => plan.code === "NJ");
    if (!boundaryPlan) throw new Error("Missing NJ boundary plan");
    const boundaryFilled = await fillStatePlanSpecs(
      boundaryPlan,
      boundaryInput,
      boundaryResult,
      { nj_1040: njBytes },
      { includeForms: false, flatten: false, strict: true },
    );
    expect(boundaryFilled.entries[0]?.readback.text.undefined_114_line40).toBe("1");
    expect(boundaryFilled.entries[0]?.readback.text.undefined_114_line55).toBe("1");

    const partYearOverMillionInput = TaxReturnInputSchema.parse({
      ...overMillionInput,
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Garden State Co",
          box1WagesCents: 300_000_000,
          box2FedWithheldCents: 60_000_000,
          state: "NJ",
          box16StateWagesCents: 150_000_000,
          box17StateWithheldCents: 210_000_000,
        },
      ],
      partYearStates: [
        { state: "NJ", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", stateSourceIncomeCents: 150_000_000 },
      ],
    });
    const partYearOverResult = calculateReturn(partYearOverMillionInput);
    const partYearOverState = onlyState(partYearOverResult, "NJ");
    expect(partYearOverState.taxableIncomeCents).toBeGreaterThanOrEqual(100_000_000);
    expect(partYearOverState.withholdingCents).toBeGreaterThanOrEqual(200_000_000);
    const partYearOverPlan = planStatePdfExports(partYearOverMillionInput, partYearOverResult).find((plan) => plan.code === "NJ");
    expect(partYearOverPlan?.tier).toBe("official");
    expect(partYearOverPlan?.specs.map((spec) => spec.key)).toEqual(["nj_1040"]);
    if (!partYearOverPlan) throw new Error("Missing NJ part-year plan");
    const partYearFilled = await fillStatePlanSpecs(
      partYearOverPlan,
      partYearOverMillionInput,
      partYearOverResult,
      { nj_1040: njBytes },
      { includeForms: true, flatten: false, strict: true },
    );
    expect(partYearFilled.unmappedFields).toEqual([]);
    expect(partYearFilled.entries[0]?.readback.text.undefined_114_line40).toBe("1");
    expect(partYearFilled.entries[0]?.readback.text.undefined_114_line55).toBe("2");
  });

  it("NJ-1040 Line 43 exports tax before refundable property tax credit rather than post-credit totalTaxCents", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      primary: { firstName: "Pat", lastName: "Filer", ssn: "123-45-6789", birthDate: "1985-05-01" },
      address: { street: "100 Main St", city: "Trenton", state: "NJ", zip: "08608" },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Garden State Co",
          box1WagesCents: 6_000_000,
          box2FedWithheldCents: 600_000,
          state: "NJ",
          box16StateWagesCents: 6_000_000,
          box17StateWithheldCents: 200_000,
        },
      ],
      scheduleA: { realEstateTaxesCents: 50_000 },
      state: "NJ",
    });
    const result = calculateReturn(input);
    const nj = onlyState(result, "NJ");
    const line43 = nj.lines.find((row) => row.line === "43")?.amountCents ?? 0;
    const propTaxCredit = nj.lines.find((row) => row.line === "56")?.amountCents ?? 0;
    expect(propTaxCredit).toBe(5_000);
    expect(line43).toBe(nj.totalTaxCents + propTaxCredit);
    const mapped = mapNj1040Fields(input, nj, result);
    expect(readNjBoxesCents(mapped.text, NJ_1040_DIGIT_BOXES.tax)).toBe(line43);
    expect(readNjBoxesCents(mapped.text, NJ_1040_DIGIT_BOXES.totalTax)).toBe(nj.totalTaxCents);
  });

  it("part-year MN M1 Line 12 and Schedule M1NR Line 31 export unapportioned full-year tax while Line 13 and Line 32 export apportioned tax", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      primary: { firstName: "Pat", lastName: "Filer", ssn: "123-45-6789", birthDate: "1985-05-01" },
      address: { street: "100 Nicollet Mall", city: "Minneapolis", state: "MN", zip: "55401" },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "North Star Co",
          box1WagesCents: 10_000_000,
          box2FedWithheldCents: 1_500_000,
          state: "MN",
          box16StateWagesCents: 4_000_000,
          box17StateWithheldCents: 250_000,
        },
      ],
      state: "MN",
      partYearStates: [
        { state: "MN", residency: "part_year", startDate: "2025-07-01", endDate: "2025-12-31", stateSourceIncomeCents: 4_000_000 },
      ],
    });
    const result = calculateReturn(input);
    const mn = onlyState(result, "MN");
    const residency = input.partYearStates?.[0];
    const m1 = mapMnM1FieldsPyNr(input, mn, result, residency).text;
    const m1nr = mapMnM1NrFields(input, mn, result, residency).text;
    const m1Line12 = Number(m1[MN_M1_FIELDS.afterAmt]);
    const m1Line13 = Number(m1[MN_M1_FIELDS.apportionedTax]);
    const m1nrLine31 = Number(m1nr[MN_M1NR_FIELDS.formM1Line12]);
    const m1nrLine32 = Number(m1nr[MN_M1NR_FIELDS.apportionedTax]);
    expect(m1Line12).toBe(m1nrLine31);
    expect(m1Line13).toBe(m1nrLine32);
    expect(m1Line12).toBeGreaterThan(m1Line13);
    expect(m1Line13).toBe(Math.round((mn.lines.find((row) => row.line === "M1NR 32")?.amountCents ?? 0) / 100));
  });

  it("UT TC-40B Line 39 ratio equals Line 38 Col A divided by Line 38 Col B to 4 decimals and Line 41 matches apportioned tax", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      primary: { firstName: "Pat", lastName: "Filer", ssn: "123-45-6789", birthDate: "1985-05-01" },
      address: { street: "100 State St", city: "Salt Lake City", state: "UT", zip: "84111" },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Wasatch Co",
          box1WagesCents: 10_000_000,
          box2FedWithheldCents: 1_500_000,
          state: "UT",
          box16StateWagesCents: 3_750_000,
          box17StateWithheldCents: 160_000,
        },
      ],
      state: "UT",
      partYearStates: [
        { state: "UT", residency: "part_year", startDate: "2025-08-15", endDate: "2025-12-31", stateSourceIncomeCents: 3_750_000 },
      ],
    });
    const result = calculateReturn(input);
    const ut = onlyState(result, "UT");
    const residency = input.partYearStates?.[0];
    const tc40b = mapUtTc40BFields(input, ut, result, residency).text;
    const colA = Number(tc40b[UT_TC40B_FIELDS.agiA]);
    const colB = Number(tc40b[UT_TC40B_FIELDS.agiB]);
    expect(colB).toBeGreaterThan(colA);
    const expectedRatio = (colA / colB).toFixed(4);
    expect(tc40b[UT_TC40B_FIELDS.ratio]).toBe(expectedRatio);
    expect(Number(tc40b[UT_TC40B_FIELDS.line40])).toBe(Math.round((ut.lines.find((row) => row.line === "Full")?.amountCents ?? 0) / 100));
    expect(Number(tc40b[UT_TC40B_FIELDS.line41])).toBe(Math.round(ut.totalTaxCents / 100));
  });

  test("strictly reconciles resident MN Form M1 with M1MT AMT and M1M-1 municipal interest", async () => {
    const mnM1Template = new Uint8Array(readFileSync("assets/forms/2025/states/mn_m1.pdf"));
    const amtInput = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      primary: { firstName: "Pat", lastName: "Filer", ssn: "123-45-6789", birthDate: "1985-05-01" },
      address: { street: "100 Nicollet Mall", city: "Minneapolis", state: "MN", zip: "55401" },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "North Star Co",
          box1WagesCents: 15_000_000,
          box2FedWithheldCents: 3_000_000,
          state: "MN",
          box16StateWagesCents: 15_000_000,
          box17StateWithheldCents: 1_000_000,
        },
      ],
      isoBargainElementCents: 30_000_000,
      state: "MN",
    });
    const amtResult = calculateReturn(amtInput);
    const amtState = onlyState(amtResult, "MN");
    const amtLine = amtState.lines.find((row) => row.line === "M1MT")?.amountCents ?? 0;
    expect(amtLine).toBeGreaterThan(0);
    const amtPlan = planStatePdfExports(amtInput, amtResult).find((plan) => plan.code === "MN");
    if (!amtPlan) throw new Error("Missing MN AMT plan");
    const amtFilled = await fillStatePlanSpecs(
      amtPlan,
      amtInput,
      amtResult,
      { mn_m1: mnM1Template },
      { includeForms: false, flatten: false, strict: true },
    );
    const amtText = amtFilled.entries[0]?.readback.text ?? {};
    expect(Number(amtText[MN_M1_FIELDS.amt])).toBe(Math.round(amtLine / 100));
    expect(Number(amtText[MN_M1_FIELDS.tax]) + Number(amtText[MN_M1_FIELDS.amt])).toBe(Number(amtText[MN_M1_FIELDS.afterAmt]));
    expect(amtText[MN_M1_FIELDS.apportionedTax]).toBe(amtText[MN_M1_FIELDS.afterAmt]);
    expect(Number(amtText[MN_M1_FIELDS.totalTax])).toBe(Math.round(amtState.totalTaxCents / 100));
    expect(Number(amtText[MN_M1_FIELDS.totalTax]) - Number(amtText[MN_M1_FIELDS.totalPayments])).toBe(
      Number(amtText[MN_M1_FIELDS.amountOwed]),
    );

    const muniInput = TaxReturnInputSchema.parse({
      ...amtInput,
      isoBargainElementCents: 0,
      form1099Ints: [
        { id: "i1", payer: "NY Bond Fund", box1InterestCents: 0, box8TaxExemptInterestCents: 2_000_000, bondIssuerState: "NY" },
      ],
    });
    const muniResult = calculateReturn(muniInput);
    const muniState = onlyState(muniResult, "MN");
    const m1m1Line = muniState.lines.find((row) => row.line === "M1M-1")?.amountCents ?? 0;
    expect(m1m1Line).toBe(2_000_000);
    const muniPlan = planStatePdfExports(muniInput, muniResult).find((plan) => plan.code === "MN");
    if (!muniPlan) throw new Error("Missing MN M1M-1 plan");
    const muniFilled = await fillStatePlanSpecs(
      muniPlan,
      muniInput,
      muniResult,
      { mn_m1: mnM1Template },
      { includeForms: false, flatten: false, strict: true },
    );
    const muniText = muniFilled.entries[0]?.readback.text ?? {};
    expect(Number(muniText[MN_M1_FIELDS.additions])).toBe(20_000);
    expect(Number(muniText[MN_M1_FIELDS.fedAgi]) + Number(muniText[MN_M1_FIELDS.additions])).toBe(
      Number(muniText[MN_M1_FIELDS.afterAdditions]),
    );
    expect(Number(muniText[MN_M1_FIELDS.afterAdditions]) - Number(muniText[MN_M1_FIELDS.totalSubtractions])).toBe(
      Number(muniText[MN_M1_FIELDS.taxableIncome]),
    );
  });

  test("strictly reconciles part-year MN Form M1 and Schedule M1NR with apportioned M1MT and NIIT surtax", async () => {
    const mnM1Template = new Uint8Array(readFileSync("assets/forms/2025/states/mn_m1.pdf"));
    const mnM1NrTemplate = new Uint8Array(readFileSync("assets/forms/2025/states/mn_m1nr.pdf"));
    const templates = { mn_m1: mnM1Template, mn_m1nr: mnM1NrTemplate };

    for (const withSurtax of [false, true]) {
      const input = TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "wholeDollar",
        primary: { firstName: "Pat", lastName: "Filer", ssn: "123-45-6789", birthDate: "1985-05-01" },
        address: { street: "100 Nicollet Mall", city: "Minneapolis", state: "MN", zip: "55401" },
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "North Star Co",
            box1WagesCents: 15_000_000,
            box2FedWithheldCents: 3_000_000,
            state: "MN",
            box16StateWagesCents: 7_500_000,
            box17StateWithheldCents: 600_000,
          },
        ],
        ...(withSurtax ? { form1099Ints: [{ id: "niit1", payer: "Big Bank", box1InterestCents: 120_000_000 }] } : {}),
        isoBargainElementCents: withSurtax ? 150_000_000 : 40_000_000,
        state: "MN",
        partYearStates: [
          {
            state: "MN",
            residency: "part_year",
            startDate: "2025-07-01",
            endDate: "2025-12-31",
            stateSourceIncomeCents: withSurtax ? 67_500_000 : 7_500_000,
          },
        ],
      });
      const result = calculateReturn(input);
      const mn = onlyState(result, "MN");
      const m1nr32 = mn.lines.find((row) => row.line === "M1NR 32")?.amountCents ?? 0;
      const m1mt = mn.lines.find((row) => row.line === "M1MT")?.amountCents ?? 0;
      const m1ni12 = mn.lines.find((row) => row.line === "M1NI 12")?.amountCents ?? 0;
      expect(m1mt).toBeGreaterThan(0);
      if (withSurtax) expect(m1ni12).toBeGreaterThan(0);
      const plan = planStatePdfExports(input, result).find((p) => p.code === "MN");
      if (!plan) throw new Error("Missing MN PY plan");
      const filled = await fillStatePlanSpecs(plan, input, result, templates, { includeForms: false, flatten: false, strict: true });
      const m1Text = filled.entries.find((e) => e.key === "mn_m1")?.readback.text ?? {};
      const nrText = filled.entries.find((e) => e.key === "mn_m1nr")?.readback.text ?? {};
      expect(Number(m1Text[MN_M1_FIELDS.amt])).toBeGreaterThan(0);
      expect(Number(m1Text[MN_M1_FIELDS.tax]) + Number(m1Text[MN_M1_FIELDS.amt])).toBe(Number(m1Text[MN_M1_FIELDS.afterAmt]));
      expect(m1Text[MN_M1_FIELDS.afterAmt]).toBe(nrText[MN_M1NR_FIELDS.formM1Line12]);
      expect(m1Text[MN_M1_FIELDS.apportionedTax]).toBe(nrText[MN_M1NR_FIELDS.apportionedTax]);
      expect(Number(nrText[MN_M1NR_FIELDS.apportionedTax])).toBe(Math.round((m1nr32 + m1mt) / 100));
      expect(Number(m1Text[MN_M1_FIELDS.apportionedTax]) + Number(m1Text[MN_M1_FIELDS.otherTaxes])).toBe(
        Number(m1Text[MN_M1_FIELDS.taxBeforeCredits]),
      );
    }
  });

  test("handles zero-ratio/below-minimum MN nonresident and PY/NR M1M-1 + M1NR 26 subtraction identity", async () => {
    const mnM1Template = new Uint8Array(readFileSync("assets/forms/2025/states/mn_m1.pdf"));
    const mnM1NrTemplate = new Uint8Array(readFileSync("assets/forms/2025/states/mn_m1nr.pdf"));
    const nrInput = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      primary: { firstName: "Pat", lastName: "Filer", ssn: "123-45-6789", birthDate: "1985-05-01" },
      address: { street: "100 Main St", city: "Madison", state: "WI", zip: "53703" },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Midwest Co",
          box1WagesCents: 15_000_000,
          box2FedWithheldCents: 2_500_000,
          state: "WI",
          box16StateWagesCents: 15_000_000,
          box17StateWithheldCents: 800_000,
        },
      ],
      isoBargainElementCents: 30_000_000,
      state: "WI",
      partYearStates: [
        { state: "WI", residency: "full_year" },
        { state: "MN", residency: "nonresident", stateSourceIncomeCents: 500_000 },
      ],
    });
    const nrResult = calculateReturn(nrInput);
    const nrPlan = planStatePdfExports(nrInput, nrResult).find((p) => p.code === "MN");
    if (!nrPlan) throw new Error("Missing MN NR plan");
    const nrFilled = await fillStatePlanSpecs(
      nrPlan,
      nrInput,
      nrResult,
      { mn_m1: mnM1Template, mn_m1nr: mnM1NrTemplate },
      { includeForms: false, flatten: false, strict: true },
    );
    const nrM1 = nrFilled.entries.find((e) => e.key === "mn_m1")?.readback.text ?? {};
    const nrSch = nrFilled.entries.find((e) => e.key === "mn_m1nr")?.readback.text ?? {};
    expect(Number(nrM1[MN_M1_FIELDS.amt])).toBeGreaterThan(0);
    expect(Number(nrM1[MN_M1_FIELDS.tax]) + Number(nrM1[MN_M1_FIELDS.amt])).toBe(Number(nrM1[MN_M1_FIELDS.afterAmt]));
    expect(nrSch[MN_M1NR_FIELDS.formM1Line12]).toBe(nrM1[MN_M1_FIELDS.afterAmt]);
    expect(nrSch[MN_M1NR_FIELDS.mnAgi]).toBe("0");
    expect(nrSch[MN_M1NR_FIELDS.apportionedTax]).toBe("0");

    const py = TaxReturnInputSchema.parse({
      ...nrInput,
      partYearStates: [{ state: "MN", residency: "part_year", startDate: "2025-07-01", endDate: "2025-12-31", apportionmentRatio: 0.5 }],
      form1099Ints: [{ id: "bond", payer: "NY", box1InterestCents: 0, box8TaxExemptInterestCents: 1_000_000, bondIssuerState: "NY" }],
    });
    const result = calculateReturn(py);
    const plan = planStatePdfExports(py, result).find((p) => p.code === "MN");
    if (!plan) throw new Error("Missing MN bond plan");
    const filled = await fillStatePlanSpecs(
      plan,
      py,
      result,
      {
        mn_m1: new Uint8Array(readFileSync("assets/forms/2025/states/mn_m1.pdf")),
        mn_m1nr: new Uint8Array(readFileSync("assets/forms/2025/states/mn_m1nr.pdf")),
      },
      { includeForms: false, flatten: false, strict: true },
    );
    const main = filled.entries.find((e) => e.key === "mn_m1")?.readback.text ?? {};
    const schedule = filled.entries.find((e) => e.key === "mn_m1nr")?.readback.text ?? {};
    expect(main.m1line2).toBe("10000");
    expect(schedule.M1NRline9a).toBe("10000");
    expect(schedule.M1NRline9b).toBe("5000");
    expect(Number(schedule.M1NRline15a) - Number(schedule.M1NRline27a)).toBe(Number(schedule.M1NRline29));
  });
});
