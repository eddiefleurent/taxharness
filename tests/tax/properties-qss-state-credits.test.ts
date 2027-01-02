import { describe, expect, test } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

describe("QSS state credits and spouse-gate regression properties", () => {
  test("CO Low-Income Child Care Expenses Credit uses primary wages for QSS instead of zeroing on absent spouse", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "CO",
      w2s: [
        {
          id: "w-primary",
          owner: "primary",
          employer: "Acme",
          state: "CO",
          box1WagesCents: 2_000_000,
          box2FedWithheldCents: 0,
          box17StateWithheldCents: 50_000,
        },
      ],
      dependentCareExpensesCents: 200_000,
      dependentCareQualifyingPersons: 1,
      federalDependentCredits: {
        primaryTin: "work_ssn",
        dependents: [{ age: 5, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true }],
      },
    };

    const qss = calculateReturn({ ...base, qualifyingSurvivingSpouse: true });
    const mfjZeroSpouse = calculateReturn({ ...base, qualifyingSurvivingSpouse: false });
    const single = calculateReturn({ ...base, filingStatus: "single" });
    const hoh = calculateReturn({ ...base, filingStatus: "hoh" });

    const dr0347Line = (result: ReturnType<typeof calculateReturn>) =>
      result.state.lines.find((line) => line.line === "DR 0347")?.amountCents ?? 0;

    expect(dr0347Line(qss)).toBe(50_000);
    expect(dr0347Line(mfjZeroSpouse)).toBe(0);
    expect(dr0347Line(single)).toBe(21_250);
    expect(dr0347Line(hoh)).toBe(50_000);
  });

  test("OR WFHDC uses primary earned income and excludes absent spouse from householdSize for QSS", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "OR",
      w2s: [
        {
          id: "w-primary",
          owner: "primary",
          employer: "Acme",
          state: "OR",
          box1WagesCents: 4_500_000,
          box2FedWithheldCents: 0,
          box17StateWithheldCents: 100_000,
        },
      ],
      dependentCareExpensesCents: 600_000,
      dependentCareQualifyingPersons: 1,
      federalDependentCredits: {
        primaryTin: "work_ssn",
        dependents: [{ age: 2, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true }],
      },
    };

    const qss = calculateReturn({ ...base, qualifyingSurvivingSpouse: true });
    const mfjZeroSpouse = calculateReturn({ ...base, qualifyingSurvivingSpouse: false });
    const hoh = calculateReturn({ ...base, filingStatus: "hoh" });

    const wfhdcLine = (result: ReturnType<typeof calculateReturn>) =>
      result.state.lines.find((line) => line.line === "36")?.amountCents ?? 0;

    expect(wfhdcLine(qss)).toBeGreaterThan(0);
    expect(wfhdcLine(qss)).toBe(wfhdcLine(hoh));
    expect(wfhdcLine(mfjZeroSpouse)).toBe(0);

    const mfjWithSpouseWages = calculateReturn({
      ...base,
      qualifyingSurvivingSpouse: false,
      w2s: [
        ...base.w2s!,
        {
          id: "w-spouse",
          owner: "spouse",
          employer: "Beta",
          state: "OR",
          box1WagesCents: 1_000_000,
          box2FedWithheldCents: 0,
          box17StateWithheldCents: 0,
        },
      ],
    });
    expect(wfhdcLine(mfjWithSpouseWages)).toBeGreaterThan(0);

    const qss2026 = calculateReturn({ ...base, taxYear: 2026, qualifyingSurvivingSpouse: true });
    const mfj2026ZeroSpouse = calculateReturn({ ...base, taxYear: 2026, qualifyingSurvivingSpouse: false });
    expect(wfhdcLine(qss2026)).toBeGreaterThan(0);
    expect(wfhdcLine(mfj2026ZeroSpouse)).toBe(0);
    expect(qss2026.state.warnings.some((w) => w.code === "OR_WFHDC_2026_ESTIMATE")).toBe(false);
    expect(mfj2026ZeroSpouse.state.warnings.some((w) => w.code === "OR_WFHDC_2026_ESTIMATE")).toBe(false);
  });

  test("NY pension exclusion and age warning ignore stale spouse age and spouse 1099-R for QSS", () => {
    const withSpousePension: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "NY",
      primaryAge: 62,
      spouseAge: 63,
      w2s: [],
      form1099Rs: [
        {
          id: "r-primary",
          owner: "primary",
          payer: "Plan A",
          box1GrossDistributionCents: 1_500_000,
          box2aTaxableAmountCents: 1_500_000,
          box7DistributionCode: "7",
        },
        {
          id: "r-spouse",
          owner: "spouse",
          payer: "Plan B",
          box1GrossDistributionCents: 1_200_000,
          box2aTaxableAmountCents: 1_200_000,
          box7DistributionCode: "7",
        },
      ],
    };

    const qss = calculateReturn({ ...withSpousePension, qualifyingSurvivingSpouse: true });
    const mfj = calculateReturn({ ...withSpousePension, qualifyingSurvivingSpouse: false });
    const pensionLine = (result: ReturnType<typeof calculateReturn>) =>
      result.state.lines.find((line) => line.line === "29")?.amountCents ?? 0;

    expect(pensionLine(qss)).toBe(1_500_000);
    expect(pensionLine(mfj)).toBe(2_700_000);

    const spouseOnlyUnverified: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "NY",
      primaryAge: 55,
      spouseAge: 55,
      w2s: [],
      form1099Rs: [
        {
          id: "r-spouse-only",
          owner: "spouse",
          payer: "Plan B",
          box1GrossDistributionCents: 1_000_000,
          box2aTaxableAmountCents: 1_000_000,
          box7DistributionCode: "7",
        },
      ],
    };

    const qssWarn = calculateReturn({ ...spouseOnlyUnverified, qualifyingSurvivingSpouse: true });
    const mfjWarn = calculateReturn({ ...spouseOnlyUnverified, qualifyingSurvivingSpouse: false });
    expect(qssWarn.state.warnings.some((w) => w.code === "NY_PENSION_EXCLUSION_AGE_CHECK")).toBe(false);
    expect(mfjWarn.state.warnings.some((w) => w.code === "NY_PENSION_EXCLUSION_AGE_CHECK")).toBe(true);
  });

  test("NY Form IT-214 real property tax credit ignores stale spouseAge >= 65 for QSS", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "NY",
      primaryAge: 45,
      spouseAge: 68,
      w2s: [
        {
          id: "w-primary",
          owner: "primary",
          employer: "Acme",
          state: "NY",
          box1WagesCents: 1_200_000,
          box2FedWithheldCents: 0,
          box17StateWithheldCents: 0,
        },
      ],
      nyRealPropertyTaxCredit: {
        tenure: "homeowner",
        occupiedSixMonthsOrMore: true,
        ownedRealPropertyOver85k: false,
        residenceExemptFromRealPropertyTax: false,
        propertyTaxesPaidCents: 200_000,
        specialAssessmentsCents: 0,
      },
    };

    const qss = calculateReturn({ ...base, qualifyingSurvivingSpouse: true });
    const mfj = calculateReturn({ ...base, qualifyingSurvivingSpouse: false });
    const single = calculateReturn({ ...base, filingStatus: "single" });
    const it214Line = (result: ReturnType<typeof calculateReturn>) =>
      result.state.lines.find((line) => line.line === "67")?.amountCents ?? 0;

    expect(it214Line(qss)).toBe(it214Line(single));
    expect(it214Line(mfj)).toBeGreaterThan(it214Line(qss));
  });
});
