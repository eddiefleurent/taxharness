import { describe, expect, it } from "vitest";
import type { MdCounty, StateResidency, TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { runProperty } from "../../helpers/property-harness.js";

type Draft = TaxReturnInputDraft;
type Row = { line: string; amountCents: number };

const usd = (dollars: number) => dollars * 100;
const halfUp = (num: bigint, den: bigint) => Number((2n * num + den) / (2n * den));
const share = (dollars: number, millionths: number) => halfUp(BigInt(dollars) * BigInt(millionths), 1_000_000n);
const lineAmount = (lines: readonly Row[], line: string) => lines.find((row) => row.line === line)?.amountCents ?? 0;
const YEARS = [2022, 2023, 2024, 2025, 2026] as const;
const POVERTY_ONE: Record<TaxYear, number> = { 2022: 13_590, 2023: 14_580, 2024: 15_060, 2025: 15_650, 2026: 15_960 };

const single = (taxYear: TaxYear, wages: number, extra: Partial<Draft> = {}): Draft => ({
  taxYear,
  filingStatus: "single",
  state: "MD",
  roundingMode: "wholeDollar",
  primaryAge: 40,
  w2s: [{ id: "w", owner: "primary", employer: "Co", state: "MD", box1WagesCents: usd(wages), box2FedWithheldCents: 0 }],
  ...extra,
});

const interest = (bank: number, treasury = 0): Partial<Draft> => ({
  form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: usd(bank), box3UsTreasuryInterestCents: usd(treasury) }],
});

const residency = (entry: Omit<Partial<StateResidency>, "state">): Partial<Draft> => ({
  partYearStates: [{ state: "MD", residency: "nonresident", ...entry }],
});

const child = (age: number, disabled = false) => ({
  age,
  qualifyingChildUnder17: age < 17,
  meetsCitizenshipRequirement: true,
  tin: "work_ssn" as const,
  ...(disabled ? { isDisabled: true } : {}),
});

const withChildren = (...dependents: ReturnType<typeof child>[]): Partial<Draft> => ({
  filingStatus: "hoh",
  federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents },
});

const stateOf = (draft: Draft) => calculateReturn(draft).state;

describe("Maryland Form 502 line 8: state and local tax refunds", () => {
  const withRefund = (refund: number): Partial<Draft> => ({
    form1099Gs: [
      { id: "g", owner: "primary", box1UnemploymentCents: 0, box2StateLocalRefundCents: usd(refund), box4FederalWithholdingCents: 0 },
    ],
    priorYearStateRefundWorksheet: {
      itemizedDeductions: true,
      itemizedExcessOverStandardCents: usd(9_000),
      saltPaidCents: usd(8_000),
      saltCapCents: usd(10_000),
    },
  });

  it("subtracts a $2,000 refund: a Montgomery filer with $80,000 of 2025 wages still owes $5,788", () => {
    const result = calculateReturn(single(2025, 80_000, { mdCounty: "Montgomery", ...withRefund(2_000) }));
    expect(result.federal.agiCents).toBe(usd(82_000));
    expect(lineAmount(result.state.lines, "8")).toBe(usd(2_000));
    expect(lineAmount(result.state.lines, "16")).toBe(usd(80_000));
    expect(result.state.totalTaxCents).toBe(usd(5_788));
  });

  it("makes Maryland taxable income independent of the refund below the exemption phaseout (property)", () => {
    runProperty({
      name: "MD line 8 neutrality",
      runs: 30,
      baseSeed: 0x3d_0008,
      generate: (rng) => ({ year: rng.pick(YEARS), wages: rng.int(20_000, 90_000), refund: rng.int(1, 7_000) }),
      check: ({ year, wages, refund }) => {
        expect(stateOf(single(year, wages, withRefund(refund))).taxableIncomeCents).toBe(stateOf(single(year, wages)).taxableIncomeCents);
      },
    });
  });
});

describe("Maryland filing status 6 (dependent taxpayer)", () => {
  it("gives a filer another person can claim no $3,200 exemption and no poverty level credit", () => {
    const lines = stateOf(single(2025, 14_000, { primaryAge: 19, primaryClaimable: true })).lines;
    expect(lineAmount(lines, "19")).toBe(0);
    expect(lineAmount(lines, "20")).toBe(usd(14_000 - 3_350));
    expect(lineAmount(lines, "23")).toBe(0);
  });
});

describe("Maryland state poverty level credit (Form 502 line 23, Worksheet 18B)", () => {
  it("credits 5% of $5,000 of wages against the tax on $15,000 of income", () => {
    const lines = stateOf(single(2025, 5_000, interest(10_000))).lines;
    expect(lineAmount(lines, "23")).toBe(usd(250));
    expect(lineAmount(lines, "21")).toBeGreaterThan(usd(250));
    expect(lineAmount(lines, "27")).toBe(lineAmount(lines, "21") - usd(250));
  });

  it("stops at the poverty guideline and never exceeds the tax (property)", () => {
    runProperty({
      name: "MD Worksheet 18B",
      runs: 60,
      baseSeed: 0x3d_0023,
      generate: (rng) => ({ year: rng.pick(YEARS), wages: rng.int(1_000, 17_000), bank: rng.int(0, 9_000) }),
      check: ({ year, wages, bank }) => {
        const lines = stateOf(single(year, wages, interest(bank))).lines;
        const credit = wages + bank < POVERTY_ONE[year] ? usd(share(wages, 50_000)) : 0;
        expect(lineAmount(lines, "23")).toBe(credit);
        expect(lineAmount(lines, "27")).toBe(Math.max(0, lineAmount(lines, "21") - credit));
      },
    });
  });

  it("applies the Maryland income factor for movers (502) and commuters (505 line 33)", () => {
    const mover = calculateReturn(
      single(2025, 6_000, { ...interest(8_000), ...residency({ residency: "part_year", stateSourceIncomeCents: usd(10_500) }) }),
    ).stateReturns![0]!;
    expect(lineAmount(mover.lines, "23")).toBe(usd(share(300, 750_000)));
    const commuter = calculateReturn(single(2025, 6_000, { ...interest(8_000), ...residency({ stateSourceIncomeCents: usd(10_500) }) }))
      .stateReturns![0]!;
    expect(lineAmount(commuter.lines, "33")).toBe(usd(225));
    expect(commuter.totalTaxCents).toBe(Math.max(0, lineAmount(commuter.lines, "32e") - usd(225)));
  });
});

describe("Maryland senior credit (Form 502CR Part M)", () => {
  const credit = (draft: Draft) => {
    const lines = stateOf(draft).lines;
    return lineAmount(lines, "21") - lineAmount(lines, "27");
  };

  it.each([
    ["single", {}, 100_000, 1_000],
    ["single", {}, 100_001, 0],
    ["hoh", {}, 150_000, 1_750],
    ["hoh", {}, 150_001, 0],
    ["mfj", { qualifyingSurvivingSpouse: true }, 150_000, 1_750],
    ["mfj", { spouseAge: 60 }, 150_000, 1_000],
    ["mfj", { spouseAge: 66 }, 150_000, 1_750],
  ] as const)("gives a 66-year-old %s filer %o with $%i of income $%i", (filingStatus, extra, wages, expected) => {
    expect(credit(single(2024, wages, { primaryAge: 66, filingStatus, ...extra }))).toBe(usd(expected));
  });
});

describe("Maryland deduction choice (Instruction 16)", () => {
  it("falls back to the $3,350 standard deduction when the 7.5% phaseout erases $20,000 of itemized deductions", () => {
    const lines = stateOf(single(2025, 500_000, { electItemized: true, scheduleA: { mortgageInterestCents: usd(20_000) } })).lines;
    expect(lineAmount(lines, "17")).toBe(usd(3_350));
  });

  it("always takes the larger deduction of a federal itemizer (property)", () => {
    runProperty({
      name: "MD larger deduction",
      runs: 30,
      baseSeed: 0x3d_0016,
      generate: (rng) => ({ wages: rng.int(150_000, 700_000), mortgage: rng.int(16_000, 40_000) }),
      check: ({ wages, mortgage }) => {
        const phaseout = halfUp(BigInt(Math.max(0, wages - 200_000)) * 75n, 1_000n);
        const lines = stateOf(single(2025, wages, { electItemized: true, scheduleA: { mortgageInterestCents: usd(mortgage) } })).lines;
        expect(lineAmount(lines, "17")).toBe(usd(Math.max(3_350, mortgage - phaseout)));
      },
    });
  });
});

describe("Maryland local tax rates for 2022 and 2023", () => {
  it.each([
    ["St. Mary's", 31_000],
    ["Washington", 30_000],
  ] as const)("charges %s residents %i millionths in 2022", (county, rate) => {
    const lines = stateOf(single(2022, 60_000, { mdCounty: county })).lines;
    expect(lineAmount(lines, "28")).toBe(usd(share(lineAmount(lines, "20") / 100, rate)));
  });

  it("taxes 2023 Anne Arundel income over $50,000 at 2.81% for every filing status (property)", () => {
    runProperty({
      name: "Anne Arundel 2023",
      runs: 40,
      baseSeed: 0x3d_2023,
      generate: (rng) => ({ filingStatus: rng.pick(["single", "hoh", "mfj", "mfs"] as const), wages: rng.int(20_000, 700_000) }),
      check: ({ filingStatus, wages }) => {
        const lines = stateOf(single(2023, wages, { filingStatus, mdCounty: "Anne Arundel" })).lines;
        const taxable = lineAmount(lines, "20") / 100;
        const expected = halfUp(BigInt(Math.min(taxable, 50_000)) * 270n + BigInt(Math.max(0, taxable - 50_000)) * 281n, 10_000n);
        expect(lineAmount(lines, "28")).toBe(usd(expected));
      },
    });
  });

  it("figures the Anne Arundel local earned income credit at the fixed .0270 rate (property)", () => {
    runProperty({
      name: "Anne Arundel local EIC",
      runs: 40,
      baseSeed: 0x3d_0029,
      generate: (rng) => ({ year: rng.pick([2023, 2024, 2025, 2026] as const), wages: rng.int(16_000, 45_000) }),
      check: ({ year, wages }) => {
        const result = calculateReturn(
          single(year, wages, {
            ...withChildren(child(8)),
            mdCounty: "Anne Arundel" satisfies MdCounty,
            earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true, allRequiredSsnsValidForEmployment: true },
          }),
        );
        const federalCredit = result.federal.earnedIncomeCreditCents / 100;
        const grossLocal = lineAmount(result.state.lines, "28");
        expect(lineAmount(result.state.lines, "29")).toBe(Math.min(grossLocal, usd(share(federalCredit, 270_000))));
      },
    });
  });
});

describe("Maryland child and dependent care credit limits (Form 502CR Part B)", () => {
  const care = (taxYear: TaxYear, wages: number) =>
    stateOf(
      single(taxYear, wages, {
        ...withChildren(child(5)),
        dependentCareExpensesCents: usd(3_000),
        dependentCareQualifyingPersons: 1,
        form2441: { qualifyingPersonsCount: 1 },
      } as Partial<Draft>),
    );
  const creditDollars = (taxYear: TaxYear, wages: number) => {
    const { lines } = care(taxYear, wages);
    return (lineAmount(lines, "21") - lineAmount(lines, "27")) / 100;
  };

  it("does not apply the 2026 care credit against county tax when the senior credit clears state tax", () => {
    const result = calculateReturn(
      single(2026, 62_900, {
        ...withChildren(child(5)),
        primaryAge: 70,
        mdCounty: "Montgomery",
        electItemized: true,
        scheduleA: { mortgageInterestCents: usd(32_000) },
        dependentCareExpensesCents: usd(3_000),
        dependentCareQualifyingPersons: 1,
      }),
    );
    expect(result.federal.childAndDependentCareCreditCents).toBeGreaterThan(0);
    expect(lineAmount(result.state.lines, "21")).toBeGreaterThan(usd(500));
    expect(lineAmount(result.state.lines, "27")).toBe(0);
    expect(result.state.totalTaxCents).toBe(lineAmount(result.state.lines, "28"));
  });

  it.each([
    [2025, "single", 60_900],
    [2025, "mfj", 91_400],
    [2026, "single", 62_900],
    [2026, "mfj", 94_350],
  ] as const)("refunds the %i Worksheet 21B excess for %s through $%i", (year, filingStatus, cap) => {
    const atAgi = (agi: number) => {
      const wages = single(year, 6_000).w2s![0]!;
      const joint = filingStatus === "mfj";
      return stateOf(
        single(year, 6_000, {
          ...withChildren(child(5)),
          filingStatus,
          w2s: joint ? [wages, { ...wages, id: "sp", owner: "spouse" }] : [wages],
          ...interest(0, agi - (joint ? 12_000 : 6_000)),
          dependentCareExpensesCents: usd(3_000),
          dependentCareQualifyingPersons: 1,
        }),
      );
    };
    const eligible = atAgi(cap);
    expect(lineAmount(eligible.lines, "21")).toBe(0);
    expect(eligible.refundableCreditsCents).toBeGreaterThan(0);
    expect(atAgi(cap + 1).refundableCreditsCents ?? 0).toBe(0);
  });

  it.each([
    [2023, 103_650, 121],
    [2023, 103_651, 0],
    [2024, 103_000, 121],
    [2024, 103_001, 119],
    [2024, 104_001, 117],
    [2024, 109_300, 108],
    [2024, 109_301, 0],
    [2025, 112_100, 111],
    [2025, 112_101, 0],
  ] as const)("allows an individual filer in %i with $%i a $%i credit on a $600 federal credit", (year, wages, expected) => {
    expect(creditDollars(year, wages)).toBe(expected);
  });

  it.each([
    [2022, 55_750],
    [2023, 56_300],
    [2024, 59_400],
  ] as const)("keeps the %i credit refundable up to $%i of federal AGI", (year, cap) => {
    expect(care(year, cap).absorbedRefundableCreditsCents ?? 0).toBeGreaterThan(0);
    expect(care(year, cap + 1).absorbedRefundableCreditsCents ?? 0).toBe(0);
  });
});

describe("Maryland 2022 child tax credit (Worksheet 21C)", () => {
  const credit = (wages: number, ...dependents: ReturnType<typeof child>[]) =>
    lineAmount(stateOf(single(2022, wages, withChildren(...dependents))).lines, "45");

  it("pays $500 per disabled child under 17 when federal AGI is $6,000 or less", () => {
    expect(credit(5_000, child(10, true))).toBe(usd(500));
    expect(credit(6_000, child(10, true), child(3, true))).toBe(usd(1_000));
    expect(credit(6_001, child(10, true))).toBe(0);
    expect(credit(5_000, child(3))).toBe(0);
    expect(credit(5_000, child(17, true))).toBe(0);
  });
});

describe("Maryland Form 505NR factors use federal AGI (line 3)", () => {
  it("prorates a 2025 commuter's deduction and exemption on $80,000 of federal AGI with $20,000 of Treasury interest", () => {
    const row = calculateReturn(single(2025, 60_000, { ...interest(0, 20_000), ...residency({ stateSourceIncomeCents: usd(30_000) }) }))
      .stateReturns![0]!;
    expect(lineAmount(row.lines, "505NR 10a")).toBe(usd(1_256));
    expect(lineAmount(row.lines, "505NR 12")).toBe(usd(1_200));
    expect(lineAmount(row.lines, "505NR 13")).toBe(usd(27_544));
    expect(lineAmount(row.lines, "505NR 1")).toBe(usd(55_087));
  });

  it("recomputes the 2022-2024 standard deduction on Maryland-source income (line 8a, property)", () => {
    const limits = { 2022: [1_600, 2_400], 2023: [1_700, 2_550], 2024: [1_800, 2_700] } as const;
    runProperty({
      name: "MD 505NR line 8a",
      runs: 40,
      baseSeed: 0x3d_0505,
      generate: (rng) => ({ year: rng.pick([2022, 2023, 2024] as const), wages: rng.int(20_000, 90_000), sourcePercent: rng.int(5, 100) }),
      check: ({ year, wages, sourcePercent }) => {
        const source = Math.floor((wages * sourcePercent) / 100);
        const row = calculateReturn(single(year, wages, residency({ stateSourceIncomeCents: usd(source) }))).stateReturns![0]!;
        const factor = halfUp(BigInt(source) * 1_000_000n, BigInt(wages));
        const [least, most] = limits[year];
        const line8a = Math.max(least, Math.min(most, share(source, 150_000)));
        expect(lineAmount(row.lines, "505NR 10a")).toBe(usd(share(line8a, factor)));
        expect(lineAmount(row.lines, "505NR 12")).toBe(usd(share(3_200, factor)));
      },
    });
  });
});
