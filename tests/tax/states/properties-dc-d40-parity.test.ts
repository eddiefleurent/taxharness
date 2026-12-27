import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { runProperty } from "../../helpers/property-harness.js";

type Draft = TaxReturnInputDraft;
type Row = { line: string; amountCents: number };

const usd = (dollars: number) => dollars * 100;
const halfUp = (num: bigint, den: bigint) => Number((2n * num + den) / (2n * den));
const lineAmount = (lines: readonly Row[], line: string) => lines.find((row) => row.line === line)?.amountCents ?? 0;

const CHILDLESS_WORKSHEET = {
  2022: { earned: 7_320, max: 560, threshold: 20_532, limit: 27_136 },
  2023: { earned: 7_843, max: 600, threshold: 21_888, limit: 28_963 },
  2024: { earned: 8_261, max: 632, threshold: 22_566, limit: 30_019 },
  2025: { earned: 8_484, max: 649, threshold: 23_288, limit: 30_941 },
} as const;
type WorksheetYear = keyof typeof CHILDLESS_WORKSHEET;

function childlessWorksheetDollars(year: WorksheetYear, earned: number, agi: number): number {
  const row = CHILDLESS_WORKSHEET[year];
  if (earned > row.limit || agi > row.limit) return 0;
  const line2 = earned < row.earned ? halfUp(BigInt(earned) * 765n, 10_000n) : row.max;
  const line4 = Math.max(earned, agi);
  if (line4 < row.threshold) return line2;
  return Math.max(0, line2 - halfUp(BigInt(line4 - row.threshold) * 848n, 10_000n));
}

function calculationFDollars(f: {
  agi: number;
  mfs: boolean;
  medicalPaid: number;
  realEstate: number;
  mortgage: number;
  investmentInterest: number;
  charity: number;
}): number {
  const line4 = Math.max(0, f.medicalPaid - halfUp(BigInt(f.agi) * 75n, 1_000n));
  const lineF = line4 + f.mortgage + f.investmentInterest + f.charity + f.realEstate;
  const lineJ = f.mfs ? 100_000 : 200_000;
  if (f.agi <= lineJ) return lineF;
  const lineG = line4 + f.investmentInterest;
  const lineM = Math.max(0, lineF - lineG - halfUp(BigInt(f.agi - lineJ) * 5n, 100n));
  return lineG + lineM;
}

const draft = (taxYear: TaxYear, wages: number, extra: Partial<Draft> = {}): Draft => ({
  taxYear,
  filingStatus: "single",
  state: "DC",
  roundingMode: "wholeDollar",
  primaryAge: 40,
  w2s: [{ id: "w", owner: "primary", employer: "Co", state: "DC", box1WagesCents: usd(wages), box2FedWithheldCents: 0 }],
  ...extra,
});

const form1099G = (unemployment: number, refund: number): Partial<Draft> => ({
  form1099Gs: [
    {
      id: "g",
      owner: "primary",
      box1UnemploymentCents: usd(unemployment),
      box2StateLocalRefundCents: usd(refund),
      box4FederalWithholdingCents: 0,
    },
  ],
  priorYearStateRefundWorksheet: {
    itemizedDeductions: true,
    itemizedExcessOverStandardCents: usd(9_000),
    saltPaidCents: usd(8_000),
    saltCapCents: usd(10_000),
  },
});

const childless = { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: true, allRequiredSsnsValidForEmployment: true };

describe("DC Form D-40 lines 9 and 13: refunds and unemployment are not DC income", () => {
  it("subtracts a $2,000 taxable state refund and $10,000 of unemployment from a $52,000 federal AGI", () => {
    const result = calculateReturn(draft(2025, 40_000, form1099G(10_000, 2_000)));
    expect(result.federal.agiCents).toBe(usd(52_000));
    expect(lineAmount(result.state.lines, "9")).toBe(usd(2_000));
    expect(lineAmount(result.state.lines, "13")).toBe(usd(10_000));
    expect(lineAmount(result.state.lines, "1")).toBe(usd(40_000));
    expect(result.state.totalTaxCents).toBe(usd(1_302));
  });

  it("makes DC tax independent of refunds and unemployment in every year (property)", () => {
    runProperty({
      name: "DC line 9 and 13 neutrality",
      runs: 40,
      baseSeed: 0xdc_0913,
      generate: (rng) => ({
        year: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        wages: rng.int(35_000, 180_000),
        unemployment: rng.int(0, 15_000),
        refund: rng.int(0, 7_000),
      }),
      check: ({ year, wages, unemployment, refund }) => {
        const withBoth = calculateReturn(draft(year, wages, form1099G(unemployment, refund)));
        const wagesOnly = calculateReturn(draft(year, wages));
        expect(withBoth.federal.agiCents).toBe(usd(wages + unemployment + refund));
        expect(withBoth.state.totalTaxCents).toBe(wagesOnly.state.totalTaxCents);
      },
    });
  });
});

describe("DC Calculation F itemized deductions", () => {
  it("deducts the full $16,000 real estate tax although the federal cap is $10,000", () => {
    const result = calculateReturn(
      draft(2024, 180_000, {
        electItemized: true,
        scheduleA: {
          stateAndLocalTaxesCents: usd(9_000),
          realEstateTaxesCents: usd(16_000),
          mortgageInterestCents: usd(12_000),
          charitableCashCents: usd(3_000),
        },
      }),
    );
    expect(lineAmount(result.state.lines, "2")).toBe(usd(31_000));
  });

  it("omits personal property tax, which Calculation F line b removes and never restores", () => {
    const deduction = (personalPropertyTaxesCents: number) =>
      lineAmount(
        calculateReturn(
          draft(2024, 90_000, {
            electItemized: true,
            scheduleA: { mortgageInterestCents: usd(20_000), realEstateTaxesCents: usd(4_000), personalPropertyTaxesCents },
          }),
        ).state.lines,
        "2",
      );
    expect(deduction(usd(1_500))).toBe(usd(24_000));
  });

  it("reduces a $900,000 filer's $28,000 of mortgage, gifts and property tax to zero (no 80% ceiling)", () => {
    const result = calculateReturn(
      draft(2024, 900_000, {
        electItemized: true,
        scheduleA: { mortgageInterestCents: usd(15_000), charitableCashCents: usd(5_000), realEstateTaxesCents: usd(8_000) },
      }),
    );
    expect(lineAmount(result.state.lines, "2")).toBe(0);
  });

  it("matches Calculation F lines a-n on random returns (property)", () => {
    runProperty({
      name: "DC Calculation F",
      runs: 60,
      baseSeed: 0xdc_00f0,
      generate: (rng) => ({
        year: rng.pick([2022, 2023, 2024] as const),
        mfs: rng.bool(0.3),
        agi: rng.int(60_000, 900_000),
        medicalPaid: rng.bool(0.5) ? rng.int(0, 90_000) : 0,
        realEstate: rng.int(0, 30_000),
        mortgage: rng.int(14_000, 30_000),
        investmentInterest: 0,
        charity: rng.int(0, 20_000),
      }),
      check: (f) => {
        const result = calculateReturn(
          draft(f.year, f.agi, {
            filingStatus: f.mfs ? "mfs" : "single",
            electItemized: true,
            scheduleA: {
              medicalExpensesCents: usd(f.medicalPaid),
              realEstateTaxesCents: usd(f.realEstate),
              mortgageInterestCents: usd(f.mortgage),
              charitableCashCents: usd(f.charity),
            },
          }),
        );
        expect(lineAmount(result.state.lines, "2")).toBe(usd(calculationFDollars(f)));
      },
    });
  });

  it("keeps the medical floor on federal AGI when Social Security leaves DC AGI", () => {
    const result = calculateReturn(
      draft(2024, 60_000, {
        primaryAge: 67,
        electItemized: true,
        ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: usd(30_000) }],
        scheduleA: { medicalExpensesCents: usd(20_000), mortgageInterestCents: usd(12_000) },
      }),
    );
    const floor = halfUp(BigInt(result.federal.agiCents / 100) * 75n, 1_000n);
    expect(result.federal.agiCents).toBeGreaterThan(usd(60_000));
    expect(lineAmount(result.state.lines, "1")).toBe(usd(60_000));
    expect(lineAmount(result.state.lines, "2")).toBe(usd(20_000 - floor + 12_000));
  });
});

describe("DC standard deduction for filers another person can claim", () => {
  it.each([
    [2022, 8_400],
    [2023, 8_400],
    [2024, 8_450],
    [2025, 15_000],
    [2026, 15_000],
  ] as const)("limits the %i deduction of a filer earning 8000 to %i dollars", (year, expected) => {
    const result = calculateReturn(
      draft(year, 8_000, {
        primaryAge: 19,
        primaryClaimable: true,
        form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: usd(9_000) }],
      }),
    );
    expect(lineAmount(result.state.lines, "2")).toBe(usd(expected));
  });
});

describe("DC earned income credit without a qualifying child (D-40 line 27e)", () => {
  it("pays $649 at $20,000 and $504 at $25,000 of 2025 wages, where the federal credit is zero", () => {
    for (const [wages, credit] of [
      [20_000, 649],
      [25_000, 504],
      [30_941, 0],
      [30_942, 0],
    ] as const) {
      const result = calculateReturn(draft(2025, wages, { earnedIncomeCredit: childless }));
      expect(result.federal.earnedIncomeCreditCents).toBe(0);
      expect(lineAmount(result.state.lines, "27")).toBe(usd(credit));
    }
  });

  it("matches the worksheet for 2022-2025 on random wages and interest (property)", () => {
    runProperty({
      name: "DC childless EITC worksheet",
      runs: 80,
      baseSeed: 0xdc_027e,
      generate: (rng) => ({ year: rng.pick([2022, 2023, 2024, 2025] as const), wages: rng.int(500, 32_000), interest: rng.int(0, 3_000) }),
      check: ({ year, wages, interest }) => {
        const result = calculateReturn(
          draft(year, wages, {
            earnedIncomeCredit: childless,
            form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: usd(interest) }],
          }),
        );
        expect(lineAmount(result.state.lines, "27")).toBe(usd(childlessWorksheetDollars(year, wages, wages + interest)));
      },
    });
  });

  it("denies the worksheet credit outside ages 25-64 and to claimable dependents", () => {
    const credit = (extra: Partial<Draft>) =>
      lineAmount(calculateReturn(draft(2025, 20_000, { earnedIncomeCredit: childless, ...extra })).state.lines, "27");
    expect(credit({})).toBe(usd(649));
    expect(credit({ primaryAge: 24 })).toBe(0);
    expect(credit({ primaryAge: 65 })).toBe(0);
    expect(credit({ primaryClaimable: true })).toBe(0);
    expect(credit({ earnedIncomeCredit: { ...childless, allRequiredSsnsValidForEmployment: false } })).toBe(0);
    expect(credit({ form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: usd(11_951) }] })).toBe(0);
  });
});

describe("DC part-year credits follow days of domicile", () => {
  const partYear = (residentDays: number, sourceDollars: number): Partial<Draft> => ({
    partYearStates: [{ state: "DC", residency: "part_year", residentDays, stateSourceIncomeCents: usd(sourceDollars) }],
  });

  it("reproduces the booklet example: 71 days x $649 = $126", () => {
    const row = calculateReturn(draft(2025, 20_000, { earnedIncomeCredit: childless, ...partYear(71, 1_000) })).stateReturns![0]!;
    expect(row.refundCents).toBe(usd(126));
  });

  it("prorates the credit for a filer with a child to four decimals (property)", () => {
    runProperty({
      name: "DC part-year EITC",
      runs: 30,
      baseSeed: 0xdc_0365,
      generate: (rng) => ({ days: rng.int(1, 364), wages: rng.int(12_000, 20_000) }),
      check: ({ days, wages }) => {
        const result = calculateReturn(
          draft(2025, wages, {
            filingStatus: "hoh",
            earnedIncomeCredit: { ...childless, qualifyingChildrenCount: 1 },
            ...partYear(days, 0),
          }),
        );
        const factor = halfUp(BigInt(days) * 10_000n, 365n);
        const federalCredit = result.federal.earnedIncomeCreditCents / 100;
        expect(federalCredit).toBeGreaterThan(4_000);
        expect(result.stateReturns![0]!.refundCents).toBe(usd(halfUp(BigInt(federalCredit) * BigInt(factor), 10_000n)));
      },
    });
  });
});

describe("DC part-year child and dependent care credit", () => {
  it("prorates 32% of the federal credit by days before the tax limit, not by income (property)", () => {
    runProperty({
      name: "DC part-year care credit",
      runs: 40,
      baseSeed: 0xdc_2441,
      generate: (rng) => ({ days: rng.int(1, 364), wages: rng.int(30_000, 90_000), expenses: rng.int(500, 3_000) }),
      check: ({ days, wages, expenses }) => {
        const care = (dollars: number): Partial<Draft> => ({
          filingStatus: "hoh",
          federalDependentCredits: {
            primaryTin: "work_ssn",
            specialSituations: false,
            dependents: [{ age: 4, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
          },
          ...(dollars > 0 ? { dependentCareExpensesCents: usd(dollars), dependentCareQualifyingPersons: 1 } : {}),
          partYearStates: [{ state: "DC", residency: "part_year", residentDays: days, stateSourceIncomeCents: usd(wages) }],
        });
        const withCare = calculateReturn(draft(2025, wages, care(expenses)));
        const row = withCare.stateReturns![0]!;
        const before = calculateReturn(draft(2025, wages, care(0))).stateReturns![0]!.totalTaxCents / 100;
        const steps = wages <= 15_000 ? 0 : Math.min(15, Math.ceil((wages - 15_000) / 2_000));
        const federal = halfUp(BigInt(expenses) * BigInt(35 - steps), 100n);
        const factor = halfUp(BigInt(days) * 10_000n, 365n);
        const credit = halfUp(BigInt(halfUp(BigInt(federal) * 32n, 100n)) * BigInt(factor), 10_000n);
        expect(row.totalTaxCents).toBe(usd(Math.max(0, before - credit)));
        expect(row.warnings.map((warning) => warning.message).join(" ")).toContain("D-2441");
      },
    });
  });
});

describe("DC child tax credit repeal", () => {
  it.each([2022, 2023, 2024, 2025, 2026] as const)("grants no per-child credit in %i", (year) => {
    const result = calculateReturn(
      draft(year, 40_000, {
        filingStatus: "hoh",
        federalDependentCredits: {
          primaryTin: "work_ssn",
          specialSituations: false,
          dependents: [{ age: 4, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
        },
      }),
    );
    expect(lineAmount(result.state.lines, "28")).toBe(0);
    expect(result.state.refundableCreditsCents ?? 0).toBe(0);
    expect(result.state.totalTaxCents).toBeGreaterThan(0);
  });
});
