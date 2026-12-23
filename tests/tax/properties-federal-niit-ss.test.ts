import { describe, expect, it } from "vitest";
import { mapSchedule1AFields, SCHEDULE_1A_FIELDS } from "../../src/export/federal/f1040s1a-fields.js";
import { mapSchedule2Fields, SCHEDULE_2_FIELDS } from "../../src/export/federal/f1040s2-fields.js";
import { mapSchedule3Fields, SCHEDULE_3_FIELDS } from "../../src/export/federal/f1040s3-fields.js";
import { FORM_8959_FIELDS, mapForm8959Fields } from "../../src/export/federal/f8959-fields.js";
import { FORM_8960_FIELDS, mapForm8960Fields } from "../../src/export/federal/f8960-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { TAX_PARAMS } from "../../src/tax/core/params.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema, TaxYearSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const years = TaxYearSchema.options.map((year) => year.value);
const w2 = (employer: string, wages: number, ssWithheld = 0, ssWages = 0) => ({
  id: employer,
  employer,
  owner: "primary" as const,
  box1WagesCents: wages,
  box2FedWithheldCents: 0,
  box3SsWagesCents: ssWages,
  socialSecurityTaxWithheldCents: ssWithheld,
});
const rental = { currentIncomeOrLossCents: 1_000_000, materialParticipation: true, niitRealEstateSafeHarbor: true };
const substitutePayment = { id: "misc", payer: "Broker", box8SubstitutePaymentsCents: 1_000_000 };
const highWages = {
  taxYear: 2025,
  filingStatus: "single",
  roundingMode: "wholeDollar",
  w2s: [w2("Employer A", 22_000_000)],
} satisfies TaxReturnInputDraft;

function checkForm8960(input: TaxReturnInputDraft, taxCents: number) {
  const parsed = TaxReturnInputSchema.parse(input);
  const result = calculateReturn(parsed);
  const form = mapForm8960Fields(parsed, result);
  expect(result.federal.niitCents).toBe(taxCents);
  expect(form.divergence).toBeUndefined();
  expect(form.text[FORM_8960_FIELDS.line17Tax]).toBe(formatIrsDollarString(taxCents, parsed.roundingMode));
  if (taxCents > 0) {
    const schedule2 = mapSchedule2Fields(parsed, result);
    expect(schedule2.text[SCHEDULE_2_FIELDS.line12NetInvestmentIncomeTax]).toBe(form.text[FORM_8960_FIELDS.line17Tax]);
  }
  return { result, text: form.text };
}

describe("Form 8960 investment income", () => {
  it("reports safe-harbor rental income on line 4a and backs it out on line 4b", () => {
    const { result, text } = checkForm8960(
      {
        ...highWages,
        realEstateProfessional: true,
        passiveActivities: [rental],
        form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: 100_000 }],
      },
      3_800,
    );
    expect(result.federal.agiCents).toBe(23_100_000);
    expect(text[FORM_8960_FIELDS.line4aRentalIncome]).toBe("10,000");
    expect(text[FORM_8960_FIELDS.line4bRentalAdjustment]).toBe("-10,000");
    expect(text[FORM_8960_FIELDS.line4cRentalIncome]).toBe("0");
    expect(text[FORM_8960_FIELDS.line8InvestmentIncome]).toBe("1,000");
  });

  it("includes substitute payments on line 7 and in taxable investment income", () => {
    const { result, text } = checkForm8960({ ...highWages, form1099Miscs: [substitutePayment] }, 38_000);
    expect(result.federal.agiCents).toBe(23_000_000);
    expect(text[FORM_8960_FIELDS.line7OtherModifications]).toBe("10,000");
    expect(text[FORM_8960_FIELDS.line8InvestmentIncome]).toBe("10,000");
    expect(text[FORM_8960_FIELDS.line1TaxableInterest]).toBeUndefined();
    expect(text[FORM_8960_FIELDS.line2OrdinaryDividends]).toBeUndefined();
  });

  it("limits tax on substitute payments at each filing status's MAGI threshold", () => {
    const statuses = [
      ["single", 20_000_000],
      ["mfj", 25_000_000],
      ["mfs", 12_500_000],
      ["hoh", 20_000_000],
    ] as const;
    for (const taxYear of years) {
      for (const [filingStatus, threshold] of statuses) {
        const input = { ...highWages, taxYear, filingStatus, form1099Miscs: [substitutePayment] };
        checkForm8960({ ...input, w2s: [w2("Employer A", threshold - 1_000_000)] }, 0);
        checkForm8960({ ...input, w2s: [w2("Employer A", threshold - 900_000)] }, 3_800);
        checkForm8960({ ...input, w2s: [w2("Employer A", threshold)] }, 38_000);
      }
    }
  });

  it("keeps unqualified rentals in NII and leaves qualifying rental losses out", () => {
    const input = { ...highWages, realEstateProfessional: true, form1099Miscs: [substitutePayment] };
    const unqualified = { currentIncomeOrLossCents: 1_000_000, materialParticipation: true };
    checkForm8960({ ...input, passiveActivities: [unqualified] }, 76_000);
    checkForm8960({ ...input, realEstateProfessional: false, passiveActivities: [rental] }, 76_000);
    checkForm8960({ ...input, passiveActivities: [{ ...rental, materialParticipation: false }] }, 76_000);
    const { text } = checkForm8960({ ...input, passiveActivities: [{ ...rental, currentIncomeOrLossCents: -500_000 }] }, 38_000);
    expect(text[FORM_8960_FIELDS.line4bRentalAdjustment]).toBe("5,000");
    for (const passiveActivities of [
      [rental, unqualified],
      [unqualified, rental],
    ]) {
      const mixed = checkForm8960({ ...input, passiveActivities }, 76_000);
      expect(mixed.text[FORM_8960_FIELDS.line4aRentalIncome]).toBe("20,000");
      expect(mixed.text[FORM_8960_FIELDS.line4cRentalIncome]).toBe("10,000");
    }
  });
});

describe("Form 8959 qualifying surviving spouse and Form 8960 investment interest", () => {
  it("uses the $200,000 Additional Medicare Tax threshold for a qualifying surviving spouse while keeping the $250,000 NIIT threshold", () => {
    const qssW2 = { ...w2("Employer A", 24_000_000), box5MedicareWagesCents: 24_000_000 };
    const base = { taxYear: 2025, filingStatus: "mfj", qualifyingSurvivingSpouse: true, roundingMode: "wholeDollar" } as const;
    const parsed = TaxReturnInputSchema.parse({ ...base, w2s: [qssW2] });
    const wagesOnly = calculateReturn(parsed);
    expect(wagesOnly.federal.additionalMedicareTaxCents).toBe(36_000);
    expect(wagesOnly.federal.agiCents).toBe(24_000_000);
    expect(wagesOnly.federal.niitCents).toBe(0);
    expect(wagesOnly.invariants).toEqual([]);
    const form8959 = mapForm8959Fields(parsed, wagesOnly);
    expect(form8959.divergence).toBeUndefined();
    expect(form8959.text[FORM_8959_FIELDS.line5Threshold]).toBe("200,000");
    expect(form8959.text[FORM_8959_FIELDS.line7WageTax]).toBe("360");
    const withInterest = calculateReturn(
      TaxReturnInputSchema.parse({ ...base, w2s: [qssW2], form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: 2_000_000 }] }),
    );
    expect(withInterest.federal.additionalMedicareTaxCents).toBe(36_000);
    expect(withInterest.federal.niitCents).toBe(38_000);
    expect(withInterest.invariants).toEqual([]);
    const joint = calculateReturn(TaxReturnInputSchema.parse({ ...base, qualifyingSurvivingSpouse: false, w2s: [qssW2] }));
    expect(joint.federal.additionalMedicareTaxCents).toBe(0);
  });

  it("subtracts deductible investment interest from NII on a reachable itemized return", () => {
    const parsed = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "wholeDollar",
      w2s: [w2("Employer A", 30_000_000)],
      form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: 1_000_000 }],
      electItemized: true,
      scheduleA: { investmentInterest: { expensesCents: 400_000 } },
    });
    const result = calculateReturn(parsed);
    expect(result.federal.deductionUsed).toBe("itemized");
    expect(result.federal.scheduleA?.investmentInterestCents).toBe(400_000);
    expect(result.federal.niitCents).toBe(22_800);
    expect(result.invariants).toEqual([]);
    const form = mapForm8960Fields(parsed, result);
    expect(form.divergence).toBeUndefined();
    expect(form.text[FORM_8960_FIELDS.line9aInvestmentInterest]).toBe("4,000");
    expect(form.text[FORM_8960_FIELDS.line12NetInvestmentIncome]).toBe("6,000");
    expect(form.text[FORM_8960_FIELDS.line17Tax]).toBe("228");
  });

  it("exports additional NIIT modifications on Form 8960 line 10 so lines 11 and 12 reconcile", () => {
    const parsed = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "wholeDollar",
      w2s: [w2("Employer A", 30_000_000)],
      form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: 1_000_000 }],
      niitAdditionalModificationsCents: 400_000,
    });
    const result = calculateReturn(parsed);
    expect(result.federal.niitCents).toBe(22_800);
    const form = mapForm8960Fields(parsed, result);
    expect(form.divergence).toBeUndefined();
    expect(form.text[FORM_8960_FIELDS.line10AdditionalModifications]).toBe("4,000");
    expect(form.text[FORM_8960_FIELDS.line11Deductions]).toBe("4,000");
    expect(form.text[FORM_8960_FIELDS.line12NetInvestmentIncome]).toBe("6,000");
    expect(form.text[FORM_8960_FIELDS.line17Tax]).toBe("228");
  });

  it("applies the $200,000 Schedule 8812 phaseout to a qualifying surviving spouse with no spouse TIN", () => {
    runProperty({
      name: "QSS CTC phaseout uses the non-joint threshold and needs no spouse identity",
      runs: 20,
      baseSeed: 0x8812_0001,
      generate: (rng) => ({ wagesDollars: rng.pick([190_000, 250_000]) }),
      check: ({ wagesDollars }) => {
        const result = calculateReturn(
          TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "mfj",
            qualifyingSurvivingSpouse: true,
            roundingMode: "wholeDollar",
            w2s: [w2("Employer A", wagesDollars * 100)],
            federalDependentCredits: {
              primaryTin: "work_ssn",
              specialSituations: false,
              dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn", age: 10 }],
            },
          }),
        );
        expect(result.invariants).toEqual([]);
        expect(result.federal.dependentCredits.schedule8812?.lines[9]).toBe(20_000_000);
        const totalCtcCents = result.federal.childTaxCreditAndOdcCents + result.federal.additionalChildTaxCreditCents;
        expect(totalCtcCents).toBe(wagesDollars === 190_000 ? 220_000 : 0);
      },
    });
  });

  it("uses nonjoint EITC phaseout thresholds for a qualifying surviving spouse", () => {
    runProperty({
      name: "QSS EITC uses nonjoint completed phaseout",
      runs: 12,
      baseSeed: 0xe1c0_0001,
      generate: (rng) => ({ wagesDollars: rng.pick([51_000, 53_000, 57_000]) }),
      check: ({ wagesDollars }) => {
        const build = (qualifyingSurvivingSpouse: boolean) =>
          TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "mfj",
            qualifyingSurvivingSpouse,
            roundingMode: "wholeDollar",
            w2s: [w2("Employer A", wagesDollars * 100)],
            earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true, allRequiredSsnsValidForEmployment: true },
          });
        const qss = calculateReturn(build(true));
        const joint = calculateReturn(build(false));
        expect(qss.invariants).toEqual([]);
        expect(qss.federal.earnedIncomeCreditCents).toBe(0);
        expect(joint.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
      },
    });
    const at53k = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        qualifyingSurvivingSpouse: true,
        roundingMode: "wholeDollar",
        w2s: [w2("Employer A", 5_300_000)],
        earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true, allRequiredSsnsValidForEmployment: true },
      }),
    );
    expect(at53k.federal.earnedIncomeCreditCents).toBe(0);
  });

  it("uses the $25,000/$34,000 Social Security base amounts for a qualifying surviving spouse", () => {
    const build = (qualifyingSurvivingSpouse: boolean) =>
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        qualifyingSurvivingSpouse,
        roundingMode: "wholeDollar",
        w2s: [w2("Employer A", 2_000_000)],
        ssa1099s: [{ box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 0 }],
      });
    const qss = calculateReturn(build(true));
    expect(qss.federal.socialSecurityTaxableCents).toBe(250_000);
    expect(qss.invariants).toEqual([]);
    expect(calculateReturn(build(false)).federal.socialSecurityTaxableCents).toBe(0);
  });

  it("caps the direct foreign tax credit at $300 for a qualifying surviving spouse", () => {
    const build = (qualifyingSurvivingSpouse: boolean) =>
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        qualifyingSurvivingSpouse,
        roundingMode: "wholeDollar",
        w2s: [w2("Employer A", 8_000_000)],
        form1099Divs: [{ id: "d", payer: "P", box1aOrdinaryDividendsCents: 500_000, box7ForeignTaxPaidCents: 50_000 }],
      });
    const qss = calculateReturn(build(true));
    expect(qss.invariants.map((v) => v.code)).toContain("FTC_FORM_1116_REQUIRED");
    expect(qss.federal.foreignTaxCreditCents).toBe(30_000);
    const joint = calculateReturn(build(false));
    expect(joint.invariants.map((v) => v.code)).not.toContain("FTC_FORM_1116_REQUIRED");
    expect(joint.federal.foreignTaxCreditCents).toBe(50_000);
  });

  it("uses single-status student loan, Saver's, and education phaseout ranges for a qualifying surviving spouse", () => {
    const build = (extra: Partial<TaxReturnInputDraft>, wagesDollars: number, qualifyingSurvivingSpouse: boolean) =>
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        qualifyingSurvivingSpouse,
        roundingMode: "wholeDollar",
        w2s: [w2("Employer A", wagesDollars * 100)],
        ...extra,
      });
    const loan = { studentLoanInterest: { interestPaidCents: 250_000, form1098EReceived: true } };
    expect(calculateReturn(build(loan, 120_000, true)).federal.individualBreaks?.studentLoanInterest?.deductionCents ?? 0).toBe(0);
    expect(calculateReturn(build(loan, 120_000, false)).federal.individualBreaks?.studentLoanInterest?.deductionCents).toBe(250_000);
    const savers = { saversCredit: { primary: { contributionsCents: 200_000, distributionsCents: 0, ineligible: false } } };
    expect(calculateReturn(build(savers, 45_000, true)).federal.individualBreaks?.saversCredit?.creditCents ?? 0).toBe(0);
    expect(calculateReturn(build(savers, 45_000, false)).federal.individualBreaks?.saversCredit?.creditCents ?? 0).toBeGreaterThan(0);
    const education = {
      form8863: {
        students: [{ id: "s1", creditType: "aotc" as const, qualifiedExpensesCents: 400_000, meetsAotcEligibility: true }],
        underAge24KiddieTaxIneligible: false,
      },
    };
    expect(calculateReturn(build(education, 100_000, true)).federal.educationNonrefundableCreditCents).toBe(0);
    expect(calculateReturn(build(education, 100_000, true)).federal.educationRefundableCreditCents).toBe(0);
    expect(calculateReturn(build(education, 100_000, false)).federal.educationNonrefundableCreditCents).toBeGreaterThan(0);
  });

  it("uses nonjoint Schedule 1-A limits for a qualifying surviving spouse", () => {
    runProperty({
      name: "QSS Schedule 1-A uses single-status caps and phaseouts",
      runs: 20,
      baseSeed: 0x51a0_0001,
      generate: (rng) => ({ scenario: rng.int(0, 3) }),
      check: ({ scenario }) => {
        const scenarios = [
          {
            wagesCents: 10_000_000,
            extra: { primaryAge: 65, obbbDeductions: { primaryAge65OrOlder: true } },
            field: "seniorDeductionCents",
            expected: 450_000,
          },
          {
            wagesCents: 16_000_000,
            extra: { obbbDeductions: { qualifiedOvertimeCents: 2_500_000 } },
            field: "overtimeDeductionCents",
            expected: 1_150_000,
          },
          {
            wagesCents: 20_000_000,
            extra: { obbbDeductions: { qualifiedTipsCents: 2_500_000 } },
            field: "tipsDeductionCents",
            expected: 2_000_000,
          },
          {
            wagesCents: 15_000_000,
            extra: { obbbDeductions: { qualifiedAutoLoanInterestCents: 1_000_000 } },
            field: "autoLoanInterestDeductionCents",
            expected: 0,
          },
        ] as const;
        const c = scenarios[scenario]!;
        const result = calculateReturn(
          TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "mfj",
            qualifyingSurvivingSpouse: true,
            roundingMode: "wholeDollar",
            w2s: [w2("Employer A", c.wagesCents)],
            ...c.extra,
          }),
        );
        expect(result.invariants).toEqual([]);
        expect(result.federal.obbbDeductions?.[c.field]).toBe(c.expected);
      },
    });
    const seniorParsed = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      roundingMode: "wholeDollar",
      primaryAge: 65,
      w2s: [w2("Employer A", 10_000_000)],
      obbbDeductions: { primaryAge65OrOlder: true },
    });
    const seniorResult = calculateReturn(seniorParsed);
    expect(seniorResult.federal.obbbDeductions?.seniorDeductionCents).toBe(450_000);
    const seniorJoint = calculateReturn(TaxReturnInputSchema.parse({ ...seniorParsed, qualifyingSurvivingSpouse: false }));
    expect(seniorJoint.federal.obbbDeductions?.seniorDeductionCents).toBe(600_000);
    const schedule1a = mapSchedule1AFields(seniorParsed, seniorResult);
    expect(schedule1a.divergence).toBeUndefined();
    expect(schedule1a.text[SCHEDULE_1A_FIELDS.senior.total]).toBe("4,500");
    expect(schedule1a.text[SCHEDULE_1A_FIELDS.senior.threshold]).toBe("75,000");
  });
});

describe("Schedule 3 excess Social Security", () => {
  it("credits only the 2025 excess attributable to multiple employers", () => {
    const input = TaxReturnInputSchema.parse({
      ...highWages,
      roundingMode: "cents",
      w2s: [w2("Employer A", 17_610_000, 1_101_820, 17_610_000), w2("Employer B", 2_000_000, 124_000, 2_000_000)],
    });
    const result = calculateReturn(input);
    expect(result.federal.excessSocialSecurityCreditCents).toBe(124_000);
    expect(mapSchedule3Fields(input, result).text[SCHEDULE_3_FIELDS.line11ExcessSocialSecurity]).toBe("1,240.00");
    expect(result.invariants).toEqual([]);
    expect(result.warnings.find((warning) => warning.code === "SINGLE_EMPLOYER_EXCESS_SOCIAL_SECURITY")?.message).toContain("$100.00");
  });

  it("caps each employer's combined W-2 withholding and separates spouses", () => {
    runProperty({
      name: "splitting a W-2 or increasing employer overcollection does not move the credit",
      runs: 100,
      baseSeed: 0x8960_0011,
      generate: (rng) => ({
        year: rng.pick(years),
        filingStatus: rng.pick(["single", "mfs", "mfj"] as const),
        extra: rng.int(1, 200_000),
        second: rng.int(1, 200_000),
      }),
      check: ({ year, filingStatus, extra, second }) => {
        const { maxSocialSecurityTaxCents: max, oasdiWageBaseCents: wageBase } = TAX_PARAMS[year].federal;
        const first = w2("Employer A", wageBase, max, wageBase);
        const duplicateEmployer = { ...w2(" employer a ", 2_000_000, extra, 2_000_000), id: "a2" };
        const other = w2("Employer B", 4_000_000, second, 4_000_000);
        const spouse = { ...w2("Employer C", wageBase, max + extra, wageBase), owner: "spouse" as const };
        const input = { taxYear: year, filingStatus, roundingMode: "cents" } as const;
        expect(calculateReturn({ ...input, w2s: [first, duplicateEmployer, spouse] }).federal.excessSocialSecurityCreditCents).toBe(0);
        const baseline = calculateReturn({ ...input, w2s: [first, other, spouse] });
        expect(baseline.federal.excessSocialSecurityCreditCents).toBe(second);
        expect(calculateReturn({ ...input, w2s: [other, duplicateEmployer, spouse, first] }).federal.excessSocialSecurityCreditCents).toBe(
          second,
        );
      },
    });
  });
});
