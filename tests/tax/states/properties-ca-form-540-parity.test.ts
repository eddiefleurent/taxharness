import { describe, expect, it } from "vitest";
import { d } from "../../../src/tax/core/params-years.js";
import type { TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { runProperty } from "../../helpers/property-harness.js";

const YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];

const wage = (wages: number, state = "CA", id = "w", owner: "primary" | "spouse" = "primary") => ({
  id,
  owner,
  employer: "E",
  state,
  box1WagesCents: d(wages),
  box2FedWithheldCents: 0,
  box16StateWagesCents: d(wages),
});

const base = (taxYear: TaxYear, wages: number, extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft => ({
  taxYear,
  filingStatus: "single",
  state: "CA",
  roundingMode: "wholeDollar",
  primaryAge: 40,
  w2s: [wage(wages)],
  ...extra,
});

type DraftLot = NonNullable<TaxReturnInputDraft["capitalLots"]>[number];

const longLot = (id: string, proceeds: number, basis: number, extra: Partial<DraftLot> = {}): DraftLot => ({
  id,
  source: "1099-b" as const,
  broker: "B",
  description: id,
  term: "long",
  dateAcquired: "2015-01-15",
  proceedsCents: d(proceeds),
  costBasisCents: d(basis),
  ...extra,
});

const compute = (input: TaxReturnInputDraft) => {
  const result = calculateReturn(input);
  expect(result.invariants).toEqual([]);
  const line = (id: string): number => result.state.lines.find((row) => row.line === id)?.amountCents ?? 0;
  return { result, line };
};

const childUnderSix = {
  primaryTin: "work_ssn" as const,
  specialSituations: false,
  dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const, age: 3 }],
};

describe("CA Schedule CA (540) differences from federal income", () => {
  it("property: subtracts the federally taxed state income tax refund on Schedule CA Section B line 1", () => {
    runProperty({
      name: "CA state refund subtraction",
      runs: 40,
      baseSeed: 0x5400_0001,
      generate: (rng) => ({ year: rng.pick(YEARS), wages: rng.int(40_000, 200_000), refund: rng.int(50, 6_000) }),
      check: ({ year, wages, refund }) => {
        const withRefund = compute(
          base(year, wages, {
            form1099Gs: [{ id: "g", owner: "primary", state: "CA", box2StateLocalRefundCents: d(refund) }],
            priorYearStateRefundWorksheet: {
              itemizedDeductions: true,
              saltPaidCents: d(8_000),
              saltCapCents: d(10_000),
              itemizedExcessOverStandardCents: d(9_000),
            },
          }),
        );
        const without = compute(base(year, wages));
        expect(withRefund.result.federal.agiCents).toBe(d(wages + refund));
        expect(withRefund.line("14")).toBe(d(refund));
        expect(withRefund.line("17")).toBe(d(wages));
        expect(withRefund.result.state.totalTaxCents).toBe(without.result.state.totalTaxCents);
      },
    });
  });

  it("property: taxes gain that federal law excludes under section 1202 with California's own capital loss limit", () => {
    runProperty({
      name: "CA section 1202 add-back",
      runs: 40,
      baseSeed: 0x5400_0002,
      generate: (rng) => ({
        year: rng.pick(YEARS),
        mfs: rng.bool(),
        gain: rng.int(1_000, 400_000),
        loss: rng.pick([0, 0, rng.int(1, 60_000)]),
      }),
      check: ({ year, mfs, gain, loss }) => {
        const wages = 90_000;
        const { result, line } = compute(
          base(year, wages, {
            filingStatus: mfs ? "mfs" : "single",
            capitalLots: [
              longLot("qsbs", 100_000 + gain, 100_000, { isQsbs: true, dateSold: `${year}-06-01`, qsbsAcquiredDate: "2015-01-15" }),
              ...(loss > 0 ? [longLot("loss", 0, loss, { dateSold: `${year}-07-01` })] : []),
            ],
          }),
        );
        expect(result.federal.qsbs?.totalExcludedGainCents).toBe(d(gain));
        expect(line("17")).toBe(d(wages + Math.max(mfs ? -1_500 : -3_000, gain - loss)));
      },
    });
  });

  it("taxes gain deferred under section 1045 and into a qualified opportunity fund in the year of sale", () => {
    const rollover = compute(
      base(2024, 90_000, {
        capitalLots: [
          longLot("acme", 80_000, 30_000, {
            isQsbs: true,
            dateSold: "2024-03-01",
            section1045RolloverCostCents: d(80_000),
            section1045ReplacementDate: "2024-04-01",
          }),
        ],
      }),
    );
    expect(rollover.result.federal.agiCents).toBe(d(90_000));
    expect(rollover.line("17")).toBe(d(140_000));
    const fund = compute(
      base(2025, 90_000, {
        capitalLots: [
          longLot("stock", 80_000, 30_000, {
            dateSold: "2025-03-01",
            qofDeferredGainCents: d(50_000),
            qofEin: "12-3456789",
            qofInvestmentDate: "2025-04-01",
          }),
        ],
      }),
    );
    expect(fund.result.federal.agiCents).toBe(d(90_000));
    expect(fund.line("17")).toBe(d(140_000));
  });

  it("property: adds back the foreign earned income exclusion and housing deduction and denies CalEITC to Form 2555 filers", () => {
    runProperty({
      name: "CA section 911 add-back",
      runs: 40,
      baseSeed: 0x5400_0003,
      generate: (rng) => ({ year: rng.pick(YEARS), foreign: rng.int(5_000, 100_000), domestic: rng.int(1_000, 20_000) }),
      check: ({ year, foreign, domestic }) => {
        const { result, line } = compute(
          base(year, domestic + foreign, {
            foreignEarnedIncome: [{ qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: d(foreign) }],
            earnedIncomeCredit: { qualifyingChildrenCount: 1 },
          }),
        );
        expect(result.federal.agiCents).toBeLessThan(d(domestic + foreign));
        expect(line("17")).toBe(d(domestic + foreign));
        expect(line("75")).toBe(0);
      },
    });
  });

  it("adds back the federal net operating loss on Schedule CA line 8a and points to form FTB 3805V", () => {
    const { result, line } = compute(base(2025, 120_000, { nolCarryforward: { post2017CarryforwardCents: d(30_000) } }));
    expect(result.federal.agiCents).toBe(d(90_000));
    expect(line("16")).toBe(d(30_000));
    expect(line("17")).toBe(d(120_000));
    expect(result.state.warnings.map((row) => row.code)).toContain("CA_FEDERAL_DIFFERENCE_REVIEW");
  });

  it("caps gifts of appreciated property at 30% of federal AGI inside California's 50% limit", () => {
    const gifts = (cash: number, property: number) =>
      compute(
        base(2024, 100_000, { scheduleA: { charitableCashCents: d(cash), charitableNonCashCents: d(property), mortgageInterestCents: 0 } }),
      ).line("18");
    expect(gifts(0, 45_000)).toBe(d(30_000));
    expect(gifts(10_000, 45_000)).toBe(d(40_000));
    expect(gifts(30_000, 45_000)).toBe(d(50_000));
    expect(gifts(58_000, 0)).toBe(d(50_000));
  });
});

describe("CA FTB 3514 credits by tax year", () => {
  const yctc = (year: TaxYear, wages: number, loss = 0) =>
    compute(
      base(year, wages, {
        filingStatus: "hoh",
        ...(loss > 0 && { scheduleCNetProfitCents: -d(loss) }),
        federalDependentCredits: childUnderSix,
      }),
    ).line("76");

  it("starts the Young Child Tax Credit phaseout at each year's printed threshold and rate", () => {
    const printed = [
      { year: 2022, max: 1_083, threshold: 25_000, sample: 27_000, expected: 650 },
      { year: 2023, max: 1_117, threshold: 25_775, sample: 27_000, expected: 852 },
      { year: 2024, max: 1_154, threshold: 26_626, sample: 29_000, expected: 640 },
      { year: 2025, max: 1_189, threshold: 27_425, sample: 29_000, expected: 847 },
    ] as const;
    for (const { year, max, threshold, sample, expected } of printed) {
      expect([year, yctc(year, threshold)]).toEqual([year, d(max)]);
      expect([year, yctc(year, sample)]).toEqual([year, d(expected)]);
    }
  });

  it("applies each year's own wage and net loss ceiling to the zero-earned-income Young Child Tax Credit", () => {
    for (const [year, ceiling, max] of [
      [2022, 32_490, 1_083],
      [2023, 33_497, 1_117],
      [2024, 34_602, 1_154],
      [2025, 35_640, 1_189],
    ] as const) {
      expect([year, yctc(year, ceiling, ceiling)]).toEqual([year, d(max)]);
      expect([year, yctc(year, ceiling + 1, ceiling + 1)]).toEqual([year, 0]);
    }
  });

  it("allows CalEITC and YCTC to a separated spouse with a qualifying child and to no other separate filer", () => {
    const separate = (year: TaxYear, exception: boolean, children: number) =>
      compute(
        base(year, 9_000, {
          filingStatus: "mfs",
          earnedIncomeCredit: { qualifyingChildrenCount: children, mfsSeparatedSpouseException: exception },
          ...(children > 0 && { federalDependentCredits: childUnderSix }),
        }),
      );
    for (const year of YEARS) {
      const single = compute(
        base(year, 9_000, { earnedIncomeCredit: { qualifyingChildrenCount: 1 }, federalDependentCredits: childUnderSix }),
      );
      const separated = separate(year, true, 1);
      expect(separated.line("75")).toBeGreaterThan(0);
      expect(separated.line("75")).toBe(single.line("75"));
      expect(separated.line("76")).toBe(single.line("76"));
      expect(separate(year, false, 1).line("75")).toBe(0);
      expect(separate(year, true, 0).line("75")).toBe(0);
    }
  });
});

describe("CA 540NR line 50 child and dependent care credit", () => {
  const care = (caWages: number, homeWages: number, residency: "nonresident" | "part_year" = "nonresident", expenses = 3_000) => {
    const result = calculateReturn({
      taxYear: 2024,
      filingStatus: "hoh",
      state: "TX",
      roundingMode: "wholeDollar",
      primaryAge: 40,
      w2s: [wage(caWages), wage(homeWages, "TX", "w2")],
      dependentCareExpensesCents: d(expenses),
      dependentCareQualifyingPersons: 1,
      partYearStates: [
        {
          state: "TX",
          residency: residency === "nonresident" ? "full_year" : "part_year",
          ...(residency === "part_year" && { residentDays: 183 }),
        },
        { state: "CA", residency, stateSourceIncomeCents: d(caWages), ...(residency === "part_year" && { residentDays: 183 }) },
      ],
    });
    return result.stateReturns?.find((row) => row.code === "CA")?.lines.find((row) => row.line === "41")?.amountCents ?? 0;
  };

  it("claims the full form FTB 3506 credit without the line 38 percentage", () => {
    expect(care(48_000, 12_000)).toBe(d(258));
    expect(care(48_000, 12_000, "part_year")).toBe(d(258));
  });

  it("limits form FTB 3506 expenses to earned income from California sources", () => {
    expect(care(2_000, 58_000)).toBeLessThanOrEqual(d(172));
  });

  it("allows nothing on a joint return when one spouse earned wages only outside California", () => {
    const jointCredit = (spouseState: string) => {
      const result = calculateReturn({
        taxYear: 2024,
        filingStatus: "mfj",
        state: "TX",
        roundingMode: "wholeDollar",
        primaryAge: 40,
        spouseAge: 40,
        w2s: [wage(58_000), wage(2_000, spouseState, "s", "spouse")],
        dependentCareExpensesCents: d(3_000),
        dependentCareQualifyingPersons: 1,
        partYearStates: [
          { state: "TX", residency: "part_year", residentDays: 183 },
          { state: "CA", residency: "part_year", residentDays: 183, stateSourceIncomeCents: d(58_000) },
        ],
      });
      return result.stateReturns?.find((row) => row.code === "CA")?.lines.find((row) => row.line === "41")?.amountCents ?? 0;
    };
    expect(jointCredit("CA")).toBe(d(172));
    expect(jointCredit("TX")).toBe(0);
  });
});

describe("CA earned income on Form 540NR credits", () => {
  const credits = (w2s: TaxReturnInputDraft["w2s"], filingStatus: "hoh" | "mfs" = "hoh") => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus,
      state: "CA",
      roundingMode: "wholeDollar",
      primaryAge: 40,
      w2s,
      earnedIncomeCredit: { qualifyingChildrenCount: 1, mfsSeparatedSpouseException: filingStatus === "mfs" },
      federalDependentCredits: childUnderSix,
      partYearStates: [{ state: "CA", residency: "part_year", residentDays: 300, stateSourceIncomeCents: d(9_000) }],
    });
    const lines = result.stateReturns?.find((row) => row.code === "CA")?.lines ?? [];
    return ["85", "86"].map((id) => (lines.find((row) => row.line === id)?.amountCents ?? 0) / 100);
  };

  it("counts California wages that a W-2 lists as its second state", () => {
    const expected = credits([wage(9_000)]);
    expect(expected[0]).toBeGreaterThan(0);
    const secondary = { ...wage(9_000, "TX"), additionalStates: [{ state: "CA", incomeCents: d(9_000), withheldCents: d(100) }] };
    expect(credits([secondary])).toEqual(expected);
    expect(credits([{ ...secondary, additionalStates: [{ state: "CA", withheldCents: d(100) }] }])).toEqual(expected);
    expect(credits([{ ...secondary, additionalStates: [{ state: "CA", incomeCents: 0, withheldCents: d(100) }] }])[0]).toBe(0);
    expect(credits([wage(9_000, "TX")])[0]).toBe(0);
  });

  it("leaves the other spouse's wages out of a separate return", () => {
    expect(credits([wage(9_000), wage(20_000, "CA", "s", "spouse")], "mfs")).toEqual(credits([wage(9_000)], "mfs"));
  });
});
