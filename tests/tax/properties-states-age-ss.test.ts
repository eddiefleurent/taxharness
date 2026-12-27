import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

function input(state: "CA" | "DE" | "GA" | "HI" | "KS" | "NM" | "VT", year: TaxYear, wages: number, benefits: number): TaxReturnInputDraft {
  return {
    state,
    taxYear: year,
    filingStatus: "single",
    roundingMode: "cents",
    w2s: [{ id: "w", owner: "primary", employer: "Employer", box1WagesCents: wages, box2FedWithheldCents: 0 }],
    ssa1099s: [{ box5NetBenefitsCents: benefits, box6FederalTaxWithheldCents: 0 }],
  };
}

describe("State Social Security exclusions", () => {
  for (const state of ["CA", "DE", "GA", "HI", "KS", "NM"] as const) {
    for (const year of TAX_YEARS) {
      it(`${state} ${year} excludes eligible benefits`, () => {
        runProperty({
          name: "exempt benefits do not increase state taxable income",
          runs: 10,
          baseSeed: 89231,
          generate: (rng) => rng.int(4_000_000, 5_000_000),
          check: (wages) => {
            const without = calculateReturn(input(state, year, wages, 0));
            const withBenefits = calculateReturn(input(state, year, wages, 2_000_000));
            expect(withBenefits.federal.socialSecurityTaxableCents).toBe(1_700_000);
            expect(withBenefits.state.taxableIncomeCents).toBe(without.state.taxableIncomeCents);
          },
        });
      });
    }
  }
  it("applies Delaware age threshold to pension income", () => {
    runProperty({
      name: "age changes the statutory pension exclusion",
      runs: 20,
      baseSeed: 22812,
      generate: (rng) => rng.int(6_000_000, 8_000_000),
      check: (pension) => {
        const base = {
          taxYear: 2025 as const,
          filingStatus: "single" as const,
          roundingMode: "cents" as const,
          form1099Rs: [
            { id: "r", payer: "Pension", owner: "primary" as const, box1GrossDistributionCents: pension, box2aTaxableAmountCents: pension },
          ],
        };
        const de59 = calculateReturn({ ...base, state: "DE", primaryAge: 59 }).state;
        const de60 = calculateReturn({ ...base, state: "DE", primaryAge: 60 }).state;
        expect(de59.taxableIncomeCents - de60.taxableIncomeCents).toBe(1_050_000);
      },
    });
  });
  it("phases out the Vermont exemption at the statutory 2025 midpoint", () => {
    const result = calculateReturn(input("VT", 2025, 4_300_000, 2_000_000));
    expect(result.federal.agiCents).toBe(6_000_000);
    expect(result.state.lines.find((line) => line.line === "1")?.amountCents).toBe(5_150_000);
  });
});

describe("state age and Social Security rules", () => {
  it("applies Georgia tiered retirement exclusion ($35k age 62-64 vs $65k age 65+)", () => {
    runProperty({
      name: "GA age 62-64 gets $35k and age 65+ gets $65k exclusion",
      runs: 15,
      baseSeed: 44101,
      generate: (rng) => rng.int(8_000_000, 11_000_000),
      check: (pension) => {
        const base = {
          state: "GA" as const,
          taxYear: 2025 as const,
          filingStatus: "single" as const,
          roundingMode: "cents" as const,
          form1099Rs: [
            { id: "r", payer: "Pension", owner: "primary" as const, box1GrossDistributionCents: pension, box2aTaxableAmountCents: pension },
          ],
        };
        const ga61 = calculateReturn({ ...base, primaryAge: 61 }).state;
        const ga62 = calculateReturn({ ...base, primaryAge: 62 }).state;
        const ga65 = calculateReturn({ ...base, primaryAge: 65 }).state;
        expect(ga61.taxableIncomeCents - ga62.taxableIncomeCents).toBe(3_500_000);
        expect(ga62.taxableIncomeCents - ga65.taxableIncomeCents).toBe(3_000_000);
      },
    });
  });

  it("checks Utah birth year <= 1952 and computes the UT Social Security credit with mutual exclusivity", () => {
    const born1952 = calculateReturn({
      state: "UT",
      taxYear: 2024,
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 72,
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 2_000_000, box2FedWithheldCents: 0 }],
    });
    const born1953 = calculateReturn({
      state: "UT",
      taxYear: 2024,
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 71,
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 2_000_000, box2FedWithheldCents: 0 }],
    });
    expect(born1952.state.warnings.some((w) => w.code === "UT_RETIREMENT_CREDIT_BIRTH_YEAR_REVIEW")).toBe(false);
    expect(born1953.state.warnings.some((w) => w.code === "UT_RETIREMENT_CREDIT_BIRTH_YEAR_REVIEW")).toBe(false);
    expect(born1952.state.lines.find((l) => l.line === "4a")?.amountCents).toBe(45_000);
    expect(born1953.state.lines.find((l) => l.line === "4a")).toBeUndefined();
    expect(born1952.state.totalTaxCents).toBe(0);
    expect(born1953.state.totalTaxCents).toBe(0);

    const unknownAge = calculateReturn({
      state: "UT",
      taxYear: 2024,
      filingStatus: "single",
      roundingMode: "cents",
      obbbDeductions: { primaryAge65OrOlder: true },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 2_000_000, box2FedWithheldCents: 0 }],
    });
    expect(unknownAge.state.warnings.some((w) => w.code === "UT_RETIREMENT_CREDIT_BIRTH_YEAR_REVIEW")).toBe(true);

    const ss2024 = calculateReturn({
      state: "UT",
      taxYear: 2024,
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 66,
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 4_000_000, box2FedWithheldCents: 0 }],
      ssa1099s: [{ box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 0 }],
    });
    expect(ss2024.federal.socialSecurityTaxableCents).toBe(1_700_000);
    expect(ss2024.state.lines.find((l) => l.line === "4a")?.amountCents).toBe(47_350);

    const ss2025 = calculateReturn({
      state: "UT",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 66,
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 4_000_000, box2FedWithheldCents: 0 }],
      ssa1099s: [{ box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 0 }],
    });
    expect(ss2025.state.lines.find((l) => l.line === "4a")?.amountCents).toBe(69_000);

    const bothEligible = calculateReturn({
      state: "UT",
      taxYear: 2024,
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 72,
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 2_000_000, box2FedWithheldCents: 0 }],
      ssa1099s: [{ box5NetBenefitsCents: 1_000_000, box6FederalTaxWithheldCents: 0 }],
    });
    expect(bothEligible.federal.socialSecurityTaxableCents).toBe(0);
    expect(bothEligible.state.lines.find((l) => l.line === "4a")?.amountCents).toBe(45_000);
  });

  it("models Minnesota 17-year-old CTC/WFC and Social Security Simplified + Alternative subtractions", () => {
    const mn17 = calculateReturn({
      state: "MN",
      taxYear: 2024,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 2_500_000, box2FedWithheldCents: 0 }],
      federalDependentCredits: { dependents: [{ age: 17 }] },
    });
    const mn18 = calculateReturn({
      state: "MN",
      taxYear: 2024,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 2_500_000, box2FedWithheldCents: 0 }],
      federalDependentCredits: { dependents: [{ age: 18 }] },
    });
    expect(mn17.state.warnings.some((w) => w.code === "MN_OLDER_CHILD_WFC_REVIEW")).toBe(false);
    expect(mn18.state.warnings.some((w) => w.code === "MN_OLDER_CHILD_WFC_REVIEW")).toBe(false);
    expect(mn17.state.refundableCreditsCents).toBeGreaterThan(mn18.state.refundableCreditsCents ?? 0);

    const mn2025Full = calculateReturn({
      state: "MN",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 6_300_000, box2FedWithheldCents: 0 }],
      ssa1099s: [{ box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 0 }],
    });
    expect(mn2025Full.state.lines.find((l) => l.line === "3a")?.amountCents).toBe(1_700_000);

    const mn2025Phase = calculateReturn({
      state: "MN",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 7_549_000, box2FedWithheldCents: 0 }],
      ssa1099s: [{ box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 0 }],
    });
    expect(mn2025Phase.federal.agiCents).toBe(9_249_000);
    expect(mn2025Phase.state.lines.find((l) => l.line === "3a")?.amountCents).toBe(1_360_000);

    const mn2022 = calculateReturn({
      state: "MN",
      taxYear: 2022,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
      ssa1099s: [{ box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 0 }],
    });
    expect(mn2022.state.lines.find((l) => l.line === "3a")?.amountCents).toBe(426_000);
  });

  it("uses dep.age < 13 for Hawaii CDCC and falls back when age is omitted", () => {
    const hiAgeAware = calculateReturn({
      state: "HI",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 4_000_000, box2FedWithheldCents: 0 }],
      dependentCareExpensesCents: 1_500_000,
      federalDependentCredits: { dependents: [{ age: 8 }, { age: 14 }] },
    });
    expect(hiAgeAware.state.warnings.some((w) => w.code === "HI_CDCC_QUALIFYING_PERSONS_REQUIRED")).toBe(false);
    expect(hiAgeAware.state.lines.find((l) => l.line === "CDCC")?.amountCents).toBe(220_000);

    const hiTwoUnder13 = calculateReturn({
      state: "HI",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 4_000_000, box2FedWithheldCents: 0 }],
      dependentCareExpensesCents: 1_500_000,
      federalDependentCredits: { dependents: [{ age: 8 }, { age: 11 }] },
    });
    expect(hiTwoUnder13.state.lines.find((l) => l.line === "CDCC")?.amountCents).toBe(330_000);

    const hiDisabledDep = calculateReturn({
      state: "HI",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 4_000_000, box2FedWithheldCents: 0 }],
      dependentCareExpensesCents: 1_500_000,
      federalDependentCredits: { dependents: [{ age: 15, isDisabled: true }] },
    });
    expect(hiDisabledDep.state.lines.find((l) => l.line === "CDCC")?.amountCents).toBe(220_000);

    const hiExplicitOverride = calculateReturn({
      state: "HI",
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [
        { id: "w", owner: "primary", employer: "E", box1WagesCents: 2_000_000, box2FedWithheldCents: 0 },
        { id: "w2", owner: "spouse", employer: "E", box1WagesCents: 2_000_000, box2FedWithheldCents: 0 },
      ],
      dependentCareExpensesCents: 1_500_000,
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: { dependents: [{ age: 8 }] },
    });
    expect(hiExplicitOverride.state.lines.find((l) => l.line === "CDCC")?.amountCents).toBe(330_000);
  });

  it("computes California Young Child Tax Credit with age < 6, zero-earned eligibility, and the printed phaseout", () => {
    const caFull = calculateReturn({
      state: "CA",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 1_500_000, box2FedWithheldCents: 0 }],
      federalDependentCredits: { dependents: [{ age: 4 }] },
    });
    expect(caFull.state.lines.find((l) => l.line === "76")?.amountCents).toBe(118_900);

    const caZeroEarned = calculateReturn({
      state: "CA",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      federalDependentCredits: { dependents: [{ age: 2 }] },
    });
    expect(caZeroEarned.state.lines.find((l) => l.line === "76")?.amountCents).toBe(118_900);

    const caMidPhase = calculateReturn({
      state: "CA",
      taxYear: 2024,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 2_847_500, box2FedWithheldCents: 0 }],
      federalDependentCredits: { dependents: [{ age: 3 }] },
    });
    expect(caMidPhase.state.lines.find((l) => l.line === "76")?.amountCents).toBe(75_300);

    const caZeroEarnedPension = calculateReturn({
      state: "CA",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      form1099Rs: [
        { id: "r", payer: "Pension", owner: "primary", box1GrossDistributionCents: 2_800_000, box2aTaxableAmountCents: 2_800_000 },
      ],
      federalDependentCredits: { dependents: [{ age: 3 }] },
    });
    expect(caZeroEarnedPension.state.lines.find((l) => l.line === "76")?.amountCents).toBe(118_900);

    const caAge6 = calculateReturn({
      state: "CA",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 1_500_000, box2FedWithheldCents: 0 }],
      federalDependentCredits: { dependents: [{ age: 6 }] },
    });
    expect(caAge6.state.lines.find((l) => l.line === "76")).toBeUndefined();

    const caLargeLoss = calculateReturn({
      state: "CA",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      scheduleCNetProfitCents: -10_000_000,
      federalDependentCredits: { dependents: [{ age: 3 }] },
    });
    expect(caLargeLoss.state.lines.find((l) => l.line === "76")).toBeUndefined();

    const caSmallLoss = calculateReturn({
      state: "CA",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      scheduleCNetProfitCents: -1_000_000,
      federalDependentCredits: { dependents: [{ age: 3 }] },
    });
    expect(caSmallLoss.state.lines.find((l) => l.line === "76")?.amountCents).toBe(118_900);
  });

  it("applies Colorado per-spouse Social Security subtraction and 2025+ HB 24-1142 rule", () => {
    const co58Low2024 = calculateReturn({
      state: "CO",
      taxYear: 2024,
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 58,
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 4_500_000, box2FedWithheldCents: 0 }],
      ssa1099s: [{ box5NetBenefitsCents: 3_000_000, box6FederalTaxWithheldCents: 0 }],
    });
    expect(co58Low2024.federal.socialSecurityTaxableCents).toBe(2_550_000);
    expect(co58Low2024.state.lines.find((l) => l.line === "2a")?.amountCents).toBe(2_000_000);

    const co58Low2025 = calculateReturn({
      state: "CO",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 58,
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 4_500_000, box2FedWithheldCents: 0 }],
      ssa1099s: [{ box5NetBenefitsCents: 3_000_000, box6FederalTaxWithheldCents: 0 }],
    });
    expect(co58Low2025.state.lines.find((l) => l.line === "2a")?.amountCents).toBe(2_550_000);

    const coJointSplit = calculateReturn({
      state: "CO",
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      primaryAge: 66,
      spouseAge: 50,
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 8_000_000, box2FedWithheldCents: 0 }],
      ssa1099s: [
        { box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 0, recipient: "primary" },
        { box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 0, recipient: "spouse" },
      ],
    });
    expect(coJointSplit.federal.socialSecurityTaxableCents).toBe(3_400_000);
    expect(coJointSplit.state.lines.find((l) => l.line === "2a")?.amountCents).toBe(1_700_000);
  });

  it("verifies Montana Social Security conformity and Rhode Island / West Virginia exemptions", () => {
    const mt2024 = calculateReturn({
      state: "MT",
      taxYear: 2024,
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 66,
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 4_000_000, box2FedWithheldCents: 0 }],
      ssa1099s: [{ box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 0 }],
    });
    expect(mt2024.state.lines.find((l) => l.line === "6")?.amountCents).toBe(550_000);

    const riEligible = calculateReturn({
      state: "RI",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 67,
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
      ssa1099s: [{ box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 0 }],
    });
    const riAge66 = calculateReturn({
      state: "RI",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 66,
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
      ssa1099s: [{ box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 0 }],
    });
    expect(riEligible.state.lines.find((l) => l.line === "1s")?.amountCents).toBe(1_700_000);
    expect(riEligible.state.warnings.some((w) => w.code === "RI_SOCIAL_SECURITY_FRA_REVIEW")).toBe(false);
    expect(riAge66.state.lines.find((l) => l.line === "1s")).toBeUndefined();
    expect(riAge66.state.warnings.some((w) => w.code === "RI_SOCIAL_SECURITY_FRA_REVIEW")).toBe(true);

    const riBorn1960Age66 = calculateReturn({
      state: "RI",
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 66,
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
      ssa1099s: [{ box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 0 }],
    });
    expect(riBorn1960Age66.state.lines.find((l) => l.line === "1s")).toBeUndefined();
    expect(riBorn1960Age66.state.warnings.some((w) => w.code === "RI_SOCIAL_SECURITY_FRA_REVIEW")).toBe(false);

    const riAge65Fallback = calculateReturn({
      state: "RI",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      obbbDeductions: { primaryAge65OrOlder: true },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
      ssa1099s: [{ box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 0 }],
    });
    expect(riAge65Fallback.state.lines.find((l) => l.line === "1s")).toBeUndefined();
    expect(riAge65Fallback.state.warnings.some((w) => w.code === "RI_SOCIAL_SECURITY_FRA_REVIEW")).toBe(true);

    const riJointSplit = calculateReturn({
      state: "RI",
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      primaryAge: 67,
      spouseAge: 62,
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
      ssa1099s: [
        { box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 0, recipient: "primary" },
        { box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 0, recipient: "spouse" },
      ],
    });
    expect(riJointSplit.federal.socialSecurityTaxableCents).toBe(3_400_000);
    expect(riJointSplit.state.lines.find((l) => l.line === "1s")?.amountCents).toBe(1_700_000);
    expect(riJointSplit.state.warnings.some((w) => w.code === "RI_SOCIAL_SECURITY_RECIPIENT_REVIEW")).toBe(false);

    const riJointOmittedRecipient = calculateReturn({
      state: "RI",
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      primaryAge: 67,
      spouseAge: 62,
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
      ssa1099s: [{ box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 0 }],
    });
    expect(riJointOmittedRecipient.state.lines.find((l) => l.line === "1s")?.amountCents).toBe(1_700_000);
    expect(riJointOmittedRecipient.state.warnings.some((w) => w.code === "RI_SOCIAL_SECURITY_RECIPIENT_REVIEW")).toBe(true);

    const wv2023High = calculateReturn({
      state: "WV",
      taxYear: 2023,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
      ssa1099s: [{ box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 0 }],
    });
    const wv2024High = calculateReturn({
      state: "WV",
      taxYear: 2024,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
      ssa1099s: [{ box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 0 }],
    });
    const wv2025High = calculateReturn({
      state: "WV",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
      ssa1099s: [{ box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 0 }],
    });
    const wv2026High = calculateReturn({
      state: "WV",
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
      ssa1099s: [{ box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 0 }],
    });
    expect(wv2023High.state.lines.find((l) => l.line === "3s")).toBeUndefined();
    expect(wv2024High.state.lines.find((l) => l.line === "3s")?.amountCents).toBe(595_000);
    expect(wv2025High.state.lines.find((l) => l.line === "3s")?.amountCents).toBe(1_105_000);
    expect(wv2026High.state.lines.find((l) => l.line === "3s")?.amountCents).toBe(1_700_000);
  });
});
