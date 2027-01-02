import { describe, expect, it } from "vitest";
import { FORM_1116_FIELDS, mapForm1116Fields } from "../../src/export/federal/f1116-fields.js";
import { FORM_1116_2026_FIELDS } from "../../src/export/federal/f1116-fields-2026.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { reconcileForm1116Forms } from "../../src/export/reconcile/runtime-reconcile-f1116.js";
import type { ExportReconciliationIssue } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { type RoundingMode, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { ROUNDING_MODES, runProperty, type SeededRng } from "../helpers/property-harness.js";

const TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];

const IRS_FEIE_MAX_DOLLARS: Record<TaxYear, number> = { 2022: 112_000, 2023: 120_000, 2024: 126_500, 2025: 130_000, 2026: 132_900 };

function calendarDays(year: TaxYear): number {
  return year % 4 === 0 ? 366 : 365;
}

function roundToMode(numerator: bigint, denominator: bigint, mode: RoundingMode): number {
  if (denominator <= 0n || numerator <= 0n) return 0;
  if (mode === "cents") return Number((numerator * 2n + denominator) / (denominator * 2n));
  return Number(((numerator + 50n * denominator) / (100n * denominator)) * 100n);
}

function roundAmount(cents: number, mode: RoundingMode): number {
  if (cents === 0) return 0;
  const sign = cents < 0 ? -1 : 1;
  return sign * roundToMode(BigInt(Math.abs(cents)), 1n, mode);
}

interface Form2555WorksheetInput {
  year: TaxYear;
  mode: RoundingMode;
  qualifyingDays: number;
  wagesCents: number;
  selfEmploymentCents: number;
  housingExpensesCents: number;
  priorHousingCarryforwardCents: number;
  allocableDeductionsCents: number;
  foreignTaxOnEarnedCents: number;
  electHousingExclusion: boolean;
  highCostLocalityLimitCents?: number;
}

function irsForm2555Worksheet(w: Form2555WorksheetInput) {
  const totalDays = calendarDays(w.year);
  const days = Math.min(w.qualifyingDays, totalDays);
  const maxFeieCents = IRS_FEIE_MAX_DOLLARS[w.year] * 100;
  const line29bCap =
    w.highCostLocalityLimitCents === undefined
      ? roundToMode(BigInt(maxFeieCents) * 30n * BigInt(days), BigInt(100 * totalDays), w.mode)
      : roundToMode(BigInt(w.highCostLocalityLimitCents) * BigInt(days), BigInt(totalDays), w.mode);
  const line32Base = roundToMode(BigInt(maxFeieCents) * 16n * BigInt(days), BigInt(100 * totalDays), w.mode);
  const wages = roundAmount(w.wagesCents, w.mode);
  const se = roundAmount(w.selfEmploymentCents, w.mode);
  const fei = wages + se;
  const housing = roundAmount(w.housingExpensesCents, w.mode);
  const line33HousingAmount = Math.max(0, Math.min(housing, line29bCap) - line32Base);
  const employerShare = fei > 0 ? Math.min(wages, roundToMode(BigInt(line33HousingAmount) * BigInt(wages), BigInt(fei), w.mode)) : 0;
  const line36HousingExclusion = w.electHousingExclusion ? employerShare : 0;
  const line37FeieLimit = roundToMode(BigInt(maxFeieCents) * BigInt(days), BigInt(totalDays), w.mode);
  const line42Feie = Math.min(line37FeieLimit, Math.max(0, fei - line36HousingExclusion));
  const line43TotalExclusion = line42Feie + line36HousingExclusion;
  const line44Allocable = Math.min(roundAmount(w.allocableDeductionsCents, w.mode), line43TotalExclusion);
  const line45NetExclusion = line43TotalExclusion - line44Allocable;
  const line46DeductionBase = se > 0 ? line33HousingAmount - employerShare : 0;
  const line47DeductionLimit = Math.max(0, fei - line43TotalExclusion);
  const line48CurrentDeduction = Math.min(line46DeductionBase, line47DeductionLimit);
  const line49PriorCarryIn = Math.min(roundAmount(w.priorHousingCarryforwardCents, w.mode), line47DeductionLimit - line48CurrentDeduction);
  const line50HousingDeduction = line48CurrentDeduction + line49PriorCarryIn;
  const foreignTax = roundAmount(w.foreignTaxOnEarnedCents, w.mode);
  const disallowedForeignTax =
    fei > 0 ? Math.min(foreignTax, roundToMode(BigInt(foreignTax) * BigInt(line43TotalExclusion), BigInt(fei), w.mode)) : 0;
  return { line36HousingExclusion, line42Feie, line43TotalExclusion, line45NetExclusion, line50HousingDeduction, disallowedForeignTax };
}

interface Form1116GeneralOracleInput {
  enteredGeneralIncomeCents: number;
  netExclusionCents: number;
  housingDeductionCents: number;
  enteredGeneralTaxPaidCents: number;
  disallowedForeignTaxCents: number;
  worldwideGrossCents: number;
  deductionCents: number;
  worldwideTaxableCents: number;
  regularTaxCents: number;
  mode: RoundingMode;
}

function irsForm1116GeneralOracle(o: Form1116GeneralOracleInput) {
  const line3d = roundAmount(o.enteredGeneralIncomeCents, o.mode);
  const line1a = Math.max(0, line3d - o.netExclusionCents);
  const line2 = o.housingDeductionCents;
  const line3e = Math.max(line3d, Math.max(0, o.worldwideGrossCents));
  const ded = roundAmount(Math.max(0, o.deductionCents), o.mode);
  const line3g = ded > 0 && line3d > 0 && line3e > 0 ? Math.min(ded, roundToMode(BigInt(ded) * BigInt(line3d), BigInt(line3e), o.mode)) : 0;
  const line7NetForeign = Math.max(0, line1a - line2 - line3g);
  const line18Taxable = Math.max(0, o.worldwideTaxableCents);
  const usTax = Math.max(0, o.regularTaxCents);
  const numerator = Math.min(line7NetForeign, line18Taxable);
  const line21Limitation =
    line18Taxable > 0 && usTax > 0 && numerator > 0
      ? Math.min(usTax, roundToMode(BigInt(usTax) * BigInt(numerator), BigInt(line18Taxable), o.mode))
      : 0;
  const creditableTax = roundAmount(Math.max(0, o.enteredGeneralTaxPaidCents - o.disallowedForeignTaxCents), o.mode);
  const allowedCreditCents = Math.min(creditableTax, line21Limitation);
  const carryforwardOutCents = Math.max(0, creditableTax - allowedCreditCents);
  return { line1a, line2, line3d, line3g, line7NetForeign, line21Limitation, creditableTax, allowedCreditCents, carryforwardOutCents };
}

describe("Form 2555 housing deduction reduces Form 1116 general-category income", () => {
  it("matches the independent Form 2555 and Form 1116 limitation oracle for self-employed filers across 2022-2026", () => {
    runProperty({
      name: "form2555-housing-deduction-form1116-self-employed-2022-2026",
      runs: 150,
      baseSeed: 0x2555_1116,
      generate: (rng: SeededRng) => {
        const year = rng.pick(TAX_YEARS);
        const mode = rng.pick(ROUNDING_MODES);
        const totalDays = calendarDays(year);
        const qualifyingDays = rng.pick([totalDays, 330, 300, rng.int(180, totalDays)]);
        const seCents = rng.int(160_000, 320_000) * 100 + rng.pick([0, 49, 50, 75]);
        const housingExpensesCents = rng.int(26_000, 55_000) * 100 + rng.pick([0, 25, 50]);
        const priorCarryforwardCents = rng.bool(0.45) ? rng.int(1_000, 12_000) * 100 : 0;
        const allocableDeductionsCents = rng.bool(0.3) ? rng.int(500, 4_000) * 100 : 0;
        const foreignTaxCents = rng.int(20_000, 90_000) * 100 + rng.pick([0, 33, 50]);
        const highCostLocalityLimitCents = rng.bool(0.35) ? rng.int(45_000, 85_000) * 100 : undefined;
        return {
          year,
          mode,
          qualifyingDays,
          seCents,
          housingExpensesCents,
          priorCarryforwardCents,
          allocableDeductionsCents,
          foreignTaxCents,
          highCostLocalityLimitCents,
        };
      },
      check: (c) => {
        const result = calculateReturn({
          taxYear: c.year,
          filingStatus: "single",
          roundingMode: c.mode,
          state: "none",
          scheduleCNetProfitCents: c.seCents,
          foreignGeneralIncomeCents: c.seCents,
          foreignGeneralTaxPaidCents: c.foreignTaxCents,
          foreignEarnedIncome: [
            {
              owner: "primary",
              qualifyingTest: "bona_fide_residence",
              qualifyingDays: c.qualifyingDays,
              foreignSelfEmploymentIncomeCents: c.seCents,
              housingExpensesCents: c.housingExpensesCents,
              priorHousingDeductionCarryforwardCents: c.priorCarryforwardCents,
              deductionsAllocableToExcludedIncomeCents: c.allocableDeductionsCents,
              foreignTaxOnEarnedIncomeCents: c.foreignTaxCents,
              ...(c.highCostLocalityLimitCents !== undefined && { highCostLocalityLimitCents: c.highCostLocalityLimitCents }),
            },
          ],
        });

        expect(result.invariants).toEqual([]);
        const f2555Oracle = irsForm2555Worksheet({
          year: c.year,
          mode: c.mode,
          qualifyingDays: c.qualifyingDays,
          wagesCents: 0,
          selfEmploymentCents: c.seCents,
          housingExpensesCents: c.housingExpensesCents,
          priorHousingCarryforwardCents: c.priorCarryforwardCents,
          allocableDeductionsCents: c.allocableDeductionsCents,
          foreignTaxOnEarnedCents: c.foreignTaxCents,
          electHousingExclusion: true,
          highCostLocalityLimitCents: c.highCostLocalityLimitCents,
        });

        const f2555 = result.federal.form2555;
        expect(f2555?.netExclusionCents).toBe(f2555Oracle.line45NetExclusion);
        expect(f2555?.housingDeductionCents).toBe(f2555Oracle.line50HousingDeduction);
        expect(f2555?.stackingCents).toBe(f2555Oracle.line45NetExclusion + f2555Oracle.line50HousingDeduction);

        const f1116Oracle = irsForm1116GeneralOracle({
          enteredGeneralIncomeCents: c.seCents,
          netExclusionCents: f2555Oracle.line45NetExclusion,
          housingDeductionCents: f2555Oracle.line50HousingDeduction,
          enteredGeneralTaxPaidCents: c.foreignTaxCents,
          disallowedForeignTaxCents: f2555Oracle.disallowedForeignTax,
          worldwideGrossCents: result.federal.totalIncomeCents + f2555Oracle.line45NetExclusion,
          deductionCents: result.federal.deductionCents,
          worldwideTaxableCents: result.federal.taxableIncomeCents,
          regularTaxCents: result.federal.incomeTaxCents,
          mode: c.mode,
        });

        const general = result.federal.form1116General;
        expect(general !== undefined).toBe(true);
        expect(general?.foreignPassiveIncomeCents).toBe(f1116Oracle.line1a);
        expect(general?.relatedExpensesCents).toBe(f1116Oracle.line2);
        expect(general?.grossForeignIncomeCents).toBe(f1116Oracle.line3d);
        expect(general?.allocatedDeductionCents).toBe(f1116Oracle.line3g);
        expect(general?.netForeignPassiveIncomeCents).toBe(f1116Oracle.line7NetForeign);
        expect(general?.limitationCents).toBe(f1116Oracle.line21Limitation);
        expect(general?.foreignTaxPaidCents).toBe(f1116Oracle.creditableTax);
        expect(general?.allowedCreditCents).toBe(f1116Oracle.allowedCreditCents);
        expect(general?.carryforwardOutCents).toBe(f1116Oracle.carryforwardOutCents);
        expect(result.federal.foreignTaxCreditCents).toBe(f1116Oracle.allowedCreditCents);
      },
    });
  });

  it("clamps net Form 1116 general income at zero when net exclusion plus housing deduction exceeds entered general income", () => {
    runProperty({
      name: "form2555-housing-deduction-form1116-zero-floor",
      runs: 80,
      baseSeed: 0x2555_0000,
      generate: (rng: SeededRng) => {
        const year = rng.pick(TAX_YEARS);
        const mode = rng.pick(ROUNDING_MODES);
        const feieMax = IRS_FEIE_MAX_DOLLARS[year];
        const minHousingDeduction = Math.floor(feieMax * 0.14);
        const seCents = rng.int(feieMax + 50_000, feieMax + 110_000) * 100;
        const housingExpensesCents = rng.int(Math.ceil(feieMax * 0.3), Math.ceil(feieMax * 0.3) + 15_000) * 100;
        const priorCarryforwardCents = rng.int(5_000, 15_000) * 100;
        const foreignTaxCents = rng.int(15_000, 45_000) * 100;
        const enteredGeneralIncomeCents = rng.int(feieMax + 1_000, feieMax + minHousingDeduction + 4_000) * 100;
        return { year, mode, seCents, housingExpensesCents, priorCarryforwardCents, foreignTaxCents, enteredGeneralIncomeCents };
      },
      check: (c) => {
        const result = calculateReturn({
          taxYear: c.year,
          filingStatus: "single",
          roundingMode: c.mode,
          state: "none",
          scheduleCNetProfitCents: c.seCents,
          foreignGeneralIncomeCents: c.enteredGeneralIncomeCents,
          foreignGeneralTaxPaidCents: c.foreignTaxCents,
          foreignEarnedIncome: [
            {
              owner: "primary",
              qualifyingTest: "bona_fide_residence",
              qualifyingDays: calendarDays(c.year),
              foreignSelfEmploymentIncomeCents: c.seCents,
              housingExpensesCents: c.housingExpensesCents,
              priorHousingDeductionCarryforwardCents: c.priorCarryforwardCents,
              foreignTaxOnEarnedIncomeCents: c.foreignTaxCents,
            },
          ],
        });

        expect(result.invariants).toEqual([]);
        const f = result.federal.form2555;
        expect((f?.housingDeductionCents ?? 0) > 0).toBe(true);
        expect((f?.netExclusionCents ?? 0) < c.enteredGeneralIncomeCents).toBe(true);
        expect((f?.netExclusionCents ?? 0) + (f?.housingDeductionCents ?? 0) >= c.enteredGeneralIncomeCents).toBe(true);

        const general = result.federal.form1116General;
        expect(general !== undefined).toBe(true);
        expect(general?.foreignPassiveIncomeCents).toBe(c.enteredGeneralIncomeCents - (f?.netExclusionCents ?? 0));
        expect(general?.relatedExpensesCents).toBe(f?.housingDeductionCents);
        expect(general?.grossForeignIncomeCents).toBe(c.enteredGeneralIncomeCents);
        expect(general?.netForeignPassiveIncomeCents).toBe(0);
        expect(general?.limitationCents).toBe(0);
        expect(general?.allowedCreditCents).toBe(0);
        expect(general?.carryforwardOutCents).toBe(general?.foreignTaxPaidCents);
      },
    });
  });

  it("keeps employee-only housing exclusions unchanged and preserves undefined foreignGeneralIncomeCents", () => {
    runProperty({
      name: "form2555-employee-housing-exclusion-unchanged",
      runs: 80,
      baseSeed: 0x2555_eeee,
      generate: (rng: SeededRng) => {
        const year = rng.pick(TAX_YEARS);
        const mode = rng.pick(ROUNDING_MODES);
        const wagesCents = rng.int(160_000, 260_000) * 100;
        const housingExpensesCents = rng.int(25_000, 45_000) * 100;
        const foreignTaxCents = rng.int(20_000, 60_000) * 100;
        return { year, mode, wagesCents, housingExpensesCents, foreignTaxCents };
      },
      check: (c) => {
        const result = calculateReturn({
          taxYear: c.year,
          filingStatus: "single",
          roundingMode: c.mode,
          state: "none",
          w2s: [{ id: "w1", owner: "primary", employer: "Abroad Co", box1WagesCents: c.wagesCents, box2FedWithheldCents: 0 }],
          foreignGeneralIncomeCents: c.wagesCents,
          foreignGeneralTaxPaidCents: c.foreignTaxCents,
          foreignEarnedIncome: [
            {
              owner: "primary",
              qualifyingTest: "bona_fide_residence",
              qualifyingDays: calendarDays(c.year),
              foreignEarnedWagesCents: c.wagesCents,
              housingExpensesCents: c.housingExpensesCents,
              foreignTaxOnEarnedIncomeCents: c.foreignTaxCents,
            },
          ],
        });

        expect(result.invariants).toEqual([]);
        const f2555Oracle = irsForm2555Worksheet({
          year: c.year,
          mode: c.mode,
          qualifyingDays: calendarDays(c.year),
          wagesCents: c.wagesCents,
          selfEmploymentCents: 0,
          housingExpensesCents: c.housingExpensesCents,
          priorHousingCarryforwardCents: 0,
          allocableDeductionsCents: 0,
          foreignTaxOnEarnedCents: c.foreignTaxCents,
          electHousingExclusion: true,
        });
        expect(f2555Oracle.line50HousingDeduction).toBe(0);
        expect(result.federal.form2555?.housingDeductionCents).toBe(0);
        expect(result.federal.form2555?.housingExclusionCents).toBe(f2555Oracle.line36HousingExclusion);
        expect(result.federal.form1116General?.foreignPassiveIncomeCents).toBe(Math.max(0, c.wagesCents - f2555Oracle.line45NetExclusion));

        const withoutGeneral = calculateReturn({
          taxYear: c.year,
          filingStatus: "single",
          roundingMode: c.mode,
          state: "none",
          scheduleCNetProfitCents: c.wagesCents,
          foreignEarnedIncome: [
            {
              owner: "primary",
              qualifyingTest: "bona_fide_residence",
              qualifyingDays: calendarDays(c.year),
              foreignSelfEmploymentIncomeCents: c.wagesCents,
              housingExpensesCents: c.housingExpensesCents,
            },
          ],
        });
        expect(withoutGeneral.invariants).toEqual([]);
        expect(withoutGeneral.federal.form1116General).toBeUndefined();
      },
    });
  });

  it("matches the independent oracle for mixed W-2 and Schedule C returns with both housing exclusion and housing deduction", () => {
    runProperty({
      name: "form2555-mixed-w2-se-form1116-general",
      runs: 80,
      baseSeed: 0x2555_a1b2,
      generate: (rng: SeededRng) => {
        const year = rng.pick(TAX_YEARS);
        const mode = rng.pick(ROUNDING_MODES);
        const wagesCents = rng.int(40_000, 100_000) * 100;
        const seCents = rng.int(120_000, 200_000) * 100;
        const housingExpensesCents = rng.int(30_000, 50_000) * 100;
        const foreignTaxCents = rng.int(25_000, 70_000) * 100;
        return { year, mode, wagesCents, seCents, housingExpensesCents, foreignTaxCents };
      },
      check: (c) => {
        const totalFei = c.wagesCents + c.seCents;
        const result = calculateReturn({
          taxYear: c.year,
          filingStatus: "single",
          roundingMode: c.mode,
          state: "none",
          w2s: [{ id: "w1", owner: "primary", employer: "Global Co", box1WagesCents: c.wagesCents, box2FedWithheldCents: 0 }],
          scheduleCNetProfitCents: c.seCents,
          foreignGeneralIncomeCents: totalFei,
          foreignGeneralTaxPaidCents: c.foreignTaxCents,
          foreignEarnedIncome: [
            {
              owner: "primary",
              qualifyingTest: "bona_fide_residence",
              qualifyingDays: calendarDays(c.year),
              foreignEarnedWagesCents: c.wagesCents,
              foreignSelfEmploymentIncomeCents: c.seCents,
              housingExpensesCents: c.housingExpensesCents,
              foreignTaxOnEarnedIncomeCents: c.foreignTaxCents,
            },
          ],
        });

        expect(result.invariants).toEqual([]);
        const f2555Oracle = irsForm2555Worksheet({
          year: c.year,
          mode: c.mode,
          qualifyingDays: calendarDays(c.year),
          wagesCents: c.wagesCents,
          selfEmploymentCents: c.seCents,
          housingExpensesCents: c.housingExpensesCents,
          priorHousingCarryforwardCents: 0,
          allocableDeductionsCents: 0,
          foreignTaxOnEarnedCents: c.foreignTaxCents,
          electHousingExclusion: true,
        });
        expect(f2555Oracle.line36HousingExclusion > 0).toBe(true);
        expect(f2555Oracle.line50HousingDeduction > 0).toBe(true);

        const f1116Oracle = irsForm1116GeneralOracle({
          enteredGeneralIncomeCents: totalFei,
          netExclusionCents: f2555Oracle.line45NetExclusion,
          housingDeductionCents: f2555Oracle.line50HousingDeduction,
          enteredGeneralTaxPaidCents: c.foreignTaxCents,
          disallowedForeignTaxCents: f2555Oracle.disallowedForeignTax,
          worldwideGrossCents: result.federal.totalIncomeCents + f2555Oracle.line45NetExclusion,
          deductionCents: result.federal.deductionCents,
          worldwideTaxableCents: result.federal.taxableIncomeCents,
          regularTaxCents: result.federal.incomeTaxCents,
          mode: c.mode,
        });

        expect(result.federal.form1116General?.foreignPassiveIncomeCents).toBe(f1116Oracle.line1a);
        expect(result.federal.form1116General?.limitationCents).toBe(f1116Oracle.line21Limitation);
        expect(result.federal.form1116General?.allowedCreditCents).toBe(f1116Oracle.allowedCreditCents);
      },
    });
  });

  it("produces filing-ready statutory Form 1116 limitations for a self-employed taxpayer abroad across 2022-2026", () => {
    for (const year of TAX_YEARS) {
      const draft = {
        taxYear: year,
        filingStatus: "single" as const,
        roundingMode: "wholeDollar" as const,
        state: "none" as const,
        federalDependentCredits: { dependents: [] },
        fedEstimatedPaymentsCents: 3_500_000,
        scheduleCNetProfitCents: 20_000_000,
        foreignGeneralIncomeCents: 20_000_000,
        foreignGeneralTaxPaidCents: 5_000_000,
        reviewedWarnings: ["FTC_FORM_1116_GROSS_INCOME_REVIEW"],
        foreignEarnedIncome: [
          {
            owner: "primary" as const,
            qualifyingTest: "bona_fide_residence" as const,
            qualifyingDays: calendarDays(year),
            foreignSelfEmploymentIncomeCents: 20_000_000,
            housingExpensesCents: 4_500_000,
            foreignTaxOnEarnedIncomeCents: 5_000_000,
          },
        ],
      };
      const parsed = TaxReturnInputSchema.parse(draft);
      const result = calculateReturn(parsed);
      expect(result.invariants).toEqual([]);
      expect(filingReadiness(parsed, result).status).toBe("ready");

      const f2555Oracle = irsForm2555Worksheet({
        year,
        mode: "wholeDollar",
        qualifyingDays: calendarDays(year),
        wagesCents: 0,
        selfEmploymentCents: 20_000_000,
        housingExpensesCents: 4_500_000,
        priorHousingCarryforwardCents: 0,
        allocableDeductionsCents: 0,
        foreignTaxOnEarnedCents: 5_000_000,
        electHousingExclusion: true,
      });
      const f1116Oracle = irsForm1116GeneralOracle({
        enteredGeneralIncomeCents: 20_000_000,
        netExclusionCents: f2555Oracle.line45NetExclusion,
        housingDeductionCents: f2555Oracle.line50HousingDeduction,
        enteredGeneralTaxPaidCents: 5_000_000,
        disallowedForeignTaxCents: f2555Oracle.disallowedForeignTax,
        worldwideGrossCents: result.federal.totalIncomeCents + f2555Oracle.line45NetExclusion,
        deductionCents: result.federal.deductionCents,
        worldwideTaxableCents: result.federal.taxableIncomeCents,
        regularTaxCents: result.federal.incomeTaxCents,
        mode: "wholeDollar",
      });
      expect(f2555Oracle.line50HousingDeduction > 0).toBe(true);
      expect(result.federal.form1116General?.foreignPassiveIncomeCents).toBe(f1116Oracle.line1a);
      expect(result.federal.form1116General?.limitationCents).toBe(f1116Oracle.line21Limitation);
      expect(result.federal.form1116General?.allowedCreditCents).toBe(f1116Oracle.allowedCreditCents);

      const mapped = mapForm1116Fields(parsed, result);
      const fields = year >= 2026 ? FORM_1116_2026_FIELDS : FORM_1116_FIELDS;
      const issues: ExportReconciliationIssue[] = [];
      reconcileForm1116Forms(result, { f1116: [mapped] }, issues);
      expect(mapped.divergence).toBeUndefined();
      expect(mapped.text[fields.line1aColA]).toBe(formatIrsDollarString(f1116Oracle.line1a, "wholeDollar"));
      expect(mapped.text[fields.line2ColA]).toBe(formatIrsDollarString(f1116Oracle.line2, "wholeDollar"));
      expect(mapped.text[fields.line3dColA]).toBe("200,000");
      expect(mapped.text[fields.line21Limitation]).toBe(formatIrsDollarString(f1116Oracle.line21Limitation, "wholeDollar"));
      expect(mapped.text[fields.line28GeneralCredit]).toBe(formatIrsDollarString(f1116Oracle.allowedCreditCents, "wholeDollar"));
      expect(mapped.text[fields.line35ForeignTaxCredit]).toBe(formatIrsDollarString(f1116Oracle.allowedCreditCents, "wholeDollar"));
      expect(issues).toEqual([]);
    }
  });
});
