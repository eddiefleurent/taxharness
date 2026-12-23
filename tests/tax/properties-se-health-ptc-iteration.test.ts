import { describe, expect, it } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import { mapSchedule1Fields } from "../../src/export/federal/f1040s1-fields.js";
import { form7206Triggered, mapForm7206Fields } from "../../src/export/federal/f7206-fields.js";
import { FORM_8962_FIELDS, mapForm8962Fields } from "../../src/export/federal/f8962-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn, type TaxCalculationResult } from "../../src/tax/engine.js";
import { iterateSeHealthPtc } from "../../src/tax/se-health-ptc-iteration.js";
import { ROUNDING_MODES, runProperty } from "../helpers/property-harness.js";

const YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const BLOCKED = "SE_HEALTH_INSURANCE_PTC_CIRCULAR_REVIEW";
const APPLIED = "SE_HEALTH_INSURANCE_PTC_ITERATION_APPLIED";

const POVERTY_LINE: Record<number, readonly [number, number]> = {
  2022: [12_880, 4_540],
  2023: [13_590, 4_720],
  2024: [14_580, 5_140],
  2025: [15_060, 5_380],
  2026: [15_650, 5_500],
};
const SINGLE_LIMITATION: Record<number, readonly number[]> = {
  2022: [325, 825, 1_400],
  2023: [350, 900, 1_500],
  2024: [375, 950, 1_575],
  2025: [375, 975, 1_625],
  2026: [],
};
const ENHANCED_BANDS = [
  [150, 0, 0, 0],
  [200, 150, 0, 2],
  [250, 200, 2, 4],
  [300, 250, 4, 6],
  [400, 300, 6, 8.5],
] as const;
const STATUTORY_BANDS = [
  [133, 0, 2.1, 2.1],
  [150, 133, 3.14, 4.19],
  [200, 150, 4.19, 6.6],
  [250, 200, 6.6, 8.44],
  [300, 250, 8.44, 9.96],
  [401, 300, 9.96, 9.96],
] as const;

interface Household {
  taxYear: TaxYear;
  familySize: number;
  premiumCents: number;
  slcspCents: number;
  aptcCents: number;
}

function povertyPercent({ taxYear, familySize }: Household, incomeCents: number): number {
  const [base, increment] = POVERTY_LINE[taxYear] ?? [0, 0];
  const povertyLineCents = (base + (familySize - 1) * increment) * 100;
  return incomeCents > povertyLineCents * 4 ? 401 : Math.floor((incomeCents * 100) / povertyLineCents);
}

function oraclePtcCents(household: Household, incomeCents: number): number {
  const percent = povertyPercent(household, incomeCents);
  if (percent < 100 && household.aptcCents === 0) return 0;
  if (household.taxYear === 2026 && percent > 400) return 0;
  const bands = household.taxYear === 2026 ? STATUTORY_BANDS : ENHANCED_BANDS;
  const band = bands.find(([below]) => percent < below);
  const figure = band ? band[2] + ((band[3] - band[2]) * (percent - band[1])) / (band[0] - band[1]) : 8.5;
  const basisPoints = Math.floor(figure * 100 + 0.5 + 1e-7);
  const contributionCents = Math.round((incomeCents * basisPoints) / 10_000);
  return Math.min(household.premiumCents, Math.max(0, household.slcspCents - contributionCents));
}

function oracleLimitCents(household: Household, incomeCents: number, earnedCents: number): number {
  if (household.aptcCents === 0) return Math.min(earnedCents, household.premiumCents);
  const paidCents = household.premiumCents - household.aptcCents;
  const ceilings = [200, 300, 400];
  const limitation = (SINGLE_LIMITATION[household.taxYear] ?? []).find(
    (dollars, tier) => povertyPercent(household, incomeCents - Math.min(earnedCents, paidCents + dollars * 100)) < (ceilings[tier] ?? 0),
  );
  const repayableCents = limitation === undefined ? household.aptcCents : limitation * 100;
  return Math.min(earnedCents, household.premiumCents, paidCents + repayableCents);
}

function largestFeasibleCents(household: Household, incomeCents: number, limitCents: number): number {
  let low = 0;
  let high = limitCents;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (middle + oraclePtcCents(household, incomeCents - middle) <= household.premiumCents) low = middle;
    else high = middle - 1;
  }
  return low;
}

function draftFor(household: Household, profitCents: number, extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: household.taxYear,
    filingStatus: "single",
    state: "none",
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    scheduleCNetProfitCents: profitCents,
    seHealthInsurance: { premiumsPaidCents: household.premiumCents },
    form8962: {
      familySize: household.familySize,
      annual: { enrollmentPremiumsCents: household.premiumCents, slcspCents: household.slcspCents, aptcCents: household.aptcCents },
    },
    ...extra,
  };
}

function amounts(result: TaxCalculationResult) {
  const health = result.federal.individualBreaks?.seHealthInsurance;
  const form8962 = result.federal.form8962;
  if (!health || !form8962) throw new Error("expected both the deduction and Form 8962");
  return { health, form8962, codes: result.warnings.map((warning) => warning.code) };
}

function readinessCodes(draft: TaxReturnInputDraft, result: TaxCalculationResult): string[] {
  return evaluateExportGate(draft, result).readiness.reasons.map((reason) => reason.code);
}

const SINGLE_2026: Household = { taxYear: 2026, familySize: 1, premiumCents: 14_000_00, slcspCents: 14_000_00, aptcCents: 0 };

describe("Rev. Proc. 2014-41 section 7 worked examples", () => {
  const ptcDollars = (incomeBeforeCents: number, premiumsCents: number) => (deductionCents: number) => {
    const incomeCents = incomeBeforeCents - deductionCents;
    const percent = Math.floor((incomeCents * 100) / 23_550_00);
    const rate = percent >= 300 ? 0.095 : percent === 291 ? 0.0924 : 0.0886;
    return premiumsCents - Math.round(incomeCents * rate);
  };

  it.each([
    { example: 1, incomeCents: 82_425_00, limitCents: 6_000_00, deduction: 6_000, ptc: 6_740 },
    { example: 2, incomeCents: 82_425_00, limitCents: 75_000_00, deduction: 7_151, ptc: 6_849 },
    { example: 3, incomeCents: 79_425_00, limitCents: 72_000_00, deduction: 6_891, ptc: 7_109 },
  ])("matches the published iterative result of Example $example", ({ incomeCents, limitCents, deduction, ptc }) => {
    const ptcForDeductionCents = ptcDollars(incomeCents, 14_000_00);
    const result = iterateSeHealthPtc({ specifiedPremiumsCents: 14_000_00, limitCents, ptcForDeductionCents });
    expect(result.converged).toBe(true);
    expect(Math.round(result.deductionCents / 100)).toBe(deduction);
    expect(Math.round(ptcForDeductionCents(result.deductionCents) / 100)).toBe(ptc);
  });

  it("matches Example 4, where only four of twelve months have specified premiums", () => {
    const annualPtcCents = ptcDollars(82_425_00, 12_000_00);
    const result = iterateSeHealthPtc({
      specifiedPremiumsCents: 4_000_00,
      limitCents: 18_000_00,
      ptcForDeductionCents: (cents) => Math.round((annualPtcCents(cents) * 4) / 12),
    });
    expect(result.converged).toBe(true);
    expect(Math.round(result.deductionCents / 100)).toBe(2_530);
    expect(Math.round(annualPtcCents(result.deductionCents) / 100)).toBe(4_410);
  });

  it("reports non-convergence when successive amounts keep changing by $1 or more", () => {
    const result = iterateSeHealthPtc({
      specifiedPremiumsCents: 10_000_00,
      limitCents: 10_000_00,
      ptcForDeductionCents: (cents) => (cents > 7_000_00 ? 5_000_00 : 0),
    });
    expect(result).toEqual({ converged: false, iterations: 2, deductionCents: 5_000_00 });
  });
});

describe("self-employed health insurance and Form 8962 on the engine", () => {
  it("lands on the independently bisected solution, or stays blocked when none exists, for 2022-2026", () => {
    const seen = new Map<string, number>();
    runProperty({
      name: "se-health-ptc-bisection",
      runs: 400,
      baseSeed: 201441,
      generate: (rng) => {
        const premiumCents = rng.cents(3_000, 20_000);
        return {
          profitCents: rng.cents(18_000, 110_000),
          household: {
            taxYear: rng.pick(YEARS),
            familySize: rng.int(1, 4),
            premiumCents,
            slcspCents: rng.cents(3_000, 20_000),
            aptcCents: rng.bool() ? 0 : Math.floor(premiumCents * 0.4),
          },
        };
      },
      check: ({ household, profitCents }) => {
        const draft = draftFor(household, profitCents);
        const plain = calculateReturn({ ...draft, seHealthInsurance: undefined }).federal;
        const result = calculateReturn(draft);
        const { health, form8962, codes } = amounts(result);
        const earnedCents = profitCents - plain.deductibleHalfSeTaxCents;
        const limitCents = oracleLimitCents(household, plain.agiCents, earnedCents);
        const bestCents = largestFeasibleCents(household, plain.agiCents, limitCents);

        expect(result.invariants).toEqual([]);
        expect(form8962.totalPtcCents).toBe(oraclePtcCents(household, plain.agiCents - health.deductionCents));
        expect(health.deductionCents + form8962.totalPtcCents).toBeLessThanOrEqual(household.premiumCents);
        expect(health.deductionCents).toBeLessThanOrEqual(limitCents);
        expect(result.federal.agiCents).toBe(plain.agiCents - health.deductionCents);

        const unusedCents = household.premiumCents - bestCents - oraclePtcCents(household, plain.agiCents - bestCents);
        const solvable = bestCents === limitCents || unusedCents <= 2;
        const converged = codes.includes(APPLIED);
        expect(codes.includes(BLOCKED)).toBe(!converged);
        expect(readinessCodes(draft, result).includes(BLOCKED)).toBe(!converged);
        if (converged) expect(Math.abs(health.deductionCents - bestCents)).toBeLessThan(100);
        if (!solvable && unusedCents >= 200) expect(converged).toBe(false);
        const key = `${household.taxYear}:${converged}`;
        seen.set(key, (seen.get(key) ?? 0) + 1);
      },
    });
    for (const year of YEARS) expect(seen.get(`${year}:true`) ?? 0, `converged in ${year}`).toBeGreaterThan(20);
    expect(YEARS.reduce((total, year) => total + (seen.get(`${year}:false`) ?? 0), 0)).toBeGreaterThan(0);
  });

  it("unblocks filing and carries one deduction and credit through Schedule 1 and Form 8962 in every year and mode", () => {
    for (const taxYear of YEARS) {
      for (const roundingMode of ROUNDING_MODES) {
        const month = { enrollmentPremiumsCents: 700_49, slcspCents: 690_51, aptcCents: 200_50 };
        const draft = draftFor({ ...SINGLE_2026, taxYear }, 45_000_00, {
          roundingMode,
          fedEstimatedPaymentsCents: 30_000_00,
          seHealthInsurance: { premiumsPaidCents: month.enrollmentPremiumsCents * 12 },
          form8962: { familySize: 1, months: Array.from({ length: 12 }, () => month) },
        });
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(draft);
        const { health, form8962, codes } = amounts(result);
        expect(codes, `${taxYear} ${roundingMode}`).toContain(APPLIED);
        expect(readinessCodes(draft, result)).not.toContain(BLOCKED);
        if (roundingMode === "wholeDollar") expect(evaluateExportGate(draft, result).readiness.status).toBe("ready");
        expect(result.invariants).toEqual([]);
        expect(health.deductionCents + form8962.totalPtcCents).toBeLessThanOrEqual(form8962.totalEnrollmentPremiumsCents);
        expect(health.deductionCents).toBeGreaterThan(0);
        expect(form8962.totalPtcCents).toBeGreaterThan(0);
        expect(form8962.householdIncomeCents).toBe(result.federal.agiCents);
        const schedule1 = mapSchedule1Fields(input, result);
        expect(schedule1.divergence).toBeUndefined();
        expect(Object.values(schedule1.text)).toContain(formatIrsDollarString(health.deductionCents, roundingMode));
        expect(form7206Triggered(input, result)).toBe(false);
      }
    }
  });

  it("keeps the filing block when the deduction oscillates across the 2026 400% poverty-line cliff", () => {
    for (const profitCents of [74_000_00, 78_000_00, 82_000_00]) {
      const draft = draftFor(SINGLE_2026, profitCents);
      const result = calculateReturn(draft);
      const { health, form8962, codes } = amounts(result);
      expect(codes).toContain(BLOCKED);
      expect(codes).not.toContain(APPLIED);
      expect(readinessCodes(draft, result)).toContain(BLOCKED);
      expect(evaluateExportGate({ ...draft, reviewedWarnings: [BLOCKED] }, result).ok).toBe(false);
      expect(result.warnings.find((warning) => warning.code === BLOCKED)?.target?.section).toBe("review-section-breaks-seHealthInsurance");
      expect(health.deductionCents + form8962.totalPtcCents).toBeLessThanOrEqual(SINGLE_2026.premiumCents);
      expect(result.invariants).toEqual([]);

      const withoutCliff = draftFor({ ...SINGLE_2026, taxYear: 2025 }, profitCents);
      expect(readinessCodes(withoutCliff, calculateReturn(withoutCliff))).not.toContain(BLOCKED);
    }
  });

  it("keeps the filing block when the deduction drops income below the poverty line and forfeits the credit", () => {
    const household: Household = { taxYear: 2024, familySize: 3, premiumCents: 9_192_50, slcspCents: 14_761_51, aptcCents: 0 };
    const draft = draftFor(household, 35_821_01);
    const result = calculateReturn(draft);
    expect(result.federal.form8962?.fplPercent).toBeLessThan(100);
    expect(oraclePtcCents(household, result.federal.agiCents + household.premiumCents)).toBe(household.premiumCents);
    expect(readinessCodes(draft, result)).toContain(BLOCKED);
  });

  it("uses the Pub. 974 Worksheet X limitation instead of Table 5 for the Carla Birch example", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      w2s: [{ id: "jim", employer: "Employer", owner: "spouse", box1WagesCents: 83_675_00, box2FedWithheldCents: 0 }],
      form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: 419_00 }],
      scheduleCNetProfitCents: 30_000_00,
      seRetirement: { planType: "sep_ira", owner: "primary", employerContributionCents: 2_500_00 },
      seHealthInsurance: { owner: "primary", premiumsPaidCents: 13_000_00 },
      form8962: { familySize: 4, annual: { enrollmentPremiumsCents: 13_000_00, slcspCents: 13_000_00, aptcCents: 4_200_00 } },
    };
    const { health, form8962, codes } = amounts(calculateReturn(draft));
    const incomeBeforeCents = 114_094_00 - calculateReturn(draft).federal.deductibleHalfSeTaxCents - 2_500_00;
    const household: Household = { taxYear: 2025, familySize: 4, premiumCents: 13_000_00, slcspCents: 13_000_00, aptcCents: 4_200_00 };
    expect(form8962.fplCents).toBe(31_200_00);
    expect(form8962.repaymentCapCents).toBe(3_250_00);
    expect(codes).toContain(APPLIED);
    expect(Math.abs(health.deductionCents - largestFeasibleCents(household, incomeBeforeCents, 12_050_00))).toBeLessThan(100);
  });

  it("caps the deduction at premiums paid plus the Worksheet X limitation even when Table 5 would allow more", () => {
    const household: Household = { taxYear: 2025, familySize: 1, premiumCents: 12_000_00, slcspCents: 6_000_00, aptcCents: 9_000_00 };
    const draft = draftFor(household, 34_000_00);
    const result = calculateReturn(draft);
    const { health, form8962 } = amounts(result);
    expect(form8962.fplPercent).toBeGreaterThanOrEqual(100);
    expect(form8962.repaymentCapCents).toBe(form8962.excessAptcRepaymentCents);
    expect(health.deductionCents).toBe(3_000_00 + form8962.excessAptcRepaymentCents);
    expect(mapForm8962Fields(TaxReturnInputSchema.parse(draft), result).text[FORM_8962_FIELDS.line28]).toBe(
      formatIrsDollarString(form8962.excessAptcRepaymentCents, "cents"),
    );
  });
});

describe("premium entry shapes and unchanged cases", () => {
  const household: Household = { ...SINGLE_2026, taxYear: 2025, premiumCents: 9_600_00, slcspCents: 9_000_00, aptcCents: 2_400_00 };

  it("treats premiums entered net of advance credits the same as the full Form 1095-A amount", () => {
    const gross = amounts(calculateReturn(draftFor(household, 46_000_00)));
    const net = amounts(calculateReturn(draftFor(household, 46_000_00, { seHealthInsurance: { premiumsPaidCents: 7_200_00 } })));
    expect(net.health.deductionCents).toBe(gross.health.deductionCents);
    expect(net.form8962).toEqual(gross.form8962);
    expect(net.codes).toContain(APPLIED);
  });

  it("deducts the repayable advance credit even when the Marketplace billed zero", () => {
    const covered = { ...household, aptcCents: household.premiumCents, slcspCents: household.premiumCents };
    const net = amounts(calculateReturn(draftFor(covered, 46_000_00, { seHealthInsurance: { premiumsPaidCents: 0 } })));
    expect(net.form8962.excessAptcRepaymentCents).toBeGreaterThan(0);
    expect(net.health.deductionCents).toBe(net.form8962.excessAptcRepaymentCents);
  });

  it("blocks when the premiums cannot be matched to Form 8962 or partial-year months carry advance credits", () => {
    for (const seHealthInsurance of [{ premiumsPaidCents: 5_000_00 }, { premiumsPaidCents: 9_600_00, eligibleMonths: 4 }]) {
      const draft = draftFor(household, 46_000_00, { seHealthInsurance });
      const result = calculateReturn(draft);
      expect(readinessCodes(draft, result)).toContain(BLOCKED);
      expect(result.invariants).toEqual([]);
    }
  });

  it("attributes only the self-employed months of the credit to a partial-year deduction", () => {
    const partial: Household = { ...household, aptcCents: 0 };
    const draft = draftFor(partial, 45_000_00, { seHealthInsurance: { premiumsPaidCents: 9_600_00, eligibleMonths: 4 } });
    const { health, form8962, codes } = amounts(calculateReturn(draft));
    expect(codes).toContain(APPLIED);
    expect(Math.abs(health.deductionCents - (3_200_00 - form8962.totalPtcCents / 3))).toBeLessThanOrEqual(1);
  });

  it("deducts non-Marketplace premiums in full on Form 7206 and coordinates only the Marketplace share", () => {
    const seHealthInsurance = { premiumsPaidCents: 10_600_00, ltcPremiumsPaidCents: 300_00 };
    const draft = draftFor(household, 46_000_00, { primaryAge: 45, seHealthInsurance });
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(draft);
    const { health, form8962 } = amounts(result);
    expect(health.ltcDeductionCents).toBe(300_00);
    expect(Math.abs(health.deductionCents + form8962.totalPtcCents - 10_900_00)).toBeLessThanOrEqual(1);
    const form7206 = mapForm7206Fields(input, result);
    expect(form7206.divergence).toBeUndefined();
    expect(form7206.text["topmostSubform[0].Page1[0].f1_16[0]"]).toBe(formatIrsDollarString(1_300_00, "cents"));
  });

  it("does not move credit-funded premiums into the Schedule A medical deduction", () => {
    const scheduleA = { medicalExpensesCents: 9_600_00 + 8_000_00 };
    const result = calculateReturn(draftFor(household, 46_000_00, { scheduleA }));
    const { health, form8962 } = amounts(result);
    const premiumsLeftCents = 9_600_00 - health.deductionCents - form8962.totalPtcCents;
    const floorCents = Math.round(result.federal.agiCents * 0.075);
    expect(result.federal.scheduleA?.medicalDeductibleCents).toBe(8_000_00 + premiumsLeftCents - floorCents);
  });

  it("leaves the deduction unchanged without a credit and Form 8962 unchanged without a deduction", () => {
    const high: Household = { ...household, aptcCents: 0 };
    const draft = draftFor(high, 200_000_00);
    const noCredit = amounts(calculateReturn(draft));
    expect(noCredit.form8962.totalPtcCents).toBe(0);
    expect(noCredit.health.deductionCents).toBe(9_600_00);

    const { form8962: _omitted, ...without8962 } = draft;
    const alone = calculateReturn(without8962);
    expect(alone.federal.individualBreaks?.seHealthInsurance?.deductionCents).toBe(9_600_00);
    expect(alone.warnings.map((warning) => warning.code)).not.toContain(APPLIED);

    const subsidized = draftFor(household, 46_000_00, {
      seHealthInsurance: { premiumsPaidCents: 9_600_00, employerSubsidizedPlanEligible: true },
    });
    const noDeduction = calculateReturn(subsidized);
    const reference = calculateReturn({ ...subsidized, seHealthInsurance: undefined });
    expect(noDeduction.federal.form8962).toEqual(reference.federal.form8962);
    expect(noDeduction.federal.agiCents).toBe(reference.federal.agiCents);
    const codes = noDeduction.warnings.map((warning) => warning.code);
    expect(codes).not.toContain(BLOCKED);
    expect(codes).not.toContain(APPLIED);
  });
});
