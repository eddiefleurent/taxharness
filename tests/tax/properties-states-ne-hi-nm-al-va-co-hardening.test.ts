import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/params-years.js";
import type { StateCode, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const w2 = (id: string, owner: "primary" | "spouse", cents: number) => ({
  id,
  owner,
  employer: "Employer",
  box1WagesCents: cents,
  box2FedWithheldCents: 0,
});

const pensionR = (id: string, owner: "primary" | "spouse", cents: number, code = "7", recipientUnderAge59Half?: boolean) => ({
  id,
  payer: "Pension",
  owner,
  box1GrossDistributionCents: cents,
  box2aTaxableAmountCents: cents,
  box7DistributionCode: code,
  iraSepSimple: false,
  ...(recipientUnderAge59Half !== undefined ? { recipientUnderAge59Half } : {}),
});

const scheduleA = (overrides: Partial<NonNullable<TaxReturnInputDraft["scheduleA"]>>) => ({
  stateAndLocalTaxesCents: 0,
  mortgageInterestCents: 0,
  realEstateTaxesCents: 0,
  charitableCashCents: 0,
  charitableNonCashCents: 0,
  medicalExpensesCents: 0,
  otherItemizedCents: 0,
  ...overrides,
});

const childDep = (age: number, extra: Record<string, unknown> = {}) => ({
  age,
  qualifyingChildUnder17: age < 17,
  meetsCitizenshipRequirement: true,
  tin: "work_ssn" as const,
  ...extra,
});

function draft(state: StateCode, taxYear: TaxYear, overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return { state, taxYear, filingStatus: "single", roundingMode: "cents", ...overrides };
}

type Result = ReturnType<typeof calculateReturn>;
const lineOf = (result: Result, line: string) => result.state.lines.find((row) => row.line === line)?.amountCents;
const labelLine = (result: Result, fragment: string) =>
  result.state.lines.find((row) => row.label.toLowerCase().includes(fragment.toLowerCase()))?.amountCents;
const codes = (items: readonly { code: string }[] | undefined) => (items ?? []).map((item) => item.code);
const rowOf = (result: Result) => result.stateReturns?.[0] ?? result.state;

describe("NE Schedule A line 5a add-back is not SALT-capped", () => {
  it("2024: $20,000 state tax paid is added back in full even though the federal SALT cap was $10,000", () => {
    const result = calculateReturn(
      draft("NE", 2024, {
        w2s: [w2("p", "primary", d(200_000))],
        scheduleA: scheduleA({ stateAndLocalTaxesCents: d(20_000), mortgageInterestCents: d(30_000) }),
      }),
    );
    expect(lineOf(result, "3")).toBe(d(20_000));
  });

  it("floors Nebraska itemized deductions at zero before falling back to the standard deduction", () => {
    const result = calculateReturn(
      draft("NE", 2024, {
        w2s: [w2("p", "primary", d(200_000))],
        scheduleA: scheduleA({ stateAndLocalTaxesCents: d(50_000), mortgageInterestCents: d(30_000) }),
      }),
    );
    expect(lineOf(result, "3")).toBe(d(8_350));
  });

  it("property: NE itemized equals mortgage plus capped SALT minus full line 5a, floored at the standard deduction", () => {
    runProperty({
      name: "NE uncapped line 5a add-back",
      runs: 40,
      baseSeed: 0x4e45_5a01,
      generate: (rng) => ({ stateTaxDollars: rng.int(0, 40_000), mortgageDollars: rng.int(12_000, 40_000) }),
      check: ({ stateTaxDollars, mortgageDollars }) => {
        const result = calculateReturn(
          draft("NE", 2024, {
            w2s: [w2("p", "primary", d(200_000))],
            scheduleA: scheduleA({ stateAndLocalTaxesCents: d(stateTaxDollars), mortgageInterestCents: d(mortgageDollars) }),
          }),
        );
        const federalItemized = d(mortgageDollars) + Math.min(d(stateTaxDollars), d(10_000));
        const neItemized = Math.max(0, federalItemized - d(stateTaxDollars));
        expect(lineOf(result, "3")).toBe(Math.max(d(8_350), neItemized));
      },
    });
  });
});

describe("HI disability exemption matrix and part-year CDCC warning", () => {
  const hiWages = (overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft =>
    draft("HI", 2025, { w2s: [w2("p", "primary", d(30_000))], ...overrides });
  const peLine = (result: Result) => result.state.lines.find((row) => row.line === "PE");

  it("single blind filer gets the $7,000 disability exemption in lieu of the $1,144 regular exemption", () => {
    const result = calculateReturn(hiWages({ primaryBlind: true }));
    expect(peLine(result)?.amountCents).toBe(d(7_000));
    expect(peLine(result)?.label).toContain("disability exemption");
  });

  it("dependents do not add to the disability exemption", () => {
    const result = calculateReturn(
      hiWages({ primaryBlind: true, federalDependentCredits: { primaryTin: "work_ssn", dependents: [childDep(8)] } }),
    );
    expect(peLine(result)?.amountCents).toBe(d(7_000));
  });

  it("both spouses blind on a joint return get $14,000", () => {
    const result = calculateReturn(
      hiWages({
        filingStatus: "mfj",
        primaryBlind: true,
        spouseBlind: true,
        spouseAge: 50,
        w2s: [w2("p", "primary", d(30_000)), w2("s", "spouse", d(10_000))],
      }),
    );
    expect(peLine(result)?.amountCents).toBe(d(14_000));
  });

  it("one blind spouse with an under-65 spouse gets $8,144 ($7,000 + $1,144)", () => {
    const result = calculateReturn(
      hiWages({
        filingStatus: "mfj",
        primaryBlind: true,
        spouseAge: 50,
        w2s: [w2("p", "primary", d(30_000)), w2("s", "spouse", d(10_000))],
      }),
    );
    expect(peLine(result)?.amountCents).toBe(d(8_144));
  });

  it("one blind spouse with a 65-or-older spouse gets $9,288 by age or by the obbbDeductions checkbox", () => {
    const byAge = calculateReturn(
      hiWages({
        filingStatus: "mfj",
        primaryBlind: true,
        spouseAge: 70,
        w2s: [w2("p", "primary", d(30_000)), w2("s", "spouse", d(10_000))],
      }),
    );
    expect(peLine(byAge)?.amountCents).toBe(d(9_288));
    const byCheckbox = calculateReturn(
      hiWages({
        filingStatus: "mfj",
        primaryBlind: true,
        obbbDeductions: { spouseAge65OrOlder: true },
        w2s: [w2("p", "primary", d(30_000)), w2("s", "spouse", d(10_000))],
      }),
    );
    expect(peLine(byCheckbox)?.amountCents).toBe(d(9_288));
    const spouseBlindByCheckbox = calculateReturn(
      hiWages({
        filingStatus: "mfj",
        spouseBlind: true,
        obbbDeductions: { primaryAge65OrOlder: true },
        w2s: [w2("p", "primary", d(30_000)), w2("s", "spouse", d(10_000))],
      }),
    );
    expect(peLine(spouseBlindByCheckbox)?.amountCents).toBe(d(9_288));
  });

  it("N-15 prorates the deduction plus disability exemption at a 50% income ratio", () => {
    const result = calculateReturn(
      hiWages({
        primaryBlind: true,
        partYearStates: [{ state: "HI", residency: "part_year", residentDays: 365, apportionmentRatio: 0.5 }],
      }),
    );
    const row = rowOf(result);
    const deduction = row.lines.find((line) => line.label.toLowerCase().includes("prorated hi deductions"));
    expect(deduction?.amountCents).toBe(Math.round((d(4_400) + d(7_000)) / 2));
  });

  it("part-year CDCC claims carry the residency-period expenses warning", () => {
    const result = calculateReturn(
      hiWages({
        dependentCareExpensesCents: d(4_000),
        dependentCareQualifyingPersons: 1,
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [childDep(8)] },
        partYearStates: [{ state: "HI", residency: "part_year", residentDays: 300, apportionmentRatio: 0.8 }],
      }),
    );
    expect((result.state.warnings ?? []).filter((warning) => warning.code === "HI_PART_YEAR_CDCC_RESIDENCY_EXPENSES")).toHaveLength(1);
    expect((rowOf(result).warnings ?? []).filter((warning) => warning.code === "HI_PART_YEAR_CDCC_RESIDENCY_EXPENSES")).toHaveLength(1);
    expect(codes(result.invariants)).not.toContain("HI_PART_YEAR_CDCC_RESIDENCY_EXPENSES");
  });
});

describe("NM centenarian exemption and military retirement warning", () => {
  const centenarianLine = (result: Result) => result.state.lines.find((row) => row.label.toLowerCase().includes("age 100 or older"));

  it("unmarried centenarian exempts 100% of income", () => {
    const result = calculateReturn(draft("NM", 2025, { primaryAge: 100, w2s: [w2("p", "primary", d(20_000))] }));
    expect(centenarianLine(result)?.amountCents).toBe(d(20_000));
    expect(result.state.taxableIncomeCents).toBe(0);
    expect(result.state.totalTaxCents).toBe(0);
  });

  it("age 99 does not qualify and a centenarian claimed as a dependent does not qualify", () => {
    const at99 = calculateReturn(draft("NM", 2025, { primaryAge: 99, w2s: [w2("p", "primary", d(20_000))] }));
    expect(centenarianLine(at99)).toBeUndefined();
    const claimable = calculateReturn(draft("NM", 2025, { primaryAge: 100, primaryClaimable: true, w2s: [w2("p", "primary", d(20_000))] }));
    expect(centenarianLine(claimable)).toBeUndefined();
  });

  it("married centenarian on a joint return exempts half the joint income per centenarian spouse", () => {
    const one = calculateReturn(
      draft("NM", 2025, {
        filingStatus: "mfj",
        primaryAge: 100,
        spouseAge: 70,
        w2s: [w2("p", "primary", d(30_000)), w2("s", "spouse", d(10_000))],
      }),
    );
    expect(centenarianLine(one)?.amountCents).toBe(d(20_000));
    const both = calculateReturn(
      draft("NM", 2025, {
        filingStatus: "mfj",
        primaryAge: 100,
        spouseAge: 101,
        w2s: [w2("p", "primary", d(30_000)), w2("s", "spouse", d(10_000))],
      }),
    );
    expect(centenarianLine(both)?.amountCents).toBe(d(40_000));
    expect(both.state.taxableIncomeCents).toBe(0);
  });

  it("MFS centenarian exempts 100% of the MFS return AGI and line IDs stay distinct", () => {
    const result = calculateReturn(draft("NM", 2025, { filingStatus: "mfs", primaryAge: 100, w2s: [w2("p", "primary", d(20_000))] }));
    expect(centenarianLine(result)?.amountCents).toBe(d(20_000));
    expect(centenarianLine(result)?.line).toBe("ADJ12");
    expect(result.state.lines.filter((row) => row.line === "12")).toHaveLength(1);
    expect(result.state.totalTaxCents).toBe(0);
  });

  it("one-centenarian joint return warns the community split may differ from 50/50; both-centenarian does not", () => {
    const one = calculateReturn(
      draft("NM", 2025, {
        filingStatus: "mfj",
        primaryAge: 100,
        spouseAge: 70,
        w2s: [w2("p", "primary", d(30_000)), w2("s", "spouse", d(10_000))],
      }),
    );
    expect(codes(one.state.warnings)).toContain("NM_CENTENARIAN_COMMUNITY_PROPERTY_REVIEW");
    const both = calculateReturn(
      draft("NM", 2025, {
        filingStatus: "mfj",
        primaryAge: 100,
        spouseAge: 101,
        w2s: [w2("p", "primary", d(30_000)), w2("s", "spouse", d(10_000))],
      }),
    );
    expect(codes(both.state.warnings)).not.toContain("NM_CENTENARIAN_COMMUNITY_PROPERTY_REVIEW");
  });

  it("centenarians do not also claim the age-65 exemption", () => {
    const result = calculateReturn(draft("NM", 2025, { primaryAge: 100, w2s: [w2("p", "primary", d(10_000))] }));
    expect(result.state.lines.find((row) => row.line === "15")).toBeUndefined();
  });

  it("retirement income in 2025 carries the $30,000 military retirement review warning", () => {
    const result = calculateReturn(draft("NM", 2025, { primaryAge: 55, form1099Rs: [pensionR("r", "primary", d(20_000))] }));
    expect(codes(result.state.warnings)).toContain("NM_MILITARY_RETIREMENT_REVIEW");
    const wagesOnly = calculateReturn(draft("NM", 2025, { w2s: [w2("p", "primary", d(20_000))] }));
    expect(codes(wagesOnly.state.warnings)).not.toContain("NM_MILITARY_RETIREMENT_REVIEW");
  });

  it("retirement income in 2024 carries the military retirement review warning", () => {
    const result = calculateReturn(draft("NM", 2024, { primaryAge: 55, form1099Rs: [pensionR("r", "primary", d(20_000))] }));
    expect(codes(result.state.warnings)).toContain("NM_MILITARY_RETIREMENT_REVIEW");
  });
});

describe("AL part-year itemized proration", () => {
  const interestAl = (overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft =>
    draft("AL", 2025, {
      form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: d(60_000), box3UsTreasuryInterestCents: 0 }],
      scheduleA: scheduleA({ mortgageInterestCents: d(15_000), charitableCashCents: d(5_000) }),
      ...overrides,
    });
  const proratedDeduction = (row: Result["state"]) =>
    row.lines.find((line) => line.label.toLowerCase().includes("prorated al deductions"))?.amountCents;

  it("part-year itemizer prorates itemized deductions and the federal tax deduction but keeps the full exemption", () => {
    const result = calculateReturn(interestAl({ partYearStates: [{ state: "AL", residency: "part_year", apportionmentRatio: 0.5 }] }));
    const fedTax = result.federal.incomeTaxCents;
    expect(proratedDeduction(rowOf(result))).toBe(d(1_500) + Math.round((d(20_000) + fedTax) / 2));
  });

  it("part-year standard-deduction filer keeps the full standard deduction and exemption", () => {
    const resident = calculateReturn(interestAl({ scheduleA: undefined }));
    const result = calculateReturn(
      interestAl({ scheduleA: undefined, partYearStates: [{ state: "AL", residency: "part_year", apportionmentRatio: 0.5 }] }),
    );
    const fedTax = result.federal.incomeTaxCents;
    const residentDeduction = resident.state.lines.find((line) => line.line === "3")?.amountCents ?? 0;
    expect(proratedDeduction(rowOf(result))).toBe(residentDeduction + d(1_500) + Math.round(fedTax / 2));
  });

  it("nonresident prorates the whole deduction and exemption", () => {
    const result = calculateReturn(interestAl({ partYearStates: [{ state: "AL", residency: "nonresident", apportionmentRatio: 0.5 }] }));
    const fedTax = result.federal.incomeTaxCents;
    expect(proratedDeduction(rowOf(result))).toBe(Math.round((d(20_000) + d(1_500) + fedTax) / 2));
  });
});

describe("VA Form 760PY nonrefundable credit election", () => {
  const vaPartYear = (overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft =>
    draft("VA", 2025, {
      roundingMode: "wholeDollar",
      primaryBlind: true,
      w2s: [w2("p", "primary", d(14_000))],
      earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [childDep(6)] },
      partYearStates: [{ state: "VA", residency: "part_year", residentDays: 365, stateSourceIncomeCents: d(14_000) }],
      ...overrides,
    });

  it("blind part-year filer elects the 20% EITC, forfeiting the blind exemption, up to the tax and never refunded", () => {
    const result = calculateReturn(vaPartYear());
    const row = rowOf(result);
    expect(row.formName).toBe("Form 760PY");
    expect(result.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
    const credit = row.lines.find((line) => line.line === "23")?.amountCents ?? 0;
    expect(credit).toBeGreaterThan(0);
    expect(credit).toBeLessThanOrEqual(Math.round((result.federal.earnedIncomeCreditCents * 20) / 100) + 100);
    expect(row.lines.find((line) => line.line === "13")?.amountCents).toBe(d(1_860));
    expect(row.totalTaxCents).toBe(0);
    expect(credit).toBe(row.lines.find((line) => line.line === "18")?.amountCents);
    expect(row.refundableCreditsCents ?? 0).toBe(0);
    expect(row.refundCents).toBe(0);
  });

  it("part-year filer without a federal EITC or poverty-level income gets no Line 23 credit", () => {
    const result = calculateReturn(
      draft("VA", 2025, {
        roundingMode: "wholeDollar",
        w2s: [w2("p", "primary", d(40_000))],
        partYearStates: [{ state: "VA", residency: "part_year", residentDays: 365, stateSourceIncomeCents: d(40_000) }],
      }),
    );
    const row = rowOf(result);
    expect(row.lines.find((line) => line.line === "23")).toBeUndefined();
    expect(row.totalTaxCents).toBeGreaterThan(0);
  });
});

describe("CO state income tax addback and 2026 CTC boundaries", () => {
  it("adds back state income tax in capped SALT when itemized deductions exceed the standard deduction", () => {
    const result = calculateReturn(
      draft("CO", 2025, {
        w2s: [w2("p", "primary", d(100_000))],
        scheduleA: scheduleA({
          stateAndLocalTaxesCents: d(8_000),
          realEstateTaxesCents: d(4_000),
          mortgageInterestCents: d(20_000),
          charitableCashCents: d(2_000),
        }),
      }),
    );
    expect(labelLine(result, "state income tax addback")).toBe(d(8_000));
  });

  it("when the SALT cap binds, only the state-income-tax portion of the capped amount is added back", () => {
    const result = calculateReturn(
      draft("CO", 2025, {
        w2s: [w2("p", "primary", d(150_000))],
        scheduleA: scheduleA({ stateAndLocalTaxesCents: d(30_000), realEstateTaxesCents: d(20_000), mortgageInterestCents: d(30_000) }),
      }),
    );
    expect(labelLine(result, "state income tax addback")).toBe(d(20_000));
  });

  it("caps the addback at the excess of itemized deductions over the $15,750 single standard deduction", () => {
    const result = calculateReturn(
      draft("CO", 2025, {
        w2s: [w2("p", "primary", d(100_000))],
        scheduleA: scheduleA({ stateAndLocalTaxesCents: d(8_000), mortgageInterestCents: d(14_000) }),
      }),
    );
    expect(labelLine(result, "state income tax addback")).toBe(d(22_000) - d(15_750));
  });

  it("no addback when the federal sales-tax election was used or the standard deduction was taken", () => {
    const salesElected = calculateReturn(
      draft("CO", 2025, {
        w2s: [w2("p", "primary", d(100_000))],
        scheduleA: scheduleA({
          stateAndLocalTaxesCents: d(8_000),
          stateAndLocalGeneralSalesTaxCents: d(9_000),
          mortgageInterestCents: d(20_000),
        }),
      }),
    );
    expect(labelLine(salesElected, "state income tax addback")).toBeUndefined();
    const standard = calculateReturn(
      draft("CO", 2025, { w2s: [w2("p", "primary", d(40_000))], scheduleA: scheduleA({ stateAndLocalTaxesCents: d(8_000) }) }),
    );
    expect(labelLine(standard, "state income tax addback")).toBeUndefined();
  });

  const co2026 = (wagesDollars: number, overrides: Partial<TaxReturnInputDraft> = {}): Result =>
    calculateReturn(
      draft("CO", 2026, {
        w2s: [w2("p", "primary", d(wagesDollars))],
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [childDep(3)] },
        ...overrides,
      }),
    );
  const cn4 = (result: Result) => result.state.lines.find((line) => line.line === "CN 4")?.amountCents ?? 0;

  it("2026 single/MFS bands: $27k/$52k/$79k at $1,200/$600/$200 per child", () => {
    expect(cn4(co2026(27_000))).toBe(d(1_200));
    expect(cn4(co2026(27_001))).toBe(d(600));
    expect(cn4(co2026(52_000))).toBe(d(600));
    expect(cn4(co2026(52_001))).toBe(d(200));
    expect(cn4(co2026(79_000))).toBe(d(200));
    expect(cn4(co2026(79_001))).toBe(0);
  });

  it("2026 joint bands: $37k/$62k/$89k", () => {
    const mfj = (wages: number) => cn4(co2026(wages, { filingStatus: "mfj" }));
    expect(mfj(37_000)).toBe(d(1_200));
    expect(mfj(37_001)).toBe(d(600));
    expect(mfj(62_000)).toBe(d(600));
    expect(mfj(62_001)).toBe(d(200));
    expect(mfj(89_000)).toBe(d(200));
    expect(mfj(89_001)).toBe(0);
    const qss = (wages: number) => cn4(co2026(wages, { filingStatus: "mfj", qualifyingSurvivingSpouse: true }));
    expect(qss(27_000)).toBe(d(1_200));
    expect(qss(27_001)).toBe(d(600));
    expect(qss(52_001)).toBe(d(200));
    expect(qss(79_000)).toBe(d(200));
    expect(qss(79_001)).toBe(0);
    const mfs = (wages: number) => cn4(co2026(wages, { filingStatus: "mfs" }));
    expect(mfs(27_000)).toBe(d(1_200));
    expect(mfs(27_001)).toBe(d(600));
    expect(mfs(30_000)).toBe(d(600));
    expect(mfs(52_000)).toBe(d(600));
    expect(mfs(52_001)).toBe(d(200));
    expect(mfs(79_001)).toBe(0);
  });

  it("part-year residents apportion the CTC and nonresidents get none", () => {
    const partYear = calculateReturn(
      draft("CO", 2026, {
        w2s: [w2("p", "primary", d(27_000))],
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [childDep(3)] },
        partYearStates: [{ state: "CO", residency: "part_year", apportionmentRatio: 0.5 }],
      }),
    );
    const row = rowOf(partYear);
    expect(row.lines.find((line) => line.label.toLowerCase().includes("child tax credits"))?.amountCents).toBe(d(600));
    const nonresident = calculateReturn(
      draft("CO", 2026, {
        w2s: [w2("p", "primary", d(27_000))],
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [childDep(3)] },
        partYearStates: [{ state: "CO", residency: "nonresident", apportionmentRatio: 0.5 }],
      }),
    );
    expect(rowOf(nonresident).refundableCreditsCents ?? 0).toBe(0);
  });
});

describe("MS early distributions and KY Schedule P/MGI/family size", () => {
  it("MS excludes a Distribution Code 1 early distribution at age 60 from the retirement subtraction", () => {
    const early = calculateReturn(draft("MS", 2025, { primaryAge: 60, form1099Rs: [pensionR("r", "primary", d(20_000), "1", true)] }));
    expect(labelLine(early, "retirement income subtraction")).toBeUndefined();
    expect(early.state.totalTaxCents).toBeGreaterThan(0);
    const normal = calculateReturn(draft("MS", 2025, { primaryAge: 60, form1099Rs: [pensionR("r", "primary", d(20_000), "7")] }));
    expect(labelLine(normal, "retirement income subtraction")).toBe(d(20_000));
    expect(normal.state.totalTaxCents).toBe(0);
  });

  it("MS warns an under-60 filer with non-early retirement income but not when the income is an early distribution", () => {
    const under60 = calculateReturn(draft("MS", 2025, { primaryAge: 50, form1099Rs: [pensionR("r", "primary", d(20_000), "7")] }));
    expect(codes(under60.state.warnings)).toContain("MS_UNDER60_RETIREMENT_REVIEW");
    const early = calculateReturn(draft("MS", 2025, { primaryAge: 50, form1099Rs: [pensionR("r", "primary", d(20_000), "1", true)] }));
    expect(codes(early.state.warnings)).not.toContain("MS_UNDER60_RETIREMENT_REVIEW");
  });

  it("KY warns for Schedule P review only when per-taxpayer retirement income exceeds $31,110", () => {
    const overCap = calculateReturn(draft("KY", 2025, { primaryAge: 60, form1099Rs: [pensionR("r", "primary", d(40_000))] }));
    expect(codes(overCap.state.warnings)).toContain("KY_SCHEDULE_P_REVIEW");
    const underCap = calculateReturn(draft("KY", 2025, { primaryAge: 60, form1099Rs: [pensionR("r", "primary", d(20_000))] }));
    expect(codes(underCap.state.warnings)).not.toContain("KY_SCHEDULE_P_REVIEW");
  });

  it("KY MGI includes tax-exempt interest, reducing the Family Size credit percentage", () => {
    const plain = calculateReturn(draft("KY", 2025, { w2s: [w2("p", "primary", d(14_000))] }));
    const withMuni = calculateReturn(
      draft("KY", 2025, {
        w2s: [w2("p", "primary", d(14_000))],
        form1099Ints: [
          { id: "i", payer: "Bank", box1InterestCents: 0, box3UsTreasuryInterestCents: 0, box8TaxExemptInterestCents: d(3_000) },
        ],
      }),
    );
    expect(codes(withMuni.state.warnings)).toContain("KY_MGI_MUNICIPAL_BOND_REVIEW");
    expect(plain.state.totalTaxCents).toBe(0);
    expect(withMuni.state.totalTaxCents).toBeGreaterThan(0);
  });

  it("KY family size counts qualifying children (including under-24 students), not other dependents", () => {
    const withChild = calculateReturn(
      draft("KY", 2025, {
        w2s: [w2("p", "primary", d(20_000))],
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [childDep(10)] },
      }),
    );
    expect(withChild.state.totalTaxCents).toBe(0);
    const withStudent = calculateReturn(
      draft("KY", 2025, {
        w2s: [w2("p", "primary", d(20_000))],
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [{ age: 22, eicDetails: { studentUnder24: true } }] },
      }),
    );
    expect(withStudent.state.totalTaxCents).toBe(0);
    const withOther = calculateReturn(
      draft("KY", 2025, {
        w2s: [w2("p", "primary", d(20_000))],
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [{ age: 30 }] },
      }),
    );
    expect(withOther.state.totalTaxCents).toBeGreaterThan(0);
    const withAdultNonStudent = calculateReturn(
      draft("KY", 2025, {
        w2s: [w2("p", "primary", d(20_000))],
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [{ age: 22 }] },
      }),
    );
    expect(withAdultNonStudent.state.totalTaxCents).toBeGreaterThan(0);
  });
});
