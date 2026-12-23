import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const lineCents = (lines: readonly { line: string; amountCents: number }[], line: string): number =>
  lines.find((row) => row.line === line)?.amountCents ?? 0;

const seniorHoh = (state: "IL" | "VA"): TaxReturnInputDraft => ({
  taxYear: 2025,
  filingStatus: "hoh",
  state,
  primaryAge: 67,
  w2s: [{ id: "w2-p", owner: "primary", employer: "Synthetic Corp", box1WagesCents: 3_000_000, box2FedWithheldCents: 0 }],
  ssa1099s: [{ box5NetBenefitsCents: 2_800_000, recipient: "primary" }],
  federalDependentCredits: {
    dependents: [{ age: 10, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
    primaryTin: "work_ssn",
  },
  earnedIncomeCredit: {
    qualifyingChildrenCount: 1,
    meetsAgeAndResidencyRules: true,
    allRequiredSsnsValidForEmployment: true,
    mfsSeparatedSpouseException: false,
  },
});

const lowIncomeMfs = (state: "IL" | "VA"): TaxReturnInputDraft => ({
  taxYear: 2025,
  filingStatus: "mfs",
  state,
  w2s: [{ id: "w2-p", owner: "primary", employer: "Synthetic Corp", box1WagesCents: 2_800_000, box2FedWithheldCents: 0 }],
  federalDependentCredits: {
    dependents: [
      { age: 6, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
      { age: 10, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
    ],
    primaryTin: "work_ssn",
  },
  dependentCareExpensesCents: 400_000,
  dependentCareQualifyingPersons: 2,
  earnedIncomeCredit: {
    qualifyingChildrenCount: 2,
    meetsAgeAndResidencyRules: true,
    allRequiredSsnsValidForEmployment: true,
    mfsSeparatedSpouseException: false,
  },
});

describe("IL Schedule ICR property tax credit and year rules (35 ILCS 5/208, 5/212, 5/244)", () => {
  const itemized = (realEstateTaxesCents: number, extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft => ({
    taxYear: 2025,
    filingStatus: "single",
    state: "IL",
    w2s: [{ id: "w", owner: "primary", employer: "Synthetic", box1WagesCents: 14_000_000, box2FedWithheldCents: 0 }],
    scheduleA: { stateAndLocalTaxesCents: 0, mortgageInterestCents: 2_200_000, realEstateTaxesCents, charitableCashCents: 600_000 },
    ...extra,
  });

  it("falls back to Schedule A real-estate taxes when no Schedule ICR amount is entered, with a principal-residence warning", () => {
    const fallback = calculateReturn(itemized(900_000));
    expect(fallback.invariants).toEqual([]);
    expect(lineCents(fallback.state.lines, "18")).toBe(45_000);
    expect(fallback.state.totalTaxCents).toBe(633_893);
    expect(fallback.state.warnings.map((w) => w.code)).toContain("IL_PROPERTY_TAX_PRINCIPAL_RESIDENCE_CHECK");

    const explicit = calculateReturn(itemized(900_000, { ilCredits: { propertyTaxCents: 100_000 } }));
    expect(lineCents(explicit.state.lines, "18")).toBe(5_000);
    expect(explicit.state.warnings.map((w) => w.code)).not.toContain("IL_PROPERTY_TAX_PRINCIPAL_RESIDENCE_CHECK");

    const overLimit = calculateReturn({
      ...itemized(900_000),
      w2s: [{ id: "w", owner: "primary", employer: "Synthetic", box1WagesCents: 26_000_000, box2FedWithheldCents: 0 }],
    });
    expect(lineCents(overLimit.state.lines, "18")).toBe(0);
  });

  it("property: Schedule ICR fallback credit is 5% of entered Schedule A taxes in every supported year", () => {
    runProperty({
      name: "IL_PROPERTY_CREDIT_FALLBACK_ALL_YEARS",
      runs: 20,
      baseSeed: 0x494c_2025,
      generate: (rng) => ({ taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const), taxesDollars: rng.int(0, 12_000) }),
      check: ({ taxYear, taxesDollars }) => {
        const withTaxes = calculateReturn({ ...itemized(taxesDollars * 100), taxYear });
        const without = calculateReturn({ ...itemized(0), taxYear });
        expect(withTaxes.invariants).toEqual([]);
        expect(without.state.totalTaxCents - withTaxes.state.totalTaxCents).toBe(Math.min(taxesDollars * 5, without.state.totalTaxCents));
      },
    });
  });

  it("IL expanded childless EITC applies from TY2023 and warns for TY2022 (Schedule IL-E/EIC)", () => {
    const childless = (taxYear: TaxYear): TaxReturnInputDraft => ({
      taxYear,
      filingStatus: "single",
      state: "IL",
      roundingMode: "wholeDollar",
      primaryAge: 24,
      w2s: [{ id: "w", owner: "primary", employer: "E", state: "IL", box1WagesCents: 665_000, box2FedWithheldCents: 0 }],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [{ age: 3, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
      earnedIncomeCredit: { qualifyingChildrenCount: 0, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: false },
      ilCredits: { childlessAgeException: true },
    });
    for (const taxYear of [2022, 2023, 2024, 2025, 2026] as const) {
      const result = calculateReturn(childless(taxYear));
      expect(result.invariants).toEqual([]);
      if (taxYear < 2023) {
        expect(lineCents(result.state.lines, "29")).toBe(0);
        expect(result.state.warnings.map((w) => w.code)).toContain("IL_CREDITS_YEAR_UNSUPPORTED");
      } else {
        expect(lineCents(result.state.lines, "29")).toBeGreaterThan(0);
        expect(result.state.warnings.map((w) => w.code)).not.toContain("IL_CREDITS_YEAR_UNSUPPORTED");
      }
    }
  });

  it("IL child tax credit is 20% of IL EITC in TY2024 and 40% in TY2025 (35 ILCS 5/244)", () => {
    const family = (taxYear: TaxYear): TaxReturnInputDraft => ({
      taxYear,
      filingStatus: "hoh",
      state: "IL",
      roundingMode: "wholeDollar",
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Primary Co",
          state: "IL",
          box1WagesCents: 1_200_000,
          box2FedWithheldCents: 0,
          box17StateWithheldCents: 0,
        },
      ],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [{ age: 3, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
      earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
    });
    const y2024 = calculateReturn(family(2024));
    const eitc2024 = lineCents(y2024.state.lines, "29");
    expect(eitc2024).toBeGreaterThan(0);
    expect(Math.abs(lineCents(y2024.state.lines, "30") - eitc2024 / 5)).toBeLessThanOrEqual(100);

    const y2025 = calculateReturn(family(2025));
    expect(lineCents(y2025.state.lines, "29")).toBe(81_800);
    expect(lineCents(y2025.state.lines, "30")).toBe(32_700);

    const y2026 = calculateReturn(family(2026));
    const eitc2026 = lineCents(y2026.state.lines, "29");
    expect(eitc2026).toBeGreaterThan(0);
    expect(Math.abs(lineCents(y2026.state.lines, "30") - (eitc2026 * 2) / 5)).toBeLessThanOrEqual(100);

    const y2023 = calculateReturn(family(2023));
    expect(lineCents(y2023.state.lines, "29")).toBeGreaterThan(0);
    expect(lineCents(y2023.state.lines, "30")).toBe(0);
  });

  it("HoH senior with a qualifying child receives IL EITC plus IL CTC when federal EIC inputs are entered", () => {
    const result = calculateReturn(seniorHoh("IL"));
    expect(result.invariants).toEqual([]);
    expect(result.federal.earnedIncomeCreditCents).toBe(118_793);
    expect(lineCents(result.state.lines, "29")).toBe(23_759);
    expect(lineCents(result.state.lines, "30")).toBe(9_504);
    expect(result.state.totalTaxCents).toBe(82_072);
    expect(lineCents(result.state.lines, "31")).toBe(33_263);
  });
});

describe("statutory MFS bars that PolicyEngine-US does not apply (do not weaken)", () => {
  it("MFS with no separated-spouse exception gets no federal, IL or VA EITC/CTC", () => {
    const il = calculateReturn(lowIncomeMfs("IL"));
    expect(il.invariants).toEqual([]);
    expect(il.federal.earnedIncomeCreditCents).toBe(0);
    expect(lineCents(il.state.lines, "29")).toBe(0);
    expect(lineCents(il.state.lines, "30")).toBe(0);
    expect(il.state.totalTaxCents).toBe(96_278);

    const va = calculateReturn(lowIncomeMfs("VA"));
    expect(va.invariants).toEqual([]);
    expect(va.federal.earnedIncomeCreditCents).toBe(0);
    expect(lineCents(va.state.lines, "23")).toBe(0);
    expect(va.state.totalTaxCents).toBe(69_300);
    expect(va.state.warnings.map((w) => w.code)).toContain("VA_MFS_LITC_FAMILY_AGI");
  });
});

describe("VA Form 760 STA worksheet and age/EITC exclusion (2025 Form 760 instructions)", () => {
  it("uses the official $259 STA shortcut when the smaller spouse amount and joint taxable income exceed the worksheet thresholds", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "VA",
      w2s: [
        { id: "w2-p", owner: "primary", employer: "Synthetic Corp", box1WagesCents: 14_000_000, box2FedWithheldCents: 0 },
        { id: "w2-s", owner: "spouse", employer: "Synthetic Corp", box1WagesCents: 8_000_000, box2FedWithheldCents: 0 },
      ],
      scheduleA: {
        stateAndLocalTaxesCents: 0,
        mortgageInterestCents: 2_200_000,
        realEstateTaxesCents: 900_000,
        charitableCashCents: 600_000,
      },
    });
    expect(result.invariants).toEqual([]);
    expect(lineCents(result.state.lines, "17")).toBe(25_900);
    expect(result.state.totalTaxCents).toBe(lineCents(result.state.lines, "16") - lineCents(result.state.lines, "17"));
  });

  it("property: VA spouse tax adjustment never exceeds $259 on joint returns with two earners", () => {
    runProperty({
      name: "VA_STA_CAP_259",
      runs: 20,
      baseSeed: 0x5641_2025,
      generate: (rng) => ({ primaryDollars: rng.int(20_000, 300_000), spouseDollars: rng.int(20_000, 300_000) }),
      check: ({ primaryDollars, spouseDollars }) => {
        const result = calculateReturn({
          taxYear: 2025,
          filingStatus: "mfj",
          state: "VA",
          w2s: [
            { id: "w2-p", owner: "primary", employer: "Synthetic Corp", box1WagesCents: primaryDollars * 100, box2FedWithheldCents: 0 },
            { id: "w2-s", owner: "spouse", employer: "Synthetic Corp", box1WagesCents: spouseDollars * 100, box2FedWithheldCents: 0 },
          ],
        });
        expect(result.invariants).toEqual([]);
        expect(lineCents(result.state.lines, "17")).toBeGreaterThanOrEqual(0);
        expect(lineCents(result.state.lines, "17")).toBeLessThanOrEqual(25_900);
      },
    });
  });

  it("retiree MFJ STA splits joint interest equally and applies the age deduction per spouse", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "VA",
      primaryAge: 66,
      spouseAge: 65,
      form1099Ints: [{ id: "int-1", payer: "Synthetic Bank", box1InterestCents: 200_000 }],
      form1099Rs: [
        {
          id: "r-pension",
          payer: "Synthetic Pension Trust",
          box1GrossDistributionCents: 4_500_000,
          box2aTaxableAmountCents: 4_500_000,
          box7DistributionCode: "7",
          iraSepSimple: false,
          owner: "primary",
        },
        {
          id: "r-ira",
          payer: "Synthetic IRA Custodian",
          box1GrossDistributionCents: 1_500_000,
          box2aTaxableAmountCents: 1_500_000,
          box7DistributionCode: "7",
          iraSepSimple: true,
          owner: "spouse",
        },
      ],
    });
    expect(result.invariants).toEqual([]);
    expect(lineCents(result.state.lines, "4")).toBe(2_400_000);
    expect(lineCents(result.state.lines, "16")).toBe(72_300);
    expect(lineCents(result.state.lines, "17")).toBe(6_900);
    expect(result.state.totalTaxCents).toBe(65_400);
  });

  it("senior HoH takes the age deduction instead of VA EITC, which official instructions bar together", () => {
    const result = calculateReturn(seniorHoh("VA"));
    expect(result.invariants).toEqual([]);
    expect(result.federal.earnedIncomeCreditCents).toBe(118_793);
    expect(lineCents(result.state.lines, "4")).toBe(1_200_000);
    expect(lineCents(result.state.lines, "12")).toBe(266_000);
    expect(lineCents(result.state.lines, "23")).toBe(0);
    expect(result.state.totalTaxCents).toBe(19_900);
  });
});
