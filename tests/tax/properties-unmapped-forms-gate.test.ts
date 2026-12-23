import { describe, expect, it } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty } from "../helpers/property-harness.js";

const dollars = (value: number): number => value * 100;

function baseInput(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "NC",
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Employer 1",
        box1WagesCents: dollars(90_000),
        box2FedWithheldCents: dollars(50_000),
        state: "NC",
        box16StateWagesCents: dollars(90_000),
        box17StateWithheldCents: dollars(4_000),
      },
    ],
    ...overrides,
  };
}

describe("Mapped supporting forms export gate (8915-F, 8853 Section C, 8283)", () => {
  it("clears SUPPORTING_FORM_EXPORT_INCOMPLETE for 2025 returns requiring Form 8915-F, Form 8853 Section C, or Form 8283 while keeping advisory warnings", () => {
    const mapped: Array<{
      label: string;
      code: string;
      warning?: string;
      absentWarning?: string;
      overrides: Partial<TaxReturnInputDraft>;
    }> = [
      {
        label: "2025 $21,000 disaster distribution (3-year spread)",
        code: "SUPPORTING_FORM_EXPORT_INCOMPLETE:8915-F",
        warning: "FORM_5329_DISASTER_FORM_8915F",
        overrides: {
          form1099Rs: [
            {
              id: "r-dis-spread",
              payer: "Employer 401k",
              box1GrossDistributionCents: dollars(21_000),
              box2aTaxableAmountCents: dollars(21_000),
              box7DistributionCode: "1",
              iraSepSimple: false,
              qualifiedDisasterRecoveryDistribution: true,
            },
          ],
        },
      },
      {
        label: "2025 $21,000 disaster distribution (elect-out penalty waiver)",
        code: "SUPPORTING_FORM_EXPORT_INCOMPLETE:8915-F",
        warning: "FORM_5329_DISASTER_FORM_8915F",
        overrides: {
          form1099Rs: [
            {
              id: "r-dis-out",
              payer: "Employer 401k",
              box1GrossDistributionCents: dollars(21_000),
              box2aTaxableAmountCents: dollars(21_000),
              box7DistributionCode: "1",
              iraSepSimple: false,
              qualifiedDisasterRecoveryDistribution: true,
              electOutOfThreeYearDisasterSpread: true,
            },
          ],
        },
      },
      {
        label: "2025 $42,000 chronically ill Form 1099-LTC exclusion",
        code: "SUPPORTING_FORM_EXPORT_INCOMPLETE:8853-C",
        warning: "FORM_1099_LTC_RECONCILIATION",
        overrides: {
          acceleratedDeathBenefits: {
            grossBenefitsReceivedCents: dollars(42_000),
            illnessStatus: "chronically_ill",
            qualifiedLongTermCareCostsCents: dollars(42_000),
            reimbursementsCents: 0,
            certifiedDays: 100,
            isPerDiem: true,
            viaticalSettlementProviderLicensed: true,
            form1099LtcReceived: true,
          },
        },
      },
      {
        label: "2025 $1,500 itemized noncash charitable deduction (Form 8283 Section A)",
        code: "SUPPORTING_FORM_EXPORT_INCOMPLETE:8283",
        warning: "CHARITABLE_FORM_8283_SECTION_A_REVIEW",
        absentWarning: "CHARITABLE_FORM_8283_APPRAISAL_REVIEW",
        overrides: {
          scheduleA: {
            stateAndLocalTaxesCents: dollars(10_000),
            mortgageInterestCents: dollars(10_000),
            charitableNonCashCents: dollars(1_500),
          },
        },
      },
      {
        label: "2025 $20,000 noncash charitable deduction (Form 8283 Section B)",
        code: "SUPPORTING_FORM_EXPORT_INCOMPLETE:8283",
        warning: "CHARITABLE_FORM_8283_APPRAISAL_REVIEW",
        absentWarning: "CHARITABLE_FORM_8283_SECTION_A_REVIEW",
        overrides: { scheduleA: { stateAndLocalTaxesCents: dollars(5_000), charitableNonCashCents: dollars(20_000) } },
      },
    ];

    for (const { label, code, warning, absentWarning, overrides } of mapped) {
      const input = baseInput(overrides);
      const result = calculateReturn(input);
      expect(result.invariants, label).toEqual([]);
      if (warning)
        expect(
          result.warnings.map((w) => w.code),
          label,
        ).toContain(warning);
      if (absentWarning)
        expect(
          result.warnings.map((w) => w.code),
          label,
        ).not.toContain(absentWarning);
      const readiness = filingReadiness(input, result);
      expect(readiness.status, label).toBe("ready");
      expect(
        readiness.reasons.map((r) => r.code),
        label,
      ).not.toContain(code);
      expect(evaluateExportGate(input, result).ok, label).toBe(true);
    }
  });

  it("does not block returns below Form 8283 threshold, taking standard deduction, or with terminally ill 1099-LTC", () => {
    const readyCases: Array<{ label: string; overrides: Partial<TaxReturnInputDraft> }> = [
      {
        label: "terminally ill 1099-LTC",
        overrides: {
          acceleratedDeathBenefits: {
            grossBenefitsReceivedCents: dollars(42_000),
            illnessStatus: "terminally_ill",
            qualifiedLongTermCareCostsCents: 0,
            reimbursementsCents: 0,
            certifiedDays: 0,
            isPerDiem: true,
            viaticalSettlementProviderLicensed: true,
            form1099LtcReceived: true,
          },
        },
      },
      {
        label: "$500 exact itemized noncash charity",
        overrides: {
          scheduleA: {
            stateAndLocalTaxesCents: dollars(10_000),
            mortgageInterestCents: dollars(10_000),
            charitableNonCashCents: dollars(500),
          },
        },
      },
      { label: "$1,500 noncash charity under standard deduction", overrides: { scheduleA: { charitableNonCashCents: dollars(1_500) } } },
    ];
    for (const { label, overrides } of readyCases) {
      const input = baseInput(overrides);
      const result = calculateReturn(input);
      const readiness = filingReadiness(input, result);
      expect(readiness.status, label).toBe("ready");
      expect(readiness.reasons, label).toEqual([]);
      expect(evaluateExportGate(input, result).ok, label).toBe(true);
    }
  });

  it("property: itemized noncash charitable gifts partition Section A vs B warnings without blocking export", () => {
    runProperty({
      name: "Form 8283 threshold and Section A vs Section B warning partition",
      runs: 30,
      baseSeed: 0x8283_2025,
      generate: (rng) => ({ nonCashDollars: rng.int(100, 10_000) }),
      check: ({ nonCashDollars }) => {
        const input = baseInput({
          scheduleA: {
            stateAndLocalTaxesCents: dollars(10_000),
            mortgageInterestCents: dollars(10_000),
            charitableNonCashCents: dollars(nonCashDollars),
          },
        });
        const result = calculateReturn(input);
        const warningCodes = result.warnings.map((w) => w.code);
        const readiness = filingReadiness(input, result);
        expect(readiness.status).toBe("ready");
        expect(readiness.reasons.map((r) => r.code)).not.toContain("SUPPORTING_FORM_EXPORT_INCOMPLETE:8283");
        expect(warningCodes.includes("CHARITABLE_FORM_8283_SECTION_A_REVIEW")).toBe(nonCashDollars > 500 && nonCashDollars <= 5_000);
        expect(warningCodes.includes("CHARITABLE_FORM_8283_APPRAISAL_REVIEW")).toBe(nonCashDollars > 5_000);
      },
    });
  });
});
