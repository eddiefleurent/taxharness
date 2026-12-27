import { describe, expect, it } from "vitest";
import { OH_IT1040_FIELDS } from "../../../src/export/states/il-pa-oh-ga-mi-field-maps.js";
import { OH_ITNRC_FIELDS } from "../../../src/export/states/pynr-oh-ga-mi-dc-field-maps.js";
import { planStatePdfExports, reconcileStateReadback } from "../../../src/export/states/state-acroform-registry.js";
import { type StateResidency, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { runProperty } from "../../helpers/property-harness.js";

const wage = (dollars: number) => ({
  id: "w",
  owner: "primary" as const,
  employer: "Synthetic Employer",
  state: "OH",
  box1WagesCents: dollars * 100,
  box2FedWithheldCents: 0,
});

const sCorporation = (dollars: number) => ({
  k1s: [{ id: "k", entityType: "S" as const, entityName: "Synthetic S", nonpassiveIncomeCents: dollars * 100 }],
});

function ohio(extra: Partial<TaxReturnInputDraft>, entry?: Omit<StateResidency, "state" | "residency">) {
  const draft = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "OH",
    ...extra,
    ...(entry ? { partYearStates: [{ state: "OH", residency: "nonresident", ...entry }] } : {}),
  });
  const result = calculateReturn(draft);
  expect(result.invariants).toEqual([]);
  const row = result.stateReturns?.find((candidate) => candidate.code === "OH") ?? result.state;
  return { draft, result, row, taxDollars: row.totalTaxCents / 100 };
}

function exported(run: ReturnType<typeof ohio>) {
  const plan = planStatePdfExports(run.draft, run.result).find((entry) => entry.code === "OH");
  if (!plan) throw new Error("Missing Ohio PDF plan");
  return plan.specs.map((spec) => {
    const mapped = spec.mapFields(run.draft, run.row, run.result, plan.residency);
    reconcileStateReadback(spec, mapped, run.draft, run.row, run.result, plan.residency);
    return mapped;
  });
}

const nonbusinessTax2025 = (taxable: number): number =>
  taxable <= 26_050 ? 0 : taxable <= 100_000 ? 342 + (taxable - 26_050) * 0.0275 : 2_394.32 + (taxable - 100_000) * 0.03125;

describe("Ohio Schedule IT NRC with business income", () => {
  const income = { w2s: [wage(50_000)], ...sCorporation(100_000), ohioScheduleEBusinessCents: 10_000_000 };

  it("taxes $50,000 of Ohio wages in full when $100,000 of business income is earned elsewhere", () => {
    const run = ohio(income, { stateSourceIncomeCents: 5_000_000, ohioApportionedBusinessIncomeCents: 0 });
    expect(run.taxDollars).toBe(948);
    expect(run.row.warnings.some((warning) => warning.code === "OH_BUSINESS_SOURCE_REVIEW")).toBe(false);
  });

  it("charges nothing when the only Ohio income is $100,000 of fully deducted business income", () => {
    const run = ohio(income, { stateSourceIncomeCents: 10_000_000, ohioApportionedBusinessIncomeCents: 10_000_000 });
    expect(run.taxDollars).toBe(0);
  });

  it("keeps the income share and asks for the business split when it is not entered", () => {
    const run = ohio(income, { stateSourceIncomeCents: 7_500_000 });
    expect(run.taxDollars).toBe(474);
    expect(run.row.warnings.some((warning) => warning.code === "OH_BUSINESS_SOURCE_REVIEW")).toBe(true);
  });

  it("property: the credit follows IT NRC lines 16 to 20 and the exported schedule shows the same lines", () => {
    runProperty({
      name: "OH_IT_NRC_BUSINESS_INCOME",
      runs: 60,
      baseSeed: 0x4f48_0801,
      generate: (rng) => {
        const business = rng.int(0, 600_000);
        return { wages: rng.int(30_000, 200_000), business, ohioBusiness: rng.int(-40_000, business), ohioWageShare: rng.int(0, 100) };
      },
      check: ({ wages, business, ohioBusiness, ohioWageShare }) => {
        const ohioWages = Math.max(40_000, Math.round((wages * ohioWageShare) / 100));
        const totalWages = Math.max(wages, ohioWages);
        const run = ohio(
          { w2s: [wage(totalWages)], ...sCorporation(business), ohioScheduleEBusinessCents: business * 100 },
          { stateSourceIncomeCents: (ohioWages + ohioBusiness) * 100, ohioApportionedBusinessIncomeCents: ohioBusiness * 100 },
        );
        const income = totalWages + business;
        const deduction = Math.min(business, 250_000);
        const line16 = income - deduction;
        const exemption = income <= 40_000 ? 2_400 : income <= 80_000 ? 2_150 : income < 750_000 ? 1_900 : 0;
        const taxable = line16 - exemption;
        const taxableBusiness = Math.min(taxable, business - deduction);
        const tax = nonbusinessTax2025(taxable - taxableBusiness) + taxableBusiness * 0.03;
        const line5 = ohioBusiness <= 0 ? ohioBusiness : Math.max(0, ohioBusiness - deduction);
        const line17 = Math.max(0, ohioWages + line5);
        const line19 = Math.floor((Math.max(0, line16 - line17) * 10_000) / line16) / 10_000;
        expect(Math.abs(run.taxDollars - tax * (1 - line19))).toBeLessThanOrEqual(2);
        const [main, nrc] = exported(run);
        expect(nrc?.text[OH_ITNRC_FIELDS.line5B]).toBe(String(line5));
        expect(nrc?.text[OH_ITNRC_FIELDS.totalOhioAgi]).toBe(String(line16));
        expect(nrc?.text[OH_ITNRC_FIELDS.ohioSourceAgi]).toBe(String(line17));
        expect(Number(nrc?.text[OH_ITNRC_FIELDS.ratio])).toBe(line19);
        expect(main?.text[OH_IT1040_FIELDS.ohioAgi]).toBe(String(line16));
        expect(Number(main?.text.SchedC_L38 ?? 0)).toBe(Number(nrc?.text[OH_ITNRC_FIELDS.nonresidentCredit]));
        expect(Number(main?.text.L8C) - Number(main?.text.L9)).toBe(Number(main?.text.L10));
      },
    });
  });
});

describe("Ohio Schedule of Business Income line 11", () => {
  it("limits the deduction to $80,000 of federal AGI when business income is $100,000", () => {
    const run = ohio({
      ...sCorporation(80_000),
      ohioScheduleEBusinessCents: 10_000_000,
      form1099Ints: [
        { id: "i", payer: "Synthetic Bond Fund", box1InterestCents: 0, box8TaxExemptInterestCents: 3_000_000, bondIssuerState: "CA" },
      ],
    });
    const [main] = exported(run);
    expect([main?.text.SchedITBUS_L10, main?.text.SchedITBUS_L11, main?.text.SchedITBUS_L13]).toEqual(["100000", "80000", "80000"]);
    expect(main?.text.L3).toBe("30000");
    expect(run.taxDollars).toBe(398);
  });
});

describe("Ohio schedules on the IT 1040 PDF", () => {
  it("enters each deduction and credit on its own 2025 line", () => {
    const run = ohio({
      primaryAge: 67,
      w2s: [wage(24_000)],
      form1099Rs: [{ id: "r", payer: "Synthetic Pension", box1GrossDistributionCents: 1_000_000, box2aTaxableAmountCents: 1_000_000 }],
      form1099Ints: [{ id: "i", payer: "Synthetic Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: 100_000 }],
      scheduleA: { medicalExpensesCents: 500_000 },
    });
    const [main] = exported(run);
    const text = main?.text ?? {};
    expect([text.SchedA_L26, text.SchedA_L44, text.SchedA_L47, text.L2B]).toEqual(["1000", "2375", "3375", "3375"]);
    expect([text.SchedC_L2, text.SchedC_L4, text.SchedC_L9, text.SchedC_L10]).toEqual(["200", "50", "20", "270"]);
    expect([text.SchedC_L1, text.SchedC_L37, text.L10]).toEqual(["429", "159", "159"]);
    expect(text.SchedC_L40).toBe(text.L9);
  });

  it("adds the credits in full on Line 40 and stops at zero on Lines 11, 37, and 10 when they exceed the tax", () => {
    const run = ohio({
      primaryAge: 67,
      form1099Rs: [{ id: "r", payer: "Synthetic Pension", box1GrossDistributionCents: 2_000_000, box2aTaxableAmountCents: 2_000_000 }],
    });
    const [main] = exported(run);
    const text = main?.text ?? {};
    expect([text.SchedC_L2, text.SchedC_L4, text.SchedC_L9]).toEqual(["200", "50", "20"]);
    expect([text.SchedC_L10, text.SchedC_L40, text.L9]).toEqual(["270", "270", "270"]);
    expect([text.L8C, text.SchedC_L11, text.SchedC_L37, text.L10]).toEqual(["0", "0", "0", "0"]);
    expect(run.taxDollars).toBe(0);
  });
});
