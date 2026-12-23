import { describe, expect, it } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";
import { nmAge65BlindExemptionPerPersonCents, nmChildTaxCreditQualifyingCount } from "../../src/tax/states/jurisdictions/nm.js";

const d = (dollars: number) => dollars * 100;

function w2(owner: "primary" | "spouse", wagesCents: number, state: string) {
  return {
    id: `w-${owner}`,
    owner,
    employer: "Synthetic Corp",
    box1WagesCents: wagesCents,
    box2FedWithheldCents: 0,
    state,
    box17StateWithheldCents: 0,
  };
}

function lineOf(result: ReturnType<typeof calculateReturn>, line: string): number | undefined {
  return result.state.lines.find((item) => item.line === line)?.amountCents;
}

function stateOf(result: ReturnType<typeof calculateReturn>, code: string) {
  return result.stateReturns?.find((item) => item.code === code) ?? result.state;
}

function eitcInput() {
  return {
    qualifyingChildrenCount: 2,
    meetsAgeAndResidencyRules: true,
    allRequiredSsnsValidForEmployment: true,
    mfsSeparatedSpouseException: false,
  };
}

describe("review P1 fixes: NM age/blind, dependents, child credit; NE/HI nonresident credits", () => {
  it("NM Table 1 per-person age 65+/blind exemption steps down $1,000 per step and hits zero above each ceiling", () => {
    expect(nmAge65BlindExemptionPerPersonCents(d(18_000), "single")).toBe(d(8_000));
    expect(nmAge65BlindExemptionPerPersonCents(d(18_001), "single")).toBe(d(7_000));
    expect(nmAge65BlindExemptionPerPersonCents(d(19_500), "single")).toBe(d(7_000));
    expect(nmAge65BlindExemptionPerPersonCents(d(19_501), "single")).toBe(d(6_000));
    expect(nmAge65BlindExemptionPerPersonCents(d(28_500), "single")).toBe(d(1_000));
    expect(nmAge65BlindExemptionPerPersonCents(d(28_501), "single")).toBe(0);
    expect(nmAge65BlindExemptionPerPersonCents(d(30_000), "mfj")).toBe(d(8_000));
    expect(nmAge65BlindExemptionPerPersonCents(d(33_000), "mfj")).toBe(d(7_000));
    expect(nmAge65BlindExemptionPerPersonCents(d(33_001), "mfj")).toBe(d(6_000));
    expect(nmAge65BlindExemptionPerPersonCents(d(51_000), "hoh")).toBe(d(1_000));
    expect(nmAge65BlindExemptionPerPersonCents(d(51_001), "hoh")).toBe(0);
    expect(nmAge65BlindExemptionPerPersonCents(d(15_000), "mfs")).toBe(d(8_000));
    expect(nmAge65BlindExemptionPerPersonCents(d(25_500), "mfs")).toBe(d(1_000));
    expect(nmAge65BlindExemptionPerPersonCents(d(25_501), "mfs")).toBe(0);
  });

  it("NM age 65+ MFJ spouses each get the exemption (max $16,000) and a 65+blind person is not doubled", () => {
    const both = calculateReturn({
      taxYear: 2025,
      state: "NM",
      filingStatus: "mfj",
      roundingMode: "cents",
      primaryAge: 66,
      primaryBlind: true,
      spouseAge: 70,
      spouseBlind: true,
      w2s: [w2("primary", d(30_000), "NM")],
    });
    expect(lineOf(both, "15")).toBe(d(16_000));

    const stepped = calculateReturn({
      taxYear: 2025,
      state: "NM",
      filingStatus: "mfj",
      roundingMode: "cents",
      primaryAge: 66,
      primaryBlind: true,
      spouseAge: 40,
      w2s: [w2("primary", d(34_000), "NM")],
    });
    expect(lineOf(stepped, "15")).toBe(d(6_000));

    const qss = calculateReturn({
      taxYear: 2025,
      state: "NM",
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      roundingMode: "cents",
      primaryAge: 66,
      spouseAge: 70,
      w2s: [w2("primary", d(31_000), "NM")],
    });
    expect(lineOf(qss, "15")).toBe(d(7_000));
  });

  it("NM MFS certain-dependents deduction is $0 while HoH keeps $4,000 per dependent past the first", () => {
    const dependents = [{ qualifyingChildUnder17: true }, { qualifyingChildUnder17: true }, { qualifyingChildUnder17: true }];
    const mfs = calculateReturn({
      taxYear: 2025,
      state: "NM",
      filingStatus: "mfs",
      roundingMode: "cents",
      w2s: [w2("primary", d(60_000), "NM")],
      federalDependentCredits: { dependents },
    });
    const hoh = calculateReturn({
      taxYear: 2025,
      state: "NM",
      filingStatus: "hoh",
      roundingMode: "cents",
      w2s: [w2("primary", d(60_000), "NM")],
      federalDependentCredits: { dependents },
    });
    expect(mfs.state.lines.find((item) => item.line === "13")?.amountCents ?? 0).toBe(0);
    expect(hoh.state.lines.find((item) => item.line === "13")?.amountCents).toBe(d(8_000));
  });

  it("NM child credit counts IRC 152(c) qualifying children: under 19, student under 24, disabled, or under-17 fallback", () => {
    const deps = {
      federalDependentCredits: {
        dependents: [
          { age: 18 },
          { age: 22, eicDetails: { studentUnder24: true } },
          { age: 30, isDisabled: true },
          { qualifyingChildUnder17: true },
          { age: 22 },
          { age: 25, eicDetails: { studentUnder24: true } },
          {},
        ],
      },
    };
    const input = {
      taxYear: 2025 as const,
      state: "NM" as const,
      filingStatus: "single" as const,
      roundingMode: "cents" as const,
      w2s: [w2("primary", d(20_000), "NM")],
      ...deps,
    };
    expect(nmChildTaxCreditQualifyingCount(input)).toBe(4);
    expect(lineOf(calculateReturn(input), "26")).toBe(4 * d(637));
  });

  it("NE nonresidents cannot claim EITC or CDCC, while part-year residents keep prorated credits", () => {
    const base = {
      taxYear: 2025 as const,
      filingStatus: "hoh" as const,
      roundingMode: "cents" as const,
      w2s: [w2("primary", d(18_000), "NE")],
      federalDependentCredits: {
        primaryTin: "work_ssn" as const,
        dependents: [
          { age: 6, qualifyingChildUnder17: true, eicDetails: { qualifyingForEic: true } },
          { age: 10, qualifyingChildUnder17: true, eicDetails: { qualifyingForEic: true } },
        ],
      },
      dependentCareExpensesCents: d(4_000),
      dependentCareQualifyingPersons: 2,
      earnedIncomeCredit: eitcInput(),
    };
    const resident = calculateReturn({ ...base, state: "NE" });
    expect(resident.federal.earnedIncomeCreditCents).toBe(715_200);
    expect(resident.state.refundableCreditsCents).toBe(203_520);
    const partYear = calculateReturn({
      ...base,
      state: "none",
      partYearStates: [{ state: "NE", residency: "part_year", apportionmentRatio: 1 }],
    });
    expect(stateOf(partYear, "NE").refundableCreditsCents ?? 0).toBe(203_520);
    const nonresident = calculateReturn({
      ...base,
      state: "none",
      partYearStates: [{ state: "NE", residency: "nonresident", apportionmentRatio: 1 }],
    });
    expect(stateOf(nonresident, "NE").refundableCreditsCents ?? 0).toBe(0);
    expect(stateOf(nonresident, "NE").refundCents).toBe(0);
  });

  it("HI nonresidents cannot claim CDCC but keep prorated EITC, while part-year residents keep CDCC", () => {
    const base = {
      taxYear: 2025 as const,
      filingStatus: "hoh" as const,
      roundingMode: "cents" as const,
      w2s: [w2("primary", d(20_000), "HI")],
      federalDependentCredits: {
        primaryTin: "work_ssn" as const,
        dependents: [{ age: 10, qualifyingChildUnder17: true, eicDetails: { qualifyingForEic: true } }],
      },
      dependentCareExpensesCents: d(3_000),
      dependentCareQualifyingPersons: 1,
      earnedIncomeCredit: { ...eitcInput(), qualifyingChildrenCount: 1 },
    };
    const resident = calculateReturn({ ...base, state: "HI" });
    expect(lineOf(resident, "CDCC")).toBe(d(750));
    expect(lineOf(resident, "EITC")).toBe(173_120);
    const partYear = calculateReturn({
      ...base,
      state: "none",
      partYearStates: [{ state: "HI", residency: "part_year", apportionmentRatio: 0.5 }],
    });
    const nonresident = calculateReturn({
      ...base,
      state: "none",
      partYearStates: [{ state: "HI", residency: "nonresident", apportionmentRatio: 0.5 }],
    });
    expect(stateOf(partYear, "HI").refundableCreditsCents).toBe(116_158);
    expect(stateOf(nonresident, "HI").refundableCreditsCents).toBe(78_658);
    expect((stateOf(partYear, "HI").refundableCreditsCents ?? 0) - (stateOf(nonresident, "HI").refundableCreditsCents ?? 0)).toBe(d(375));
  });

  it("HI blind exemptions total $8,144 for one blind taxpayer with a younger spouse and $14,000 when both spouses are blind", () => {
    const oneBlind = calculateReturn({
      taxYear: 2025,
      state: "HI",
      filingStatus: "mfj",
      roundingMode: "cents",
      primaryBlind: true,
      spouseAge: 40,
      w2s: [w2("primary", d(100_000), "HI")],
    });
    expect(oneBlind.state.taxableIncomeCents).toBe(d(100_000) - d(8_800) - d(8_144));

    const bothBlind = calculateReturn({
      taxYear: 2025,
      state: "HI",
      filingStatus: "mfj",
      roundingMode: "cents",
      primaryBlind: true,
      spouseBlind: true,
      w2s: [w2("primary", d(100_000), "HI")],
    });
    expect(bothBlind.state.taxableIncomeCents).toBe(d(100_000) - d(8_800) - d(14_000));
  });

  it("HI blind exemption uses the age helpers when only the 65-or-older flag is present", () => {
    const spouseFlag = calculateReturn({
      taxYear: 2025,
      state: "HI",
      filingStatus: "mfj",
      roundingMode: "cents",
      primaryBlind: true,
      obbbDeductions: { spouseAge65OrOlder: true },
      w2s: [w2("primary", d(100_000), "HI")],
    });
    expect(spouseFlag.state.taxableIncomeCents).toBe(d(81_912));

    const primaryFlag = calculateReturn({
      taxYear: 2025,
      state: "HI",
      filingStatus: "mfj",
      roundingMode: "cents",
      spouseBlind: true,
      obbbDeductions: { primaryAge65OrOlder: true },
      w2s: [w2("primary", d(100_000), "HI")],
    });
    expect(primaryFlag.state.taxableIncomeCents).toBe(d(81_912));
  });
});
