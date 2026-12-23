import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/params-years.js";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

type HardeningState = "UT" | "WI" | "MN" | "MI" | "MD" | "ME";

function w2(owner: "primary" | "spouse", wagesCents: number) {
  return { id: `w2-${owner}`, owner, employer: "Synthetic Corp", box1WagesCents: wagesCents, box2FedWithheldCents: 0 };
}

function makeReturn(
  state: HardeningState,
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesCents: number,
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return { state, taxYear, filingStatus, roundingMode: "cents", w2s: [w2("primary", wagesCents)], ...extra };
}

function lineOf(result: ReturnType<typeof calculateReturn>, line: string): number {
  return result.state.lines.find((row) => row.line === line)?.amountCents ?? 0;
}

function stateRow(result: ReturnType<typeof calculateReturn>, code: string) {
  return (result.stateReturns ?? []).find((row) => row.code === code) ?? result.state;
}

function netBenefitCents(result: ReturnType<typeof calculateReturn>): number {
  return (result.state.refundableCreditsCents ?? 0) - result.state.totalTaxCents;
}

const childDep = (age: number, extra: object = {}) => ({
  age,
  tin: "work_ssn" as const,
  qualifyingChildUnder17: true,
  meetsCitizenshipRequirement: true,
  ...extra,
});

describe("Utah under-6 child tax credit and birth-year exemption", () => {
  it("phases the 2025 credit at 10% of MAGI over the joint threshold", () => {
    const at60k = calculateReturn(makeReturn("UT", 2025, "mfj", d(60_000), { federalDependentCredits: { dependents: [childDep(3)] } }));
    expect(lineOf(at60k, "4c")).toBe(d(400));
  });

  it("uses the higher 2026 joint threshold from HB 290", () => {
    const at60k2026 = calculateReturn(makeReturn("UT", 2026, "mfj", d(60_000), { federalDependentCredits: { dependents: [childDep(3)] } }));
    expect(lineOf(at60k2026, "4c")).toBe(d(1_000));
    const at75k2026 = calculateReturn(
      makeReturn("UT", 2026, "mfj", d(75_000), { federalDependentCredits: { dependents: [childDep(3), childDep(4)] } }),
    );
    expect(lineOf(at75k2026, "4c")).toBe(d(600));
  });

  it("requires age under 6 in 2025-2026 and ages 1-4 in 2024", () => {
    const age6 = calculateReturn(makeReturn("UT", 2025, "mfj", d(40_000), { federalDependentCredits: { dependents: [childDep(6)] } }));
    expect(lineOf(age6, "4c")).toBe(0);
    const age5 = calculateReturn(makeReturn("UT", 2025, "mfj", d(40_000), { federalDependentCredits: { dependents: [childDep(5)] } }));
    expect(lineOf(age5, "4c")).toBe(d(1_000));
    const newborn2024 = calculateReturn(
      makeReturn("UT", 2024, "mfj", d(40_000), { federalDependentCredits: { dependents: [childDep(0)] } }),
    );
    expect(lineOf(newborn2024, "4c")).toBe(0);
    const age4of2024 = calculateReturn(
      makeReturn("UT", 2024, "mfj", d(40_000), { federalDependentCredits: { dependents: [childDep(4)] } }),
    );
    expect(lineOf(age4of2024, "4c")).toBe(d(1_000));
  });

  it("counts a birth-year dependent twice in the taxpayer credit base", () => {
    const none = calculateReturn(makeReturn("UT", 2025, "single", d(30_000)));
    const age1 = calculateReturn(makeReturn("UT", 2025, "single", d(30_000), { federalDependentCredits: { dependents: [childDep(1)] } }));
    const age0 = calculateReturn(makeReturn("UT", 2025, "single", d(30_000), { federalDependentCredits: { dependents: [childDep(0)] } }));
    expect(lineOf(age1, "4") - lineOf(none, "4")).toBe(12_666);
    expect(lineOf(age0, "4") - lineOf(age1, "4")).toBe(12_666);
    const birthYearOnly = calculateReturn(
      makeReturn("UT", 2025, "single", d(30_000), {
        federalDependentCredits: {
          dependents: [
            { tin: "work_ssn" as const, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, eicDetails: { birthYear: 2025 } },
          ],
        },
      }),
    );
    expect(lineOf(birthYearOnly, "4") - lineOf(none, "4")).toBe(25_332);
    expect(lineOf(birthYearOnly, "4")).toBe(lineOf(age0, "4"));
  });

  it("derives under-6 CTC age from birthYear alone", () => {
    const byAge3 = calculateReturn(
      makeReturn("UT", 2025, "mfj", d(40_000), {
        federalDependentCredits: {
          dependents: [
            { tin: "work_ssn" as const, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, eicDetails: { birthYear: 2022 } },
          ],
        },
      }),
    );
    expect(lineOf(byAge3, "4c")).toBe(d(1_000));
    const byAge6 = calculateReturn(
      makeReturn("UT", 2025, "mfj", d(40_000), {
        federalDependentCredits: {
          dependents: [
            { tin: "work_ssn" as const, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, eicDetails: { birthYear: 2019 } },
          ],
        },
      }),
    );
    expect(lineOf(byAge6, "4c")).toBe(0);
  });

  it("denies the CTC when citizenship fails or the TIN is not a work SSN", () => {
    const valid = calculateReturn(makeReturn("UT", 2025, "mfj", d(40_000), { federalDependentCredits: { dependents: [childDep(3)] } }));
    expect(lineOf(valid, "4c")).toBe(d(1_000));
    const noCitizenship = calculateReturn(
      makeReturn("UT", 2025, "mfj", d(40_000), {
        federalDependentCredits: { dependents: [childDep(3, { meetsCitizenshipRequirement: false })] },
      }),
    );
    expect(lineOf(noCitizenship, "4c")).toBe(0);
    const otherTin = calculateReturn(
      makeReturn("UT", 2025, "mfj", d(40_000), {
        federalDependentCredits: { dependents: [childDep(3, { tin: "other_timely_tin" as const })] },
      }),
    );
    expect(lineOf(otherTin, "4c")).toBe(0);
    const notQcUnder17 = calculateReturn(
      makeReturn("UT", 2025, "mfj", d(40_000), {
        federalDependentCredits: { dependents: [childDep(3, { qualifyingChildUnder17: false })] },
      }),
    );
    expect(lineOf(notQcUnder17, "4c")).toBe(0);
    const noTin = calculateReturn(
      makeReturn("UT", 2025, "mfj", d(40_000), { federalDependentCredits: { dependents: [childDep(3, { tin: "none" as const })] } }),
    );
    expect(lineOf(noTin, "4c")).toBe(0);
  });
});

describe("Wisconsin Act 15 retirement subtraction on Form 1NPR and pooling exclusions", () => {
  const pension = (owner: "primary" | "spouse", taxableCents: number) => ({
    id: `r-${owner}`,
    payer: "Synthetic Pension Trust",
    box1GrossDistributionCents: taxableCents,
    box2aTaxableAmountCents: taxableCents,
    box7DistributionCode: "7",
    owner,
  });

  it("prorates the part-year maximum and preserves the resident benefit ordering", () => {
    const base = {
      taxYear: 2025 as TaxYear,
      state: "WI" as const,
      filingStatus: "single" as FilingStatus,
      roundingMode: "cents" as const,
      primaryAge: 67,
      form1099Rs: [pension("primary" as const, d(30_000))],
    };
    const resident = calculateReturn(base);
    expect(lineOf(resident, "4d")).toBe(d(24_000));
    const partYearEntry = { state: "WI" as const, residency: "part_year" as const, stateSourceIncomeCents: d(15_000) };
    const partYear67 = stateRow(calculateReturn({ ...base, partYearStates: [partYearEntry] }), "WI");
    const partYear66 = stateRow(calculateReturn({ ...base, primaryAge: 66, partYearStates: [partYearEntry] }), "WI");
    expect(partYear67.formName).toBe("Wisconsin Form 1NPR");
    expect(partYear67.totalTaxCents).toBeLessThan(partYear66.totalTaxCents);
    const expectedStdCents = d(13_560) - Math.round(d(10_450) * 0.12);
    const expectedTaxableCents = d(30_000) - expectedStdCents - d(700) - d(250);
    const expectedGrossCents = Math.round(d(14_680) * 0.035 + (expectedTaxableCents - d(14_680)) * 0.044);
    const expectedTaxCents = Math.round(expectedGrossCents * 0.1);
    expect(expectedStdCents).toBe(1_230_600);
    expect(expectedTaxableCents).toBe(1_674_400);
    expect(expectedGrossCents).toBe(60_462);
    expect(partYear67.lines.find((row) => row.line === "33")?.amountCents).toBe(d(30_000));
    expect(partYear67.lines.find((row) => row.line === "Std")?.amountCents).toBe(expectedStdCents);
    expect(partYear67.lines.find((row) => row.line === "RetSub")?.amountCents).toBe(d(12_000));
    expect(partYear67.lines.find((row) => row.line === "Ratio")?.amountCents).toBe(d(3_000));
    expect(partYear67.lines.find((row) => row.line === "Base")?.amountCents).toBe(expectedTaxableCents);
    expect(partYear67.lines.find((row) => row.line === "Gross")?.amountCents).toBe(expectedGrossCents);
    expect(partYear67.lines.find((row) => row.line === "Apportioned")?.amountCents).toBe(expectedTaxCents);
    expect(partYear67.taxableIncomeCents).toBe(Math.round(expectedTaxableCents * 0.1));
    expect(partYear67.totalTaxCents).toBe(expectedTaxCents);
    expect(partYear67.totalTaxCents).toBeGreaterThan(0);
    expect(partYear67.warnings.some((warning) => warning.code === "WI_1NPR_SUBTRACTION_SOURCING_REVIEW")).toBe(true);
  });

  it("allows the part-year $5,000 subtraction at age 66 under the income limit", () => {
    const base = {
      taxYear: 2025 as TaxYear,
      state: "WI" as const,
      filingStatus: "single" as FilingStatus,
      roundingMode: "cents" as const,
      primaryAge: 66,
      form1099Rs: [pension("primary" as const, d(12_000))],
    };
    const resident = calculateReturn(base);
    expect(lineOf(resident, "4d")).toBe(d(5_000));
    const partYear = stateRow(
      calculateReturn({
        ...base,
        partYearStates: [{ state: "WI" as const, residency: "part_year" as const, stateSourceIncomeCents: d(6_000) }],
      }),
      "WI",
    );
    expect(partYear.formName).toBe("Wisconsin Form 1NPR");
    expect(partYear.lines.find((row) => row.line === "33")?.amountCents).toBe(d(12_000));
    expect(partYear.lines.find((row) => row.line === "RetSub")?.amountCents).toBe(d(5_000));
    expect(partYear.lines.find((row) => row.line === "Ratio")?.amountCents).toBe(d(1_000));
    const nonresident = stateRow(
      calculateReturn({
        ...base,
        partYearStates: [{ state: "WI" as const, residency: "nonresident" as const, stateSourceIncomeCents: d(6_000) }],
      }),
      "WI",
    );
    expect(nonresident.lines.find((row) => row.line === "RetSub")?.amountCents ?? 0).toBe(0);
    expect(nonresident.lines.find((row) => row.line === "Ratio")?.amountCents).toBe(d(6_000));
  });

  it("denies the subtraction to nonresidents", () => {
    const base = {
      taxYear: 2025 as TaxYear,
      state: "WI" as const,
      filingStatus: "single" as FilingStatus,
      roundingMode: "cents" as const,
      primaryAge: 67,
      form1099Rs: [pension("primary" as const, d(30_000))],
    };
    const entry = { state: "WI" as const, residency: "nonresident" as const, stateSourceIncomeCents: d(15_000) };
    const nonresident67 = stateRow(calculateReturn({ ...base, partYearStates: [entry] }), "WI");
    const nonresident66 = stateRow(calculateReturn({ ...base, primaryAge: 66, partYearStates: [entry] }), "WI");
    expect(nonresident67.totalTaxCents).toBe(nonresident66.totalTaxCents);
    expect(nonresident67.lines.find((row) => row.line === "RetSub")?.amountCents ?? 0).toBe(0);
    expect(nonresident67.lines.find((row) => row.line === "Ratio")?.amountCents).toBe(d(15_000));
  });

  it("excludes spouse pooling for MFS and qualifying surviving spouse filers", () => {
    const mfsBoth = calculateReturn({
      taxYear: 2025,
      state: "WI",
      filingStatus: "mfs",
      roundingMode: "cents",
      w2s: [w2("primary", d(20_000)), w2("spouse", d(20_000))],
    });
    const mfsPrimaryOnly = calculateReturn({
      taxYear: 2025,
      state: "WI",
      filingStatus: "mfs",
      roundingMode: "cents",
      w2s: [w2("primary", d(20_000))],
    });
    expect(mfsBoth.state.totalTaxCents).toBe(mfsPrimaryOnly.state.totalTaxCents);
    const qssBoth = calculateReturn({
      taxYear: 2025,
      state: "WI",
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      roundingMode: "cents",
      w2s: [w2("primary", d(30_000)), w2("spouse", d(30_000))],
    });
    const qssPrimaryOnly = calculateReturn({
      taxYear: 2025,
      state: "WI",
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      roundingMode: "cents",
      w2s: [w2("primary", d(30_000))],
    });
    expect(qssBoth.state.totalTaxCents).toBe(qssPrimaryOnly.state.totalTaxCents);
  });

  it("grants the married couple credit only on the lower spouse's earnings for MFJ", () => {
    const split = calculateReturn({
      taxYear: 2025,
      state: "WI",
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [w2("primary", d(30_000)), w2("spouse", d(10_000))],
    });
    const unsplit = calculateReturn({
      taxYear: 2025,
      state: "WI",
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [w2("primary", d(40_000)), w2("spouse", 0)],
    });
    expect(unsplit.state.totalTaxCents - split.state.totalTaxCents).toBe(d(300));
  });
});

describe("Minnesota Credit for Qualifying Older Children", () => {
  function mnWithDeps(taxYear: TaxYear, wagesCents: number, deps: object[]) {
    return calculateReturn(makeReturn("MN", taxYear, "single", wagesCents, { federalDependentCredits: { dependents: deps as never[] } }));
  }

  it("pays the 2026 one-older-child amount through the 9% phaseout", () => {
    const eligible = mnWithDeps(2026, d(20_000), [childDep(18)]);
    const ineligible = mnWithDeps(2026, d(20_000), [childDep(30, { qualifyingChildUnder17: false })]);
    expect(netBenefitCents(eligible) - netBenefitCents(ineligible)).toBe(d(1_020));
  });

  it("pays the 2025 three-or-more older child amount", () => {
    const eligible = mnWithDeps(2025, d(10_000), [
      childDep(18),
      childDep(19, { eicDetails: { studentUnder24: true } }),
      childDep(20, { eicDetails: { studentUnder24: true } }),
    ]);
    const ineligible = mnWithDeps(2025, d(10_000), [
      childDep(30, { qualifyingChildUnder17: false }),
      childDep(32, { qualifyingChildUnder17: false }),
      childDep(34, { qualifyingChildUnder17: false }),
    ]);
    expect(netBenefitCents(eligible) - netBenefitCents(ineligible)).toBe(d(2_710));
  });

  it("counts a disabled older dependent at any age", () => {
    const eligible = mnWithDeps(2026, d(20_000), [childDep(40, { qualifyingChildUnder17: false, isDisabled: true })]);
    const ineligible = mnWithDeps(2026, d(20_000), [childDep(40, { qualifyingChildUnder17: false })]);
    expect(netBenefitCents(eligible) - netBenefitCents(ineligible)).toBe(d(1_020));
  });

  it("withholds the amount and warns when student status age 19-23 is unverified", () => {
    const unverified = mnWithDeps(2026, d(20_000), [childDep(21, { qualifyingChildUnder17: false })]);
    const ineligible = mnWithDeps(2026, d(20_000), [childDep(30, { qualifyingChildUnder17: false })]);
    expect(netBenefitCents(unverified)).toBe(netBenefitCents(ineligible));
    expect(unverified.state.warnings.some((warning) => warning.code === "MN_OLDER_CHILD_WFC_REVIEW")).toBe(true);
    const reviewWarnings = unverified.state.warnings.filter((warning) => warning.code === "MN_OLDER_CHILD_WFC_REVIEW");
    expect(reviewWarnings).toHaveLength(1);
    expect(reviewWarnings[0]!.message).toContain("so no older-child amount is counted");
  });

  it("distinguishes excluded unverified dependents from a counted eligible older child", () => {
    const mixed = mnWithDeps(2026, d(20_000), [childDep(18), childDep(20, { qualifyingChildUnder17: false })]);
    const ineligible = mnWithDeps(2026, d(20_000), [
      childDep(30, { qualifyingChildUnder17: false }),
      childDep(32, { qualifyingChildUnder17: false }),
    ]);
    expect(netBenefitCents(mixed) - netBenefitCents(ineligible)).toBe(d(1_020));
    const reviewWarnings = mixed.state.warnings.filter((warning) => warning.code === "MN_OLDER_CHILD_WFC_REVIEW");
    expect(reviewWarnings).toHaveLength(1);
    expect(reviewWarnings[0]!.message).toContain("unverified age 19-23 dependents were excluded from the older-child credit");
    expect(reviewWarnings[0]!.message).not.toContain("so no older-child amount is counted");
    const eligibleOnly = mnWithDeps(2026, d(20_000), [childDep(18)]);
    expect(eligibleOnly.state.warnings.some((warning) => warning.code === "MN_OLDER_CHILD_WFC_REVIEW")).toBe(false);
  });

  it("applies the 9% phaseout when only older-child credit is present", () => {
    const eligible = mnWithDeps(2026, d(40_000), [childDep(18)]);
    const ineligible = mnWithDeps(2026, d(40_000), [childDep(30, { qualifyingChildUnder17: false })]);
    expect(netBenefitCents(eligible) - netBenefitCents(ineligible)).toBe(74_880);
  });
});

describe("Michigan special exemption historical amounts", () => {
  it("subtracts MI-1040 line 9b amounts for 2022-2024", () => {
    const cases: readonly (readonly [TaxYear, number])[] = [
      [2022, d(2_900)],
      [2023, d(3_100)],
      [2024, d(3_300)],
    ];
    for (const [taxYear, specialCents] of cases) {
      const blind = calculateReturn(makeReturn("MI", taxYear, "single", d(40_000), { primaryBlind: true }));
      const sighted = calculateReturn(makeReturn("MI", taxYear, "single", d(40_000)));
      expect(sighted.state.taxableIncomeCents - blind.state.taxableIncomeCents).toBe(specialCents);
    }
  });
});

describe("Maryland child tax credit TIN and disability assessment", () => {
  it("denies the credit when the dependent TIN is none", () => {
    const noTin = calculateReturn(
      makeReturn("MD", 2025, "single", d(12_000), {
        primaryAge: 20,
        federalDependentCredits: { dependents: [{ age: 3, tin: "none" as const }] },
      }),
    );
    expect(lineOf(noTin, "45")).toBe(0);
    const validTin = calculateReturn(
      makeReturn("MD", 2025, "single", d(12_000), {
        primaryAge: 20,
        federalDependentCredits: { dependents: [{ age: 3, tin: "work_ssn" as const }] },
      }),
    );
    expect(lineOf(validTin, "45")).toBe(d(500));
  });

  it("warns on disability-based claims requiring an assessment", () => {
    const disabled = calculateReturn(
      makeReturn("MD", 2025, "single", d(12_000), {
        primaryAge: 20,
        federalDependentCredits: { dependents: [{ age: 10, isDisabled: true, tin: "work_ssn" as const }] },
      }),
    );
    expect(disabled.state.warnings.some((warning) => warning.code === "MD_CTC_DISABILITY_ASSESSMENT_REVIEW")).toBe(true);
    const under6 = calculateReturn(
      makeReturn("MD", 2025, "single", d(12_000), {
        primaryAge: 20,
        federalDependentCredits: { dependents: [{ age: 3, tin: "work_ssn" as const }] },
      }),
    );
    expect(under6.state.warnings.some((warning) => warning.code === "MD_CTC_DISABILITY_ASSESSMENT_REVIEW")).toBe(false);
  });

  it("does not warn about a disability assessment when the CTC phases out to $0", () => {
    const phasedOut = calculateReturn(
      makeReturn("MD", 2025, "single", d(25_000), {
        primaryAge: 20,
        federalDependentCredits: { dependents: [{ age: 10, isDisabled: true, tin: "work_ssn" as const }] },
      }),
    );
    expect(lineOf(phasedOut, "45")).toBe(0);
    expect(phasedOut.state.warnings.some((warning) => warning.code === "MD_CTC_DISABILITY_ASSESSMENT_REVIEW")).toBe(false);
  });
});

describe("Maine nonresident EITC and STFC", () => {
  const eitcInput = {
    earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
    federalDependentCredits: { dependents: [childDep(10)] },
  };

  it("keeps EITC/STFC refundable only for residents and part-year residents", () => {
    const resident = calculateReturn(makeReturn("ME", 2025, "single", d(15_000), eitcInput));
    expect(resident.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
    expect(lineOf(resident, "25c")).toBeGreaterThan(0);
    const nonresident = stateRow(
      calculateReturn(
        makeReturn("ME", 2025, "single", d(15_000), {
          ...eitcInput,
          partYearStates: [{ state: "ME", residency: "nonresident", stateSourceIncomeCents: d(7_500) }],
        }),
      ),
      "ME",
    );
    expect(nonresident.refundableCreditsCents ?? 0).toBe(0);
    expect(nonresident.lines.find((row) => row.line === "25c")?.amountCents ?? 0).toBe(0);
    expect(nonresident.totalTaxCents).toBeGreaterThanOrEqual(0);
    const oracleNonresident = (wagesDollars: number) => {
      const result = calculateReturn(
        makeReturn("ME", 2025, "single", d(wagesDollars), {
          ...eitcInput,
          partYearStates: [{ state: "ME", residency: "nonresident", stateSourceIncomeCents: d(wagesDollars / 2) }],
        }),
      );
      const row = stateRow(result, "ME");
      const taxableCents = d(wagesDollars) - d(15_000) - d(5_150);
      const taxBeforeCreditsCents = Math.round((taxableCents * 58) / 1_000);
      const depCreditCents = d(305);
      const meEitcCents = Math.round(((result.federal.earnedIncomeCreditCents ?? 0) * 25) / 100);
      const eitcNonrefundableCents = Math.min(meEitcCents, Math.max(0, taxBeforeCreditsCents - depCreditCents));
      const expectedFullCents = Math.max(0, taxBeforeCreditsCents - depCreditCents - eitcNonrefundableCents);
      const expectedTaxCents = Math.round(expectedFullCents * 0.5);
      expect(row.refundableCreditsCents ?? 0).toBe(0);
      expect(row.lines.find((entry) => entry.line === "25c")?.amountCents ?? 0).toBe(0);
      expect(row.lines.find((entry) => entry.line === "Base")?.amountCents).toBe(taxableCents);
      expect(row.lines.find((entry) => entry.line === "Full")?.amountCents).toBe(expectedFullCents);
      expect(row.lines.find((entry) => entry.line === "Tax")?.amountCents).toBe(expectedTaxCents);
      expect(row.totalTaxCents).toBe(expectedTaxCents);
      return { fullCents: expectedFullCents, meEitcCents, taxBeforeCreditsCents };
    };
    const uncapped = oracleNonresident(40_000);
    expect(uncapped.taxBeforeCreditsCents).toBe(115_130);
    expect(uncapped.meEitcCents).toBe(41_683);
    expect(uncapped.fullCents).toBe(42_947);
    const capped = oracleNonresident(30_000);
    expect(capped.taxBeforeCreditsCents).toBe(57_130);
    expect(capped.meEitcCents).toBeGreaterThan(capped.taxBeforeCreditsCents - d(305));
    expect(capped.fullCents).toBe(0);
    const partYear = stateRow(
      calculateReturn(
        makeReturn("ME", 2025, "single", d(15_000), {
          ...eitcInput,
          partYearStates: [{ state: "ME", residency: "part_year", stateSourceIncomeCents: d(7_500) }],
        }),
      ),
      "ME",
    );
    expect(partYear.refundableCreditsCents ?? 0).toBeGreaterThan(0);
  });
});
