import { describe, expect, it } from "vitest";
import { FORM_6251_FIELDS, form6251Triggered, mapForm6251Fields } from "../../src/export/federal/f6251-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { reconcileSupportingForms } from "../../src/export/reconcile/runtime-reconcile-supporting.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { familyFilingReadiness } from "../../src/tax/family-filing-readiness.js";
import { filingReadiness } from "../../src/tax/index.js";
import { runProperty } from "../helpers/property-harness.js";

const YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

interface SingleAmtStatutoryTable {
  regularExemptionCents: number;
  phaseoutThresholdCents: number;
  phaseoutPercent: bigint;
  rate28ThresholdCents: number;
  kiddieAddonCents: number;
}

const IRS_SINGLE_AMT_TABLE: Record<TaxYear, SingleAmtStatutoryTable> = {
  2022: {
    regularExemptionCents: 7_590_000,
    phaseoutThresholdCents: 53_990_000,
    phaseoutPercent: 25n,
    rate28ThresholdCents: 20_610_000,
    kiddieAddonCents: 820_000,
  },
  2023: {
    regularExemptionCents: 8_130_000,
    phaseoutThresholdCents: 57_815_000,
    phaseoutPercent: 25n,
    rate28ThresholdCents: 22_070_000,
    kiddieAddonCents: 880_000,
  },
  2024: {
    regularExemptionCents: 8_570_000,
    phaseoutThresholdCents: 60_935_000,
    phaseoutPercent: 25n,
    rate28ThresholdCents: 23_260_000,
    kiddieAddonCents: 925_000,
  },
  2025: {
    regularExemptionCents: 8_810_000,
    phaseoutThresholdCents: 62_635_000,
    phaseoutPercent: 25n,
    rate28ThresholdCents: 23_910_000,
    kiddieAddonCents: 955_000,
  },
  2026: {
    regularExemptionCents: 9_010_000,
    phaseoutThresholdCents: 50_000_000,
    phaseoutPercent: 50n,
    rate28ThresholdCents: 24_450_000,
    kiddieAddonCents: 975_000,
  },
};

function roundLine(cents: number, mode: RoundingMode): number {
  if (mode === "cents") return cents;
  const abs = Math.abs(cents);
  const rounded = Math.floor((abs + 50) / 100) * 100;
  return cents < 0 ? -rounded : rounded;
}

function roundRational(num: bigint, den: bigint, mode: RoundingMode): number {
  const neg = num < 0n;
  const abs = neg ? -num : num;
  const value = mode === "wholeDollar" ? Number(((abs + 50n * den) / (100n * den)) * 100n) : Number((2n * abs + den) / (2n * den));
  return neg ? -value : value;
}

function irsLine5WorksheetOracle(
  year: TaxYear,
  mode: RoundingMode,
  amtiCents: number,
  kiddieTaxApplies: boolean,
  childEarnedIncomeCents: number,
) {
  const row = IRS_SINGLE_AMT_TABLE[year];
  const line1 = row.regularExemptionCents;
  const line2 = amtiCents;
  const line3 = row.phaseoutThresholdCents;
  const line4 = Math.max(0, line2 - line3);
  const reduction = roundRational(BigInt(line4) * row.phaseoutPercent, 100n, mode);
  const line5 = Math.max(0, line1 - reduction);
  if (!kiddieTaxApplies) {
    return { exemptionCents: line5, regularExemptionCents: line5, kiddieCapCents: undefined };
  }
  const line6 = roundLine(Math.max(0, childEarnedIncomeCents), mode);
  const line7 = line6 + row.kiddieAddonCents;
  const line8 = Math.min(line5, line7);
  return { exemptionCents: line8, regularExemptionCents: line5, kiddieCapCents: line7 };
}

function irsOrdinaryTmtOracle(year: TaxYear, mode: RoundingMode, amtExcessCents: number): number {
  const row = IRS_SINGLE_AMT_TABLE[year];
  const excess = Math.max(0, amtExcessCents);
  const low = BigInt(Math.min(excess, row.rate28ThresholdCents));
  const high = BigInt(Math.max(0, excess - row.rate28ThresholdCents));
  return roundRational(low * 26n + high * 28n, 100n, mode);
}

function reproDraft(
  taxYear: TaxYear,
  opts?: {
    roundingMode?: RoundingMode;
    interestCents?: number;
    isoBargainElementCents?: number;
    wagesCents?: number;
    earnedIncomeOverrideCents?: number;
    parentTaxableIncomeCents?: number;
    scheduleCNetProfitCents?: number;
    scheduleFGrossCents?: number;
    scheduleFExpenseCents?: number;
    includeForm8615?: boolean;
  },
): TaxReturnInputDraft {
  const interestCents = opts?.interestCents ?? 500_000;
  const isoBargainElementCents = opts?.isoBargainElementCents ?? 3_000_000;
  const wagesCents = opts?.wagesCents ?? 0;
  const includeForm8615 = opts?.includeForm8615 ?? true;
  return {
    taxYear,
    filingStatus: "single",
    state: "none",
    roundingMode: opts?.roundingMode ?? "wholeDollar",
    primaryClaimable: true,
    w2s:
      wagesCents > 0 ? [{ id: "w1", owner: "primary", employer: "Summer Job", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }] : [],
    form1099Ints: interestCents > 0 ? [{ id: "i1", owner: "primary", payer: "Bank", box1InterestCents: interestCents }] : [],
    ...(opts?.scheduleCNetProfitCents !== undefined ? { scheduleCNetProfitCents: opts.scheduleCNetProfitCents } : {}),
    ...(opts?.scheduleFGrossCents !== undefined
      ? { scheduleF: { otherFarmIncomeCents: opts.scheduleFGrossCents, otherFarmExpensesCents: opts.scheduleFExpenseCents ?? 0 } }
      : {}),
    isoBargainElementCents,
    ...(includeForm8615
      ? {
          form8615: {
            childAgeAtYearEnd: 15,
            atLeastOneParentAliveAtYearEnd: true,
            parentFilingStatus: "mfj",
            parentTaxableIncomeCents: opts?.parentTaxableIncomeCents ?? 10_000_000,
            ...(opts?.earnedIncomeOverrideCents !== undefined ? { earnedIncomeCents: opts.earnedIncomeOverrideCents } : {}),
          },
        }
      : {}),
  };
}

describe("Form 6251 IRC 59(j) kiddie tax AMT exemption cap", () => {
  it("matches exact reproduction AMT across 2022-2026 and emits AMT_FORM_6251_TRIGGERED", () => {
    const expectedAmtByYear: Record<TaxYear, number> = { 2022: 625_800, 2023: 613_600, 2024: 603_600, 2025: 597_500, 2026: 600_300 };

    for (const year of YEARS) {
      const draft = reproDraft(year);
      const parsed = TaxReturnInputSchema.parse(draft);
      const result = calculateReturn(draft);
      expect(result.invariants).toEqual([]);
      expect(result.federal.form8615?.applies).toBe(true);
      expect(result.federal.amtCents).toBe(expectedAmtByYear[year]);
      expect(result.federal.form6251?.exemptionCents).toBe(IRS_SINGLE_AMT_TABLE[year].kiddieAddonCents);
      expect(result.warnings.some((w) => w.code === "AMT_FORM_6251_TRIGGERED")).toBe(true);

      expect(form6251Triggered(parsed, result)).toBe(true);
      const mapped = mapForm6251Fields(parsed, result);
      expect(mapped.divergence).toBeUndefined();
      expect(mapped.text[FORM_6251_FIELDS.line5Exemption]).toBe(
        formatIrsDollarString(IRS_SINGLE_AMT_TABLE[year].kiddieAddonCents, "wholeDollar"),
      );
      const issues: Parameters<typeof reconcileSupportingForms>[2] = [];
      reconcileSupportingForms(result, { f6251: mapped }, issues, parsed);
      expect(issues).toEqual([]);

      const transferLines = buildFilingTransferSheet(result);
      const line5 = transferLines.find((l) => l.form === "Form 6251" && l.line === "5");
      expect(line5?.amountCents).toBe(IRS_SINGLE_AMT_TABLE[year].kiddieAddonCents);

      const readinessNoAttach = familyFilingReadiness(parsed, result);
      expect(readinessNoAttach.manualSteps.some((s) => s.code === "SCHEDULE_2_LINE_17")).toBe(true);
      const readinessWithAttach = familyFilingReadiness(parsed, result, new Set(["f6251", "f1040s2"]));
      expect(readinessWithAttach.manualSteps.some((s) => s.code === "SCHEDULE_2_LINE_17")).toBe(false);
      const topReadiness = filingReadiness(parsed, result);
      expect(topReadiness.manualSteps.some((s) => s.code === "SCHEDULE_2_LINE_17")).toBe(true);
    }
  });

  it("adds W-2 wages to the 2025 IRC 59(j) cap and matches the $13,550 Line 5 and $5,885 AMT increase", () => {
    const withKiddie = calculateReturn(reproDraft(2025, { wagesCents: 400_000 }));
    const withoutKiddie = calculateReturn(reproDraft(2025, { wagesCents: 400_000, includeForm8615: false }));
    expect(withKiddie.invariants).toEqual([]);
    expect(withKiddie.federal.form8615?.applies).toBe(true);
    expect(withKiddie.federal.form6251?.exemptionCents).toBe(1_355_000);
    expect(withoutKiddie.federal.amtCents).toBe(0);
    expect(withKiddie.federal.amtCents - withoutKiddie.federal.amtCents).toBe(588_500);
  });

  it("does not exit Form 6251 early for $20,000 interest with zero AMT preferences", () => {
    for (const year of YEARS) {
      const draft = reproDraft(year, {
        roundingMode: "cents",
        interestCents: 2_000_000,
        isoBargainElementCents: 0,
        parentTaxableIncomeCents: 4_000_000,
      });
      const parsed = TaxReturnInputSchema.parse(draft);
      const result = calculateReturn(draft);
      expect(result.invariants).toEqual([]);
      expect(result.federal.form8615?.applies).toBe(true);
      const form = result.federal.form6251;
      expect(form === undefined).toBe(false);
      if (!form) throw new Error("Expected Form 6251 to be exposed");
      const expected = irsLine5WorksheetOracle(year, "cents", form.amtiCents, true, 0);
      expect(form.exemptionCents).toBe(expected.exemptionCents);
      expect(form.amtTaxableExcessCents).toBe(Math.max(0, form.amtiCents - expected.exemptionCents));
      expect(form.tentativeMinimumTaxCents).toBe(irsOrdinaryTmtOracle(year, "cents", form.amtTaxableExcessCents));
      expect(result.federal.amtCents).toBeGreaterThan(0);
      expect(result.warnings.some((w) => w.code === "AMT_FORM_6251_TRIGGERED")).toBe(true);
      expect(form6251Triggered(parsed, result)).toBe(true);
    }
  });

  it("respects explicit form8615.earnedIncomeCents override and non-negative Schedule C/F profit", () => {
    const withSchCF = calculateReturn(
      reproDraft(2025, {
        roundingMode: "cents",
        wagesCents: 200_000,
        scheduleCNetProfitCents: 300_000,
        scheduleFGrossCents: 100_000,
        scheduleFExpenseCents: 250_000,
      }),
    );
    expect(withSchCF.federal.form6251?.exemptionCents).toBe(200_000 + 300_000 + 955_000);

    const withOverride = calculateReturn(
      reproDraft(2025, { roundingMode: "cents", interestCents: 1_000_000, wagesCents: 200_000, earnedIncomeOverrideCents: 600_000 }),
    );
    expect(withOverride.federal.form8615?.applies).toBe(true);
    expect(withOverride.federal.form6251?.exemptionCents).toBe(600_000 + 955_000);

    const withZeroOverride = calculateReturn(reproDraft(2025, { wagesCents: 500_000, earnedIncomeOverrideCents: 0 }));
    expect(withZeroOverride.federal.form6251?.exemptionCents).toBe(955_000);
  });

  it("caps Line 5 at the lesser of phased-out regular exemption and IRC 59(j) cap for high-AMTI returns", () => {
    for (const year of YEARS) {
      const table = IRS_SINGLE_AMT_TABLE[year];
      const highIsoCents = table.phaseoutThresholdCents + 25_000_000;
      const draft = reproDraft(year, { interestCents: 500_000, wagesCents: 2_000_000, isoBargainElementCents: highIsoCents });
      const result = calculateReturn(draft);
      expect(result.invariants).toEqual([]);
      const form = result.federal.form6251;
      expect(form === undefined).toBe(false);
      if (!form) throw new Error("Expected Form 6251 for high-AMTI return");
      const expected = irsLine5WorksheetOracle(year, "cents", form.amtiCents, true, 2_000_000);
      expect(expected.regularExemptionCents).toBeLessThan(expected.kiddieCapCents ?? 0);
      expect(form.exemptionCents).toBe(expected.exemptionCents);
      expect(form.exemptionCents).toBe(expected.regularExemptionCents);
    }
  });

  it("preserves full regular AMT exemption when form8615.applies is false or form8615 is absent", () => {
    for (const year of YEARS) {
      const belowThreshold = calculateReturn(reproDraft(year, { interestCents: 150_000, isoBargainElementCents: 3_000_000 }));
      expect(belowThreshold.federal.form8615?.applies).toBe(false);
      expect(belowThreshold.federal.form6251?.exemptionCents).toBe(IRS_SINGLE_AMT_TABLE[year].regularExemptionCents);
      expect(belowThreshold.federal.amtCents).toBe(0);

      const absent = calculateReturn(
        reproDraft(year, { interestCents: 500_000, isoBargainElementCents: 3_000_000, includeForm8615: false }),
      );
      expect(absent.federal.form8615).toBeUndefined();
      expect(absent.federal.form6251?.exemptionCents).toBe(IRS_SINGLE_AMT_TABLE[year].regularExemptionCents);
      expect(absent.federal.amtCents).toBe(0);
    }
  });

  it("Property: matches independent IRS Line 5 Exemption Worksheet oracle across 2022-2026 and both rounding modes", () => {
    runProperty({
      name: "form-6251-kiddie-tax-line5-oracle",
      runs: 150,
      baseSeed: 0x5900_6251,
      generate: (rng) => ({
        year: rng.pick(YEARS),
        mode: rng.pick(MODES),
        interestCents: rng.pick([100_000, 400_000, rng.int(300_000, 6_000_000)]),
        wagesCents: rng.pick([0, rng.int(100_000, 5_000_000), rng.int(5_000_000, 12_000_000)]),
        isoBargainElementCents: rng.pick([0, rng.int(500_000, 6_000_000), rng.int(50_000_000, 90_000_000)]),
        useOverride: rng.bool(),
        overrideCents: rng.int(0, 4_000_000),
      }),
      check: ({ year, mode, interestCents, wagesCents, isoBargainElementCents, useOverride, overrideCents }) => {
        const draft = reproDraft(year, {
          roundingMode: mode,
          interestCents,
          wagesCents,
          isoBargainElementCents,
          ...(useOverride ? { earnedIncomeOverrideCents: overrideCents } : {}),
        });
        const parsed = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(draft);
        expect(result.invariants).toEqual([]);

        const applies = result.federal.form8615?.applies === true;
        const resolvedEarned = useOverride ? overrideCents : roundLine(wagesCents, mode);
        const form = result.federal.form6251;
        if (!form) {
          expect(result.federal.amtCents).toBe(0);
          expect(isoBargainElementCents).toBe(0);
          return;
        }

        const expected = irsLine5WorksheetOracle(year, mode, form.amtiCents, applies, resolvedEarned);
        expect(form.exemptionCents).toBe(expected.exemptionCents);
        expect(form.amtTaxableExcessCents).toBe(Math.max(0, form.amtiCents - expected.exemptionCents));
        expect(form.tentativeMinimumTaxCents).toBe(irsOrdinaryTmtOracle(year, mode, form.amtTaxableExcessCents));
        expect(result.federal.amtCents).toBe(Math.max(0, form.tentativeMinimumTaxCents - result.federal.incomeTaxCents));

        const mapped = mapForm6251Fields(parsed, result);
        expect(mapped.divergence).toBeUndefined();
        expect(mapped.text[FORM_6251_FIELDS.line5Exemption]).toBe(formatIrsDollarString(expected.exemptionCents, mode));
        const issues: Parameters<typeof reconcileSupportingForms>[2] = [];
        reconcileSupportingForms(result, { f6251: mapped }, issues, parsed);
        expect(issues).toEqual([]);

        const readiness = familyFilingReadiness(parsed, result);
        const hasSchedule2Step = readiness.manualSteps.some((s) => s.code === "SCHEDULE_2_LINE_17");
        if (result.federal.amtCents > 0) {
          expect(result.warnings.some((w) => w.code === "AMT_FORM_6251_TRIGGERED")).toBe(true);
          expect(hasSchedule2Step).toBe(true);
        } else {
          expect(result.warnings.some((w) => w.code === "AMT_FORM_6251_TRIGGERED")).toBe(false);
          expect(hasSchedule2Step).toBe(false);
        }
      },
    });
  });
});
