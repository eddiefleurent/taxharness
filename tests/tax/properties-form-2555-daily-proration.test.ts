import { describe, expect, it } from "vitest";
import { calculateScheduleDTaxWorksheet } from "../../src/tax/brackets.js";
import {
  resolveForm2555MagiContext,
  resolveForm2555NiitMagi,
  resolveTerritoryExclusionMagiContext,
} from "../../src/tax/core/form-2555-magi.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import type { FilingStatus, RoundingMode, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { foreignEarnedIncomeTax, form2555PersonResult } from "../../src/tax/form-2555.js";
import { ROUNDING_MODES, runProperty } from "../helpers/property-harness.js";

const YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const STATUSES: readonly FilingStatus[] = ["single", "mfj", "mfs", "hoh"];

interface IrsYearHousingSchedule {
  daysInYear: number;
  maxFeieDollars: number;
  fullYearBaseCents: number;
  fullYearLimitCents: number;
  printedDailyBaseCents: number;
  printedDailyLimitCents: number;
  maxBaseDriftCents: number;
  maxLimitDriftCents: number;
}

const IRS_FORM_2555_DAILY_SCHEDULE: Record<TaxYear, IrsYearHousingSchedule> = {
  2022: {
    daysInYear: 365,
    maxFeieDollars: 112_000,
    fullYearBaseCents: 1_792_000,
    fullYearLimitCents: 3_360_000,
    printedDailyBaseCents: 4_910,
    printedDailyLimitCents: 9_205,
    maxBaseDriftCents: 150,
    maxLimitDriftCents: 175,
  },
  2023: {
    daysInYear: 365,
    maxFeieDollars: 120_000,
    fullYearBaseCents: 1_920_000,
    fullYearLimitCents: 3_600_000,
    printedDailyBaseCents: 5_260,
    printedDailyLimitCents: 9_863,
    maxBaseDriftCents: 100,
    maxLimitDriftCents: 5,
  },
  2024: {
    daysInYear: 366,
    maxFeieDollars: 126_500,
    fullYearBaseCents: 2_024_000,
    fullYearLimitCents: 3_795_000,
    printedDailyBaseCents: 5_530,
    printedDailyLimitCents: 10_369,
    maxBaseDriftCents: 20,
    maxLimitDriftCents: 54,
  },
  2025: {
    daysInYear: 365,
    maxFeieDollars: 130_000,
    fullYearBaseCents: 2_080_000,
    fullYearLimitCents: 3_900_000,
    printedDailyBaseCents: 5_699,
    printedDailyLimitCents: 10_685,
    maxBaseDriftCents: 135,
    maxLimitDriftCents: 25,
  },
  2026: {
    daysInYear: 365,
    maxFeieDollars: 132_900,
    fullYearBaseCents: 2_126_400,
    fullYearLimitCents: 3_987_000,
    printedDailyBaseCents: 5_826,
    printedDailyLimitCents: 10_923,
    maxBaseDriftCents: 90,
    maxLimitDriftCents: 105,
  },
};

function halfUpCents(num: bigint, den: bigint): number {
  return Number((2n * num + den) / (2n * den));
}

function roundLineForMode(cents: number, mode: RoundingMode): number {
  if (mode === "cents") return cents;
  return Math.floor((cents + 50) / 100) * 100;
}

function roundRatForMode(num: bigint, den: bigint, mode: RoundingMode): number {
  if (mode === "cents") return halfUpCents(num, den);
  return Number(((num + 50n * den) / (100n * den)) * 100n);
}

function irsPrintedDailyProrationCents(
  fullYearCents: number,
  dailyRateCents: number,
  days: number,
  daysInYear: number,
  mode: RoundingMode,
): number {
  if (days <= 0) return 0;
  if (days >= daysInYear) return roundLineForMode(fullYearCents, mode);
  return roundLineForMode(dailyRateCents * days, mode);
}

describe("Form 2555 daily-rate proration parity, FEITW Line 2b edges, and territory MAGI stacking", () => {
  it("floors negative FEITW Line 2c (Line 2b > Line 2a) at zero instead of undertaxing below regular tax", () => {
    const params = taxParamsFor(2025, "single", false);
    const regular = calculateScheduleDTaxWorksheet(10_000_000, 0, 0, params, "cents");
    const stackedNegative = foreignEarnedIncomeTax(
      {
        taxableIncomeCents: 10_000_000,
        stackingCents: -2_000_000,
        netCapitalGainCents: 0,
        unrecapturedSection1250GainCents: 0,
        rate28GainCents: 0,
      },
      params,
      "cents",
    );
    expect(stackedNegative).toEqual(regular);
  });

  it("flags conflicting positive Form 2555 disallowed deductions between structured and manual sources", () => {
    const structured = {
      foreignEarnedIncomeExclusionCents: 10_000_000,
      housingExclusionCents: 0,
      deductionsAllocableCents: 200_000,
      housingDeductionCents: 0,
    };
    const manual = { form2555: { foreignEarnedIncomeExclusionCents: 10_000_000, disallowedDeductionsCents: 500_000 } };
    const ctx = resolveForm2555MagiContext(manual, makeLineMath("cents"), structured);
    expect(ctx.hasConflict).toBe(true);
    expect(ctx.disallowedDeductionsCents).toBe(500_000);
    expect(ctx.netExclusionCents).toBe(9_500_000);
    expect(ctx.totalSection911AddBackCents).toBe(9_500_000);
  });

  it("verifies IRS printed daily-rate proration parity vs exact rational proration for Lines 29b & 32 across 2022-2026 leap & non-leap years", () => {
    for (const year of YEARS) {
      const s = IRS_FORM_2555_DAILY_SCHEDULE[year];
      expect(halfUpCents(BigInt(s.fullYearBaseCents), BigInt(s.daysInYear))).toBe(s.printedDailyBaseCents);
      expect(halfUpCents(BigInt(s.fullYearLimitCents), BigInt(s.daysInYear))).toBe(s.printedDailyLimitCents);

      for (const mode of ROUNDING_MODES) {
        const math = makeLineMath(mode);
        const fullYear = form2555PersonResult(
          {
            owner: "primary",
            qualifyingTest: "bona_fide_residence",
            qualifyingDays: s.daysInYear,
            foreignEarnedWagesCents: 20_000_000,
            foreignSelfEmploymentIncomeCents: 0,
            housingExpensesCents: 5_000_000,
            deductionsAllocableToExcludedIncomeCents: 0,
            foreignTaxOnEarnedIncomeCents: 0,
            priorHousingDeductionCarryforwardCents: 0,
            electForeignEarnedIncomeExclusion: true,
            electHousingExclusion: true,
          },
          year,
          math,
        );
        expect(fullYear.housingBaseCents).toBe(s.fullYearBaseCents);
        expect(fullYear.housingLimitCents).toBe(s.fullYearLimitCents);
        expect(fullYear.exclusionLimitCents).toBe(s.maxFeieDollars * 100);
      }
    }

    runProperty({
      name: "form-2555-daily-rate-vs-exact-rational-proration-2022-2026",
      runs: 250,
      baseSeed: 0x2555_2932,
      generate: (rng) => {
        const year = rng.pick(YEARS);
        const mode = rng.pick(ROUNDING_MODES);
        const daysInYear = IRS_FORM_2555_DAILY_SCHEDULE[year].daysInYear;
        const days = rng.pick([0, 1, 90, 183, 330, daysInYear - 1, daysInYear, rng.int(1, daysInYear - 1)]);
        const useHighCost = rng.bool(0.4);
        const highCostLimitCents = useHighCost ? rng.int(40_000, 114_300) * 100 : undefined;
        return { year, mode, days, highCostLimitCents };
      },
      check: ({ year, mode, days, highCostLimitCents }) => {
        const s = IRS_FORM_2555_DAILY_SCHEDULE[year];
        const math = makeLineMath(mode);
        const person = form2555PersonResult(
          {
            owner: "primary",
            qualifyingTest: "bona_fide_residence",
            qualifyingDays: days,
            foreignEarnedWagesCents: 20_000_000,
            foreignSelfEmploymentIncomeCents: 0,
            housingExpensesCents: 12_000_000,
            ...(highCostLimitCents !== undefined && { highCostLocalityLimitCents: highCostLimitCents }),
            deductionsAllocableToExcludedIncomeCents: 0,
            foreignTaxOnEarnedIncomeCents: 0,
            priorHousingDeductionCarryforwardCents: 0,
            electForeignEarnedIncomeExclusion: true,
            electHousingExclusion: true,
          },
          year,
          math,
        );

        const exactBase = roundRatForMode(BigInt(s.fullYearBaseCents) * BigInt(days), BigInt(s.daysInYear), mode);
        const fullLimit = highCostLimitCents ?? s.fullYearLimitCents;
        const exactLimit = roundRatForMode(BigInt(fullLimit) * BigInt(days), BigInt(s.daysInYear), mode);
        expect(person.housingBaseCents).toBe(exactBase);
        expect(person.housingLimitCents).toBe(exactLimit);

        const printedBase = irsPrintedDailyProrationCents(s.fullYearBaseCents, s.printedDailyBaseCents, days, s.daysInYear, mode);
        const dailyLimit =
          highCostLimitCents === undefined ? s.printedDailyLimitCents : halfUpCents(BigInt(highCostLimitCents), BigInt(s.daysInYear));
        const printedLimit = irsPrintedDailyProrationCents(fullLimit, dailyLimit, days, s.daysInYear, mode);

        if (days === 0 || days === s.daysInYear) {
          expect(person.housingBaseCents).toBe(printedBase);
          expect(person.housingLimitCents).toBe(printedLimit);
        } else if (mode === "cents") {
          const halfDayBound = Math.floor((days + 1) / 2);
          expect(Math.abs(person.housingBaseCents - printedBase)).toBeLessThanOrEqual(Math.min(halfDayBound, s.maxBaseDriftCents));
          expect(Math.abs(person.housingLimitCents - printedLimit)).toBeLessThanOrEqual(
            highCostLimitCents === undefined ? Math.min(halfDayBound, s.maxLimitDriftCents) : halfDayBound,
          );
        } else {
          expect(Math.abs(person.housingBaseCents - printedBase)).toBeLessThanOrEqual(200);
          expect(Math.abs(person.housingLimitCents - printedLimit)).toBeLessThanOrEqual(200);
        }
      },
    });
  });

  it("enforces leap-year 366-day denominator on 2024 part-year housing base and limit vs 365-day proration", () => {
    for (const days of [1, 100, 183, 300, 365]) {
      const p2024 = form2555PersonResult(
        {
          owner: "primary",
          qualifyingTest: "bona_fide_residence",
          qualifyingDays: days,
          foreignEarnedWagesCents: 20_000_000,
          foreignSelfEmploymentIncomeCents: 0,
          housingExpensesCents: 5_000_000,
          deductionsAllocableToExcludedIncomeCents: 0,
          foreignTaxOnEarnedIncomeCents: 0,
          priorHousingDeductionCarryforwardCents: 0,
          electForeignEarnedIncomeExclusion: true,
          electHousingExclusion: true,
        },
        2024,
        makeLineMath("cents"),
      );
      const wrong365Base = halfUpCents(2_024_000n * BigInt(days), 365n);
      const wrong365Limit = halfUpCents(3_795_000n * BigInt(days), 365n);
      expect(p2024.housingBaseCents).toBeLessThan(wrong365Base);
      expect(p2024.housingLimitCents).toBeLessThan(wrong365Limit);
      expect(p2024.housingBaseCents).toBe(halfUpCents(2_024_000n * BigInt(days), 366n));
      expect(p2024.housingLimitCents).toBe(halfUpCents(3_795_000n * BigInt(days), 366n));
    }
  });

  it("property: FEITW Line 2b negative/zero Line 2c and negative ordinary-taxable capital-gain excess match independent oracle", () => {
    runProperty({
      name: "form-2555-feitw-line2b-and-negative-ordinary-taxable",
      runs: 200,
      baseSeed: 0x2555_002b,
      generate: (rng) => {
        const year = rng.pick(YEARS);
        const status = rng.pick(STATUSES);
        const mode = rng.pick(ROUNDING_MODES);
        const scenario = rng.pick(["negativeLine2c", "zeroLine2c", "negativeOrdinary", "cappedMixedRates"] as const);
        const taxableIncomeCents = rng.int(5_000, 120_000) * 100 + (mode === "cents" ? rng.int(0, 99) : 0);
        const line2aCents = rng.int(10_000, 130_000) * 100;
        const line2bCents =
          scenario === "negativeLine2c"
            ? line2aCents + rng.int(1, 50_000) * 100
            : scenario === "zeroLine2c"
              ? line2aCents
              : rng.int(0, Math.floor(line2aCents / 200)) * 100;
        const ncgCents =
          scenario === "negativeOrdinary" || scenario === "cappedMixedRates"
            ? taxableIncomeCents + rng.int(1_000, 60_000) * 100
            : rng.int(0, Math.floor(taxableIncomeCents / 100)) * 100;
        const rate28Cents = scenario === "cappedMixedRates" ? rng.int(0, Math.floor(ncgCents / 300)) * 100 : 0;
        const s1250Cents = scenario === "cappedMixedRates" ? rng.int(0, Math.floor((ncgCents - rate28Cents) / 200)) * 100 : 0;
        const line10Cents =
          scenario === "cappedMixedRates"
            ? rate28Cents + s1250Cents + rng.int(0, Math.floor((ncgCents - rate28Cents - s1250Cents) / 100)) * 100
            : ncgCents;
        return { year, status, mode, taxableIncomeCents, line2aCents, line2bCents, ncgCents, s1250Cents, rate28Cents, line10Cents };
      },
      check: (c) => {
        const params = taxParamsFor(c.year, c.status, false);
        const rawLine2c = c.line2aCents - c.line2bCents;
        const effectiveLine2c = Math.max(0, rawLine2c);
        const actual = foreignEarnedIncomeTax(
          {
            taxableIncomeCents: c.taxableIncomeCents,
            stackingCents: rawLine2c,
            netCapitalGainCents: c.ncgCents,
            unrecapturedSection1250GainCents: c.s1250Cents,
            rate28GainCents: c.rate28Cents,
            scheduleDLine10Cents: c.line10Cents,
          },
          params,
          c.mode,
        );
        const regular = calculateScheduleDTaxWorksheet(
          c.taxableIncomeCents,
          c.ncgCents,
          c.s1250Cents,
          params,
          c.mode,
          c.rate28Cents,
          c.line10Cents,
        );

        expect(actual.ordinaryTaxCents + actual.preferentialTaxCents).toBe(actual.incomeTaxCents);
        expect(actual.ordinaryTaxCents).toBeGreaterThanOrEqual(0);
        expect(actual.preferentialTaxCents).toBeGreaterThanOrEqual(0);

        if (effectiveLine2c === 0) {
          expect(actual).toEqual(regular);
        } else {
          const floored = foreignEarnedIncomeTax(
            {
              taxableIncomeCents: c.taxableIncomeCents,
              stackingCents: effectiveLine2c,
              netCapitalGainCents: c.ncgCents,
              unrecapturedSection1250GainCents: c.s1250Cents,
              rate28GainCents: c.rate28Cents,
              scheduleDLine10Cents: c.line10Cents,
            },
            params,
            c.mode,
          );
          expect(actual).toEqual(floored);
          if (c.mode === "cents") {
            expect(actual.incomeTaxCents).toBeGreaterThanOrEqual(regular.incomeTaxCents);
          }
        }
      },
    });
  });

  it("property: Form 2555 + IRC 931/933 territory stacking adds back cleanly across MAGI sites and isolates NIIT MAGI", () => {
    runProperty({
      name: "form-2555-plus-territory-931-933-magi-stacking",
      runs: 120,
      baseSeed: 0x2555_0933,
      generate: (rng) => {
        const year = rng.pick([2025, 2026] as const);
        const status = rng.pick(STATUSES);
        const mode = rng.pick(ROUNDING_MODES);
        const feieWagesCents = rng.int(40_000, 120_000) * 100 + (mode === "cents" ? rng.int(0, 99) : 0);
        const seCents = rng.int(10_000, 60_000) * 100;
        const housingExpensesCents = rng.int(22_000, 38_000) * 100;
        const disallowedCents = rng.int(0, 5_000) * 100;
        const prExcludedCents = rng.int(1_000, 40_000) * 100 + (mode === "cents" ? rng.int(0, 99) : 0);
        const form4563Cents = rng.int(1_000, 30_000) * 100 + (mode === "cents" ? rng.int(0, 99) : 0);
        const interestCents = rng.int(150_000, 260_000) * 100;
        return {
          year,
          status,
          mode,
          feieWagesCents,
          seCents,
          housingExpensesCents,
          disallowedCents,
          prExcludedCents,
          form4563Cents,
          interestCents,
        };
      },
      check: (c) => {
        const draft: TaxReturnInputDraft = {
          taxYear: c.year,
          filingStatus: c.status,
          roundingMode: c.mode,
          state: "none",
          w2s: [{ id: "w1", employer: "Expat Co", owner: "primary", box1WagesCents: c.feieWagesCents, box2FedWithheldCents: 0 }],
          scheduleCNetProfitCents: c.seCents,
          form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: c.interestCents }],
          foreignEarnedIncome: [
            {
              owner: "primary",
              qualifyingTest: "bona_fide_residence",
              qualifyingDays: 365,
              foreignEarnedWagesCents: c.feieWagesCents,
              foreignSelfEmploymentIncomeCents: c.seCents,
              housingExpensesCents: c.housingExpensesCents,
              deductionsAllocableToExcludedIncomeCents: c.disallowedCents,
            },
          ],
          scheduleA: { stateAndLocalTaxesCents: 4_500_000, mortgageInterestCents: 2_000_000 },
          federalDependentCredits: {
            dependents: [],
            puertoRicoExcludedIncomeCents: c.prExcludedCents,
            form4563ExclusionCents: c.form4563Cents,
          },
          studentLoanInterest: { interestPaidCents: 250_000, form1098EReceived: true, disqualified: false },
          form8962: {
            familySize: 1,
            region: "contiguous",
            annual: { enrollmentPremiumsCents: 600_000, slcspCents: 600_000, aptcCents: 200_000 },
          },
        };

        const result = calculateReturn(draft);
        const f = result.federal.form2555;
        expect(f !== undefined).toBe(true);
        const section911AddBack = (f?.netExclusionCents ?? 0) + (f?.housingDeductionCents ?? 0);
        const prLine = roundLineForMode(c.prExcludedCents, c.mode);
        const f4563Line = roundLineForMode(c.form4563Cents, c.mode);
        const territoryAddBack = prLine + f4563Line;

        const territoryCtx = resolveTerritoryExclusionMagiContext(
          { federalDependentCredits: { puertoRicoExcludedIncomeCents: c.prExcludedCents, form4563ExclusionCents: c.form4563Cents } },
          makeLineMath(c.mode),
        );
        expect(territoryCtx.totalTerritoryAddBackCents).toBe(territoryAddBack);
        expect(territoryCtx.hasConflict).toBe(false);

        const niitMagi = resolveForm2555NiitMagi(
          {
            form2555: {
              foreignEarnedIncomeExclusionCents: f?.foreignEarnedIncomeExclusionCents ?? 0,
              foreignHousingExclusionCents: f?.housingExclusionCents ?? 0,
              foreignHousingDeductionCents: f?.housingDeductionCents ?? 0,
              disallowedDeductionsCents: f?.deductionsAllocableCents ?? 0,
            },
          },
          makeLineMath(c.mode),
        );
        expect(niitMagi.netAddBackCents).toBe(f?.netExclusionCents ?? 0);
        expect(result.federal.niitMagiCents).toBe(result.federal.agiCents + (f?.netExclusionCents ?? 0));
        expect(result.federal.scheduleA?.saltMagiCents).toBe(result.federal.agiCents + section911AddBack + territoryAddBack);
        expect(result.federal.individualBreaks?.studentLoanInterest?.magiCents).toBe(
          result.federal.agiCents + section911AddBack + territoryAddBack,
        );
        expect(result.federal.form8962?.householdIncomeCents).toBe(result.federal.agiCents + section911AddBack);
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("property: disallowed deduction conflicts between structured and manual Form 2555 always flag hasConflict in both modes", () => {
    runProperty({
      name: "form-2555-magi-disallowed-deduction-conflict",
      runs: 100,
      baseSeed: 0x2555_c0f1,
      generate: (rng) => {
        const mode = rng.pick(ROUNDING_MODES);
        const feieCents = rng.int(10_000, 130_000) * 100;
        const firstDisallowed = rng.int(1, 5_000) * 100;
        const secondDisallowed = rng.bool(0.5) ? firstDisallowed : firstDisallowed + rng.int(1, 5_000) * 100;
        return { mode, feieCents, firstDisallowed, secondDisallowed };
      },
      check: ({ mode, feieCents, firstDisallowed, secondDisallowed }) => {
        const ctx = resolveForm2555MagiContext(
          { form2555: { foreignEarnedIncomeExclusionCents: feieCents, disallowedDeductionsCents: secondDisallowed } },
          makeLineMath(mode),
          {
            foreignEarnedIncomeExclusionCents: feieCents,
            housingExclusionCents: 0,
            deductionsAllocableCents: firstDisallowed,
            housingDeductionCents: 0,
          },
        );
        expect(ctx.hasConflict).toBe(firstDisallowed !== secondDisallowed);
        expect(ctx.disallowedDeductionsCents).toBe(Math.max(firstDisallowed, secondDisallowed));
        expect(ctx.netExclusionCents).toBe(Math.max(0, feieCents - Math.max(firstDisallowed, secondDisallowed)));
      },
    });
  });
});
