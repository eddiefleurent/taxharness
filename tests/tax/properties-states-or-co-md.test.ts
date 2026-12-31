import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

function w2(owner: "primary" | "spouse", box1WagesCents: number) {
  return { id: `w-${owner}`, owner, employer: "Example", box1WagesCents, box2FedWithheldCents: 0 };
}

function pension(owner: "primary" | "spouse", taxableCents: number, iraSepSimple: boolean) {
  return {
    id: `r-${owner}-${iraSepSimple ? "ira" : "pen"}`,
    payer: "Example Plan",
    box1GrossDistributionCents: taxableCents,
    box2aTaxableAmountCents: taxableCents,
    box7DistributionCode: "7",
    iraSepSimple,
    owner,
  };
}

function lineAmount(result: ReturnType<typeof calculateReturn>, line: string): number {
  return result.state.lines.find((row) => row.line === line)?.amountCents ?? 0;
}

const child = (age: number) => ({ age, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const });

describe("Colorado pension and annuity subtraction (DR 0104AD)", () => {
  it("subtracts up to $24,000 of pension income for a taxpayer age 65 or older", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "CO",
      filingStatus: "single",
      primaryAge: 66,
      w2s: [w2("primary", 2_000_000)],
      form1099Rs: [pension("primary", 4_500_000, false)],
    } satisfies TaxReturnInputDraft);
    expect(lineAmount(result, "DR 0104AD 4/6")).toBe(2_400_000);
    expect(result.state.taxableIncomeCents).toBe(1_725_000);
    expect(result.state.totalTaxCents).toBe(73_400);
  });

  it("subtracts up to $20,000 for a taxpayer at least 55 but under 65", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "CO",
      filingStatus: "single",
      primaryAge: 60,
      w2s: [w2("primary", 2_000_000)],
      form1099Rs: [pension("primary", 3_000_000, false)],
    } satisfies TaxReturnInputDraft);
    expect(lineAmount(result, "DR 0104AD 4/6")).toBe(2_000_000);
    expect(result.state.taxableIncomeCents).toBe(1_425_000);
  });

  it("allows no pension subtraction under age 55", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "CO",
      filingStatus: "single",
      primaryAge: 50,
      w2s: [w2("primary", 2_000_000)],
      form1099Rs: [pension("primary", 3_000_000, false)],
    } satisfies TaxReturnInputDraft);
    expect(lineAmount(result, "DR 0104AD 4/6")).toBe(0);
    expect(result.state.taxableIncomeCents).toBe(result.federal.taxableIncomeCents);
  });

  it("computes each spouse's subtraction separately on a joint return", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "CO",
      filingStatus: "mfj",
      primaryAge: 66,
      spouseAge: 65,
      w2s: [w2("primary", 10_000_000)],
      form1099Rs: [pension("primary", 4_500_000, false), pension("spouse", 1_500_000, true)],
    } satisfies TaxReturnInputDraft);
    expect(lineAmount(result, "DR 0104AD 4/6")).toBe(3_900_000);
    expect(result.state.taxableIncomeCents).toBe(7_550_000);
  });

  it("reduces the pension cap by the taxpayer's own Social Security subtraction", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "CO",
      filingStatus: "single",
      primaryAge: 66,
      form1099Rs: [pension("primary", 4_000_000, false)],
      ssa1099s: [{ box5NetBenefitsCents: 3_000_000, recipient: "primary" }],
    } satisfies TaxReturnInputDraft);
    const ssSubtraction = lineAmount(result, "2a");
    expect(ssSubtraction).toBeGreaterThan(0);
    expect(lineAmount(result, "DR 0104AD 4/6")).toBe(Math.max(0, 2_400_000 - ssSubtraction));
  });
});

describe("Colorado TABOR state sales tax refund", () => {
  it("pays the 2025 per-person amounts by modified AGI band", () => {
    const single = calculateReturn({
      taxYear: 2025,
      state: "CO",
      filingStatus: "single",
      w2s: [w2("primary", 6_500_000)],
    } satisfies TaxReturnInputDraft);
    expect(lineAmount(single, "32b")).toBe(2_500);
    expect(single.state.totalTaxCents).toBe(214_200);

    const joint = calculateReturn({
      taxYear: 2025,
      state: "CO",
      filingStatus: "mfj",
      w2s: [w2("primary", 6_500_000), w2("spouse", 4_500_000)],
    } satisfies TaxReturnInputDraft);
    expect(lineAmount(joint, "32b")).toBe(5_800);

    const highIncome = calculateReturn({
      taxYear: 2025,
      state: "CO",
      filingStatus: "single",
      w2s: [w2("primary", 35_000_000)],
    } satisfies TaxReturnInputDraft);
    expect(lineAmount(highIncome, "32b")).toBe(5_900);
  });

  it("pays nothing with no income, liability, or employment", () => {
    const result = calculateReturn({ taxYear: 2025, state: "CO", filingStatus: "single" } satisfies TaxReturnInputDraft);
    expect(lineAmount(result, "32b")).toBe(0);
    expect(result.state.totalTaxCents).toBe(0);
  });

  it("pays the 2024 refund table amounts", () => {
    const result = calculateReturn({
      taxYear: 2024,
      state: "CO",
      filingStatus: "single",
      roundingMode: "wholeDollar",
      w2s: [w2("primary", 3_620_037)],
    } satisfies TaxReturnInputDraft);
    expect(lineAmount(result, "32b")).toBe(17_700);
  });
});

describe("Colorado child and dependent care credit (DR 0347)", () => {
  it("matches 50% of the federal credit actually claimed at AGI of $60,000 or less", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "CO",
      filingStatus: "single",
      w2s: [w2("primary", 2_800_000)],
      dependentCareExpensesCents: 400_000,
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: { dependents: [child(6), child(10)], primaryTin: "work_ssn" },
      earnedIncomeCredit: {
        qualifyingChildrenCount: 2,
        meetsAgeAndResidencyRules: true,
        allRequiredSsnsValidForEmployment: true,
        mfsSeparatedSpouseException: false,
      },
    } satisfies TaxReturnInputDraft);
    expect(result.federal.childAndDependentCareCreditCents).toBeGreaterThan(0);
    expect(lineAmount(result, "DR 0347")).toBe(Math.round((result.federal.childAndDependentCareCreditCents ?? 0) / 2));
  });

  it("pays the low-income credit when no federal credit could be claimed", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "CO",
      filingStatus: "single",
      w2s: [w2("primary", 1_200_000)],
      dependentCareExpensesCents: 400_000,
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: { dependents: [child(6), child(10)], primaryTin: "work_ssn" },
      earnedIncomeCredit: {
        qualifyingChildrenCount: 2,
        meetsAgeAndResidencyRules: true,
        allRequiredSsnsValidForEmployment: true,
        mfsSeparatedSpouseException: false,
      },
    } satisfies TaxReturnInputDraft);
    expect(result.federal.childAndDependentCareCreditCents).toBe(0);
    expect(lineAmount(result, "DR 0347")).toBe(100_000);
  });

  it("pays no credit at AGI over $60,000 under the regular credit", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "CO",
      filingStatus: "single",
      w2s: [w2("primary", 8_000_000)],
      dependentCareExpensesCents: 400_000,
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: { dependents: [child(6), child(10)], primaryTin: "work_ssn" },
    } satisfies TaxReturnInputDraft);
    expect(lineAmount(result, "DR 0347")).toBe(0);
  });

  it("uses Form 2441 earned income for 2022-2025 Schedule C and student/disabled spouse returns", () => {
    const biz = (owner: "primary" | "spouse", grossReceiptsCents: number, advertisingCents = 0) => ({
      id: `c-${owner}`,
      owner,
      businessName: "Sole Prop",
      grossReceiptsCents,
      advertisingCents,
    });
    const oneKid = { dependents: [child(6)], primaryTin: "work_ssn" as const };
    const twoKids = { dependents: [child(6), child(10)], primaryTin: "work_ssn" as const };
    const mixedKids = {
      dependents: [child(6), { ...child(15), isDisabled: true, qualifyingChildUnder17: false }],
      primaryTin: "work_ssn" as const,
    };
    const run = (taxYear: TaxYear, overrides: Partial<TaxReturnInputDraft>) =>
      calculateReturn({ taxYear, state: "CO", filingStatus: "single", dependentCareExpensesCents: 400_000, ...overrides });
    const amt = (taxYear: TaxYear, overrides: Partial<TaxReturnInputDraft>) => lineAmount(run(taxYear, overrides), "DR 0347");
    const mfjStudent = (y: TaxYear, months: number, federalDependentCredits: typeof twoKids | typeof mixedKids) =>
      amt(y, {
        filingStatus: "mfj",
        w2s: [w2("primary", 1_800_000)],
        dependentCareSpouseStudentOrDisabledMonths: months,
        federalDependentCredits,
      });
    for (const y of [2022, 2023, 2024, 2025] as const) {
      const singleOne = run(y, { scheduleCBusinesses: [biz("primary", 1_200_000)], federalDependentCredits: oneKid });
      expect(singleOne.federal.childAndDependentCareCreditCents).toBe(0);
      expect(lineAmount(singleOne, "DR 0347")).toBe(50_000);
      expect(amt(y, { scheduleCBusinesses: [biz("primary", 1_200_000)], federalDependentCredits: twoKids })).toBe(100_000);
      expect(amt(y, { scheduleCBusinesses: [biz("primary", 500_000, 800_000)], federalDependentCredits: oneKid })).toBe(0);
      const mfj = run(y, {
        filingStatus: "mfj",
        w2s: [w2("primary", 1_200_000)],
        scheduleCBusinesses: [biz("spouse", 1_000_000)],
        federalDependentCredits: twoKids,
      });
      expect(mfj.federal.childAndDependentCareCreditCents).toBe(0);
      expect(lineAmount(mfj, "DR 0347")).toBe(100_000);
      expect(mfjStudent(y, 12, twoKids)).toBe(100_000);
      expect(mfjStudent(y, 8, mixedKids)).toBe(50_000);
    }
    expect(amt(2026, { scheduleCBusinesses: [biz("primary", 1_200_000)], federalDependentCredits: twoKids })).toBe(140_000);
  });
});

describe("Maryland pension exclusion (Worksheet 13A)", () => {
  it("excludes qualifying pension income up to the 2025 maximum for a taxpayer 65 or older", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "MD",
      filingStatus: "single",
      primaryAge: 66,
      form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: 200_000 }],
      form1099Rs: [pension("primary", 4_500_000, false), pension("primary", 1_500_000, true)],
    } satisfies TaxReturnInputDraft);
    expect(lineAmount(result, "10a")).toBe(4_120_000);
    expect(result.state.taxableIncomeCents).toBe(1_325_000);
    expect(result.state.totalTaxCents).toBe(0);
  });

  it("does not exclude traditional IRA distributions", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "MD",
      filingStatus: "single",
      primaryAge: 66,
      form1099Rs: [pension("primary", 4_500_000, true)],
    } satisfies TaxReturnInputDraft);
    expect(lineAmount(result, "10a")).toBe(0);
    expect(result.state.taxableIncomeCents).toBe(3_745_000);
  });

  it("reduces the tentative exclusion by Social Security benefits received", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "MD",
      filingStatus: "single",
      primaryAge: 66,
      w2s: [w2("primary", 1_000_000)],
      ssa1099s: [{ box5NetBenefitsCents: 2_800_000, recipient: "primary" }],
      form1099Rs: [pension("primary", 4_500_000, false)],
    } satisfies TaxReturnInputDraft);
    expect(lineAmount(result, "10a")).toBe(1_320_000);
    expect(result.state.taxableIncomeCents).toBe(3_425_000);
    expect(result.state.totalTaxCents).toBe(57_600);
  });

  it("combines separate exclusions for both spouses on a joint return", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "MD",
      filingStatus: "mfj",
      primaryAge: 66,
      spouseAge: 65,
      form1099Rs: [pension("primary", 4_500_000, false), pension("spouse", 4_500_000, false)],
    } satisfies TaxReturnInputDraft);
    expect(lineAmount(result, "10a")).toBe(8_240_000);
    expect(result.state.taxableIncomeCents).toBe(0);
  });

  it("allows no exclusion under age 65", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "MD",
      filingStatus: "single",
      primaryAge: 64,
      form1099Rs: [pension("primary", 4_500_000, false)],
    } satisfies TaxReturnInputDraft);
    expect(lineAmount(result, "10a")).toBe(0);
  });

  it("uses the published maximum exclusion for each year", () => {
    const maxima: readonly (readonly [TaxYear, number])[] = [
      [2022, 3_430_000],
      [2023, 3_620_000],
      [2024, 3_950_000],
      [2025, 4_120_000],
      [2026, 4_060_000],
    ];
    for (const [taxYear, expectedCents] of maxima) {
      const result = calculateReturn({
        taxYear,
        state: "MD",
        filingStatus: "single",
        primaryAge: 70,
        form1099Rs: [pension("primary", 6_000_000, false)],
      } satisfies TaxReturnInputDraft);
      expect(lineAmount(result, "10a"), `tax year ${taxYear}`).toBe(expectedCents);
    }
  });
});

describe("Oregon itemized deductions (Schedule OR-A)", () => {
  it("claims the larger of Oregon itemized deductions and the standard deduction", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "OR",
      filingStatus: "single",
      w2s: [w2("primary", 14_000_000)],
      scheduleA: {
        stateAndLocalTaxesCents: 0,
        mortgageInterestCents: 2_200_000,
        realEstateTaxesCents: 900_000,
        charitableCashCents: 600_000,
      },
    } satisfies TaxReturnInputDraft);
    expect(lineAmount(result, "16")).toBe(3_700_000);
    expect(lineAmount(result, "17")).toBe(0);
    expect(result.state.taxableIncomeCents).toBe(10_130_000);
  });

  it("caps property taxes at $40,000 for 2025 and excludes state and local income tax from Schedule OR-A", () => {
    const withoutIncomeTax = calculateReturn({
      taxYear: 2025,
      state: "OR",
      filingStatus: "single",
      w2s: [w2("primary", 30_000_000)],
      scheduleA: { stateAndLocalTaxesCents: 0, realEstateTaxesCents: 5_000_000, charitableCashCents: 0, mortgageInterestCents: 0 },
    } satisfies TaxReturnInputDraft);
    const withIncomeTax = calculateReturn({
      taxYear: 2025,
      state: "OR",
      filingStatus: "single",
      w2s: [w2("primary", 30_000_000)],
      scheduleA: { stateAndLocalTaxesCents: 3_000_000, realEstateTaxesCents: 2_000_000, charitableCashCents: 0, mortgageInterestCents: 0 },
    } satisfies TaxReturnInputDraft);
    const withZeroIncomeTax = calculateReturn({
      taxYear: 2025,
      state: "OR",
      filingStatus: "single",
      w2s: [w2("primary", 30_000_000)],
      scheduleA: { stateAndLocalTaxesCents: 0, realEstateTaxesCents: 2_000_000, charitableCashCents: 0, mortgageInterestCents: 0 },
    } satisfies TaxReturnInputDraft);
    expect(lineAmount(withoutIncomeTax, "16")).toBe(4_000_000);
    expect(lineAmount(withIncomeTax, "16")).toBe(2_000_000);
    expect(withIncomeTax.state.totalTaxCents).toBe(withZeroIncomeTax.state.totalTaxCents);
  });

  it("caps property taxes at $10,000 before 2025 and excludes state and local income tax", () => {
    const result = calculateReturn({
      taxYear: 2024,
      state: "OR",
      filingStatus: "single",
      w2s: [w2("primary", 30_000_000)],
      scheduleA: { stateAndLocalTaxesCents: 3_000_000, realEstateTaxesCents: 2_000_000, charitableCashCents: 0, mortgageInterestCents: 0 },
    } satisfies TaxReturnInputDraft);
    expect(lineAmount(result, "16")).toBe(1_000_000);
  });

  it("denies CO TABOR sales tax refund to part-year Colorado residents", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2025,
      state: "CO",
      filingStatus: "single",
      primaryAge: 35,
      w2s: [w2("primary", 6_500_000)],
    };
    const fullYear = calculateReturn(base);
    expect(lineAmount(fullYear, "32b")).toBe(2_500);
    const partYearRes = calculateReturn({ ...base, partYearStates: [{ state: "CO", residency: "part_year", apportionmentRatio: 0.5 }] });
    const row = partYearRes.stateReturns![0]!;
    expect(row.lines.find((line) => line.line === "32b")).toBeUndefined();
    expect(row.refundableCreditsCents ?? 0).toBe(0);
  });

  it("keeps the standard deduction when Oregon itemized deductions are smaller", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "OR",
      filingStatus: "single",
      w2s: [w2("primary", 6_500_000)],
      scheduleA: { stateAndLocalTaxesCents: 0, mortgageInterestCents: 50_000, realEstateTaxesCents: 0, charitableCashCents: 0 },
    } satisfies TaxReturnInputDraft);
    expect(lineAmount(result, "16")).toBe(0);
    expect(lineAmount(result, "17")).toBe(283_500);
  });
});

describe("Oregon working family household and dependent care credit", () => {
  const familyDraft = (wagesCents: number, filingStatus: "single" | "mfj" | "mfs"): TaxReturnInputDraft => ({
    taxYear: 2025,
    state: "OR",
    filingStatus,
    w2s: [w2("primary", wagesCents)],
    dependentCareExpensesCents: 400_000,
    dependentCareQualifyingPersons: 2,
    federalDependentCredits: { dependents: [child(6), child(10)], primaryTin: "work_ssn" },
    earnedIncomeCredit: {
      qualifyingChildrenCount: 2,
      meetsAgeAndResidencyRules: true,
      allRequiredSsnsValidForEmployment: true,
      mfsSeparatedSpouseException: false,
    },
  });

  it("pays 70% of qualified expenses for a household of three at $28,000 AGI with a youngest child age 6", () => {
    const result = calculateReturn(familyDraft(2_800_000, "single"));
    expect(lineAmount(result, "36")).toBe(280_000);
  });

  it("pays 45% of qualified expenses at $12,000 AGI", () => {
    const result = calculateReturn(familyDraft(1_200_000, "single"));
    expect(lineAmount(result, "36")).toBe(180_000);
  });

  it("pays nothing to married filing separately filers", () => {
    const result = calculateReturn(familyDraft(2_800_000, "mfs"));
    expect(lineAmount(result, "36")).toBe(0);
  });

  it("pays nothing over the household AGI limit", () => {
    const result = calculateReturn(familyDraft(20_000_000, "single"));
    expect(lineAmount(result, "36")).toBe(0);
  });

  it("offsets pre-tax W-2 Box 10 DCFSA benefits, ignores taxable Box 1 portions, and includes employer benefits", () => {
    const preTax = calculateReturn({
      ...familyDraft(2_800_000, "single"),
      w2s: [{ ...w2("primary", 2_800_000), box10DependentCareBenefitsCents: 150_000 }],
    });
    expect(lineAmount(preTax, "36")).toBe(175_000);

    const taxableBox1 = calculateReturn({
      ...familyDraft(2_800_000, "single"),
      w2s: [{ ...w2("primary", 2_800_000), box10DependentCareBenefitsCents: 150_000, dependentCareBenefitsIncludedInBox1Cents: 200_000 }],
    });
    expect(lineAmount(taxableBox1, "36")).toBe(280_000);

    const partialBox1 = calculateReturn({
      ...familyDraft(2_800_000, "single"),
      w2s: [{ ...w2("primary", 2_800_000), box10DependentCareBenefitsCents: 250_000, dependentCareBenefitsIncludedInBox1Cents: 100_000 }],
    });
    expect(lineAmount(partialBox1, "36")).toBe(175_000);

    const withEmployerBenefits = calculateReturn({
      ...familyDraft(2_800_000, "single"),
      employerDependentCareBenefitsCents: 100_000,
      w2s: [{ ...w2("primary", 2_800_000), box10DependentCareBenefitsCents: 150_000 }],
    });
    expect(lineAmount(withEmployerBenefits, "36")).toBe(105_000);

    const benefitsExceedExpenses = calculateReturn({ ...familyDraft(2_800_000, "single"), employerDependentCareBenefitsCents: 500_000 });
    expect(lineAmount(benefitsExceedExpenses, "36")).toBe(0);
  });

  it("calculates 2022 through 2024 credits using year-specific HHS FPL units without 2026 provisional warnings", () => {
    const cases: Array<[TaxYear, number, number]> = [
      [2022, 2_600_000, 264_000],
      [2023, 2_600_000, 280_000],
      [2023, 2_800_000, 264_000],
      [2024, 2_800_000, 280_000],
      [2024, 2_850_000, 264_000],
    ];
    for (const [taxYear, wagesCents, expectedCents] of cases) {
      const result = calculateReturn({ ...familyDraft(wagesCents, "single"), taxYear });
      expect(lineAmount(result, "36")).toBe(expectedCents);
      expect(result.warnings.map((w) => w.code)).not.toContain("OR_WFHDC_2026_ESTIMATE");
    }
  });
});

describe("Maryland Form 502CG surtax exclusions and sourcing", () => {
  const highGainBase = (overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft => ({
    taxYear: 2025,
    state: "MD",
    filingStatus: "single",
    w2s: [w2("primary", 30_000_000)],
    capitalLots: [
      {
        id: "lot-1",
        source: "1099-b",
        broker: "Broker",
        term: "long",
        description: "Long-term gain",
        dateAcquired: "2020-01-01",
        dateSold: "2025-06-01",
        proceedsCents: 20_000_000,
        costBasisCents: 10_000_000,
      },
    ],
    ...overrides,
  });

  it("subtracts mdExemptCapitalGainsCents before applying the 2% surtax and clamps at zero", () => {
    const full = calculateReturn(highGainBase());
    expect(lineAmount(full, "21b")).toBe(200_000);

    const partialExempt = calculateReturn(highGainBase({ mdExemptCapitalGainsCents: 4_000_000 }));
    expect(lineAmount(partialExempt, "21b")).toBe(120_000);

    const overExempt = calculateReturn(highGainBase({ mdExemptCapitalGainsCents: 15_000_000 }));
    expect(lineAmount(overExempt, "21b")).toBe(0);
    expect(overExempt.invariants).toEqual([]);
  });

  it("uses explicit mdSourceNetCapitalGainCents on Form 505 and part-year returns before ratio proration", () => {
    const nrExplicit = calculateReturn(
      highGainBase({
        partYearStates: [{ state: "MD", residency: "nonresident", apportionmentRatio: 0.5, mdSourceNetCapitalGainCents: 2_000_000 }],
      }),
    );
    const nrRow = nrExplicit.stateReturns![0]!;
    expect(nrRow.formName).toBe("Form 505");
    expect(nrRow.lines.find((line) => line.line === "32d")?.amountCents).toBe(40_000);
    expect(nrRow.warnings.some((w) => w.code === "MD_CAP_GAIN_SURTAX_PRORATED_ESTIMATE")).toBe(false);

    const pyExplicit = calculateReturn(
      highGainBase({
        mdExemptCapitalGainsCents: 500_000,
        partYearStates: [{ state: "MD", residency: "part_year", apportionmentRatio: 0.5, mdSourceNetCapitalGainCents: 2_000_000 }],
      }),
    );
    const pyRow = pyExplicit.stateReturns![0]!;
    expect(pyRow.lines.find((line) => line.line === "21b")?.amountCents).toBe(30_000);
    expect(pyRow.warnings.some((w) => w.code === "MD_CAP_GAIN_SURTAX_PRORATED_ESTIMATE")).toBe(false);

    const nrFallback = calculateReturn(
      highGainBase({
        mdExemptCapitalGainsCents: 2_000_000,
        partYearStates: [{ state: "MD", residency: "nonresident", apportionmentRatio: 0.5 }],
      }),
    );
    const fallbackRow = nrFallback.stateReturns![0]!;
    expect(fallbackRow.lines.find((line) => line.line === "32d")?.amountCents).toBe(80_000);
    expect(fallbackRow.warnings.some((w) => w.code === "MD_CAP_GAIN_SURTAX_PRORATED_ESTIMATE")).toBe(true);
  });

  it("computes the Maryland 7.5% medical deduction floor from federal AGI rather than Maryland AGI in 2022 through 2026", () => {
    for (const taxYear of [2022, 2023, 2024, 2025, 2026] as const) {
      const result = calculateReturn({
        taxYear,
        state: "MD",
        filingStatus: "single",
        primaryAge: 66,
        w2s: [w2("primary", 5_000_000)],
        form1099Rs: [pension("primary", 3_000_000, false)],
        scheduleA: {
          stateAndLocalTaxesCents: 0,
          medicalExpensesCents: 1_500_000,
          realEstateTaxesCents: 800_000,
          mortgageInterestCents: 1_200_000,
          charitableCashCents: 0,
        },
      } satisfies TaxReturnInputDraft);
      expect(result.invariants).toEqual([]);
      expect(result.federal.deductionUsed).toBe("itemized");
      expect(result.federal.agiCents).toBe(8_000_000);
      expect(lineAmount(result, "10a")).toBe(3_000_000);
      expect(lineAmount(result, "17")).toBe(2_900_000);
    }
  });
});
