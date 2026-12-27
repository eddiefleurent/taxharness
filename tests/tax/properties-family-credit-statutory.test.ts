import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { ROUNDING_MODES, runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const d = (dollars: number): number => dollars * 100;
const roundLine = (cents: number, mode: string): number => (mode === "wholeDollar" ? Math.floor((cents + 50) / 100) * 100 : cents);

const wage = (owner: "primary" | "spouse", box1WagesCents: number) => ({
  id: `w-${owner}`,
  owner,
  employer: "Synthetic employer",
  box1WagesCents,
  box2FedWithheldCents: 0,
});

const interest = (box1InterestCents: number) => [{ id: "int-1", payer: "Synthetic bank", box1InterestCents }];

describe("Form 8962 alternative calculation for year of marriage (Reg. 1.36B-4(b)(2))", () => {
  const month = (enrollment: number, slcsp: number, aptc: number) => ({
    enrollmentPremiumsCents: d(enrollment),
    slcspCents: d(slcsp),
    aptcCents: d(aptc),
  });

  it("reproduces the 2025 Publication 974 example for a July 18 marriage", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      roundingMode: "wholeDollar",
      w2s: [wage("primary", d(117_000))],
      form8962: {
        familySize: 4,
        months: [
          ...Array.from({ length: 7 }, () => month(1_500, 1_266, 794)),
          ...Array.from({ length: 5 }, () => month(1_350, 1_167, 573)),
        ],
        alternativeMarriageYear: { marriageMonth: 7, taxpayerPreMarriageFamilySize: 1, spousePreMarriageFamilySize: 3 },
      },
    });
    const form = result.federal.form8962!;
    expect(form.months?.map((row) => row.contributionCents / 100)).toEqual([...Array(7).fill(548), ...Array(5).fill(768)]);
    expect(form.months?.map((row) => row.ptcCents / 100)).toEqual([...Array(7).fill(718), ...Array(5).fill(399)]);
    expect(form).toMatchObject({
      alternativeMarriageYearUsed: true,
      totalPtcCents: d(7_021),
      totalAptcCents: d(8_423),
      netPremiumTaxCreditCents: 0,
      excessAptcCents: d(1_402),
      repaymentCapCents: d(3_250),
      excessAptcRepaymentCents: d(1_402),
    });
    expect(result.invariants).toEqual([]);
  });
});

describe("Form 2441 deemed earned income (IRC 21(d)(2))", () => {
  const care = (filing: Partial<TaxReturnInputDraft>, months: number, wagesCents = 0): TaxReturnInputDraft => ({
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "cents",
    w2s: [wage("primary", wagesCents)],
    form1099Ints: interest(d(60_000)),
    dependentCareQualifyingPersons: 1,
    dependentCareExpensesCents: d(3_000),
    dependentCarePrimaryStudentOrDisabledMonths: months,
    ...filing,
  });

  it("allows no credit or exclusion to a full-time student who is single and earned nothing", () => {
    const credit = calculateReturn(care({}, 12)).federal;
    expect(credit.form2441).toMatchObject({ primaryEarnedIncomeCents: 0, eligibleExpensesCents: 0, creditCents: 0 });
    const exclusion = calculateReturn(care({ employerDependentCareBenefitsCents: d(3_000) }, 12)).federal;
    expect(exclusion.form2441).toMatchObject({ excludedEmployerBenefitsCents: 0, taxableEmployerBenefitsCents: d(3_000) });
    const joint = calculateReturn(care({ filingStatus: "mfj", w2s: [wage("spouse", d(40_000))] }, 12)).federal;
    expect(joint.form2441).toMatchObject({ primaryEarnedIncomeCents: d(3_000), eligibleExpensesCents: d(3_000), creditCents: d(600) });
  });

  it("limits every filer without a joint return to actual earnings", () => {
    runProperty({
      name: "form-2441-deemed-income-needs-a-joint-return",
      runs: 240,
      baseSeed: 0x2441_0021,
      generate: (rng) => ({
        filing: rng.pick([
          { filingStatus: "single" },
          { filingStatus: "hoh" },
          { filingStatus: "mfs", dependentCareMfsException: true },
          { filingStatus: "mfj", qualifyingSurvivingSpouse: true },
        ] as const),
        taxYear: rng.pick(TAX_YEARS),
        roundingMode: rng.pick(ROUNDING_MODES),
        months: rng.int(1, 12),
        wages: rng.pick([0, rng.int(1, 700_000)]),
        persons: rng.int(1, 3),
        expenses: rng.int(1, 900_000),
        benefits: rng.pick([0, rng.int(1, 600_000)]),
      }),
      check: ({ filing, taxYear, roundingMode, months, wages, persons, expenses, benefits }) => {
        const result = calculateReturn(
          care(
            {
              ...filing,
              taxYear,
              roundingMode,
              dependentCareQualifyingPersons: persons,
              dependentCareExpensesCents: expenses,
              employerDependentCareBenefitsCents: benefits,
            },
            months,
            wages,
          ),
        );
        const form = result.federal.form2441!;
        const actual = roundLine(wages, roundingMode);
        expect(form.earnedIncomeLimitCents).toBe(actual);
        expect(form.excludedEmployerBenefitsCents).toBeLessThanOrEqual(actual);
        expect(form.eligibleExpensesCents).toBeLessThanOrEqual(actual);
        expect(result.invariants).toEqual([]);
      },
    });
  });
});

describe("Form 8615 line 1 Alternate Worksheet (net losses)", () => {
  const child = (extra: Partial<TaxReturnInputDraft>): TaxReturnInputDraft => ({
    taxYear: 2025,
    filingStatus: "single",
    primaryClaimable: true,
    state: "none",
    roundingMode: "cents",
    form8615: { childSubjectToKiddieTax: true, parentFilingStatus: "mfj", parentTaxableIncomeCents: d(300_000) },
    ...extra,
  });

  it("adds a self-employment loss back to unearned income", () => {
    const { federal } = calculateReturn(child({ form1099Ints: interest(d(10_000)), scheduleCNetProfitCents: -d(4_000) }));
    expect(federal.totalIncomeCents).toBe(d(6_000));
    expect(federal.form8615).toMatchObject({
      applies: true,
      line1UnearnedIncomeCents: d(10_000),
      line3ExcessUnearnedIncomeCents: d(7_300),
      line5NetUnearnedIncomeCents: Math.min(d(7_300), federal.taxableIncomeCents),
    });
  });

  it("does not add back the part of a loss that Form 461 already restored", () => {
    const { federal } = calculateReturn(child({ form1099Ints: interest(d(400_000)), scheduleCNetProfitCents: -d(500_000) }));
    expect(federal.form461?.schedule1Line8pCents).toBe(d(187_000));
    expect(federal.totalIncomeCents).toBe(d(87_000));
    expect(federal.form8615?.line1UnearnedIncomeCents).toBe(d(400_000));
  });

  it("keeps line 1 at the child's investment income whatever wages, business results, or loss carryforwards surround it", () => {
    let sawLoss = 0;
    let sawCarryforward = 0;
    let sawExcessLoss = 0;
    runProperty({
      name: "form-8615-line-1-ignores-business-losses",
      runs: 240,
      baseSeed: 0x8615_0001,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        roundingMode: rng.pick(ROUNDING_MODES),
        interestDollars: rng.int(3_000, 60_000),
        wageDollars: rng.pick([0, rng.int(1, 9_000)]),
        businessDollars: rng.pick([0, rng.int(-20_000, -1), rng.int(1, 20_000), rng.int(-900_000, -250_000)]),
        post2017Dollars: rng.pick([0, rng.int(1, 40_000)]),
        pre2018Dollars: rng.pick([0, rng.int(1, 9_000)]),
      }),
      check: ({ taxYear, roundingMode, interestDollars, wageDollars, businessDollars, post2017Dollars, pre2018Dollars }) => {
        const result = calculateReturn(
          child({
            taxYear,
            roundingMode,
            w2s: [wage("primary", d(wageDollars))],
            form1099Ints: interest(d(interestDollars)),
            scheduleCNetProfitCents: d(businessDollars),
            nolCarryforward: { post2017CarryforwardCents: d(post2017Dollars), pre2018CarryforwardCents: d(pre2018Dollars) },
          }),
        );
        expect(result.federal.form8615?.line1UnearnedIncomeCents).toBe(d(interestDollars));
        expect(result.invariants).toEqual([]);
        if (businessDollars < 0) sawLoss++;
        if ((result.federal.form461?.schedule1Line8pCents ?? 0) > 0) sawExcessLoss++;
        if (result.federal.totalIncomeCents < d(interestDollars + wageDollars + businessDollars)) sawCarryforward++;
      },
    });
    expect(sawLoss).toBeGreaterThan(0);
    expect(sawCarryforward).toBeGreaterThan(0);
    expect(sawExcessLoss).toBeGreaterThan(0);
  });
});
