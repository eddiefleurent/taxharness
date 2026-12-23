import { describe, expect, it } from "vitest";
import { mapScheduleAFields, SCHEDULE_A_FIELDS, scheduleATriggered } from "../../src/export/federal/f1040sa-fields.js";
import type { FilingStatus, RoundingMode, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { ROUNDING_MODES, runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const SELF_ONLY_LIMIT_CENTS: Record<TaxYear, number> = { 2022: 365_000, 2023: 385_000, 2024: 415_000, 2025: 430_000, 2026: 440_000 };

interface Scenario {
  taxYear: TaxYear;
  roundingMode: RoundingMode;
  wagesCents: number;
}

function wageReturn(s: Scenario, filingStatus: FilingStatus, extra: Partial<TaxReturnInputDraft>): TaxReturnInputDraft {
  return {
    taxYear: s.taxYear,
    roundingMode: s.roundingMode,
    filingStatus,
    state: "none",
    w2s: [{ id: "w-1", owner: "primary", employer: "Acme", box1WagesCents: s.wagesCents, box2FedWithheldCents: 0 }],
    ...extra,
  };
}

const generate = (rng: { pick: <T>(xs: readonly T[]) => T; cents: (lo: number, hi: number) => number }): Scenario => ({
  taxYear: rng.pick(TAX_YEARS),
  roundingMode: "cents",
  wagesCents: rng.cents(5_000, 30_000),
});

describe("claimable dependents lose dependent-barred federal benefits", () => {
  it("zeroes the HSA limit for a claimable single filer so every direct contribution is excess", () => {
    runProperty({
      name: "claimable dependent: $0 HSA deduction, $4,000 excess",
      runs: 40,
      baseSeed: 0x0223_b006,
      generate,
      check: (s) => {
        const hsa = { coverage: "self" as const, eligibleMonths: 12, directContributionsCents: 400_000 };
        const claimable = calculateReturn(wageReturn(s, "single", { primaryClaimable: true, hsa })).federal.hsa!;
        expect(claimable.primary.annualLimitCents).toBe(0);
        expect(claimable.deductionCents).toBe(0);
        expect(claimable.excessContributionCents).toBe(400_000);
        const independent = calculateReturn(wageReturn(s, "single", { hsa })).federal.hsa!;
        expect(independent.deductionCents).toBe(Math.min(400_000, SELF_ONLY_LIMIT_CENTS[s.taxYear]));
      },
    });
  });

  it("zeroes only the claimable spouse's HSA limit on a joint return", () => {
    runProperty({
      name: "MFJ spouseClaimable: spouse limit 0, primary limit preserved",
      runs: 40,
      baseSeed: 0x0223_b106,
      generate,
      check: (s) => {
        const hsa = {
          coverage: "self" as const,
          eligibleMonths: 12,
          directContributionsCents: 300_000,
          spouseCoverage: "self" as const,
          spouseEligibleMonths: 12,
          spouseDirectContributionsCents: 300_000,
        };
        const result = calculateReturn(wageReturn(s, "mfj", { spouseClaimable: true, hsa })).federal.hsa!;
        expect(result.primary.annualLimitCents).toBe(SELF_ONLY_LIMIT_CENTS[s.taxYear]);
        expect(result.primary.deductionCents).toBe(300_000);
        expect(result.spouse!.annualLimitCents).toBe(0);
        expect(result.spouse!.deductionCents).toBe(0);
        expect(result.spouse!.excessContributionCents).toBe(300_000);
        expect(result.deductionCents).toBe(300_000);
      },
    });
  });

  it("disallows student loan interest when the filer or joint spouse can be claimed", () => {
    runProperty({
      name: "claimable filer: student loan interest deduction 0",
      runs: 40,
      baseSeed: 0x0221_e001,
      generate: (rng) => ({ ...generate(rng), status: rng.pick<FilingStatus>(["single", "mfj"]) }),
      check: ({ status, ...s }) => {
        const extra = { studentLoanInterest: { interestPaidCents: 150_000 } };
        const base = calculateReturn(wageReturn(s, status, extra)).federal;
        expect(base.individualBreaks?.studentLoanInterest?.deductionCents).toBe(150_000);
        const flag = status === "mfj" ? { spouseClaimable: true } : { primaryClaimable: true };
        const claimable = calculateReturn(wageReturn(s, status, { ...extra, ...flag })).federal;
        expect(claimable.individualBreaks?.studentLoanInterest?.deductionCents).toBe(0);
        expect(claimable.agiCents - base.agiCents).toBe(150_000);
      },
    });
  });

  it("drops only the claimable person's Saver's Credit contribution base", () => {
    runProperty({
      name: "claimable contributor: Saver's Credit base excludes that person",
      runs: 40,
      baseSeed: 0x0025_b880,
      generate,
      check: (s) => {
        const contribution = { contributionsCents: 100_000 };
        const single = calculateReturn(wageReturn(s, "single", { primaryClaimable: true, saversCredit: { primary: contribution } }));
        expect(single.federal.individualBreaks?.saversCredit?.contributionBaseCents).toBe(0);
        expect(single.federal.individualBreaks?.saversCredit?.creditCents).toBe(0);
        const joint = calculateReturn(
          wageReturn(s, "mfj", { spouseClaimable: true, saversCredit: { primary: contribution, spouse: contribution } }),
        ).federal.individualBreaks?.saversCredit;
        expect(joint?.primaryContributionBaseCents).toBe(100_000);
        expect(joint?.spouseContributionBaseCents).toBe(0);
      },
    });
  });

  it("property: MO standard deduction equals federal deduction for a claimable dependent with random 1099-NEC income", () => {
    runProperty({
      name: "MO claimable dependent standard deduction matches federal",
      runs: 40,
      baseSeed: 0x4d4f_2025,
      generate: (rng) => ({ necCents: rng.cents(0, 20_000) }),
      check: ({ necCents }) => {
        const result = calculateReturn({
          taxYear: 2025,
          roundingMode: "cents",
          filingStatus: "single",
          state: "MO",
          primaryClaimable: true,
          w2s: [],
          form1099Necs: [{ id: "n-1", owner: "primary", payer: "Payer", box1NonemployeeCompensationCents: necCents }],
        });
        expect(result.invariants).toEqual([]);
        expect(result.federal.deductionUsed).toBe("standard");
        const moLine = result.state.lines.find((row) => row.line === "3");
        expect(moLine?.amountCents).toBe(result.federal.deductionCents);
      },
    });
  });

  it("property: QSS spouseAge 70 is ignored, keeps Schedule A line 17 blank on a standard return, and avoids the line 18 election check", () => {
    runProperty({
      name: "QSS spouseAge ignored in Schedule A export",
      runs: 20,
      baseSeed: 0x0553_2025,
      generate: (rng) => ({ wagesCents: rng.cents(30_000, 60_000) }),
      check: ({ wagesCents }) => {
        const base: TaxReturnInputDraft = {
          taxYear: 2025,
          roundingMode: "cents",
          filingStatus: "mfj",
          qualifyingSurvivingSpouse: true,
          spouseAge: 70,
          primaryAge: 40,
          state: "none",
          w2s: [{ id: "w-1", owner: "primary", employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
        };
        const input = TaxReturnInputSchema.parse(base);
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        expect(scheduleATriggered(input, result)).toBe(false);
        expect(mapScheduleAFields(input, result).text[SCHEDULE_A_FIELDS.line17Total]).toBeUndefined();
        const youngerSpouse = calculateReturn(TaxReturnInputSchema.parse({ ...base, spouseAge: 40 }));
        expect(result.federal.deductionCents).toBe(youngerSpouse.federal.deductionCents);
        const electedDraft: TaxReturnInputDraft = {
          ...base,
          electItemized: true,
          w2s: [
            { id: "w-1", owner: "primary", employer: "Acme", box1WagesCents: Math.max(wagesCents, 6_000_000), box2FedWithheldCents: 0 },
          ],
          scheduleA: { charitableCashCents: 3_200_000 },
        };
        const electedInput = TaxReturnInputSchema.parse(electedDraft);
        const elected = calculateReturn(electedInput);
        expect(elected.federal.deductionCents).toBe(3_200_000);
        expect(Boolean(mapScheduleAFields(electedInput, elected).checkboxes[SCHEDULE_A_FIELDS.line18Election])).toBe(false);
      },
    });
  });

  it("property: claimable primary loses Form 8863 and Schedule 8812 credits, while MFS spouseClaimable is unchanged", () => {
    runProperty({
      name: "claimable dependent education and dependent credits",
      runs: 40,
      baseSeed: 0x25a0_1520,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        roundingMode: rng.pick(ROUNDING_MODES),
        wagesCents: rng.cents(30_000, 70_000),
        expensesCents: rng.cents(2_000, 4_000),
      }),
      check: (s) => {
        const dependentFacts = {
          primaryTin: "work_ssn" as const,
          specialSituations: false,
          dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const, age: 5 }],
        };
        const credits = {
          form8863: { students: [{ id: "stu-1", creditType: "aotc" as const, qualifiedExpensesCents: s.expensesCents }] },
          federalDependentCredits: dependentFacts,
        };
        const scenario: Scenario = { taxYear: s.taxYear, roundingMode: s.roundingMode, wagesCents: s.wagesCents };
        const educationTotal = (r: ReturnType<typeof calculateReturn>) =>
          r.federal.educationNonrefundableCreditCents + r.federal.educationRefundableCreditCents;
        const dependentTotal = (r: ReturnType<typeof calculateReturn>) =>
          r.federal.childTaxCreditAndOdcCents + r.federal.additionalChildTaxCreditCents;

        const claimable = calculateReturn(wageReturn(scenario, "single", { ...credits, primaryClaimable: true }));
        expect(claimable.invariants).toEqual([]);
        expect(claimable.federal.form8863).toBeUndefined();
        expect(educationTotal(claimable)).toBe(0);
        expect(dependentTotal(claimable)).toBe(0);
        expect(claimable.federal.dependentCredits.schedule8812).toBeUndefined();
        expect(claimable.warnings.map((w) => w.code)).toContain("EDUCATION_CREDIT_CLAIMABLE_DEPENDENT");
        expect(claimable.warnings.map((w) => w.code)).toContain("DEPENDENT_CREDITS_CLAIMABLE_DEPENDENT");

        const independent = calculateReturn(wageReturn(scenario, "single", { ...credits, primaryClaimable: false }));
        expect(independent.invariants).toEqual([]);
        expect(educationTotal(independent)).toBeGreaterThan(0);
        expect(dependentTotal(independent)).toBeGreaterThan(0);

        const mfsBaseline = calculateReturn(wageReturn(scenario, "mfs", { ...credits, primaryClaimable: false }));
        const mfsSpouseClaimable = calculateReturn(
          wageReturn(scenario, "mfs", { ...credits, primaryClaimable: false, spouseClaimable: true }),
        );
        expect(mfsSpouseClaimable.invariants).toEqual([]);
        expect(educationTotal(mfsSpouseClaimable)).toBe(educationTotal(mfsBaseline));
        expect(dependentTotal(mfsSpouseClaimable)).toBe(dependentTotal(mfsBaseline));
        expect(mfsSpouseClaimable.federal.dependentCredits.schedule8812).toEqual(mfsBaseline.federal.dependentCredits.schedule8812);
        expect(mfsSpouseClaimable.warnings.map((w) => w.code)).not.toContain("EDUCATION_CREDIT_CLAIMABLE_DEPENDENT");
        expect(mfsSpouseClaimable.warnings.map((w) => w.code)).not.toContain("DEPENDENT_CREDITS_CLAIMABLE_DEPENDENT");
      },
    });
  });
});
