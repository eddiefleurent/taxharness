import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/params-years.js";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { minnesotaStandardDeductionReductionCents } from "../../src/tax/states/mn-tables.js";

type MidwestState = "WI" | "MN" | "MO" | "MI";

function w2(owner: "primary" | "spouse", wagesCents: number) {
  return { id: `w2-${owner}`, owner, employer: "Synthetic Corp", box1WagesCents: wagesCents, box2FedWithheldCents: 0 };
}

function pension1099r(owner: "primary" | "spouse", taxableCents: number, ira = false) {
  return {
    id: `r-${owner}-${ira ? "ira" : "plan"}`,
    payer: "Synthetic Pension Trust",
    box1GrossDistributionCents: taxableCents,
    box2aTaxableAmountCents: taxableCents,
    box7DistributionCode: "7",
    iraSepSimple: ira,
    owner,
  };
}

const itemizedScheduleA = {
  stateAndLocalTaxesCents: 0,
  mortgageInterestCents: d(22_000),
  realEstateTaxesCents: d(9_000),
  charitableCashCents: d(6_000),
};

function stateLine(result: ReturnType<typeof calculateReturn>, line: string): number {
  return result.state.lines.find((entry) => entry.line === line)?.amountCents ?? 0;
}

describe("WI itemized deduction credit and retirement subtractions", () => {
  it("credits 5% of eligible federal itemized deductions over the Wisconsin standard deduction", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "WI",
      filingStatus: "single",
      w2s: [w2("primary", d(140_000))],
      scheduleA: itemizedScheduleA,
    });
    expect(stateLine(result, "13")).toBe(d(1_400));
    expect(result.state.totalTaxCents).toBe(509_646);
  });

  it("claims no itemized credit when eligible deductions do not exceed the Wisconsin standard deduction", () => {
    const withSmallItemized: TaxReturnInputDraft = {
      taxYear: 2025,
      state: "WI",
      filingStatus: "single",
      w2s: [w2("primary", d(20_000))],
      scheduleA: { stateAndLocalTaxesCents: 0, mortgageInterestCents: d(5_000), charitableCashCents: 0 },
    };
    const withoutItemized: TaxReturnInputDraft = { taxYear: 2025, state: "WI", filingStatus: "single", w2s: [w2("primary", d(20_000))] };
    const result = calculateReturn(withSmallItemized);
    expect(stateLine(result, "13")).toBe(0);
    expect(result.state.totalTaxCents).toBe(calculateReturn(withoutItemized).state.totalTaxCents);
  });

  it("subtracts up to $5,000 of retirement income at age 65+ under the federal AGI limit", () => {
    const eligible = calculateReturn({
      taxYear: 2025,
      state: "WI",
      filingStatus: "single",
      primaryAge: 66,
      form1099Rs: [pension1099r("primary", d(14_900))],
    });
    expect(stateLine(eligible, "4d")).toBe(d(5_000));
    const tooYoung = calculateReturn({
      taxYear: 2025,
      state: "WI",
      filingStatus: "single",
      primaryAge: 64,
      form1099Rs: [pension1099r("primary", d(14_900))],
    });
    expect(stateLine(tooYoung, "4d")).toBe(0);
    expect(eligible.state.totalTaxCents).toBeLessThan(tooYoung.state.totalTaxCents);
  });

  it("does not subtract the $5,000 retirement income at or over the federal AGI limit", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "WI",
      filingStatus: "single",
      primaryAge: 66,
      w2s: [w2("primary", d(10_000))],
      form1099Rs: [pension1099r("primary", d(20_000))],
    });
    expect(stateLine(result, "4d")).toBe(0);
  });

  it("subtracts up to $24,000 at age 67+ from 2025 and forfeits Wisconsin credits", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2025,
      state: "WI",
      filingStatus: "single",
      primaryAge: 67,
      form1099Rs: [pension1099r("primary", d(60_000))],
      scheduleA: { stateAndLocalTaxesCents: 0, realEstateTaxesCents: d(9_000), charitableCashCents: 0 },
    };
    const result = calculateReturn(base);
    expect(stateLine(result, "4d")).toBe(d(24_000));
    expect(stateLine(result, "16b")).toBe(0);
    const younger = calculateReturn({ ...base, primaryAge: 66 });
    expect(stateLine(younger, "4d")).toBe(0);
    expect(result.state.totalTaxCents).toBeLessThan(younger.state.totalTaxCents);
    const before2025 = calculateReturn({ ...base, taxYear: 2024 });
    expect(stateLine(before2025, "4d")).toBe(0);
  });
});

describe("MN Schedule M1SA itemized deductions", () => {
  it("allows itemizing above the standard deduction with the $10,000 property-tax cap", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "MN",
      filingStatus: "single",
      w2s: [w2("primary", d(140_000))],
      scheduleA: itemizedScheduleA,
    });
    expect(stateLine(result, "4")).toBe(d(37_000));
    expect(result.state.lines.find((entry) => entry.line === "4")?.label).toContain("itemized");
    expect(result.state.totalTaxCents).toBe(653_174);
    const capped = calculateReturn({
      taxYear: 2025,
      state: "MN",
      filingStatus: "single",
      w2s: [w2("primary", d(140_000))],
      scheduleA: { ...itemizedScheduleA, realEstateTaxesCents: d(20_000) },
    });
    expect(stateLine(capped, "4")).toBe(d(38_000));
  });

  it("never leaves a larger standard deduction unused unless MFS spouse itemizing forces itemizing", () => {
    const small: TaxReturnInputDraft = {
      taxYear: 2025,
      state: "MN",
      filingStatus: "single",
      w2s: [w2("primary", d(60_000))],
      scheduleA: { stateAndLocalTaxesCents: 0, mortgageInterestCents: d(1_000), charitableCashCents: 0 },
    };
    expect(calculateReturn(small).state.totalTaxCents).toBe(
      calculateReturn({ taxYear: 2025, state: "MN", filingStatus: "single", w2s: [w2("primary", d(60_000))] }).state.totalTaxCents,
    );
    const forced = calculateReturn({ ...small, filingStatus: "mfs", spouseItemizes: true });
    expect(stateLine(forced, "4")).toBe(d(1_000));
    const notForced = calculateReturn({ ...small, filingStatus: "mfs", spouseItemizes: false });
    expect(forced.state.totalTaxCents).toBeGreaterThan(notForced.state.totalTaxCents);
  });

  it("applies the halved MFS 80% AGI threshold for 2023 through 2026 across standard and Schedule M1SA itemized deductions", () => {
    const cases = [
      { taxYear: 2023 as const, mfsFullAgiCents: d(500_000), formulaReductionAtLimitCents: 3_601_630, expectedStdRemainingCents: d(2_765) },
      { taxYear: 2024 as const, mfsFullAgiCents: d(526_875), formulaReductionAtLimitCents: 3_795_275, expectedStdRemainingCents: d(2_915) },
      { taxYear: 2025 as const, mfsFullAgiCents: d(541_575), formulaReductionAtLimitCents: 3_901_275, expectedStdRemainingCents: d(2_990) },
      { taxYear: 2026 as const, mfsFullAgiCents: d(553_875), formulaReductionAtLimitCents: 3_989_850, expectedStdRemainingCents: d(3_060) },
    ];
    const largeItemized = { stateAndLocalTaxesCents: 0, mortgageInterestCents: d(80_000), charitableCashCents: d(20_000) };
    for (const { taxYear, mfsFullAgiCents, formulaReductionAtLimitCents, expectedStdRemainingCents } of cases) {
      expect(minnesotaStandardDeductionReductionCents(taxYear, "mfs", mfsFullAgiCents, d(100_000))).toBe(formulaReductionAtLimitCents);
      expect(minnesotaStandardDeductionReductionCents(taxYear, "mfs", mfsFullAgiCents + 1, d(100_000))).toBe(d(80_000));

      const stdAtLimit = calculateReturn({ taxYear, state: "MN", filingStatus: "mfs", w2s: [w2("primary", mfsFullAgiCents)] });
      const stdAboveLimit = calculateReturn({ taxYear, state: "MN", filingStatus: "mfs", w2s: [w2("primary", mfsFullAgiCents + 1)] });
      expect(stateLine(stdAtLimit, "4")).toBe(expectedStdRemainingCents);
      expect(stateLine(stdAboveLimit, "4")).toBe(expectedStdRemainingCents);

      const itemizedAtLimit = calculateReturn({
        taxYear,
        state: "MN",
        filingStatus: "mfs",
        w2s: [w2("primary", mfsFullAgiCents)],
        scheduleA: largeItemized,
      });
      const itemizedAboveLimit = calculateReturn({
        taxYear,
        state: "MN",
        filingStatus: "mfs",
        w2s: [w2("primary", mfsFullAgiCents + 1)],
        scheduleA: largeItemized,
      });
      const expectedPreReductionItemizedCents = taxYear === 2026 ? 9_446_125 : d(100_000);
      const expectedItemizedAboveLimitCents = taxYear === 2026 ? 1_889_225 : d(20_000);
      expect(stateLine(itemizedAtLimit, "4")).toBe(expectedPreReductionItemizedCents - formulaReductionAtLimitCents);
      expect(stateLine(itemizedAboveLimit, "4")).toBe(expectedItemizedAboveLimitCents);
      expect(itemizedAboveLimit.state.totalTaxCents).toBeGreaterThan(itemizedAtLimit.state.totalTaxCents);
    }
  });

  it("does not apply an 80% AGI cliff to 2022 MFS returns and keeps non-MFS returns on the unhalved threshold", () => {
    const largeItemized = { stateAndLocalTaxesCents: 0, mortgageInterestCents: d(80_000), charitableCashCents: d(20_000) };
    expect(minnesotaStandardDeductionReductionCents(2022, "mfs", d(600_000), d(100_000))).toBe(1_490_925);
    const mn2022Mfs = calculateReturn({
      taxYear: 2022,
      state: "MN",
      filingStatus: "mfs",
      w2s: [w2("primary", d(600_000))],
      scheduleA: largeItemized,
    });
    expect(stateLine(mn2022Mfs, "4")).toBe(d(100_000) - 1_490_925);

    const nonMfsStatuses: FilingStatus[] = ["single", "mfj", "hoh"];
    for (const filingStatus of nonMfsStatuses) {
      expect(minnesotaStandardDeductionReductionCents(2025, filingStatus, d(600_000), d(100_000))).toBe(2_971_050);
      expect(minnesotaStandardDeductionReductionCents(2025, filingStatus, d(1_083_150) + 1, d(100_000))).toBe(d(80_000));
      const nonMfsMid = calculateReturn({
        taxYear: 2025,
        state: "MN",
        filingStatus,
        w2s: [w2("primary", d(600_000))],
        scheduleA: largeItemized,
      });
      expect(stateLine(nonMfsMid, "4")).toBe(d(100_000) - 2_971_050);
    }
  });
});

describe("MO itemized deductions and private pension exemption", () => {
  it("uses federal itemized deductions plus FICA taxes on Form MO-A Part 2 when itemizing federally", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "MO",
      filingStatus: "single",
      w2s: [w2("primary", d(140_000))],
      scheduleA: itemizedScheduleA,
    });
    expect(stateLine(result, "3")).toBe(d(47_710));
    expect(result.state.totalTaxCents).toBe(416_165);
  });

  it("keeps the Missouri standard deduction when the federal return takes the standard deduction", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "MO",
      filingStatus: "single",
      w2s: [w2("primary", d(60_000))],
      scheduleA: { stateAndLocalTaxesCents: 0, mortgageInterestCents: d(5_000), charitableCashCents: 0 },
    });
    expect(stateLine(result, "3")).toBe(d(15_750));
  });

  it("phases the $6,000 private pension exemption out dollar-for-dollar over the income limit", () => {
    const partial = calculateReturn({
      taxYear: 2025,
      state: "MO",
      filingStatus: "single",
      w2s: [w2("primary", d(10_000))],
      form1099Rs: [pension1099r("primary", d(20_000))],
    });
    expect(stateLine(partial, "8")).toBe(d(1_000));
    expect(partial.state.warnings.some((warning) => warning.code === "MO_PENSION_SOURCE_CHECK")).toBe(true);
    const phasedOut = calculateReturn({
      taxYear: 2025,
      state: "MO",
      filingStatus: "single",
      w2s: [w2("primary", d(10_000))],
      form1099Rs: [pension1099r("primary", d(60_000))],
    });
    expect(stateLine(phasedOut, "8")).toBe(0);
    expect(phasedOut.state.warnings.some((warning) => warning.code === "MO_PENSION_SOURCE_CHECK")).toBe(false);
  });

  it("splits MO combined-separate tax when one spouse has only unearned income", () => {
    const primaryOnly = calculateReturn({
      taxYear: 2025,
      state: "MO",
      filingStatus: "mfj",
      w2s: [w2("primary", d(50_000))],
      form1099Ints: [{ id: "int-1", payer: "Bank", owner: "primary", box1InterestCents: d(10_000) }],
      form1099Divs: [{ id: "div-1", payer: "Fund", owner: "primary", box1aOrdinaryDividendsCents: d(10_000) }],
    });
    const spouseUnearned = calculateReturn({
      taxYear: 2025,
      state: "MO",
      filingStatus: "mfj",
      w2s: [w2("primary", d(50_000))],
      form1099Ints: [{ id: "int-1", payer: "Bank", owner: "spouse", box1InterestCents: d(10_000) }],
      form1099Divs: [{ id: "div-1", payer: "Fund", owner: "spouse", box1aOrdinaryDividendsCents: d(10_000) }],
    });
    expect(primaryOnly.state.warnings.some((warning) => warning.code === "MO_COMBINED_SPOUSE_ESTIMATE")).toBe(false);
    expect(spouseUnearned.state.warnings.some((warning) => warning.code === "MO_COMBINED_SPOUSE_ESTIMATE")).toBe(true);
    expect(spouseUnearned.state.totalTaxCents).toBeLessThan(primaryOnly.state.totalTaxCents);

    const jointInt = calculateReturn({
      taxYear: 2025,
      state: "MO",
      filingStatus: "mfj",
      w2s: [w2("primary", d(50_000))],
      form1099Ints: [{ id: "int-j", payer: "Joint Bank", owner: "joint", box1InterestCents: d(20_000) + 1 }],
    });
    expect(jointInt.state.warnings.some((warning) => warning.code === "MO_COMBINED_SPOUSE_ESTIMATE")).toBe(true);
    expect(jointInt.state.totalTaxCents).toBeLessThan(primaryOnly.state.totalTaxCents);

    const omittedOwnerInt = calculateReturn({
      taxYear: 2025,
      state: "MO",
      filingStatus: "mfj",
      w2s: [w2("primary", d(50_000))],
      form1099Ints: [{ id: "int-o", payer: "Bank", box1InterestCents: d(20_000) }],
    });
    expect(omittedOwnerInt.state.warnings.some((warning) => warning.code === "MO_COMBINED_SPOUSE_ESTIMATE")).toBe(false);

    const spouseUnemploymentAndWinnings = calculateReturn({
      taxYear: 2025,
      state: "MO",
      filingStatus: "mfj",
      w2s: [w2("primary", d(50_000))],
      form1099Gs: [{ id: "g-1", owner: "spouse", box1UnemploymentCents: d(10_000) }],
      formW2Gs: [{ id: "wg-1", owner: "spouse", box1GrossWinningsCents: d(10_000) }],
    });
    expect(spouseUnemploymentAndWinnings.state.warnings.some((warning) => warning.code === "MO_COMBINED_SPOUSE_ESTIMATE")).toBe(true);
    expect(spouseUnemploymentAndWinnings.state.totalTaxCents).toBeLessThan(primaryOnly.state.totalTaxCents);

    const capGain2024 = calculateReturn({
      taxYear: 2024,
      state: "MO",
      filingStatus: "mfj",
      w2s: [w2("primary", d(50_000))],
      capitalLots: [
        {
          id: "lot-s",
          source: "1099-b",
          broker: "Broker",
          description: "Stock",
          term: "long",
          proceedsCents: d(30_000),
          costBasisCents: d(10_000),
          owner: "spouse",
        },
      ],
    });
    expect(capGain2024.state.warnings.some((warning) => warning.code === "MO_COMBINED_SPOUSE_ESTIMATE")).toBe(true);

    const capGain2025 = calculateReturn({
      taxYear: 2025,
      state: "MO",
      filingStatus: "mfj",
      w2s: [w2("primary", d(50_000))],
      capitalLots: [
        {
          id: "lot-s",
          source: "1099-b",
          broker: "Broker",
          description: "Stock",
          term: "long",
          proceedsCents: d(30_000),
          costBasisCents: d(10_000),
          owner: "spouse",
        },
      ],
    });
    expect(capGain2025.state.warnings.some((warning) => warning.code === "MO_COMBINED_SPOUSE_ESTIMATE")).toBe(false);
  });
});

describe("MI self-employment tax addback", () => {
  it("adds back the federal half-SE-tax deduction so Schedule C profit taxes like wages", () => {
    const selfEmployed = calculateReturn({
      taxYear: 2025,
      state: "MI",
      filingStatus: "single",
      scheduleCNetProfitCents: d(95_000),
      scheduleCOwner: "primary",
    });
    expect(stateLine(selfEmployed, "1a")).toBeGreaterThan(0);
    const wages = calculateReturn({ taxYear: 2025, state: "MI", filingStatus: "single", w2s: [w2("primary", d(95_000))] });
    expect(stateLine(wages, "1a")).toBe(0);
    expect(selfEmployed.state.totalTaxCents).toBe(wages.state.totalTaxCents);
    expect(selfEmployed.state.totalTaxCents).toBe(379_100);
  });
});

describe("WI, MN, MO, and MI states stay monotone in income", () => {
  const states: MidwestState[] = ["WI", "MN", "MO", "MI"];
  const statuses: FilingStatus[] = ["single", "mfj", "mfs", "hoh"];
  it("state tax does not fall when wages rise", () => {
    for (const state of states) {
      for (const filingStatus of statuses) {
        const joint = filingStatus === "mfj";
        const at = (wagesCents: number) =>
          calculateReturn({
            taxYear: 2025,
            state,
            filingStatus,
            w2s: [w2("primary", wagesCents), ...(joint ? [w2("spouse", wagesCents)] : [])],
            scheduleCNetProfitCents: wagesCents,
            scheduleCOwner: "primary",
          }).state.totalTaxCents;
        let previous = -1;
        for (const wages of [d(0), d(20_000), d(60_000), d(140_000)]) {
          const tax = at(wages);
          expect(tax).toBeGreaterThanOrEqual(previous);
          previous = tax;
        }
      }
    }
  });

  it("pools WI 67+ retirement subtraction to $48,000 combined, uses year-specific MO SALT cap, and uses $25k pension threshold for MO QSS", () => {
    const wiOneEarner = calculateReturn({
      taxYear: 2025,
      state: "WI",
      filingStatus: "mfj",
      primaryAge: 68,
      spouseAge: 68,
      form1099Rs: [
        { id: "r1", owner: "primary", payer: "Fund", box1GrossDistributionCents: d(60_000), box2aTaxableAmountCents: d(60_000) },
      ],
    });
    const wiTwoEarners = calculateReturn({
      taxYear: 2025,
      state: "WI",
      filingStatus: "mfj",
      primaryAge: 68,
      spouseAge: 68,
      form1099Rs: [
        { id: "r1", owner: "primary", payer: "Fund", box1GrossDistributionCents: d(30_000), box2aTaxableAmountCents: d(30_000) },
        { id: "r2", owner: "spouse", payer: "Fund", box1GrossDistributionCents: d(30_000), box2aTaxableAmountCents: d(30_000) },
      ],
    });
    expect(wiOneEarner.state.taxableIncomeCents).toBe(wiTwoEarners.state.taxableIncomeCents);
    expect(stateLine(wiOneEarner, "4d")).toBe(d(48_000));

    const wiOneSpouse68 = calculateReturn({
      taxYear: 2025,
      state: "WI",
      filingStatus: "mfj",
      primaryAge: 68,
      spouseAge: 66,
      form1099Rs: [
        { id: "r1", owner: "primary", payer: "Fund", box1GrossDistributionCents: d(60_000), box2aTaxableAmountCents: d(60_000) },
      ],
    });
    expect(stateLine(wiOneSpouse68, "4d")).toBe(d(24_000));
    expect(wiOneSpouse68.state.taxableIncomeCents).toBeGreaterThan(wiOneEarner.state.taxableIncomeCents);

    const mo2024 = calculateReturn({
      taxYear: 2024,
      state: "MO",
      filingStatus: "single",
      w2s: [w2("primary", d(120_000))],
      scheduleA: {
        stateAndLocalTaxesCents: d(15_000),
        realEstateTaxesCents: d(15_000),
        mortgageInterestCents: d(15_000),
        charitableCashCents: d(5_000),
      },
    });
    expect(mo2024.state.taxableIncomeCents).toBeLessThan(d(120_000) - d(25_000));

    const moQss = calculateReturn({
      taxYear: 2025,
      state: "MO",
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      w2s: [w2("primary", d(24_000))],
      form1099Rs: [
        { id: "r1", owner: "primary", payer: "Pension", box1GrossDistributionCents: d(10_000), box2aTaxableAmountCents: d(10_000) },
      ],
    });
    const moMfj = calculateReturn({
      taxYear: 2025,
      state: "MO",
      filingStatus: "mfj",
      w2s: [w2("primary", d(24_000))],
      form1099Rs: [
        { id: "r1", owner: "primary", payer: "Pension", box1GrossDistributionCents: d(10_000), box2aTaxableAmountCents: d(10_000) },
      ],
    });
    expect(moQss.state.taxableIncomeCents).toBeGreaterThan(moMfj.state.taxableIncomeCents);
  });

  it("adds only the non-deductible half of self-employment tax to Missouri itemized deductions in 2022 through 2026", () => {
    for (const taxYear of [2022, 2023, 2024, 2025, 2026] as const) {
      const result = calculateReturn({
        taxYear,
        state: "MO",
        filingStatus: "single",
        scheduleCNetProfitCents: d(100_000),
        scheduleCOwner: "primary",
        scheduleA: { stateAndLocalTaxesCents: 0, realEstateTaxesCents: d(8_000), mortgageInterestCents: d(20_000), charitableCashCents: 0 },
      });
      expect(result.invariants).toEqual([]);
      expect(result.federal.deductionUsed).toBe("itemized");
      expect(stateLine(result, "3")).toBe(3_506_477);
    }
  });

  it("subtracts zero state income tax on Form MO-A when general sales tax is elected in 2022 through 2026", () => {
    for (const taxYear of [2022, 2023, 2024, 2025, 2026] as const) {
      const withSalesElection = calculateReturn({
        taxYear,
        state: "MO",
        filingStatus: "single",
        w2s: [w2("primary", d(100_000))],
        scheduleA: {
          stateAndLocalTaxesCents: d(2_000),
          stateAndLocalGeneralSalesTaxCents: d(8_000),
          realEstateTaxesCents: d(6_000),
          mortgageInterestCents: d(15_000),
          charitableCashCents: 0,
        },
      });
      const withoutStateIncomeTax = calculateReturn({
        taxYear,
        state: "MO",
        filingStatus: "single",
        w2s: [w2("primary", d(100_000))],
        scheduleA: {
          stateAndLocalTaxesCents: 0,
          stateAndLocalGeneralSalesTaxCents: d(8_000),
          realEstateTaxesCents: d(6_000),
          mortgageInterestCents: d(15_000),
          charitableCashCents: 0,
        },
      });
      expect(withSalesElection.invariants).toEqual([]);
      expect(withSalesElection.federal.deductionUsed).toBe("itemized");
      expect(stateLine(withSalesElection, "3")).toBe(stateLine(withoutStateIncomeTax, "3"));
      expect(stateLine(withSalesElection, "3")).toBe(d(taxYear < 2025 ? 32_650 : 36_650));
    }
  });
});
