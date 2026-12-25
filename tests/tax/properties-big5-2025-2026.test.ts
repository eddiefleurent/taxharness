import { describe, expect, it } from "vitest";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { StateReturnResult } from "../../src/tax/states/index.js";
import { calculateCalEitcCents, calculateCaYctcCents } from "../../src/tax/states/jurisdictions/ca.js";
import { CA_YEARS } from "../../src/tax/states/jurisdictions/ca-parameters.js";

const RATE = (baseCents: number, num: bigint, den: bigint) => Number((2n * BigInt(baseCents) * num + den) / (2n * den));

function withWages(
  state: "CA" | "NY" | "NJ" | "VA" | "MD",
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesCents: number,
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    state,
    taxYear,
    filingStatus,
    roundingMode: "cents",
    w2s: [{ id: "wages", owner: "primary", employer: "Employer", state, box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
    ...extra,
  };
}

function lineAmount(state: StateReturnResult, line: string): number | undefined {
  return state.lines.find((row) => row.line === line)?.amountCents;
}

function withDep(extra: TaxReturnInputDraft, age: number, depExtra: object = {}): TaxReturnInputDraft {
  return { ...extra, federalDependentCredits: { dependents: [{ age, ...depExtra }] } };
}

describe("California 2025-2026 statutory parameters", () => {
  it("matches FTB Schedule X anchors at $125,000 taxable income", () => {
    const y2025 = calculateReturn(withWages("CA", 2025, "single", 13_070_600)).state;
    expect(y2025.taxableIncomeCents).toBe(12_500_000);
    expect(lineAmount(y2025, "31")).toBe(806_364);
    const y2026 = calculateReturn(withWages("CA", 2026, "single", 13_090_000)).state;
    expect(y2026.taxableIncomeCents).toBe(12_500_000);
    expect(lineAmount(y2026, "31")).toBe(794_256);
  });

  it("applies the $6-per-$2,500 exemption credit phaseout from the 2025 threshold", () => {
    expect(lineAmount(calculateReturn(withWages("CA", 2025, "single", 25_220_300)).state, "32")).toBe(15_300);
    expect(lineAmount(calculateReturn(withWages("CA", 2025, "single", 25_220_400)).state, "32")).toBe(14_700);
    expect(lineAmount(calculateReturn(withWages("CA", 2025, "single", 30_000_000)).state, "32")).toBe(3_300);
  });

  it("imposes the 1% Behavioral Health Services Tax only above $1M taxable income", () => {
    expect(lineAmount(calculateReturn(withWages("CA", 2025, "single", 110_570_600)).state, "62")).toBe(100_000);
    expect(lineAmount(calculateReturn(withWages("CA", 2026, "single", 110_590_000)).state, "62")).toBe(100_000);
    expect(lineAmount(calculateReturn(withWages("CA", 2025, "single", 100_570_500)).state, "62")).toBe(0);
  });

  it("computes 2026 CalEITC phase-in amounts from the statutory rates", () => {
    const year2026 = CA_YEARS[2026];
    expect(calculateCalEitcCents(500_000, 500_000, 1, year2026, RATE)).toBe(144_500);
    expect(calculateCalEitcCents(400_000, 400_000, 0, year2026, RATE)).toBe(26_010);
    expect(calculateCalEitcCents(340_500, 340_500, 0, year2026, RATE)).toBe(22_141);
    expect(calculateCalEitcCents(481_900, 481_900, 0, year2026, RATE)).toBe(31_300);
    expect(calculateCalEitcCents(3_405_000, 3_405_000, 2, year2026, RATE)).toBe(0);
    expect(calculateCalEitcCents(3_405_001, 3_405_001, 2, year2026, RATE)).toBe(0);
  });

  it("keeps the full 2026 YCTC below its indexed phaseout threshold", () => {
    const year2026 = CA_YEARS[2026];
    expect(calculateCaYctcCents(100_000, 2_700_000, 2_700_000, 0, 2_700_000, 1, year2026, RATE)).toBe(122_900);
    expect(calculateCaYctcCents(100_000, 2_835_700, 2_835_700, 0, 2_835_700, 1, year2026, RATE)).toBe(122_900);
    expect(calculateCaYctcCents(100_000, 3_385_000, 3_385_000, 0, 3_385_000, 1, year2026, RATE)).toBe(4_318);
    expect(calculateCaYctcCents(100_000, 3_405_000, 3_405_000, 0, 3_405_000, 1, year2026, RATE)).toBe(0);
    expect(calculateCaYctcCents(100_000, 3_405_100, 3_405_100, 0, 3_405_100, 1, year2026, RATE)).toBe(0);
  });

  it("itemizes 2026 California deductions capped at 50% of AGI for charitable gifts", () => {
    const result = calculateReturn(withWages("CA", 2026, "single", 2_000_000, { scheduleA: { charitableCashCents: 1_500_000 } })).state;
    expect(lineAmount(result, "18")).toBe(1_000_000);
    expect(result.taxableIncomeCents).toBe(1_000_000);
  });
});

describe("New York 2025-2026 statutory parameters", () => {
  it("matches the 2025 single schedule and the enacted 2026 0.1-point cut", () => {
    expect(lineAmount(calculateReturn(withWages("NY", 2025, "single", 10_000_000)).state, "39")).toBe(495_175);
    expect(lineAmount(calculateReturn(withWages("NY", 2026, "single", 10_000_000)).state, "39")).toBe(485_975);
  });

  it("uses the printed 2026 single recapture base of $567", () => {
    expect(lineAmount(calculateReturn(withWages("NY", 2026, "single", 30_800_000)).state, "39")).toBe(2_054_945);
  });

  it("gates 9.65% and 10.30% millionaire recapture on NY AGI even when deductions reduce taxable income", () => {
    expect(lineAmount(calculateReturn(withWages("NY", 2024, "mfj", 217_000_000)).state, "39")).toBe(16_521_659);
    const single965 = withWages("NY", 2024, "single", 120_000_000, { scheduleA: { charitableCashCents: 40_000_000 } });
    expect(lineAmount(calculateReturn(single965).state, "39")).toBe(9_650_000);
    const single1030 = withWages("NY", 2024, "single", 600_000_000, { scheduleA: { charitableCashCents: 200_000_000 } });
    expect(lineAmount(calculateReturn(single1030).state, "39")).toBe(51_500_000);
    const zeroTaxable = withWages("NY", 2024, "single", 120_000_000, { scheduleA: { charitableCashCents: 240_000_000 } });
    expect(calculateReturn(zeroTaxable).state.taxableIncomeCents).toBe(0);
    expect(lineAmount(calculateReturn(zeroTaxable).state, "39")).toBe(0);
    const wholeDollarMfj = calculateReturn(withWages("NY", 2024, "mfj", 217_000_000, { roundingMode: "wholeDollar" })).state;
    expect(lineAmount(wholeDollarMfj, "39")).toBe(16_521_600);
  });

  it("pays the enhanced Empire State Child Credit for 2025 and 2026", () => {
    const twoKids = withDep(withWages("NY", 2025, "single", 3_000_000), 2);
    twoKids.federalDependentCredits = { dependents: [{ age: 2 }, { age: 10 }] };
    expect(lineAmount(calculateReturn(twoKids).state, "63")).toBe(133_000);
    const under4of2026 = withDep(withWages("NY", 2026, "single", 3_000_000), 3);
    expect(lineAmount(calculateReturn(under4of2026).state, "63")).toBe(100_000);
    const phased = withDep(withWages("NY", 2026, "single", 8_000_000), 10);
    expect(lineAmount(calculateReturn(phased).state, "63")).toBe(41_750);
  });

  it("computes New York City tax from the resident schedule", () => {
    const draft = withWages("NY", 2025, "single", 10_000_000, { nyLocalResidency: { nycFullYearResident: true } });
    expect(lineAmount(calculateReturn(draft).state, "47a")).toBe(344_092);
  });
});

describe("New Jersey 2025-2026 statutory parameters", () => {
  it("matches single schedule anchors including the 10.75% millionaire rate", () => {
    expect(lineAmount(calculateReturn(withWages("NJ", 2025, "single", 60_000_000)).state, "43")).toBe(3_860_405);
    expect(lineAmount(calculateReturn(withWages("NJ", 2025, "single", 110_100_000)).state, "43")).toBe(8_532_375);
    expect(lineAmount(calculateReturn(withWages("NJ", 2026, "single", 110_100_000)).state, "43")).toBe(8_532_375);
  });

  it("grants the $1,000 blind exemption in addition to regular and senior exemptions", () => {
    expect(calculateReturn(withWages("NJ", 2025, "single", 6_000_000)).state.taxableIncomeCents).toBe(5_900_000);
    expect(calculateReturn(withWages("NJ", 2025, "single", 6_000_000, { primaryBlind: true })).state.taxableIncomeCents).toBe(5_800_000);
    expect(
      calculateReturn(withWages("NJ", 2026, "single", 6_000_000, { primaryBlind: true, primaryAge: 70 })).state.taxableIncomeCents,
    ).toBe(5_700_000);
  });

  it("pays the tiered Child Tax Credit, increased 25% for 2026", () => {
    expect(lineAmount(calculateReturn(withDep(withWages("NJ", 2025, "single", 2_500_000), 3)).state, "65")).toBe(100_000);
    expect(lineAmount(calculateReturn(withDep(withWages("NJ", 2026, "single", 2_500_000), 3)).state, "65")).toBe(125_000);
    expect(lineAmount(calculateReturn(withDep(withWages("NJ", 2025, "single", 3_250_000), 3)).state, "65")).toBe(100_000);
    expect(lineAmount(calculateReturn(withDep(withWages("NJ", 2025, "single", 3_250_100), 3)).state, "65")).toBe(80_000);
    expect(lineAmount(calculateReturn(withDep(withWages("NJ", 2025, "single", 2_500_000), 6)).state, "65")).toBeUndefined();
  });

  it("excludes retirement income under the $75,000 single cap and the other-retirement worksheet", () => {
    const pensionOnly = withWages("NJ", 2025, "single", 0, {
      primaryAge: 70,
      form1099Rs: [
        {
          id: "r1",
          owner: "primary",
          payer: "Plan",
          box1GrossDistributionCents: 8_000_000,
          box2aTaxableAmountCents: 8_000_000,
          box7DistributionCode: "7",
        },
      ],
    });
    const pensionResult = calculateReturn(pensionOnly).state;
    expect(lineAmount(pensionResult, "28a")).toBe(7_500_000);
    expect(pensionResult.taxableIncomeCents).toBe(300_000);
    const withInterest = withWages("NJ", 2025, "single", 0, {
      primaryAge: 70,
      form1099Rs: [
        {
          id: "r1",
          owner: "primary",
          payer: "Plan",
          box1GrossDistributionCents: 3_000_000,
          box2aTaxableAmountCents: 3_000_000,
          box7DistributionCode: "7",
        },
      ],
      form1099Ints: [{ id: "i1", owner: "primary", payer: "Bank", box1InterestCents: 5_000_000 }],
    });
    const mixedResult = calculateReturn(withInterest).state;
    expect(lineAmount(mixedResult, "28a")).toBe(3_000_000);
    expect(lineAmount(mixedResult, "28b")).toBe(4_500_000);
    expect(mixedResult.taxableIncomeCents).toBe(300_000);
  });

  it("gives a blind 50-year-old the pension exclusion but not the other-retirement exclusion", () => {
    const draft = withWages("NJ", 2025, "single", 0, {
      primaryAge: 50,
      primaryBlind: true,
      form1099Rs: [
        {
          id: "r1",
          owner: "primary",
          payer: "Plan",
          box1GrossDistributionCents: 3_000_000,
          box2aTaxableAmountCents: 3_000_000,
          box7DistributionCode: "7",
        },
      ],
      form1099Ints: [{ id: "i1", owner: "primary", payer: "Bank", box1InterestCents: 5_000_000 }],
    });
    const result = calculateReturn(draft).state;
    expect(lineAmount(result, "28a")).toBe(3_000_000);
    expect(lineAmount(result, "28b")).toBeUndefined();
    expect(result.taxableIncomeCents).toBe(4_800_000);
  });

  it("pays the $50 property-tax credit to a blind filer below the filing threshold", () => {
    const draft = withWages("NJ", 2025, "single", 800_000, { primaryBlind: true, scheduleA: { realEstateTaxesCents: 200_000 } });
    const result = calculateReturn(draft).state;
    expect(lineAmount(result, "56")).toBe(5_000);
    expect(result.refundableCreditsCents).toBe(5_000);
  });
});

describe("Virginia 2025-2026 statutory parameters", () => {
  it("applies the $8,750 standard deduction and 5.75% top bracket in both years", () => {
    for (const taxYear of [2025, 2026] as const) {
      const result = calculateReturn(withWages("VA", taxYear, "single", 12_000_000)).state;
      expect(result.taxableIncomeCents).toBe(11_032_000);
      expect(lineAmount(result, "16")).toBe(608_590);
    }
  });

  it("allows the $12,000 age deduction phased out dollar-for-dollar over $50,000 AFAGI", () => {
    const full = calculateReturn(withWages("VA", 2025, "single", 4_000_000, { primaryAge: 70 })).state;
    expect(lineAmount(full, "4")).toBe(1_200_000);
    expect(full.taxableIncomeCents).toBe(1_752_000);
    const phased = calculateReturn(withWages("VA", 2025, "single", 6_000_000, { primaryAge: 70 })).state;
    expect(lineAmount(phased, "4")).toBe(200_000);
  });

  it("prorates the age deduction on Form 760PY by the residency ratio", () => {
    const result = calculateReturn(
      withWages("VA", 2024, "single", 4_000_000, {
        primaryAge: 70,
        partYearStates: [{ state: "VA", residency: "part_year", residentDays: 183, stateSourceIncomeCents: 2_000_000 }],
      }),
    ).stateReturns![0]!;
    expect(result.formName).toBe("Form 760PY");
    expect(result.taxableIncomeCents).toBe(888_500);
  });

  it("caps the standard deduction at earned income for a claimable dependent", () => {
    const draft = withWages("VA", 2025, "single", 300_000, {
      primaryClaimable: true,
      form1099Ints: [{ id: "i1", owner: "primary", payer: "Bank", box1InterestCents: 1_000_000 }],
    });
    const result = calculateReturn(draft).state;
    expect(lineAmount(result, "11")).toBe(300_000);
    expect(result.taxableIncomeCents).toBe(907_000);
  });

  it("pays the refundable Virginia EITC at 20% of the federal credit for 2025", () => {
    const draft = withWages("VA", 2025, "single", 1_500_000, {
      primaryAge: 30,
      earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
      federalDependentCredits: {
        primaryTin: "work_ssn",
        dependents: [{ age: 10, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
    });
    const result = calculateReturn(draft);
    expect(result.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
    expect(lineAmount(result.state, "23")).toBe(Math.round((result.federal.earnedIncomeCreditCents * 20) / 100));
  });
});

describe("Maryland 2025-2026 statutory parameters", () => {
  it("matches the new 6.25% and 6.50% brackets for single and joint filers", () => {
    expect(lineAmount(calculateReturn(withWages("MD", 2025, "single", 60_335_000)).state, "21")).toBe(3_338_500);
    expect(lineAmount(calculateReturn(withWages("MD", 2026, "single", 110_340_000)).state, "21")).toBe(6_488_500);
    expect(lineAmount(calculateReturn(withWages("MD", 2025, "mfj", 70_670_000)).state, "21")).toBe(3_857_250);
  });

  it("uses the flat standard deduction in 2025 and its indexed 2026 amount", () => {
    expect(calculateReturn(withWages("MD", 2025, "single", 1_000_000)).state.taxableIncomeCents).toBe(345_000);
    expect(calculateReturn(withWages("MD", 2026, "single", 1_000_000)).state.taxableIncomeCents).toBe(340_000);
    expect(calculateReturn(withWages("MD", 2025, "mfj", 2_000_000)).state.taxableIncomeCents).toBe(690_000);
  });

  it("reduces itemized deductions by 7.5% of federal AGI over $200,000", () => {
    const draft = withWages("MD", 2025, "single", 25_000_000, { scheduleA: { charitableCashCents: 2_000_000 } });
    const result = calculateReturn(draft).state;
    expect(lineAmount(result, "17")).toBe(1_625_000);
    expect(result.taxableIncomeCents).toBe(23_375_000);
  });

  it("surtaxes net capital gains at 2% only when federal AGI exceeds $350,000", () => {
    const lot = {
      id: "lot",
      source: "1099-b" as const,
      broker: "Broker",
      description: "Asset",
      term: "long" as const,
      proceedsCents: 10_000_000,
      costBasisCents: 0,
    };
    const above = calculateReturn(withWages("MD", 2025, "single", 40_000_000, { capitalLots: [lot] })).state;
    expect(lineAmount(above, "21b")).toBe(200_000);
    const atLimit = calculateReturn(withWages("MD", 2026, "single", 25_000_000, { capitalLots: [lot] })).state;
    expect(lineAmount(atLimit, "21b")).toBe(0);
  });

  it("grants blind and senior-dependent additional exemptions", () => {
    expect(calculateReturn(withWages("MD", 2025, "single", 5_000_000, { primaryBlind: true })).state.taxableIncomeCents).toBe(4_245_000);
    expect(
      calculateReturn(withWages("MD", 2025, "single", 5_000_000, { primaryBlind: true, primaryAge: 70 })).state.taxableIncomeCents,
    ).toBe(4_145_000);
    expect(calculateReturn(withDep(withWages("MD", 2025, "single", 5_000_000), 70)).state.taxableIncomeCents).toBe(3_705_000);
  });

  it("pays hand-computed Maryland Child Tax Credit boundary amounts", () => {
    const cases: readonly (readonly [number, number])[] = [
      [1_500_000, 50_000],
      [1_500_001, 45_000],
      [1_600_000, 45_000],
      [2_399_900, 5_000],
      [2_400_000, 5_000],
      [2_400_100, 0],
    ];
    for (const [wagesCents, expectedCents] of cases) {
      const draft = withDep(withWages("MD", 2026, "single", wagesCents, { primaryAge: 20 }), 3, {
        tin: "work_ssn",
        qualifyingChildUnder17: true,
        meetsCitizenshipRequirement: true,
      });
      expect(lineAmount(calculateReturn(draft).state, "45") ?? 0).toBe(expectedCents);
    }
    const disabledOlder = withDep(withWages("MD", 2026, "single", 1_200_000, { primaryAge: 20 }), 10, {
      isDisabled: true,
      tin: "work_ssn",
    });
    expect(lineAmount(calculateReturn(disabledOlder).state, "45")).toBe(50_000);
    const cliff2024 = withDep(withWages("MD", 2024, "single", 1_600_000, { primaryAge: 20 }), 3, { tin: "work_ssn" });
    expect(lineAmount(calculateReturn(cliff2024).state, "45")).toBeUndefined();
  });
});
