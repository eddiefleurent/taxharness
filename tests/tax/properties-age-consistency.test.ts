import { describe, expect, it } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const W2_80K = {
  id: "w-1",
  owner: "primary" as const,
  employer: "Acme Corp",
  box1WagesCents: 8_000_000,
  box2FedWithheldCents: 1_000_000,
  box3SsWagesCents: 8_000_000,
  socialSecurityTaxWithheldCents: 496_000,
  box5MedicareWagesCents: 8_000_000,
  box6MedicareWithheldCents: 116_000,
};

const W2_12K = {
  id: "w-1",
  owner: "primary" as const,
  employer: "Acme Corp",
  box1WagesCents: 1_200_000,
  box2FedWithheldCents: 0,
  box3SsWagesCents: 1_200_000,
  socialSecurityTaxWithheldCents: 74_400,
  box5MedicareWagesCents: 1_200_000,
  box6MedicareWithheldCents: 17_400,
};

describe("Group 2: age consistency and statutory age gates", () => {
  it("blocks dependent age or birthYear >= 17 with qualifyingChildUnder17 true, leaves unknown age unchanged", () => {
    runProperty({
      name: "dependent 17+ contradicts qualifyingChildUnder17",
      runs: 20,
      baseSeed: 0x0c03_0001,
      generate: (rng) => ({ taxYear: rng.pick(TAX_YEARS), depAge: rng.int(17, 25), viaBirthYear: rng.bool() }),
      check: ({ taxYear, depAge, viaBirthYear }) => {
        const input = {
          taxYear,
          filingStatus: "single" as const,
          roundingMode: "wholeDollar" as const,
          state: "none" as const,
          w2s: [W2_80K],
          federalDependentCredits: {
            primaryTin: "work_ssn" as const,
            specialSituations: false,
            dependents: [
              {
                name: "Older Dep",
                relationship: "child" as const,
                tin: "work_ssn" as const,
                meetsCitizenshipRequirement: true,
                qualifyingChildUnder17: true,
                ...(viaBirthYear ? { eicDetails: { birthYear: taxYear - depAge } } : { age: depAge }),
              },
            ],
          },
        };
        const res = calculateReturn(input);
        expect(res.warnings.map((w) => w.code)).toContain("DEPENDENT_AGE_CONTRADICTS_UNDER_17");
        expect(filingReadiness(input, res).status).toBe("draft");
      },
    });

    const validChild = {
      taxYear: 2025 as const,
      filingStatus: "single" as const,
      roundingMode: "wholeDollar" as const,
      state: "none" as const,
      w2s: [W2_80K],
      federalDependentCredits: {
        primaryTin: "work_ssn" as const,
        specialSituations: false,
        dependents: [
          {
            name: "Young Child",
            relationship: "child" as const,
            tin: "work_ssn" as const,
            meetsCitizenshipRequirement: true,
            qualifyingChildUnder17: true,
            age: 16,
          },
        ],
      },
    };
    const validRes = calculateReturn(validChild);
    expect(validRes.warnings).toEqual([]);
    expect(filingReadiness(validChild, validRes).status).toBe("ready");

    const unknownAgeChild = {
      ...validChild,
      federalDependentCredits: {
        primaryTin: "work_ssn" as const,
        specialSituations: false,
        dependents: [
          {
            name: "Unknown Age Child",
            relationship: "child" as const,
            tin: "work_ssn" as const,
            meetsCitizenshipRequirement: true,
            qualifyingChildUnder17: true,
          },
        ],
      },
    };
    const unknownRes = calculateReturn(unknownAgeChild);
    expect(unknownRes.warnings).toEqual([]);
    expect(filingReadiness(unknownAgeChild, unknownRes).status).toBe("ready");
  });

  it("blocks per-form age flags contradicting known primaryAge/spouseAge (HSA, IRA, QCD) while allowing QCD age 70", () => {
    const badQcd = {
      taxYear: 2025 as const,
      filingStatus: "single" as const,
      roundingMode: "wholeDollar" as const,
      state: "none" as const,
      federalDependentCredits: { dependents: [] },
      fedEstimatedPaymentsCents: 3_000_000,
      w2s: [W2_80K],
      primaryAge: 69,
      form1099Rs: [
        {
          id: "r1",
          payer: "Vanguard",
          box1GrossDistributionCents: 1_000_000,
          box2aTaxableAmountCents: 1_000_000,
          iraSepSimple: true,
          box7DistributionCode: "7",
        },
      ],
      qcd: { primary: { distributionCents: 1_000_000, age70HalfOrOlder: true } },
    };
    expect(calculateReturn(badQcd).warnings.map((w) => w.code)).toContain("AGE_FLAG_CONTRADICTS_RETURN_AGE");
    expect(filingReadiness(badQcd, calculateReturn(badQcd)).status).toBe("draft");

    const age70Qcd = { ...badQcd, primaryAge: 70 };
    const age70Res = calculateReturn(age70Qcd);
    expect(age70Res.warnings.map((w) => w.code)).not.toContain("AGE_FLAG_CONTRADICTS_RETURN_AGE");
    expect(filingReadiness(age70Qcd, age70Res).status).toBe("ready");

    const badHsa = {
      taxYear: 2025 as const,
      filingStatus: "single" as const,
      roundingMode: "wholeDollar" as const,
      state: "none" as const,
      federalDependentCredits: { dependents: [] },
      fedEstimatedPaymentsCents: 3_000_000,
      w2s: [W2_80K],
      primaryAge: 40,
      hsa: { coverage: "self" as const, directContributionsCents: 430_000, age55OrOlder: true },
    };
    expect(calculateReturn(badHsa).warnings.map((w) => w.code)).toContain("AGE_FLAG_CONTRADICTS_RETURN_AGE");
    expect(filingReadiness(badHsa, calculateReturn(badHsa)).status).toBe("draft");

    const badIra = {
      taxYear: 2025 as const,
      filingStatus: "single" as const,
      roundingMode: "wholeDollar" as const,
      state: "none" as const,
      federalDependentCredits: { dependents: [] },
      fedEstimatedPaymentsCents: 3_000_000,
      w2s: [W2_80K],
      primaryAge: 40,
      iraDeduction: { primary: { traditionalContributionCents: 700_000, age50OrOlder: true } },
    };
    expect(calculateReturn(badIra).warnings.map((w) => w.code)).toContain("AGE_FLAG_CONTRADICTS_RETURN_AGE");
    expect(filingReadiness(badIra, calculateReturn(badIra)).status).toBe("draft");

    const matching55 = {
      taxYear: 2025 as const,
      filingStatus: "single" as const,
      roundingMode: "wholeDollar" as const,
      state: "none" as const,
      federalDependentCredits: { dependents: [] },
      fedEstimatedPaymentsCents: 3_000_000,
      w2s: [W2_80K],
      primaryAge: 55,
      hsa: { coverage: "self" as const, directContributionsCents: 530_000, age55OrOlder: true },
      iraDeduction: { primary: { traditionalContributionCents: 800_000, age50OrOlder: true } },
    };
    const matchRes = calculateReturn(matching55);
    expect(matchRes.warnings).toEqual([]);
    expect(filingReadiness(matching55, matchRes).status).toBe("ready");
  });

  it("enforces statutory age rules for childless EIC (25-64), Saver's Credit (18+), and Form 8815 (24+) when age is known", () => {
    runProperty({
      name: "childless EIC age boundaries",
      runs: 24,
      baseSeed: 0x0c05_0001,
      generate: (rng) => ({ taxYear: rng.pick(TAX_YEARS), age: rng.pick([18, 20, 24, 25, 40, 64, 65, 70]) }),
      check: ({ taxYear, age }) => {
        const input = {
          taxYear,
          filingStatus: "single" as const,
          roundingMode: "wholeDollar" as const,
          state: "none" as const,
          federalDependentCredits: { dependents: [] },
          w2s: [W2_12K],
          primaryAge: age,
          earnedIncomeCredit: { qualifyingChildrenCount: 0 },
        };
        const res = calculateReturn(input);
        const eligible = age >= 25 && age < 65;
        if (eligible) {
          expect(res.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
          expect(res.warnings.map((w) => w.code)).not.toContain("EIC_AGE_OR_RESIDENCY");
        } else {
          expect(res.federal.earnedIncomeCreditCents).toBe(0);
          expect(res.warnings.map((w) => w.code)).toContain("EIC_AGE_OR_RESIDENCY");
        }
      },
    });

    const mfjOneEligible = {
      taxYear: 2025 as const,
      filingStatus: "mfj" as const,
      roundingMode: "wholeDollar" as const,
      state: "none" as const,
      federalDependentCredits: { dependents: [] },
      w2s: [W2_12K],
      primaryAge: 22,
      spouseAge: 26,
      earnedIncomeCredit: { qualifyingChildrenCount: 0 },
    };
    expect(calculateReturn(mfjOneEligible).federal.earnedIncomeCreditCents).toBeGreaterThan(0);

    const mfjBothIneligible = { ...mfjOneEligible, primaryAge: 22, spouseAge: 66 };
    expect(calculateReturn(mfjBothIneligible).federal.earnedIncomeCreditCents).toBe(0);

    const youngSavers = {
      taxYear: 2025 as const,
      filingStatus: "single" as const,
      roundingMode: "wholeDollar" as const,
      state: "none" as const,
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          ...W2_12K,
          box1WagesCents: 2_000_000,
          box3SsWagesCents: 2_000_000,
          socialSecurityTaxWithheldCents: 124_000,
          box5MedicareWagesCents: 2_000_000,
          box6MedicareWithheldCents: 29_000,
        },
      ],
      primaryAge: 17,
      saversCredit: { primary: { contributionsCents: 200_000 } },
    };
    expect(calculateReturn(youngSavers).federal.individualBreaks?.saversCredit?.creditCents).toBe(0);
    expect(calculateReturn({ ...youngSavers, primaryAge: 18 }).federal.individualBreaks?.saversCredit?.creditCents).toBeGreaterThan(0);

    const young8815 = {
      taxYear: 2025 as const,
      filingStatus: "single" as const,
      roundingMode: "wholeDollar" as const,
      state: "none" as const,
      federalDependentCredits: { dependents: [] },
      w2s: [W2_12K],
      primaryAge: 23,
      form1099Ints: [{ id: "i1", payer: "Treasury", box1InterestCents: 500_000 }],
      form8815: { totalProceedsCents: 1_000_000, interestRedeemedCents: 500_000, qualifiedHigherEducationExpensesCents: 1_000_000 },
    };
    expect(calculateReturn(young8815).federal.form8815?.appliedExclusionCents).toBe(0);
    expect(calculateReturn(young8815).warnings.map((w) => w.code)).toContain("FORM_8815_OWNER_AGE_24_REQUIRED");
    expect(calculateReturn({ ...young8815, primaryAge: 24 }).federal.form8815?.appliedExclusionCents).toBe(500_000);
  });

  it("requires confirmation for age 65+ with SSA benefits and HSA contributions lacking medicareStartMonth", () => {
    const unconfirmed = {
      taxYear: 2025 as const,
      filingStatus: "single" as const,
      roundingMode: "wholeDollar" as const,
      state: "none" as const,
      federalDependentCredits: { dependents: [] },
      fedEstimatedPaymentsCents: 3_000_000,
      w2s: [W2_80K],
      primaryAge: 68,
      ssa1099s: [{ box5NetBenefitsCents: 2_400_000 }],
      hsa: { coverage: "self" as const, directContributionsCents: 430_000 },
    };
    const res = calculateReturn(unconfirmed);
    expect(res.warnings.map((w) => w.code)).toContain("HSA_MEDICARE_ENROLLMENT_UNCONFIRMED");
    const draft = filingReadiness(unconfirmed, res);
    expect(draft.status).toBe("draft");
    expect(draft.reasons.find((r) => r.code === "HSA_MEDICARE_ENROLLMENT_UNCONFIRMED")?.confirmable).toBe(true);

    const confirmed = { ...unconfirmed, reviewedWarnings: ["HSA_MEDICARE_ENROLLMENT_UNCONFIRMED"] };
    expect(filingReadiness(confirmed, calculateReturn(confirmed)).status).toBe("ready");

    const withMedicareMonth = {
      ...unconfirmed,
      hsa: { coverage: "self" as const, directContributionsCents: 430_000, medicareStartMonth: 1 },
    };
    const medRes = calculateReturn(withMedicareMonth);
    expect(medRes.warnings.map((w) => w.code)).not.toContain("HSA_MEDICARE_ENROLLMENT_UNCONFIRMED");
  });
});
