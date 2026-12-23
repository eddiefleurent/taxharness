import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/params-years.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { makeChild, makeReturn, oraclePct } from "../helpers/properties-states-northeast-statutory-helpers.js";

function lineOf(lines: readonly { line: string; amountCents: number }[], code: string): number {
  return lines.find((l) => l.line === code)?.amountCents ?? 0;
}

const pension1099R = (id: string, amt: number) => ({
  id,
  payer: "Pension",
  box1GrossDistributionCents: amt,
  box2aTaxableAmountCents: amt,
  box4FedWithheldCents: 0,
  distributionCode: "7",
  owner: "primary" as const,
});

describe("MA 2025-2026 blindness exemption", () => {
  it("blindness adds $2,200 per blind filer to exemptions", () => {
    const base = calculateReturn(makeReturn("MA", 2025, "single", d(60_000))).state;
    const blind = calculateReturn(makeReturn("MA", 2025, "single", d(60_000), 0, { primaryBlind: true })).state;
    expect(base.taxableIncomeCents - blind.taxableIncomeCents).toBe(d(2_200));
    const aged = calculateReturn(makeReturn("MA", 2026, "single", d(60_000), 0, { primaryAge: 70 })).state;
    const agedBlind = calculateReturn(makeReturn("MA", 2026, "single", d(60_000), 0, { primaryAge: 70, primaryBlind: true })).state;
    expect(aged.taxableIncomeCents - agedBlind.taxableIncomeCents).toBe(d(2_200));
    expect(base.taxableIncomeCents - agedBlind.taxableIncomeCents).toBe(d(2_900));
  });

  it("both blind spouses on a joint return add $4,400", () => {
    const base = calculateReturn(makeReturn("MA", 2025, "mfj", d(90_000), d(10_000))).state;
    const both = calculateReturn(makeReturn("MA", 2025, "mfj", d(90_000), d(10_000), { primaryBlind: true, spouseBlind: true })).state;
    expect(base.taxableIncomeCents - both.taxableIncomeCents).toBe(d(4_400));
  });

  it("millionaire surtax thresholds are indexed per year", () => {
    const at2025 = calculateReturn(makeReturn("MA", 2025, "single", d(1_150_000))).state;
    const at2026 = calculateReturn(makeReturn("MA", 2026, "single", d(1_150_000))).state;
    expect(lineOf(at2025.lines, "4")).toBeGreaterThan(0);
    expect(lineOf(at2026.lines, "4")).toBeLessThan(lineOf(at2025.lines, "4"));
  });
});

describe("CT $250 EITC expansion timing", () => {
  const eitcState = (year: 2024 | 2025 | 2026) =>
    calculateReturn(
      makeReturn("CT", year, "hoh", d(12_000), 0, {
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [makeChild(5)] },
        earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
      }),
    );

  it("2024 CT EITC is 40% of federal with no $250 addition", () => {
    const result = eitcState(2024);
    expect(result.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
    expect(lineOf(result.state.lines, "20a")).toBe(oraclePct(result.federal.earnedIncomeCreditCents, 40, 100));
  });

  it("2025 and 2026 CT EITC add $250 with a qualifying child", () => {
    for (const year of [2025, 2026] as const) {
      const result = eitcState(year);
      expect(result.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
      expect(lineOf(result.state.lines, "20a")).toBe(oraclePct(result.federal.earnedIncomeCreditCents, 40, 100) + d(250));
    }
  });

  it("2025 CT pension subtraction phases out to zero at $150,000 MFJ federal AGI", () => {
    const below = calculateReturn(makeReturn("CT", 2025, "mfj", d(79_000), 0, { form1099Rs: [pension1099R("r1", d(20_000))] })).state;
    const at = calculateReturn(makeReturn("CT", 2025, "mfj", d(110_000), 0, { form1099Rs: [pension1099R("r1", d(20_000))] })).state;
    expect(lineOf(below.lines, "48b")).toBe(d(20_000));
    expect(lineOf(at.lines, "48b")).toBe(d(1_000));
  });
});

describe("DE additional standard deduction for blindness", () => {
  it("blind adds $2,500 and blind plus age 65 adds $5,000 per person", () => {
    const base = calculateReturn(makeReturn("DE", 2025, "single", d(40_000))).state;
    const blind = calculateReturn(makeReturn("DE", 2025, "single", d(40_000), 0, { primaryBlind: true })).state;
    const agedBlind = calculateReturn(makeReturn("DE", 2026, "single", d(40_000), 0, { primaryAge: 70, primaryBlind: true })).state;
    expect(lineOf(base.lines, "21")).toBe(d(36_750));
    expect(base.taxableIncomeCents - blind.taxableIncomeCents).toBe(d(2_500));
    expect(base.taxableIncomeCents - agedBlind.taxableIncomeCents).toBe(d(5_000));
  });

  it("both blind spouses add $5,000 on a joint return", () => {
    const base = calculateReturn(makeReturn("DE", 2025, "mfj", d(60_000))).state;
    const both = calculateReturn(makeReturn("DE", 2025, "mfj", d(60_000), 0, { primaryBlind: true, spouseBlind: true })).state;
    expect(base.taxableIncomeCents - both.taxableIncomeCents).toBe(d(5_000));
  });
});

describe("VT blindness addition and child tax credit table", () => {
  it("blind adds $1,250 in 2025 and $1,300 in 2026; age plus blind doubles it", () => {
    const base2025 = calculateReturn(makeReturn("VT", 2025, "single", d(40_000))).state;
    const blind2025 = calculateReturn(makeReturn("VT", 2025, "single", d(40_000), 0, { primaryBlind: true })).state;
    expect(lineOf(base2025.lines, "4")).toBe(d(7_650));
    expect(lineOf(blind2025.lines, "4")).toBe(d(8_900));
    const agedBlind2026 = calculateReturn(makeReturn("VT", 2026, "single", d(40_000), 0, { primaryAge: 70, primaryBlind: true })).state;
    expect(lineOf(agedBlind2026.lines, "4")).toBe(d(10_450));
  });

  it("child tax credit reduction is $20 per child per $1,000 over $125,000 AGI", () => {
    const one = calculateReturn(
      makeReturn("VT", 2025, "single", d(130_000), 0, { federalDependentCredits: { primaryTin: "work_ssn", dependents: [makeChild(3)] } }),
    ).state;
    const two = calculateReturn(
      makeReturn("VT", 2025, "single", d(130_000), 0, {
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [makeChild(3), makeChild(4)] },
      }),
    ).state;
    expect(one.totalTaxCents).toBe(487_000);
    expect(two.totalTaxCents).toBe(362_020);
  });

  it("age six qualifies for the 2025 child tax credit and age seven does not", () => {
    const six = calculateReturn(
      makeReturn("VT", 2025, "single", d(60_000), 0, { federalDependentCredits: { primaryTin: "work_ssn", dependents: [makeChild(6)] } }),
    ).state;
    const seven = calculateReturn(
      makeReturn("VT", 2025, "single", d(60_000), 0, { federalDependentCredits: { primaryTin: "work_ssn", dependents: [makeChild(7)] } }),
    ).state;
    expect(six.totalTaxCents).toBeLessThan(seven.totalTaxCents);
    expect(seven.totalTaxCents - six.totalTaxCents).toBe(d(1_000));
  });
});

describe("ME blindness addition and 2026 surcharge", () => {
  it("blind adds $2,000 unmarried standard deduction in 2025", () => {
    const base = calculateReturn(makeReturn("ME", 2025, "single", d(50_000))).state;
    const blind = calculateReturn(makeReturn("ME", 2025, "single", d(50_000), 0, { primaryBlind: true })).state;
    const agedBlind = calculateReturn(makeReturn("ME", 2025, "single", d(50_000), 0, { primaryAge: 70, primaryBlind: true })).state;
    expect(lineOf(base.lines, "2")).toBe(d(15_000));
    expect(lineOf(blind.lines, "2")).toBe(d(17_000));
    expect(lineOf(agedBlind.lines, "2")).toBe(d(19_000));
  });

  it("2026 single taxable income of $1,200,000 bears the 2% surcharge over $1,000,000", () => {
    const result = calculateReturn(makeReturn("ME", 2026, "single", d(1_200_000))).state;
    expect(result.taxableIncomeCents).toBe(d(1_200_000));
    expect(result.totalTaxCents).toBe(8_928_030);
  });

  it("2025 pension deduction cap is $48,216 before Social Security reduction", () => {
    const result = calculateReturn(makeReturn("ME", 2025, "single", d(60_000), 0, { form1099Rs: [pension1099R("r1", d(60_000))] })).state;
    expect(lineOf(result.lines, "1p")).toBe(d(48_216));
  });
});

describe("RI modification AGI limits are inclusive", () => {
  const riPension = (wages: number, year: 2025 | 2026 = 2025) =>
    calculateReturn(makeReturn("RI", year, "single", d(wages), 0, { primaryAge: 67, form1099Rs: [pension1099R("r1", d(30_000))] })).state;

  it("federal AGI exactly $107,000 in 2025 still qualifies for the pension modification", () => {
    const atLimit = riPension(77_000);
    const overLimit = riPension(77_001);
    expect(lineOf(atLimit.lines, "1r")).toBe(d(30_000));
    expect(lineOf(atLimit.lines, "1")).toBe(d(77_000));
    expect(lineOf(overLimit.lines, "1r")).toBe(0);
    expect(lineOf(overLimit.lines, "1")).toBe(d(107_001));
  });

  it("2026 limit is $110,500 for a single filer", () => {
    const atLimit = riPension(80_500, 2026);
    const overLimit = riPension(80_501, 2026);
    expect(lineOf(atLimit.lines, "1r")).toBe(d(30_000));
    expect(lineOf(overLimit.lines, "1r")).toBe(0);
  });
});

describe("DC blindness addition, EITC rates, and 2026 child tax credit", () => {
  it("blind adds $2,000 unmarried and age plus blind adds $4,000 in 2025", () => {
    const base = calculateReturn(makeReturn("DC", 2025, "single", d(50_000))).state;
    const blind = calculateReturn(makeReturn("DC", 2025, "single", d(50_000), 0, { primaryBlind: true })).state;
    const agedBlind = calculateReturn(makeReturn("DC", 2025, "single", d(50_000), 0, { primaryAge: 70, primaryBlind: true })).state;
    expect(lineOf(base.lines, "2")).toBe(d(15_000));
    expect(lineOf(blind.lines, "2")).toBe(d(17_000));
    expect(lineOf(agedBlind.lines, "2")).toBe(d(19_000));
  });

  const dcEitc = (year: 2025 | 2026) =>
    calculateReturn(
      makeReturn("DC", year, "hoh", d(15_000), 0, {
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [makeChild(8)] },
        earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
      }),
    );

  it("DC EITC with a qualifying child is 100% of federal in 2025 and 85% in 2026", () => {
    const y2025 = dcEitc(2025);
    const y2026 = dcEitc(2026);
    expect(y2025.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
    expect(y2026.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
    expect(lineOf(y2025.state.lines, "27")).toBe(y2025.federal.earnedIncomeCreditCents);
    expect(lineOf(y2026.state.lines, "27")).toBe(oraclePct(y2026.federal.earnedIncomeCreditCents, 85, 100));
  });

  const dcCtc = (year: 2025 | 2026, wages: number, age: number, status: "single" | "mfs" = "single") =>
    calculateReturn(
      makeReturn("DC", year, status, d(wages), 0, { federalDependentCredits: { primaryTin: "work_ssn", dependents: [makeChild(age)] } }),
    ).state;

  it("no DC child tax credit in 2025 and $1,000 refundable in 2026 under the threshold", () => {
    const y2025 = dcCtc(2025, 50_000, 10);
    const y2026 = dcCtc(2026, 50_000, 10);
    expect(lineOf(y2025.lines, "28")).toBe(0);
    expect(y2025.totalTaxCents).toBe(d(1_900));
    expect(lineOf(y2026.lines, "28")).toBe(d(1_000));
    expect(y2026.totalTaxCents).toBe(d(900));
  });

  it("2026 credit falls by $50 per $1,000 over the filing-status threshold", () => {
    const single = dcCtc(2026, 56_000, 10);
    expect(lineOf(single.lines, "28")).toBe(d(950));
    expect(single.totalTaxCents).toBe(d(1_315));
    const mfs = dcCtc(2026, 40_000, 10, "mfs");
    expect(lineOf(mfs.lines, "28")).toBe(d(750));
    expect(mfs.totalTaxCents).toBe(d(550));
  });

  it("2026 credit requires a dependent under 18", () => {
    const adult = dcCtc(2026, 50_000, 18);
    expect(lineOf(adult.lines, "28")).toBe(0);
    expect(adult.totalTaxCents).toBe(d(1_900));
  });
});

describe("P1 regressions: DC 2026 senior addition, QSS threshold, and under-17 fallback", () => {
  it("DC 2026 age-65 additional standard deduction is $1,650 married / $2,050 unmarried (Rev. Proc. 2025-32)", () => {
    const single = calculateReturn(makeReturn("DC", 2026, "single", d(50_000), 0, { primaryAge: 70 })).state;
    expect(lineOf(single.lines, "2")).toBe(d(15_000) + d(2_050));
    const joint = calculateReturn(makeReturn("DC", 2026, "mfj", d(80_000), 0, { primaryAge: 70 })).state;
    expect(lineOf(joint.lines, "2")).toBe(d(30_000) + d(1_650));
    const mfs = calculateReturn(makeReturn("DC", 2026, "mfs", d(50_000), 0, { primaryAge: 70 })).state;
    expect(lineOf(mfs.lines, "2")).toBe(d(15_000) + d(1_650));
  });

  it("DC 2026 CTC qualifying surviving spouse uses the $55,000 unmarried threshold, not $70,000 MFJ", () => {
    const qss = calculateReturn(
      makeReturn("DC", 2026, "mfj", d(56_000), 0, {
        qualifyingSurvivingSpouse: true,
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [makeChild(10)] },
      }),
    ).state;
    expect(lineOf(qss.lines, "28")).toBe(d(950));
    const joint = calculateReturn(
      makeReturn("DC", 2026, "mfj", d(56_000), 0, { federalDependentCredits: { primaryTin: "work_ssn", dependents: [makeChild(10)] } }),
    ).state;
    expect(lineOf(joint.lines, "28")).toBe(d(1_000));
  });

  it("DC 2026 CTC falls back to qualifyingChildUnder17 when dependent age is not supplied", () => {
    const fallback = calculateReturn(
      makeReturn("DC", 2026, "single", d(50_000), 0, {
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [makeChild(undefined, true)] },
      }),
    ).state;
    expect(lineOf(fallback.lines, "28")).toBe(d(1_000));
    const fallbackFalse = calculateReturn(
      makeReturn("DC", 2026, "single", d(50_000), 0, {
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [makeChild(undefined, false)] },
      }),
    ).state;
    expect(lineOf(fallbackFalse.lines, "28")).toBe(0);
  });

  it("DC 2026 subtracts federal Schedule 1-A deductions while the basic standard deduction stays $15,000 decoupled", () => {
    const obbb = {
      primaryAge65OrOlder: false,
      spouseAge65OrOlder: false,
      qualifiedTipsCents: d(3_000),
      qualifiedOvertimeCents: 0,
      qualifiedAutoLoanInterestCents: 0,
      nonItemizerCharitableCashCents: 0,
    };
    const y2026 = calculateReturn(makeReturn("DC", 2026, "single", d(50_000), 0, { obbbDeductions: obbb })).state;
    expect(lineOf(y2026.lines, "1a")).toBe(d(3_000));
    expect(lineOf(y2026.lines, "2")).toBe(d(15_000));
    expect(y2026.taxableIncomeCents).toBe(d(50_000) - d(3_000) - d(15_000));
    const y2025 = calculateReturn(makeReturn("DC", 2025, "single", d(50_000), 0, { obbbDeductions: obbb })).state;
    expect(lineOf(y2025.lines, "1a")).toBe(0);
    expect(y2025.taxableIncomeCents).toBe(d(50_000) - d(15_000));
  });
});

describe("P1 regressions: VT CTC federal-AGI base and nonresident exclusion", () => {
  it("VT CTC phases out over $125,000 of federal AGI, not VT AGI after subtractions", () => {
    const child = { federalDependentCredits: { primaryTin: "work_ssn" as const, dependents: [makeChild(3)] } };
    const wagesOnly = calculateReturn(makeReturn("VT", 2025, "single", d(130_000), 0, child));
    const treasuryInt = {
      id: "int-1",
      payer: "Bank",
      box1InterestCents: d(25_000),
      box3UsTreasuryInterestCents: d(25_000),
      box4FedWithheldCents: 0,
    };
    const withTreasury = calculateReturn(makeReturn("VT", 2025, "single", d(105_000), 0, { ...child, form1099Ints: [treasuryInt] }));
    expect(lineOf(withTreasury.state.lines, "1")).toBe(lineOf(wagesOnly.state.lines, "1"));
    expect(withTreasury.federal.agiCents).toBeGreaterThan(wagesOnly.federal.agiCents);
    expect(withTreasury.state.totalTaxCents - wagesOnly.state.totalTaxCents).toBe(d(500));
  });

  it("nonresidents receive no VT CTC, while residents and part-year residents keep it", () => {
    const facts = { federalDependentCredits: { primaryTin: "work_ssn" as const, dependents: [makeChild(3)] } };
    const resident = calculateReturn(makeReturn("VT", 2025, "single", d(60_000), 0, facts)).state;
    const nonresident = calculateReturn(
      makeReturn("VT", 2025, "single", d(60_000), 0, {
        ...facts,
        partYearStates: [{ state: "VT", residency: "nonresident", stateSourceIncomeCents: d(60_000) }],
      }),
    ).stateReturns![0]!;
    expect(nonresident.totalTaxCents).toBe(resident.totalTaxCents + d(1_000));
    const partYear = calculateReturn(
      makeReturn("VT", 2025, "single", d(60_000), 0, {
        ...facts,
        partYearStates: [{ state: "VT", residency: "part_year", stateSourceIncomeCents: d(60_000) }],
      }),
    ).stateReturns![0]!;
    expect(partYear.totalTaxCents).toBe(resident.totalTaxCents);
  });
});

describe("P1 regressions: ME 2026 indexed pension phase-out and MA surtax boundaries", () => {
  const mePension = (year: 2025 | 2026, status: "single" | "hoh", fedAgiDollars: number, pensionDollars: number) =>
    calculateReturn(
      makeReturn("ME", year, status, d(fedAgiDollars - pensionDollars), 0, { form1099Rs: [pension1099R("r1", d(pensionDollars))] }),
    ).state;

  it("ME pension phase-out starts above the indexed threshold and reaches zero $100,000 later", () => {
    expect(lineOf(mePension(2025, "single", 125_000, 48_216).lines, "1p")).toBe(d(48_216));
    expect(lineOf(mePension(2026, "single", 127_950, 49_824).lines, "1p")).toBe(d(49_824));
    expect(lineOf(mePension(2026, "hoh", 191_900, 49_824).lines, "1p")).toBe(d(49_824));
    expect(lineOf(mePension(2026, "single", 177_950, 49_824).lines, "1p")).toBe(d(24_912));
    expect(lineOf(mePension(2026, "single", 227_950, 49_824).lines, "1p")).toBe(0);
  });

  it("MA 4% surtax is $0 exactly at the $1,083,150 (2025) / $1,107,750 (2026) thresholds and 4% above", () => {
    for (const [year, threshold] of [
      [2025, 1_083_150],
      [2026, 1_107_750],
    ] as const) {
      const at = calculateReturn(makeReturn("MA", year, "single", d(threshold + 6_400))).state;
      expect(at.taxableIncomeCents).toBe(d(threshold));
      expect(lineOf(at.lines, "4")).toBe(0);
      const over = calculateReturn(makeReturn("MA", year, "single", d(threshold + 6_400 + 10_000))).state;
      expect(over.taxableIncomeCents).toBe(d(threshold + 10_000));
      expect(lineOf(over.lines, "4")).toBe(d(400));
    }
  });
});
