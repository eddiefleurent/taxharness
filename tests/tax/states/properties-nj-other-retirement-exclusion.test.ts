import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { runProperty } from "../../helpers/property-harness.js";

type Status = "single" | "hoh" | "qss" | "mfj" | "mfs";
type Source = "wages" | "business" | "partnership" | "sCorp";

const STATUSES: readonly Status[] = ["single", "hoh", "qss", "mfj", "mfs"];
const SOURCES: readonly Source[] = ["wages", "business", "partnership", "sCorp"];
const YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];

const WORKSHEET_D_CHART = {
  single: { dollars: 75_000, middleTenThousandths: 3_750, upperTenThousandths: 1_875 },
  hoh: { dollars: 75_000, middleTenThousandths: 3_750, upperTenThousandths: 1_875 },
  qss: { dollars: 75_000, middleTenThousandths: 3_750, upperTenThousandths: 1_875 },
  mfj: { dollars: 100_000, middleTenThousandths: 5_000, upperTenThousandths: 2_500 },
  mfs: { dollars: 50_000, middleTenThousandths: 2_500, upperTenThousandths: 1_250 },
} as const;

interface Household {
  taxYear: TaxYear;
  status: Status;
  pensionDollars: number;
  interestDollars: number;
  earned?: Partial<Record<Source, number>>;
}

function draftFor({ taxYear, status, pensionDollars, interestDollars, earned = {} }: Household): TaxReturnInputDraft {
  const k1 = (entityType: "P" | "S", dollars: number) => ({
    id: `k1-${entityType}`,
    entityName: "Synthetic Entity",
    entityType,
    owner: "primary" as const,
    nonpassiveIncomeCents: dollars * 100,
  });
  return {
    taxYear,
    state: "NJ",
    filingStatus: status === "qss" ? "mfj" : status,
    ...(status === "qss" ? { qualifyingSurvivingSpouse: true } : {}),
    roundingMode: "cents",
    primaryAge: 68,
    ...(status === "mfj" ? { spouseAge: 67 } : {}),
    w2s: earned.wages
      ? [{ id: "w", owner: "primary", employer: "Synthetic Employer", box1WagesCents: earned.wages * 100, box2FedWithheldCents: 0 }]
      : [],
    scheduleCNetProfitCents: (earned.business ?? 0) * 100,
    k1s: [
      ...(earned.partnership === undefined ? [] : [k1("P", earned.partnership)]),
      ...(earned.sCorp === undefined ? [] : [k1("S", earned.sCorp)]),
    ],
    form1099Ints: [{ id: "i", payer: "Synthetic Bank", owner: "primary", box1InterestCents: interestDollars * 100 }],
    form1099Rs:
      pensionDollars > 0
        ? [
            {
              id: "r",
              payer: "Synthetic Plan",
              owner: "primary",
              box1GrossDistributionCents: pensionDollars * 100,
              box2aTaxableAmountCents: pensionDollars * 100,
              box7DistributionCode: "7",
            },
          ]
        : [],
  };
}

function exclusionLines(lines: readonly { line: string; amountCents: number }[]) {
  const cents = (line: string) => lines.find((row) => row.line === line)?.amountCents ?? 0;
  return { pension: cents("28a"), other: cents("28b"), grossIncome: cents("29") };
}

function exclusions(household: Household) {
  return exclusionLines(calculateReturn(draftFor(household)).state.lines);
}

function partYear(residentMonths: number) {
  return { state: "NJ" as const, residency: "part_year" as const, residentMonths, apportionmentRatio: residentMonths / 12 };
}

function partYearExclusions(household: Household, residentMonths: number) {
  const result = calculateReturn({ ...draftFor(household), partYearStates: [partYear(residentMonths)] });
  return exclusionLines((result.stateReturns?.[0] ?? result.state).lines);
}

describe("NJ-1040 Worksheet D other retirement income exclusion (N.J.S.A. 54A:6-15(a)(1))", () => {
  it("reproduces the Division of Taxation GIT-1 & 2 joint example at $114,000 of total income", () => {
    const couple: Household = { taxYear: 2025, status: "mfj", pensionDollars: 6_200, interestDollars: 103_994 };
    expect(exclusions({ ...couple, earned: { wages: 2_306, business: 1_500 } })).toEqual({
      pension: 310_000,
      other: 0,
      grossIncome: 11_090_000,
    });
    expect(exclusions({ ...couple, interestDollars: 107_800 })).toEqual({ pension: 310_000, other: 5_390_000, grossIncome: 5_700_000 });
  });

  it.each(SOURCES)("allows the unclaimed exclusion at exactly 3,000 dollars of %s income and denies it one dollar above", (source) => {
    const retiree: Household = { taxYear: 2025, status: "single", pensionDollars: 20_000, interestDollars: 30_000 };
    expect(exclusions({ ...retiree, earned: { [source]: 3_000 } })).toEqual({ pension: 2_000_000, other: 3_300_000, grossIncome: 0 });
    expect(exclusions({ ...retiree, earned: { [source]: 3_001 } })).toEqual({ pension: 2_000_000, other: 0, grossIncome: 3_300_100 });
  });

  it("applies the entire-year tier rate to resident-period line 27 income for a $140,000 single filer", () => {
    const retiree: Household = { taxYear: 2025, status: "single", pensionDollars: 0, interestDollars: 140_000 };
    expect(partYearExclusions(retiree, 6)).toEqual({ pension: 0, other: 1_312_500, grossIncome: 5_687_500 });
  });

  it("limits the part-year pension exclusion to resident-period pension when earned income blocks line 28b", () => {
    const worker: Household = {
      taxYear: 2025,
      status: "single",
      pensionDollars: 20_000,
      interestDollars: 36_000,
      earned: { partnership: 4_000 },
    };
    expect(partYearExclusions(worker, 6)).toEqual({ pension: 1_000_000, other: 0, grossIncome: 2_000_000 });
    expect(partYearExclusions({ ...worker, interestDollars: 96_000 }, 6)).toEqual({ pension: 375_000, other: 0, grossIncome: 5_625_000 });
  });

  it("prorates the fixed maximum by resident months when only state-source income is supplied with move dates", () => {
    const draft = draftFor({ taxYear: 2025, status: "single", pensionDollars: 0, interestDollars: 90_000 });
    const lines = (calculateReturn({
      ...draft,
      partYearStates: [
        { state: "NJ", residency: "part_year", startDate: "2025-10-01", endDate: "2025-12-31", stateSourceIncomeCents: 6_000_000 },
      ],
    }).stateReturns ?? [])[0]?.lines;
    expect(lines?.find((row) => row.line === "28b")?.amountCents).toBe(1_875_000);
  });

  it("excludes only the resident-period income of the spouse who is 62 or older", () => {
    const couple: Household = { taxYear: 2025, status: "mfj", pensionDollars: 12_000, interestDollars: 8_000 };
    const draft: TaxReturnInputDraft = { ...draftFor(couple), spouseAge: 50 };
    draft.form1099Ints?.push({ id: "i2", payer: "Synthetic Bank", owner: "spouse", box1InterestCents: 4_000_000 });
    const result = calculateReturn({ ...draft, partYearStates: [partYear(6)] });
    expect(exclusionLines((result.stateReturns?.[0] ?? result.state).lines)).toEqual({
      pension: 600_000,
      other: 400_000,
      grossIncome: 2_000_000,
    });
  });

  it("tests the $3,000 limit against entire-year partnership income for part-year residents", () => {
    const base: Household = { taxYear: 2025, status: "single", pensionDollars: 0, interestDollars: 40_000 };
    expect(partYearExclusions({ ...base, earned: { partnership: 3_000 } }, 6).grossIncome).toBe(0);
    expect(partYearExclusions({ ...base, earned: { partnership: 4_000 } }, 6)).toEqual({ pension: 0, other: 0, grossIncome: 2_200_000 });
  });

  it("matches Worksheet E for part-year residents across years, statuses, months, and entire-year tiers", () => {
    runProperty<Household & { months: number; earnedDollars: number }>({
      name: "NJ Worksheet E part-year chart",
      runs: 200,
      baseSeed: 0x4e4a_2805,
      generate: (rng) => {
        const earnedDollars = rng.pick([0, 1_200, 2_400, 3_600, 12_000]);
        return {
          taxYear: rng.pick(YEARS),
          status: rng.pick(STATUSES),
          pensionDollars: rng.int(0, 5) * 12_000,
          interestDollars: rng.int(1, 8) * 12_000,
          earnedDollars,
          earned: { [rng.pick(["partnership", "sCorp"] as const)]: earnedDollars },
          months: rng.pick([3, 6, 9]),
        };
      },
      check: ({ months, earnedDollars, ...household }) => {
        const chart = WORKSHEET_D_CHART[household.status];
        const entireYearDollars = household.pensionDollars + household.interestDollars + earnedDollars;
        const residentCents = (dollars: number) => (dollars / 12) * months * 100;
        const line20a = residentCents(household.pensionDollars);
        const line27 = residentCents(entireYearDollars);
        const tier = entireYearDollars <= 125_000 ? chart.middleTenThousandths : chart.upperTenThousandths;
        const percentOf = (cents: number) => Math.round((cents * tier) / 10_000);
        const fixed = entireYearDollars <= 100_000;
        const maximum = fixed ? residentCents(chart.dollars) : percentOf(line27);
        const line28a = entireYearDollars > 150_000 ? 0 : fixed ? Math.min(line20a, maximum) : percentOf(line20a);
        const line28b = entireYearDollars > 150_000 || earnedDollars > 3_000 ? 0 : Math.min(maximum, line27) - line28a;
        expect(partYearExclusions(household, months)).toEqual({
          pension: line28a,
          other: line28b,
          grossIncome: line27 - line28a - line28b,
        });
      },
    });
  });

  it("counts disallowed below-80% QIF Treasury dividends in single-qualifying joint attributed income", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      state: "NJ",
      filingStatus: "mfj",
      roundingMode: "cents",
      primaryAge: 68,
      spouseAge: 50,
      form1099Ints: [{ id: "i-spouse", payer: "Synthetic Bank", owner: "spouse", box1InterestCents: 4_000_000 }],
      form1099Divs: [
        { id: "d-ord", payer: "Equity Fund", owner: "primary", box1aOrdinaryDividendsCents: 3_000_000 },
        {
          id: "d-ust",
          payer: "Treasury Fund",
          owner: "primary",
          box1aOrdinaryDividendsCents: 2_000_000,
          usTreasuryDividendCents: 2_000_000,
          usTreasuryFundAssetPercent: 60,
        },
      ],
    };
    const result = calculateReturn(draft);
    expect(result.invariants).toStrictEqual([]);
    expect(exclusionLines(result.state.lines)).toEqual({ pension: 0, other: 5_000_000, grossIncome: 4_000_000 });
  });

  it("applies the 80% QIF Treasury threshold to attributed income for single-qualifying joint returns", () => {
    runProperty({
      name: "NJ single-qualifying joint QIF 80% Treasury threshold",
      runs: 80,
      baseSeed: 0x4e4a_8051,
      generate: (rng) => {
        const pctChoices = [undefined, 0, 50, 60, 79, 79.99, 80, 80.01, 95, 100] as const;
        return {
          taxYear: rng.pick(YEARS),
          qualifyingOwner: rng.pick(["primary", "spouse"] as const),
          ordinaryDivDollars: rng.int(1, 20) * 1_000,
          firstUstDollars: rng.int(1, 20) * 1_000,
          firstPct: rng.pick(pctChoices),
          secondUstDollars: rng.int(0, 15) * 1_000,
          secondPct: rng.pick(pctChoices),
          otherSpouseInterestDollars: rng.int(10, 60) * 1_000,
          pensionDollars: rng.int(0, 2) * 10_000,
        };
      },
      check: ({
        taxYear,
        qualifyingOwner,
        ordinaryDivDollars,
        firstUstDollars,
        firstPct,
        secondUstDollars,
        secondPct,
        otherSpouseInterestDollars,
        pensionDollars,
      }) => {
        const otherOwner = qualifyingOwner === "primary" ? "spouse" : "primary";
        const pctField = (pct: number | undefined) => (pct === undefined ? {} : { usTreasuryFundAssetPercent: pct });
        const draft: TaxReturnInputDraft = {
          taxYear,
          state: "NJ",
          filingStatus: "mfj",
          roundingMode: "cents",
          primaryAge: qualifyingOwner === "primary" ? 68 : 50,
          spouseAge: qualifyingOwner === "spouse" ? 68 : 50,
          form1099Ints: [
            { id: "i-other", payer: "Synthetic Bank", owner: otherOwner, box1InterestCents: otherSpouseInterestDollars * 100 },
          ],
          form1099Divs: [
            { id: "d-ord", payer: "Ordinary Fund", owner: qualifyingOwner, box1aOrdinaryDividendsCents: ordinaryDivDollars * 100 },
            {
              id: "d-1",
              payer: "Fund A",
              owner: qualifyingOwner,
              box1aOrdinaryDividendsCents: firstUstDollars * 100,
              usTreasuryDividendCents: firstUstDollars * 100,
              ...pctField(firstPct),
            },
            ...(secondUstDollars > 0
              ? [
                  {
                    id: "d-2",
                    payer: "Fund B",
                    owner: qualifyingOwner,
                    box1aOrdinaryDividendsCents: secondUstDollars * 100,
                    usTreasuryDividendCents: secondUstDollars * 100,
                    ...pctField(secondPct),
                  },
                ]
              : []),
          ],
          form1099Rs:
            pensionDollars > 0
              ? [
                  {
                    id: "r",
                    payer: "Synthetic Plan",
                    owner: qualifyingOwner,
                    box1GrossDistributionCents: pensionDollars * 100,
                    box2aTaxableAmountCents: pensionDollars * 100,
                    box7DistributionCode: "7",
                  },
                ]
              : [],
        };
        const exempt = (amount: number, pct: number | undefined) => (pct === undefined || pct >= 80 ? amount : 0);
        const taxableDivDollars =
          ordinaryDivDollars + firstUstDollars - exempt(firstUstDollars, firstPct) + secondUstDollars - exempt(secondUstDollars, secondPct);
        const qualifyingCents = (taxableDivDollars + pensionDollars) * 100;
        const line27Cents = qualifyingCents + otherSpouseInterestDollars * 100;
        const pensionCentsInput = pensionDollars * 100;
        const half = (cents: number) => Math.floor((cents + 1) / 2);
        const quarter = (cents: number) => Math.floor((cents + 2) / 4);
        const maximumCents =
          line27Cents > 15_000_000
            ? 0
            : line27Cents <= 10_000_000
              ? 10_000_000
              : line27Cents <= 12_500_000
                ? half(line27Cents)
                : quarter(line27Cents);
        const expectedPension =
          line27Cents > 15_000_000
            ? 0
            : line27Cents <= 10_000_000
              ? Math.min(pensionCentsInput, 10_000_000)
              : line27Cents <= 12_500_000
                ? half(pensionCentsInput)
                : quarter(pensionCentsInput);
        const expectedOther =
          line27Cents > 15_000_000 ? 0 : Math.min(maximumCents - expectedPension, Math.max(0, qualifyingCents - expectedPension));
        const result = calculateReturn(draft);
        expect(result.invariants).toStrictEqual([]);
        expect(exclusionLines(result.state.lines)).toEqual({
          pension: expectedPension,
          other: expectedOther,
          grossIncome: line27Cents - expectedPension - expectedOther,
        });
      },
    });
  });

  it("matches the Worksheet D chart across years, statuses, income tiers, and earned-income mixes", () => {
    runProperty<Household & { earned: Partial<Record<Source, number>> }>({
      name: "NJ Worksheet D chart",
      runs: 200,
      baseSeed: 0x4e4a_2802,
      generate: (rng) => {
        const earned: Partial<Record<Source, number>> = {};
        for (const source of SOURCES) if (rng.bool()) earned[source] = rng.int(1, 1_500);
        return {
          taxYear: rng.pick(YEARS),
          status: rng.pick(STATUSES),
          pensionDollars: rng.int(0, 60) * 1_000,
          interestDollars: rng.int(1, 100) * 1_000,
          earned,
        };
      },
      check: (household) => {
        const earnedDollars = Object.values(household.earned).reduce((total, amount) => total + amount, 0);
        const totalDollars = household.pensionDollars + household.interestDollars + earnedDollars;
        const chart = WORKSHEET_D_CHART[household.status];
        const pensionCents = household.pensionDollars * 100;
        const shareCents = (dollars: number, tenThousandths: number) => Math.round((dollars * tenThousandths) / 100);
        const tier = totalDollars <= 125_000 ? chart.middleTenThousandths : chart.upperTenThousandths;
        const maximumCents = totalDollars <= 100_000 ? chart.dollars * 100 : shareCents(totalDollars, tier);
        const claimedCents =
          totalDollars > 150_000
            ? 0
            : totalDollars <= 100_000
              ? Math.min(pensionCents, chart.dollars * 100)
              : shareCents(household.pensionDollars, tier);
        const unclaimedCents =
          totalDollars > 150_000 || earnedDollars > 3_000 ? 0 : Math.min(maximumCents - claimedCents, totalDollars * 100 - claimedCents);
        expect(exclusions(household)).toEqual({
          pension: claimedCents,
          other: unclaimedCents,
          grossIncome: totalDollars * 100 - claimedCents - unclaimedCents,
        });
      },
    });
  });
});
