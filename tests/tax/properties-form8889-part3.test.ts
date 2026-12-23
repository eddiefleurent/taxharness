import { describe, expect, it } from "vitest";
import { mapSchedule1Fields, SCHEDULE_1_FIELDS } from "../../src/export/federal/f1040s1-fields.js";
import { mapSchedule2Fields, SCHEDULE_2_FIELDS } from "../../src/export/federal/f1040s2-fields.js";
import { FORM_8889_FIELDS, form8889Triggered, mapForm8889Fields } from "../../src/export/federal/f8889-fields.js";
import {
  type FilingStatus,
  type RoundingMode,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn, roundToWholeDollarsCents, sumSafeCents } from "../../src/tax/engine.js";
import { ROUNDING_MODES, runProperty, type SeededRng, TAX_YEARS } from "../helpers/property-harness.js";

const NON_JOINT: readonly FilingStatus[] = ["single", "mfs", "hoh"];

interface Part3Amounts {
  lastMonth: number;
  qhfd: number;
}

interface Scenario {
  taxYear: TaxYear;
  roundingMode: RoundingMode;
  wagesCents: number;
  primary: Part3Amounts;
  spouse: Part3Amounts;
}

function part3Amounts(rng: SeededRng): Part3Amounts {
  return { lastMonth: rng.bool(0.8) ? rng.cents(1, 9000) : 0, qhfd: rng.bool(0.5) ? rng.cents(1, 4000) : 0 };
}

function generate(rng: SeededRng): Scenario {
  return {
    taxYear: rng.pick(TAX_YEARS),
    roundingMode: rng.pick(ROUNDING_MODES),
    wagesCents: rng.cents(60_000, 190_000),
    primary: part3Amounts(rng),
    spouse: part3Amounts(rng),
  };
}

function draft(s: Scenario, filingStatus: FilingStatus, opts: { primary: boolean; spouse: boolean }): TaxReturnInputDraft {
  return {
    taxYear: s.taxYear,
    roundingMode: s.roundingMode,
    filingStatus,
    state: "none",
    w2s: [{ id: "w-1", owner: "primary", employer: "Acme", box1WagesCents: s.wagesCents, box2FedWithheldCents: 0 }],
    hsa: {
      coverage: "self",
      ...(opts.primary && { lastMonthRuleFailureCents: s.primary.lastMonth, qhfdFailureCents: s.primary.qhfd }),
      ...(opts.spouse && { spouseLastMonthRuleFailureCents: s.spouse.lastMonth, spouseQhfdFailureCents: s.spouse.qhfd }),
    },
  };
}

function lineAmount(mode: RoundingMode, cents: number): number {
  return mode === "wholeDollar" ? roundToWholeDollarsCents(cents) : cents;
}

function tenPercent(mode: RoundingMode, baseCents: number): number {
  const tenth = Math.floor((baseCents + 5) / 10);
  return lineAmount(mode, tenth);
}

function expectedAccount(mode: RoundingMode, amounts: Part3Amounts) {
  const lastMonth = lineAmount(mode, amounts.lastMonth);
  const qhfd = lineAmount(mode, amounts.qhfd);
  const total = lastMonth + qhfd;
  return { lastMonth, qhfd, total, tax: tenPercent(mode, total) };
}

function fieldCents(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  return Math.round(Number(text.replace(/,/g, "")) * 100);
}

describe("Form 8889 Part III testing-period recapture", () => {
  it("computes lines 18-21 as sum and ten percent for a single owner under both rounding modes", () => {
    runProperty({
      name: "Part III line 20 = 18 + 19 and line 21 = 10% of line 20",
      runs: 160,
      baseSeed: 0x8889_0301,
      generate,
      check: (s) => {
        const result = calculateReturn(draft(s, "single", { primary: true, spouse: false }));
        const hsa = result.federal.hsa!;
        const want = expectedAccount(s.roundingMode, s.primary);
        expect(hsa.lastMonthRuleFailureCents).toBe(want.lastMonth);
        expect(hsa.qhfdFailureCents).toBe(want.qhfd);
        expect(hsa.part3TotalIncomeCents).toBe(want.total);
        expect(hsa.part3AdditionalTaxCents).toBe(want.tax);
        expect(hsa.primary.part3TotalIncomeCents).toBe(want.total);
        expect(hsa.primary.part3AdditionalTaxCents).toBe(want.tax);
        expect(hsa.spouse).toBe(undefined);
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("adds line 20 to income and line 21 on top of regular tax without touching deductions", () => {
    runProperty({
      name: "Part III income raises AGI and line 21 raises total tax",
      runs: 160,
      baseSeed: 0x8889_0302,
      generate: (rng) => ({ ...generate(rng), status: rng.pick<FilingStatus>(["single", "mfj", "mfs", "hoh"]) }),
      check: ({ status, ...s }) => {
        const joint = status === "mfj";
        const base = calculateReturn(draft(s, status, { primary: false, spouse: false }));
        const withPart3 = calculateReturn(draft(s, status, { primary: true, spouse: joint }));
        const hsa = withPart3.federal.hsa!;
        const primary = expectedAccount(s.roundingMode, s.primary);
        const spouse = joint ? expectedAccount(s.roundingMode, s.spouse) : undefined;
        const income = primary.total + (spouse?.total ?? 0);
        const tax = primary.tax + (spouse?.tax ?? 0);
        expect(hsa.taxableIncomeCents).toBe(income);
        expect(hsa.additionalTaxesCents).toBe(tax);
        expect(withPart3.federal.otherIncomeCents - base.federal.otherIncomeCents).toBe(income);
        expect(withPart3.federal.totalIncomeCents - base.federal.totalIncomeCents).toBe(income);
        expect(withPart3.federal.agiCents - base.federal.agiCents).toBe(income);
        expect(withPart3.federal.totalTaxCents - base.federal.totalTaxCents).toBeGreaterThanOrEqual(tax);
        expect(withPart3.federal.hsa!.deductionCents).toBe(0);
        if (income > 0) {
          expect(withPart3.federal.totalTaxCents).toBeGreaterThan(base.federal.totalTaxCents);
        }
      },
    });
  });

  it("combines primary and spouse recapture on joint returns", () => {
    runProperty({
      name: "MFJ Part III equals the sum of two independently computed owners",
      runs: 140,
      baseSeed: 0x8889_0303,
      generate,
      check: (s) => {
        const joint = calculateReturn(draft(s, "mfj", { primary: true, spouse: true })).federal.hsa!;
        const primary = expectedAccount(s.roundingMode, s.primary);
        const spouse = expectedAccount(s.roundingMode, s.spouse);
        expect(joint.primary.part3TotalIncomeCents).toBe(primary.total);
        expect(joint.primary.part3AdditionalTaxCents).toBe(primary.tax);
        expect(joint.spouse?.part3TotalIncomeCents ?? 0).toBe(spouse.total);
        expect(joint.spouse?.part3AdditionalTaxCents ?? 0).toBe(spouse.tax);
        expect(joint.lastMonthRuleFailureCents).toBe(sumSafeCents([primary.lastMonth, spouse.lastMonth]));
        expect(joint.qhfdFailureCents).toBe(sumSafeCents([primary.qhfd, spouse.qhfd]));
        expect(joint.part3TotalIncomeCents).toBe(sumSafeCents([primary.total, spouse.total]));
        expect(joint.part3AdditionalTaxCents).toBe(sumSafeCents([primary.tax, spouse.tax]));
      },
    });
  });

  it("ignores spouse Part III fields on non-joint returns", () => {
    runProperty({
      name: "single, mfs and hoh results are unchanged by spouse Part III inputs",
      runs: 160,
      baseSeed: 0x8889_0304,
      generate: (rng) => ({ ...generate(rng), status: rng.pick(NON_JOINT) }),
      check: ({ status, ...s }) => {
        const primaryOnly = calculateReturn(draft(s, status, { primary: true, spouse: false }));
        const withSpouseFields = calculateReturn(draft(s, status, { primary: true, spouse: true }));
        expect(withSpouseFields.federal.hsa).toEqual(primaryOnly.federal.hsa);
        expect(withSpouseFields.federal.hsa!.spouse).toBe(undefined);
        expect(withSpouseFields.federal.totalTaxCents).toBe(primaryOnly.federal.totalTaxCents);
        expect(withSpouseFields.federal.agiCents).toBe(primaryOnly.federal.agiCents);

        const spouseOnly = calculateReturn(draft(s, status, { primary: false, spouse: true }));
        const neither = calculateReturn(draft(s, status, { primary: false, spouse: false }));
        expect(spouseOnly.federal.totalTaxCents).toBe(neither.federal.totalTaxCents);
        expect(spouseOnly.federal.agiCents).toBe(neither.federal.agiCents);
        expect(spouseOnly.federal.hsa?.part3TotalIncomeCents ?? 0).toBe(0);
      },
    });
  });

  it("triggers Form 8889 and fills Part III lines 18-21 whenever recapture is positive", () => {
    runProperty({
      name: "Form 8889 export maps Part III per owner",
      runs: 140,
      baseSeed: 0x8889_0305,
      generate,
      check: (s) => {
        const F = FORM_8889_FIELDS;
        const quiet = TaxReturnInputSchema.parse(draft(s, "mfj", { primary: false, spouse: false }));
        expect(form8889Triggered(quiet, calculateReturn(quiet))).toBe(false);

        const input = TaxReturnInputSchema.parse(draft(s, "mfj", { primary: true, spouse: true }));
        const result = calculateReturn(input);
        const primary = expectedAccount(s.roundingMode, s.primary);
        const spouse = expectedAccount(s.roundingMode, s.spouse);
        expect(form8889Triggered(input, result)).toBe(primary.total + spouse.total > 0);

        const mapped = mapForm8889Fields(input, result);
        const spouseCopy = mapped.extraCopies?.find((copy) => copy.suffix === "spouse");
        const check = (text: Record<string, string>, want: ReturnType<typeof expectedAccount>) => {
          if (want.total === 0) {
            expect(text[F.line20TotalIncome]).toBe(undefined);
            return;
          }
          expect(fieldCents(text[F.line18LastMonthIncome])).toBe(want.lastMonth);
          expect(fieldCents(text[F.line19FundingIncome])).toBe(want.qhfd);
          expect(fieldCents(text[F.line20TotalIncome])).toBe(want.total);
          expect(fieldCents(text[F.line21AdditionalTax])).toBe(want.tax);
        };
        if (primary.total > 0) {
          check(mapped.text, primary);
          if (spouse.total > 0) check(spouseCopy!.values.text, spouse);
        } else if (spouse.total > 0) {
          check(mapped.text, spouse);
        }
        expect(mapped.divergence).toBe(undefined);
      },
    });
  });

  it("routes line 20 to Schedule 1 line 8f and line 21 to Schedule 2 line 17d without divergence", () => {
    runProperty({
      name: "Schedule 1 and Schedule 2 exports carry Form 8889 Part III totals",
      runs: 140,
      baseSeed: 0x8889_0306,
      generate: (rng) => ({ ...generate(rng), status: rng.pick<FilingStatus>(["single", "mfj", "hoh"]) }),
      check: ({ status, ...s }) => {
        const joint = status === "mfj";
        const input = TaxReturnInputSchema.parse(draft(s, status, { primary: true, spouse: joint }));
        const result = calculateReturn(input);
        const hsa = result.federal.hsa!;
        const s1 = mapSchedule1Fields(input, result);
        const s2 = mapSchedule2Fields(input, result);
        expect(fieldCents(s1.text[SCHEDULE_1_FIELDS.line8fForm8889] ?? "0")).toBe(hsa.part3TotalIncomeCents);
        expect(s1.text[SCHEDULE_1_FIELDS.line8zOtherIncome]).toBe(undefined);
        expect(s1.divergence).toBe(undefined);
        const recaptureTax = expectedAccount(s.roundingMode, s.primary).tax + (joint ? expectedAccount(s.roundingMode, s.spouse).tax : 0);
        expect(fieldCents(s2.text[SCHEDULE_2_FIELDS.line17dHsaEligibilityTax] ?? "0")).toBe(recaptureTax);
        expect(s2.text[SCHEDULE_2_FIELDS.line17cHsaDistributionTax]).toBe(undefined);
        expect(fieldCents(s2.text[SCHEDULE_2_FIELDS.line18TotalAdditionalTaxes] ?? "0")).toBe(recaptureTax);
        expect(s2.divergence).toBe(undefined);
      },
    });
  });

  it("zeroes every limit line for a claimable spouse aged 55+ and treats the direct contribution as excess", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      roundingMode: "wholeDollar",
      spouseClaimable: true,
      w2s: [
        { id: "p", owner: "primary", employer: "Synthetic", box1WagesCents: 9_000_000, box2FedWithheldCents: 0 },
        { id: "s", owner: "spouse", employer: "Synthetic", box1WagesCents: 7_000_000, box2FedWithheldCents: 0 },
      ],
      hsa: {
        coverage: "family",
        eligibleMonths: 12,
        spouseCoverage: "family",
        spouseEligibleMonths: 12,
        spouseAge55OrOlder: true,
        spouseDirectContributionsCents: 100_000,
      },
    });
    const result = calculateReturn(input);
    expect(result.federal.hsa?.spouse?.annualLimitCents).toBe(0);
    expect(result.federal.hsa?.spouse?.deductionCents).toBe(0);
    expect(result.federal.hsa?.spouse?.excessContributionCents).toBe(100_000);
    const mapped = mapForm8889Fields(input, result);
    expect(mapped.divergence).toBeUndefined();
    const F = FORM_8889_FIELDS;
    for (const field of [
      F.line3AnnualLimit,
      F.line5AdjustedLimit,
      F.line6DividedLimit,
      F.line7CatchUp,
      F.line8TotalLimit,
      F.line12NetLimit,
      F.line13Deduction,
    ]) {
      expect(fieldCents(mapped.text[field] ?? "0")).toBe(0);
    }
  });
});
