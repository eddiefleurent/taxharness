import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mapForm2210Fields } from "../../src/export/federal/f2210-fields.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { FILING_STATUSES, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { computeScheduleAI } from "../../src/tax/form-2210-schedule-ai.js";
import { TAX_YEARS } from "../helpers/property-harness.js";

const IRS_ANNUALIZATION_FACTORS_TENTHS = [40n, 24n, 15n, 10n] as const;
const IRS_ELAPSED_MONTHS = [3n, 5n, 8n, 12n] as const;
const IRS_OASDI_RATE_BASIS_POINTS = 1_240n;
const IRS_MEDICARE_RATE_BASIS_POINTS = 290n;
const IRS_SE_ANNUALIZED_EARNINGS_FLOOR_CENTS = 400_00;

const IRS_SOCIAL_SECURITY_WAGE_BASE_CENTS = {
  2022: 147_000_00,
  2023: 160_200_00,
  2024: 168_600_00,
  2025: 176_100_00,
  2026: 184_500_00,
} as const;

const IRS_STANDARD_DEDUCTION_CENTS = {
  2022: { mfj: 25_900_00, single: 12_950_00, hoh: 19_400_00, mfs: 12_950_00 },
  2023: { mfj: 27_700_00, single: 13_850_00, hoh: 20_800_00, mfs: 13_850_00 },
  2024: { mfj: 29_200_00, single: 14_600_00, hoh: 21_900_00, mfs: 14_600_00 },
  2025: { mfj: 31_500_00, single: 15_750_00, hoh: 23_625_00, mfs: 15_750_00 },
  2026: { mfj: 32_200_00, single: 16_100_00, hoh: 24_150_00, mfs: 16_100_00 },
} as const;

function irsRoundRational(numerator: bigint, denominator: bigint): number {
  return Number((numerator * 2n + denominator) / (denominator * 2n));
}

describe("Form 2210 Schedule AI full Part I/II and readiness gate", () => {
  it("includes Part II annualized SE tax on 2025 Single Schedule C ($120,000 profit, $18,000 paid) and sets safeHarborMet to false", () => {
    const netSe = Math.round(120_000_00 * 0.9235);
    const halfSe = Math.round((Math.round(Math.min(netSe, 176_100_00) * 0.124) + Math.round(netSe * 0.029)) / 2);
    const annualAgi = 120_000_00 - halfSe;
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      scheduleCNetProfitCents: 120_000_00,
      form2210: {
        priorYearTaxCents: 40_000_00,
        priorYearAgiCents: 100_000_00,
        quarterlyEstimatedPaymentsCents: [4_500_00, 4_500_00, 4_500_00, 4_500_00],
        scheduleAI: {
          periodAgiCents: [Math.round(annualAgi / 4), Math.round((annualAgi * 5) / 12), Math.round((annualAgi * 8) / 12), annualAgi],
          qbiDeductionCents: [20_839_00, 20_839_00, 20_839_00, 20_839_00],
          periodNetSeEarningsCents: [Math.round(netSe / 4), Math.round((netSe * 5) / 12), Math.round((netSe * 8) / 12), netSe],
          periodW2SocialSecurityWagesCents: [0, 0, 0, 0],
        },
      },
    };

    const result = calculateReturn(draft);
    expect(result.invariants).toEqual([]);
    const form2210 = result.federal.form2210;
    expect(form2210 === undefined).toBe(false);
    if (!form2210) return;

    expect(form2210.safeHarborMet).toBe(false);
    const lines = form2210.scheduleAI?.lines;
    expect(lines === undefined).toBe(false);
    if (!lines) return;

    for (let i = 0; i < 4; i++) {
      expect(lines.line36AnnualizedSeTaxCents[i]).toBeGreaterThan(1_500_000);
      expect(lines.line15SelfEmploymentTaxCents[i]).toBe(lines.line36AnnualizedSeTaxCents[i]);
      expect(lines.line19AnnualizedTaxCents[i]).toBe((lines.line14IncomeTaxCents[i] ?? 0) + (lines.line15SelfEmploymentTaxCents[i] ?? 0));
    }

    const parsed = TaxReturnInputSchema.parse(draft);
    const pdf = mapForm2210Fields(parsed, result);
    expect(pdf.divergence).toBeUndefined();
    expect(pdf.text["topmostSubform[0].Page3[0].Part1Table[0].Line1[0].f3_1[0]"]).toBeTypeOf("string");
    expect(pdf.text["topmostSubform[0].Page3[0].Part1Table[0].Line15[0].f3_57[0]"]).toBeTypeOf("string");
    expect(pdf.text["topmostSubform[0].Page3[0].Part1Table[0].Line19[0].f3_73[0]"]).toBeTypeOf("string");
    expect(pdf.text["topmostSubform[0].Page3[0].PartIITable[0].Line28[0].f3_109[0]"]).toBeTypeOf("string");
    expect(pdf.text["topmostSubform[0].Page3[0].PartIITable[0].Line36[0].f3_141[0]"]).toBeTypeOf("string");
  });

  it("applies QDCG preferential rates on 2025 Single qualified dividends ($200k total, $25k Q1 -> $5,385.00)", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      form1099Divs: [{ id: "d1", payer: "Broker", box1aOrdinaryDividendsCents: 200_000_00, box1bQualifiedDividendsCents: 200_000_00 }],
      form2210: {
        priorYearTaxCents: 30_000_00,
        priorYearAgiCents: 200_000_00,
        quarterlyEstimatedPaymentsCents: [2_000_00, 4_000_00, 6_000_00, 8_000_00],
        scheduleAI: {
          periodAgiCents: [25_000_00, 75_000_00, 125_000_00, 200_000_00],
          qualifiedDividendsCents: [25_000_00, 75_000_00, 125_000_00, 200_000_00],
        },
      },
    };

    const result = calculateReturn(draft);
    expect(result.invariants).toEqual([]);
    const lines = result.federal.form2210?.scheduleAI?.lines;
    expect(lines === undefined).toBe(false);
    if (!lines) return;

    expect(lines.line3AnnualizedIncomeCents[0]).toBe(100_000_00);
    expect(lines.line7StandardDeductionCents[0]).toBe(15_750_00);
    expect(lines.line13TaxableIncomeCents[0]).toBe(84_250_00);
    expect(lines.line14IncomeTaxCents[0]).toBe(538_500);
    expect(lines.line19AnnualizedTaxCents[0]).toBe(538_500);
  });

  it("applies $0 standard deduction on 2025 MFS return when spouseItemizes is true ($100k wages -> $16,914.00)", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfs",
      spouseItemizes: true,
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 100_000_00, box2FedWithheldCents: 5_000_00 }],
      form2210: {
        priorYearTaxCents: 20_000_00,
        priorYearAgiCents: 100_000_00,
        quarterlyEstimatedPaymentsCents: [1_000_00, 1_000_00, 1_000_00, 1_000_00],
        scheduleAI: { periodAgiCents: [25_000_00, 41_666_67, 66_666_67, 100_000_00], itemizedDeductionsCents: [0, 0, 0, 0] },
      },
    };

    const result = calculateReturn(draft);
    expect(result.invariants).toEqual([]);
    const lines = result.federal.form2210?.scheduleAI?.lines;
    expect(lines === undefined).toBe(false);
    if (!lines) return;

    expect(lines.line7StandardDeductionCents).toEqual([0, 0, 0, 0]);
    expect(lines.line13TaxableIncomeCents[0]).toBe(100_000_00);
    expect(lines.line14IncomeTaxCents[0]).toBe(1_691_400);
    expect(lines.line19AnnualizedTaxCents[0]).toBe(1_691_400);
  });

  it("emits blocking FORM_2210_SCHEDULE_AI_COMPONENTS_REQUIRED warning and suppresses Line 19 PDF export when legacy income-only Schedule AI is used with unmodeled components", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      scheduleCNetProfitCents: 120_000_00,
      form2210: {
        priorYearTaxCents: 40_000_00,
        priorYearAgiCents: 100_000_00,
        quarterlyEstimatedPaymentsCents: [4_500_00, 4_500_00, 4_500_00, 4_500_00],
        quarterlyAnnualizedIncomeCents: [25_000_00, 50_000_00, 75_000_00, 110_000_00],
      },
    };

    const result = calculateReturn(draft);
    expect(result.invariants).toEqual([]);
    expect(result.warnings.some((w) => w.code === "FORM_2210_SCHEDULE_AI_COMPONENTS_REQUIRED")).toBe(true);

    const readiness = filingReadiness(draft, result);
    expect(readiness.status).toBe("draft");
    expect(readiness.reasons.some((r) => r.code === "FORM_2210_SCHEDULE_AI_COMPONENTS_REQUIRED")).toBe(true);

    const parsed = TaxReturnInputSchema.parse(draft);
    const pdf = mapForm2210Fields(parsed, result);
    expect(pdf.text["topmostSubform[0].Page3[0].Part1Table[0].Line19[0].f3_73[0]"]).toBeUndefined();
    expect(pdf.text["topmostSubform[0].Page3[0].Part1Table[0].Line19[0].f3_74[0]"]).toBeUndefined();
    expect(pdf.text["topmostSubform[0].Page3[0].Part1Table[0].Line19[0].f3_75[0]"]).toBeUndefined();
    expect(pdf.text["topmostSubform[0].Page3[0].Part1Table[0].Line19[0].f3_76[0]"]).toBeUndefined();
    expect(pdf.manualSteps.some((step) => step.code === "FORM_2210_SCHEDULE_AI_COMPONENTS_REQUIRED")).toBe(true);
  });

  it("does not emit FORM_2210_SCHEDULE_AI_COMPONENTS_REQUIRED for pure W-2 standard-deduction returns with no non-ordinary components", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 100_000_00, box2FedWithheldCents: 5_000_00 }],
      form2210: {
        priorYearTaxCents: 20_000_00,
        priorYearAgiCents: 100_000_00,
        quarterlyEstimatedPaymentsCents: [2_000_00, 2_000_00, 2_000_00, 2_000_00],
        quarterlyAnnualizedIncomeCents: [25_000_00, 41_666_67, 66_666_67, 100_000_00],
      },
    };

    const result = calculateReturn(draft);
    expect(result.invariants).toEqual([]);
    expect(result.warnings.some((w) => w.code === "FORM_2210_SCHEDULE_AI_COMPONENTS_REQUIRED")).toBe(false);
  });

  it("matches independent Part I/II oracle across 2022-2026 for all filing statuses, MFS spouseItemizes, SS wage-base cap, and Line 19 floor", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TAX_YEARS),
        fc.constantFrom(...FILING_STATUSES),
        fc.boolean(),
        fc.tuple(
          fc.integer({ min: 0, max: 60_000_00 }),
          fc.integer({ min: 0, max: 100_000_00 }),
          fc.integer({ min: 0, max: 160_000_00 }),
          fc.integer({ min: 0, max: 240_000_00 }),
        ),
        fc.tuple(
          fc.integer({ min: 0, max: 20_000_00 }),
          fc.integer({ min: 0, max: 35_000_00 }),
          fc.integer({ min: 0, max: 50_000_00 }),
          fc.integer({ min: 0, max: 70_000_00 }),
        ),
        fc.tuple(
          fc.integer({ min: 0, max: 50_000_00 }),
          fc.integer({ min: 0, max: 80_000_00 }),
          fc.integer({ min: 0, max: 120_000_00 }),
          fc.integer({ min: 0, max: 180_000_00 }),
        ),
        fc.tuple(
          fc.integer({ min: 0, max: 50_000_00 }),
          fc.integer({ min: 0, max: 80_000_00 }),
          fc.integer({ min: 0, max: 120_000_00 }),
          fc.integer({ min: 0, max: 180_000_00 }),
        ),
        fc.integer({ min: 0, max: 30_000_00 }),
        fc.integer({ min: 0, max: 30_000_00 }),
        (taxYear, filingStatus, spouseItemizes, periodAgi, itemized, periodSe, periodW2Ss, otherTax, credits) => {
          const params = taxParamsFor(taxYear, filingStatus);
          const math = makeLineMath("cents");
          const actual = computeScheduleAI(
            {
              priorYearAgiCents: 0,
              scheduleAI: {
                periodAgiCents: [...periodAgi],
                itemizedDeductionsCents: [...itemized],
                periodNetSeEarningsCents: [...periodSe],
                periodW2SocialSecurityWagesCents: [...periodW2Ss],
                annualizedOtherTaxesCents: [otherTax, otherTax, otherTax, otherTax],
                annualizedCreditsCents: [credits, credits, credits, credits],
              },
            },
            params,
            math,
            { spouseItemizes },
          );
          expect(actual === undefined).toBe(false);
          if (!actual?.lines) return;

          const expectedStd = filingStatus === "mfs" && spouseItemizes ? 0 : IRS_STANDARD_DEDUCTION_CENTS[taxYear][filingStatus];
          const ssWageBaseCents = IRS_SOCIAL_SECURITY_WAGE_BASE_CENTS[taxYear];

          for (let i = 0; i < 4; i++) {
            const factorTenths = IRS_ANNUALIZATION_FACTORS_TENTHS[i];
            const elapsedMonths = IRS_ELAPSED_MONTHS[i];
            if (factorTenths === undefined || elapsedMonths === undefined) continue;

            const l1 = periodAgi[i] ?? 0;
            const l3 = irsRoundRational(BigInt(l1) * factorTenths, 10n);
            const l4 = itemized[i] ?? 0;
            const l6 = irsRoundRational(BigInt(l4) * factorTenths, 10n);
            const l8 = Math.max(l6, expectedStd);
            const l13 = Math.max(0, l3 - l8);

            const l28 = periodSe[i] ?? 0;
            const annSe = irsRoundRational(BigInt(l28) * factorTenths, 10n);
            const l29 = irsRoundRational(BigInt(ssWageBaseCents) * elapsedMonths, 12n);
            const l30 = periodW2Ss[i] ?? 0;
            const l31 = Math.max(0, l29 - l30);
            const hasSe = annSe >= IRS_SE_ANNUALIZED_EARNINGS_FLOOR_CENTS;
            const ssAnnualizedDenominator = 10n * 10_000n;
            const l33 = hasSe
              ? irsRoundRational(BigInt(Math.min(l28, l31)) * factorTenths * IRS_OASDI_RATE_BASIS_POINTS, ssAnnualizedDenominator)
              : 0;
            const l35 = hasSe ? irsRoundRational(BigInt(l28) * factorTenths * IRS_MEDICARE_RATE_BASIS_POINTS, ssAnnualizedDenominator) : 0;
            const l36 = l33 + l35;

            expect(actual.lines.line3AnnualizedIncomeCents[i]).toBe(l3);
            expect(actual.lines.line6AnnualizedItemizedCents[i]).toBe(l6);
            expect(actual.lines.line7StandardDeductionCents[i]).toBe(expectedStd);
            expect(actual.lines.line8LargerDeductionCents[i]).toBe(l8);
            expect(actual.lines.line13TaxableIncomeCents[i]).toBe(l13);
            expect(actual.lines.line29ProratedSsLimitCents[i]).toBe(l29);
            expect(actual.lines.line31RemainingSsLimitCents[i]).toBe(l31);
            expect(actual.lines.line33AnnualizedSsTaxCents[i]).toBe(l33);
            expect(actual.lines.line35AnnualizedMedicareTaxCents[i]).toBe(l35);
            expect(actual.lines.line36AnnualizedSeTaxCents[i]).toBe(l36);
            expect(actual.lines.line15SelfEmploymentTaxCents[i]).toBe(l36);

            const l14 = actual.lines.line14IncomeTaxCents[i] ?? 0;
            const l17 = l14 + l36 + otherTax;
            const l19 = Math.max(0, l17 - credits);
            expect(actual.lines.line17TotalTaxCents[i]).toBe(l17);
            expect(actual.lines.line19AnnualizedTaxCents[i]).toBe(l19);
            expect(l19).toBeGreaterThanOrEqual(0);
          }
        },
      ),
      { numRuns: 100, seed: 2210_2025 },
    );
  });

  it("keeps calculateReturn JSON-serializable without leaking internal fields into federal.individualBreaks", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<2022 | 2023 | 2024 | 2025 | 2026>(2022, 2023, 2024, 2025, 2026),
        fc.constantFrom<"single" | "mfj" | "mfs" | "hoh">("single", "mfj", "mfs", "hoh"),
        fc.integer({ min: 0, max: 250_000_00 }),
        (taxYear, filingStatus, wagesCents) => {
          const result = calculateReturn({
            taxYear,
            filingStatus,
            w2s:
              wagesCents > 0
                ? [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }]
                : [],
          });
          expect(result.federal.individualBreaks).toBeUndefined();
          expect(() => JSON.stringify(result)).not.toThrow();
        },
      ),
      { numRuns: 50, seed: 2210_2026 },
    );
  });
});
