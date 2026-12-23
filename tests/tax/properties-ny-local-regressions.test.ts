import { describe, expect, it } from "vitest";
import { d, sumSafeCents } from "../../src/tax/core/index.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { buildStateLines } from "../../src/tax/provenance/line-provenance-state.js";

function w2(wagesDollars: number, extra: Partial<NonNullable<TaxReturnInputDraft["w2s"]>[number]> = {}) {
  return {
    id: "w-1",
    owner: "primary" as const,
    employer: "Synthetic NY Employer",
    state: "NY",
    box1WagesCents: d(wagesDollars),
    box2FedWithheldCents: 0,
    box17StateWithheldCents: 0,
    ...extra,
  };
}

function runNy(overrides: Partial<TaxReturnInputDraft>) {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "NY",
    roundingMode: "wholeDollar",
    w2s: [],
    ...overrides,
  });
  const result = calculateReturn(input);
  const line = (num: string) => result.state.lines.find((row) => row.line === num)?.amountCents;
  return { input, result, line };
}

describe("NY local tax regressions", () => {
  it("property: NYC school fixed credit subtracts federally taxable IRA distributions when Box 2a is omitted", () => {
    const { result, line } = runNy({
      filingStatus: "single",
      w2s: [w2(240_000)],
      form1099Rs: [
        {
          id: "r-1",
          payer: "IRA Custodian",
          box1GrossDistributionCents: d(30_000),
          box4FedWithheldCents: 0,
          box7DistributionCode: "7",
          iraSepSimple: true,
        },
      ],
      nyLocalResidency: { nycFullYearResident: true },
    });
    expect(result.invariants).toEqual([]);
    expect(line("69")).toBe(d(63));
  });

  it("property: Yonkers surcharge is 16.75% of post-OSTC net NYS tax for a full-year NY resident with NJ nonresident income", () => {
    const { result, line } = runNy({
      filingStatus: "single",
      w2s: [w2(80_000, { box17StateWithheldCents: d(2_000) })],
      partYearStates: [
        { state: "NY", residency: "full_year", doubleTaxedIncomeCents: d(30_000) },
        { state: "NJ", residency: "nonresident", apportionmentRatio: 0.5, stateSourceIncomeCents: d(40_000) },
      ],
      nyLocalResidency: { yonkersFullYearResident: true },
    });
    expect(result.invariants).toEqual([]);
    const nyRow = result.stateReturns?.find((row) => row.code === "NY");
    const ostcCents = nyRow?.otherStateTaxCreditCents ?? 0;
    expect(ostcCents).toBeGreaterThan(0);
    const preOstcBaseCents = Math.max(
      0,
      sumSafeCents([line("46") ?? 0, -(line("63") ?? 0), -(line("64") ?? 0), -(line("65") ?? 0), -(line("68") ?? 0)]),
    );
    const postOstcBaseCents = Math.max(0, sumSafeCents([preOstcBaseCents, -ostcCents]));
    const expectedYonkersCents = Math.floor((postOstcBaseCents * 1_675 + 500_000) / 1_000_000) * 100;
    const preOstcYonkersCents = Math.floor((preOstcBaseCents * 1_675 + 500_000) / 1_000_000) * 100;
    expect(expectedYonkersCents).toBeLessThan(preOstcYonkersCents);
    expect(line("55")).toBe(expectedYonkersCents);
    expect(line("58")).toBe(expectedYonkersCents);
    expect(result.state.refundCents - result.state.amountOwedCents).toBe((line("76") ?? 0) - result.state.totalTaxCents);
  });

  it("NYC local withholding is included in state payments provenance", () => {
    const { input, result, line } = runNy({
      filingStatus: "single",
      w2s: [w2(50_000, { box17StateWithheldCents: d(1_000), box19NycWithheldCents: d(2_000) })],
      nyLocalResidency: { nycFullYearResident: true },
    });
    expect(result.invariants).toEqual([]);
    expect(result.state.localWithholdingCents).toBe(d(2_000));
    const payments = buildStateLines(input, result).NY?.find((row) => row.line === "payments");
    expect(payments?.line).toBe("payments");
    expect(payments?.amountCents).toBe(sumSafeCents([result.state.totalTaxCents, result.state.refundCents, -result.state.amountOwedCents]));
    expect(payments?.amountCents).toBe(line("76"));
    expect(payments?.steps.at(-1)?.amountCents).toBe(payments?.amountCents);
    expect(payments?.steps.some((step) => step.id.includes("local-withholding"))).toBe(true);
  });

  it("property: Form IT-203 part-year Yonkers surcharge allocates worldwide base tax once", () => {
    const { result } = runNy({
      filingStatus: "single",
      w2s: [w2(200_000, { box16StateWagesCents: d(100_000) })],
      partYearStates: [{ state: "NY", residency: "part_year", stateSourceIncomeCents: d(100_000) }],
      nyLocalResidency: { yonkersPartYearResident: true, yonkersMonthsResident: 6 },
    });
    expect(result.invariants).toEqual([]);
    const ny = result.stateReturns?.find((row) => row.code === "NY");
    const line46 = ny?.lines.find((row) => row.line === "46")?.amountCents ?? 0;
    const yonkers = ny?.lines.find((row) => row.line === "360.1-yonkers")?.amountCents ?? 0;
    expect(line46).toBeGreaterThan(0);
    expect(yonkers).toBe(d(965));
    expect(yonkers).toBe(Math.round((line46 * 1_675) / 1_000_000) * 100);

    const override = runNy({
      filingStatus: "single",
      w2s: [w2(200_000, { box16StateWagesCents: d(100_000) })],
      partYearStates: [{ state: "NY", residency: "part_year", stateSourceIncomeCents: d(100_000) }],
      nyLocalResidency: { yonkersPartYearResident: true, yonkersMonthsResident: 6, yonkersPartYearNetStateTaxCents: d(4_000) },
    });
    const nyOverride = override.result.stateReturns?.find((row) => row.code === "NY");
    expect(nyOverride?.lines.find((row) => row.line === "360.1-yonkers")?.amountCents).toBe(d(670));
  });

  it("property: part-year NY and Yonkers filer with CDCC and IT-112-R OSTC uses consistent pre-OSTC and post-OSTC base", () => {
    const baseInput: Partial<TaxReturnInputDraft> = {
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [
        w2(100_000, { id: "w-1", state: "NY", box16StateWagesCents: d(100_000) }),
        w2(100_000, { id: "w-2", state: "NJ", box16StateWagesCents: d(100_000) }),
      ],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        dependents: [{ age: 6, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
      dependentCareExpensesCents: d(3_000),
      dependentCareQualifyingPersons: 1,
      nyLocalResidency: { yonkersPartYearResident: true, yonkersMonthsResident: 6, yonkersIncomePercentageBps: 2500 },
    };
    const noOstc = runNy({ ...baseInput, partYearStates: [{ state: "NY", residency: "part_year", stateSourceIncomeCents: d(120_000) }] });
    const withOstc = runNy({
      ...baseInput,
      partYearStates: [
        { state: "NY", residency: "part_year", stateSourceIncomeCents: d(120_000) },
        { state: "NJ", residency: "nonresident", stateSourceIncomeCents: d(100_000) },
      ],
    });
    expect(noOstc.result.invariants).toEqual([]);
    expect(withOstc.result.invariants).toEqual([]);
    const nyPre = noOstc.result.stateReturns?.find((row) => row.code === "NY");
    const nyPost = withOstc.result.stateReturns?.find((row) => row.code === "NY");
    const baseTax = nyPre?.lines.find((row) => row.line === "44")?.amountCents ?? 0;
    const preYonkers = nyPre?.lines.find((row) => row.line === "360.1-yonkers")?.amountCents ?? 0;
    const postYonkers = nyPost?.lines.find((row) => row.line === "360.1-yonkers")?.amountCents ?? 0;
    const ostc = nyPost?.otherStateTaxCreditCents ?? 0;
    expect(ostc).toBeGreaterThan(0);
    expect(preYonkers).toBe(Math.round((Math.round(baseTax / 4) * 1_675) / 10_000));
    expect(postYonkers).toBe(Math.round((Math.round(Math.max(0, baseTax - ostc) / 4) * 1_675) / 10_000));
    expect(nyPost?.yonkersOstcAdjustmentCents).toBe(preYonkers - postYonkers);
  });

  it("property: full-year NY resident with part-year Yonkers residency keeps month proration before and after OSTC", () => {
    const noOstc = runNy({
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2(120_000)],
      nyLocalResidency: { yonkersPartYearResident: true, yonkersMonthsResident: 6 },
    });
    expect(noOstc.result.invariants).toEqual([]);
    const line46 = noOstc.line("46") ?? 0;
    expect(noOstc.line("55")).toBe(Math.round((Math.round((line46 * 6) / 12) * 1_675) / 10_000));

    const withOstc = runNy({
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2(120_000)],
      partYearStates: [
        { state: "NY", residency: "full_year", doubleTaxedIncomeCents: d(40_000) },
        { state: "NJ", residency: "nonresident", stateSourceIncomeCents: d(40_000) },
      ],
      nyLocalResidency: { yonkersPartYearResident: true, yonkersMonthsResident: 6 },
    });
    expect(withOstc.result.invariants).toEqual([]);
    const nyRow = withOstc.result.stateReturns?.find((row) => row.code === "NY");
    const ostc = nyRow?.otherStateTaxCreditCents ?? 0;
    expect(ostc).toBeGreaterThan(0);
    const expectedPostYonkers = Math.round((Math.round((Math.max(0, line46 - ostc) * 6) / 12) * 1_675) / 10_000);
    expect(withOstc.line("55")).toBe(expectedPostYonkers);
  });

  it("property: part-year NYC school tax prorates only fixed credit and applies rate reduction directly to part-year NYC taxable income", () => {
    const highIncome = runNy({
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2(420_000)],
      nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 3, nycPartYearTaxableIncomeCents: d(400_000) },
    });
    expect(highIncome.result.invariants).toEqual([]);
    expect(highIncome.line("69")).toBeUndefined();
    const expectedRateReduction = d(21) + Math.round(((d(400_000) - d(12_000)) * 2_280) / 1_000_000);
    expect(highIncome.line("69a")).toBe(expectedRateReduction);

    const eligibleFixed = runNy({
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2(200_000)],
      nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 3, nycPartYearTaxableIncomeCents: d(100_000) },
    });
    expect(eligibleFixed.result.invariants).toEqual([]);
    expect(eligibleFixed.line("69")).toBe(d(16));
    expect(eligibleFixed.line("69a")).toBe(d(21) + Math.round(((d(100_000) - d(12_000)) * 2_280) / 1_000_000));
  });
});
