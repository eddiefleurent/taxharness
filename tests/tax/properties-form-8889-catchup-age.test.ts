import { describe, expect, it } from "vitest";
import { FORM_8889_FIELDS, mapForm8889Fields } from "../../src/export/federal/f8889-fields.js";
import { TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const ALL_TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];

const STATUTORY_HSA_LIMITS: Record<TaxYear, { self: number; family: number; catchUp: number }> = {
  2022: { self: 365_000, family: 730_000, catchUp: 100_000 },
  2023: { self: 385_000, family: 775_000, catchUp: 100_000 },
  2024: { self: 415_000, family: 830_000, catchUp: 100_000 },
  2025: { self: 430_000, family: 855_000, catchUp: 100_000 },
  2026: { self: 440_000, family: 875_000, catchUp: 100_000 },
};

function fieldCents(text: string | undefined): number {
  if (text === undefined || text === "") return 0;
  return Math.round(Number(text.replace(/,/g, "")) * 100);
}

function prorateCents(annualCents: number, months: number, wholeDollar: boolean): number {
  if (wholeDollar) return Math.floor((annualCents * months + 600) / 1200) * 100;
  return Math.floor((annualCents * months + 6) / 12);
}

function halfCents(cents: number, wholeDollar: boolean): number {
  if (wholeDollar) return Math.floor((cents + 100) / 200) * 100;
  return Math.floor((cents + 1) / 2);
}

function effectiveMonthsOracle(months: number, lastMonthRule: boolean, medicareStartMonth: number | undefined): number {
  if (medicareStartMonth !== undefined) return Math.min(months, medicareStartMonth - 1);
  return lastMonthRule && months > 0 ? 12 : months;
}

describe("Form 8889 age 55+ HSA catch-up multi-source resolution (IRC 223(b)(3))", () => {
  it("grants full $1,000 catch-up from primaryAge >= 55 or OBBB age-65+ fallback when HSA flags are omitted", () => {
    runProperty({
      name: "primaryAge >= 55 and OBBB age-65+ fallback with omitted HSA flags across 2022-2026",
      runs: 140,
      baseSeed: 0x8889_5501,
      generate: (rng) => ({
        year: rng.pick(ALL_TAX_YEARS),
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        coverage: rng.pick(["self", "family"] as const),
        source: rng.pick(["primaryAge", "obbb65"] as const),
        primaryAge: rng.int(55, 85),
      }),
      check: (s) => {
        const limits = STATUTORY_HSA_LIMITS[s.year];
        const expectedLimit = limits[s.coverage] + limits.catchUp;
        const ageFields = s.source === "primaryAge" ? { primaryAge: s.primaryAge } : { obbbDeductions: { primaryAge65OrOlder: true } };
        const input = TaxReturnInputSchema.parse({
          taxYear: s.year,
          filingStatus: "single",
          roundingMode: s.roundingMode,
          state: "none",
          ...ageFields,
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 9_000_000, box2FedWithheldCents: 0 }],
          hsa: { coverage: s.coverage, eligibleMonths: 12, directContributionsCents: expectedLimit },
        });
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        expect(result.warnings.some((w) => w.code === "AGE_FLAG_CONTRADICTS_RETURN_AGE")).toBe(false);
        expect(result.warnings.some((w) => w.code === "HSA_EXCESS_CONTRIBUTION")).toBe(false);
        expect(result.federal.hsa?.primary.annualLimitCents).toBe(expectedLimit);
        expect(result.federal.hsa?.primary.deductionCents).toBe(expectedLimit);
        expect(result.federal.hsa?.primary.excessContributionCents).toBe(0);
        expect(result.federal.hsa?.primary.excessContributionExciseCents).toBe(0);

        const mapped = mapForm8889Fields(input, result);
        expect(mapped.divergence).toBeUndefined();
        expect(fieldCents(mapped.text[FORM_8889_FIELDS.line8TotalLimit])).toBe(expectedLimit);
        expect(fieldCents(mapped.text[FORM_8889_FIELDS.line13Deduction])).toBe(expectedLimit);
      },
    });
  });

  it("isolates primary and spouse age 55+ catch-up on MFJ family coverage and exports Form 8889 Line 7", () => {
    runProperty({
      name: "MFJ mixed-age isolation for Form 8889 catch-up and Line 7 PDF export",
      runs: 140,
      baseSeed: 0x8889_5502,
      generate: (rng) => {
        const p55 = rng.bool();
        const s55 = rng.bool();
        return {
          year: rng.pick(ALL_TAX_YEARS),
          roundingMode: rng.pick(["cents", "wholeDollar"] as const),
          p55,
          s55,
          pAge: p55 ? rng.int(55, 80) : rng.int(25, 54),
          sAge: s55 ? rng.int(55, 80) : rng.int(25, 54),
          useObbbFlag: rng.bool(),
        };
      },
      check: (s) => {
        const wholeDollar = s.roundingMode === "wholeDollar";
        const limits = STATUTORY_HSA_LIMITS[s.year];
        const primaryHalf = halfCents(limits.family, wholeDollar);
        const spouseHalf = limits.family - primaryHalf;
        const pCatchUp = s.p55 ? limits.catchUp : 0;
        const sCatchUp = s.s55 ? limits.catchUp : 0;
        const expectedPrimaryLimit = primaryHalf + pCatchUp;
        const expectedSpouseLimit = spouseHalf + sCatchUp;
        const ageFields = s.useObbbFlag
          ? { obbbDeductions: { primaryAge65OrOlder: s.p55, spouseAge65OrOlder: s.s55 } }
          : { primaryAge: s.pAge, spouseAge: s.sAge };
        const input = TaxReturnInputSchema.parse({
          taxYear: s.year,
          filingStatus: "mfj",
          roundingMode: s.roundingMode,
          state: "none",
          ...ageFields,
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 12_000_000, box2FedWithheldCents: 0 }],
          hsa: {
            coverage: "family",
            spouseCoverage: "family",
            eligibleMonths: 12,
            spouseEligibleMonths: 12,
            directContributionsCents: expectedPrimaryLimit,
            spouseDirectContributionsCents: expectedSpouseLimit,
          },
        });
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        expect(result.federal.hsa?.primary.annualLimitCents).toBe(expectedPrimaryLimit);
        expect(result.federal.hsa?.primary.deductionCents).toBe(expectedPrimaryLimit);
        expect(result.federal.hsa?.primary.excessContributionCents).toBe(0);
        expect(result.federal.hsa?.spouse?.annualLimitCents).toBe(expectedSpouseLimit);
        expect(result.federal.hsa?.spouse?.deductionCents).toBe(expectedSpouseLimit);
        expect(result.federal.hsa?.spouse?.excessContributionCents).toBe(0);

        const mapped = mapForm8889Fields(input, result);
        expect(mapped.divergence).toBeUndefined();
        expect(fieldCents(mapped.text[FORM_8889_FIELDS.line6DividedLimit])).toBe(primaryHalf);
        expect(fieldCents(mapped.text[FORM_8889_FIELDS.line7CatchUp])).toBe(pCatchUp);
        expect(fieldCents(mapped.text[FORM_8889_FIELDS.line8TotalLimit])).toBe(expectedPrimaryLimit);
        const spouseCopy = mapped.extraCopies?.[0]?.values;
        expect(fieldCents(spouseCopy?.text[FORM_8889_FIELDS.line6DividedLimit])).toBe(spouseHalf);
        expect(fieldCents(spouseCopy?.text[FORM_8889_FIELDS.line7CatchUp])).toBe(sCatchUp);
        expect(fieldCents(spouseCopy?.text[FORM_8889_FIELDS.line8TotalLimit])).toBe(expectedSpouseLimit);
      },
    });
  });

  it("prorates age 55+ catch-up by partial-year eligible months and Medicare enrollment across rounding modes", () => {
    runProperty({
      name: "partial-year and Medicare proration of age-55+ catch-up and Form 8889 Line 7 export",
      runs: 140,
      baseSeed: 0x8889_5503,
      generate: (rng) => ({
        year: rng.pick(ALL_TAX_YEARS),
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        months: rng.int(1, 12),
        lastMonthRule: rng.bool(),
        hasMedicare: rng.bool(),
        medicareStartMonth: rng.int(1, 12),
        primaryAge: rng.int(55, 75),
      }),
      check: (s) => {
        const wholeDollar = s.roundingMode === "wholeDollar";
        const limits = STATUTORY_HSA_LIMITS[s.year];
        const medStart = s.hasMedicare ? s.medicareStartMonth : undefined;
        const effMonths = effectiveMonthsOracle(s.months, s.lastMonthRule, medStart);
        const expectedBase = prorateCents(limits.family, effMonths, wholeDollar);
        const expectedCatchUp = prorateCents(limits.catchUp, effMonths, wholeDollar);
        const expectedLimit = expectedBase + expectedCatchUp;
        const input = TaxReturnInputSchema.parse({
          taxYear: s.year,
          filingStatus: "mfj",
          roundingMode: s.roundingMode,
          state: "none",
          primaryAge: s.primaryAge,
          spouseAge: 50,
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
          hsa: {
            coverage: "family",
            eligibleMonths: s.months,
            lastMonthRule: s.lastMonthRule,
            ...(medStart !== undefined ? { medicareStartMonth: medStart } : {}),
            directContributionsCents: expectedLimit > 0 ? expectedLimit : 10_000,
          },
        });
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        expect(result.federal.hsa?.primary.effectiveEligibleMonths).toBe(effMonths);
        expect(result.federal.hsa?.primary.annualLimitCents).toBe(expectedLimit);
        expect(result.federal.hsa?.spouse).toBeUndefined();

        const mapped = mapForm8889Fields(input, result);
        expect(mapped.divergence).toBeUndefined();
        expect(fieldCents(mapped.text[FORM_8889_FIELDS.line6DividedLimit])).toBe(expectedBase);
        expect(fieldCents(mapped.text[FORM_8889_FIELDS.line7CatchUp])).toBe(expectedCatchUp);
        expect(fieldCents(mapped.text[FORM_8889_FIELDS.line8TotalLimit])).toBe(expectedLimit);
      },
    });
  });

  it("does not synthesize a spouse HSA when spouseAge >= 55 alone on MFJ", () => {
    runProperty({
      name: "spouseAge >= 55 alone never activates hasSpouseHsa or splits primary family limit",
      runs: 100,
      baseSeed: 0x8889_5504,
      generate: (rng) => ({
        year: rng.pick(ALL_TAX_YEARS),
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        primaryAge: rng.int(40, 75),
        spouseAge: rng.int(55, 85),
      }),
      check: (s) => {
        const limits = STATUTORY_HSA_LIMITS[s.year];
        const expectedCatchUp = s.primaryAge >= 55 ? limits.catchUp : 0;
        const expectedPrimaryLimit = limits.family + expectedCatchUp;
        const input = TaxReturnInputSchema.parse({
          taxYear: s.year,
          filingStatus: "mfj",
          roundingMode: s.roundingMode,
          state: "none",
          primaryAge: s.primaryAge,
          spouseAge: s.spouseAge,
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
          hsa: { coverage: "family", eligibleMonths: 12, directContributionsCents: expectedPrimaryLimit },
        });
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        expect(result.federal.hsa?.spouse).toBeUndefined();
        expect(result.federal.hsa?.primary.annualLimitCents).toBe(expectedPrimaryLimit);
        expect(result.federal.hsa?.primary.deductionCents).toBe(expectedPrimaryLimit);
        expect(result.federal.hsa?.primary.excessContributionCents).toBe(0);

        const mapped = mapForm8889Fields(input, result);
        expect(mapped.divergence).toBeUndefined();
        expect(mapped.extraCopies).toBeUndefined();
        expect(fieldCents(mapped.text[FORM_8889_FIELDS.line7CatchUp])).toBe(expectedCatchUp);
        expect(fieldCents(mapped.text[FORM_8889_FIELDS.line8TotalLimit])).toBe(expectedPrimaryLimit);
      },
    });
  });

  it("blocks spouse-age leakage on non-joint returns and enforces age-54 numeric precedence with contradiction warning", () => {
    runProperty({
      name: "non-joint spouse-age isolation and age-54 numeric precedence over hsa.age55OrOlder",
      runs: 100,
      baseSeed: 0x8889_5505,
      generate: (rng) => ({
        year: rng.pick(ALL_TAX_YEARS),
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        status: rng.pick(["single", "hoh", "mfs", "qss"] as const),
        contradictFlag: rng.bool(),
      }),
      check: (s) => {
        const limits = STATUTORY_HSA_LIMITS[s.year];
        const expectedLimit = limits.self;
        const contribution = expectedLimit + limits.catchUp;
        const input = TaxReturnInputSchema.parse({
          taxYear: s.year,
          filingStatus: s.status === "qss" ? "mfj" : s.status,
          ...(s.status === "qss" ? { qualifyingSurvivingSpouse: true } : {}),
          roundingMode: s.roundingMode,
          state: "none",
          primaryAge: 54,
          spouseAge: 62,
          obbbDeductions: { spouseAge65OrOlder: true },
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 9_000_000, box2FedWithheldCents: 0 }],
          hsa: {
            coverage: "self",
            eligibleMonths: 12,
            ...(s.contradictFlag ? { age55OrOlder: true } : {}),
            directContributionsCents: contribution,
          },
        });
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        expect(result.federal.hsa?.spouse).toBeUndefined();
        expect(result.federal.hsa?.primary.annualLimitCents).toBe(expectedLimit);
        expect(result.federal.hsa?.primary.deductionCents).toBe(expectedLimit);
        expect(result.federal.hsa?.primary.excessContributionCents).toBe(limits.catchUp);
        expect(result.warnings.some((w) => w.code === "AGE_FLAG_CONTRADICTS_RETURN_AGE")).toBe(s.contradictFlag);

        const mapped = mapForm8889Fields(input, result);
        expect(mapped.divergence).toBeUndefined();
        expect(fieldCents(mapped.text[FORM_8889_FIELDS.line8TotalLimit])).toBe(expectedLimit);
      },
    });
  });

  it("zeros limit for claimable dependents even when primaryAge >= 55", () => {
    for (const year of ALL_TAX_YEARS) {
      const input = TaxReturnInputSchema.parse({
        taxYear: year,
        filingStatus: "single",
        roundingMode: "cents",
        state: "none",
        primaryAge: 60,
        primaryClaimable: true,
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 3_000_000, box2FedWithheldCents: 0 }],
        hsa: { coverage: "self", eligibleMonths: 12, directContributionsCents: 100_000 },
      });
      const result = calculateReturn(input);
      expect(result.invariants).toEqual([]);
      expect(result.federal.hsa?.primary.annualLimitCents).toBe(0);
      expect(result.federal.hsa?.primary.excessContributionCents).toBe(100_000);
      const mapped = mapForm8889Fields(input, result);
      expect(mapped.divergence).toBeUndefined();
      expect(fieldCents(mapped.text[FORM_8889_FIELDS.line7CatchUp])).toBe(0);
      expect(fieldCents(mapped.text[FORM_8889_FIELDS.line8TotalLimit])).toBe(0);
    }
  });
});

it.each([
  {},
  { spousePriorYearExcessHsaCents: 100_000 },
  { spouseAge55OrOlder: true },
  { spouseCoverage: "self", spouseEligibleMonths: 0 },
])("keeps uncovered spouse distributions separate from contribution eligibility %o", (facts) => {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "mfj",
    state: "none",
    spouseAge: 62,
    hsa: { coverage: "self", ...facts },
    form1099SAs: [
      { id: "sa", payerName: "Bank", owner: "spouse", box1GrossDistributionCents: 10000, distributionCode: "1", accountType: "hsa" },
    ],
  });
  const result = calculateReturn(input);
  expect(result.federal.hsa?.spouse?.annualLimitCents).toBe(0);
  expect(result.federal.hsa?.spouse?.deductionCents).toBe(0);
  expect(mapForm8889Fields(input, result).divergence).toBeUndefined();
});

it.each([
  [2022, 730_000, 54],
  [2023, 775_000, 62],
  [2024, 830_000, 54],
  [2025, 855_000, 62],
  [2026, 875_000, 54],
] as const)(
  "absorbs a spouse's prior-year excess into unused %i family room without separate spouse coverage",
  (year, family, spouseAge) => {
    runProperty({
      name: `family HDHP spouse carryover absorption ${year}`,
      runs: 20,
      baseSeed: 0x8889_5502,
      generate: (rng) => ({ excess: rng.int(1, family / 2) }),
      check: ({ excess }) => {
        const input = TaxReturnInputSchema.parse({
          taxYear: year,
          filingStatus: "mfj",
          state: "none",
          spouseAge,
          hsa: { coverage: "family", spousePriorYearExcessHsaCents: excess },
        });
        const result = calculateReturn(input);
        const catchUp = spouseAge >= 55 ? 100_000 : 0;
        expect(result.federal.hsa?.spouse?.annualLimitCents).toBe(family / 2 + catchUp);
        expect(result.federal.hsa?.spouse?.deductionCents).toBe(Math.min(excess, family / 2 + catchUp));
        const mapped = mapForm8889Fields(input, result);
        expect(mapped.divergence).toBeUndefined();
      },
    });
  },
);
