import { d } from "../../core/index.js";
import { mulRateHalfUp, sumSafeCents } from "../../core/money.js";
import type { TaxYear } from "../../core/schemas.js";
import { bracketTable, computeBracketTaxCents, MILLIONTHS, type ProgressiveBracket } from "../brackets.js";

interface ArkansasSchedule {
  lowerBrackets: readonly ProgressiveBracket[];
  lowerLimit: number;
  upperRate: number;
  upperSubtractionCents: number;
  firstAdjustmentDollars: number;
  wideAdjustmentBandMidpoints: readonly number[];
  highIncome: { thresholdDollars: number; baseTaxCents: number };
  regularTableShiftDollars?: number;
}

function regularBrackets(edges: readonly number[], upperRate: number): ProgressiveBracket[] {
  return bracketTable(edges, [0, 20_000, 30_000, 34_000, upperRate]);
}

const SCHEDULES: Record<TaxYear, ArkansasSchedule> = {
  2022: {
    lowerBrackets: regularBrackets([5_099, 10_299, 14_699, 24_299], 49_000),
    lowerLimit: 87_000,
    upperRate: 49_000,
    upperSubtractionCents: 16_720,
    firstAdjustmentDollars: 460,
    wideAdjustmentBandMidpoints: [87_500, 91_000],
    highIncome: { thresholdDollars: 94_000, baseTaxCents: 443_880 },
  },
  2023: {
    lowerBrackets: regularBrackets([5_299, 10_599, 15_099, 24_999], 47_000),
    lowerLimit: 89_600,
    upperRate: 47_000,
    upperSubtractionCents: 15_370,
    firstAdjustmentDollars: 430,
    wideAdjustmentBandMidpoints: [90_100, 91_000, 93_700],
    highIncome: { thresholdDollars: 100_000, baseTaxCents: 454_630 },
  },
  2024: {
    lowerBrackets: regularBrackets([5_499, 10_899, 15_599, 25_699], 39_000),
    lowerLimit: 92_300,
    upperRate: 39_000,
    upperSubtractionCents: 8_740,
    firstAdjustmentDollars: 310,
    wideAdjustmentBandMidpoints: [94_400],
    highIncome: { thresholdDollars: 100_000, baseTaxCents: 381_260 },
  },
  2025: {
    lowerBrackets: regularBrackets([5_599, 11_199, 15_999, 26_399], 39_000),
    lowerLimit: 94_700,
    upperRate: 39_000,
    upperSubtractionCents: 8_930,
    firstAdjustmentDollars: 310,
    wideAdjustmentBandMidpoints: [],
    highIncome: { thresholdDollars: 100_000, baseTaxCents: 380_900 },
    regularTableShiftDollars: 75_001,
  },
  2026: {
    lowerBrackets: regularBrackets([5_599, 11_199, 15_999, 26_399], 37_000),
    lowerLimit: 94_700,
    upperRate: 37_000,
    upperSubtractionCents: 7_990,
    firstAdjustmentDollars: 290,
    wideAdjustmentBandMidpoints: [],
    highIncome: { thresholdDollars: 100_000, baseTaxCents: 362_010 },
    regularTableShiftDollars: 75_001,
  },
};

function upperIncomeTaxCents(taxableCents: number, schedule: ArkansasSchedule): number {
  const { baseTaxCents, thresholdDollars } = schedule.highIncome;
  const excessCents = taxableCents - d(thresholdDollars);
  if (excessCents >= 0) {
    return sumSafeCents([baseTaxCents, mulRateHalfUp(excessCents, schedule.upperRate, MILLIONTHS)]);
  }
  const hundredDollarBands = Math.ceil((taxableCents - d(schedule.lowerLimit)) / d(100));
  const wideBands = schedule.wideAdjustmentBandMidpoints.filter((edge) => taxableCents > d(edge)).length;
  const adjustmentDollars = Math.max(0, schedule.firstAdjustmentDollars - (hundredDollarBands - wideBands - 1) * 10);
  const taxCents = sumSafeCents([
    mulRateHalfUp(taxableCents, schedule.upperRate, MILLIONTHS),
    -schedule.upperSubtractionCents,
    -d(adjustmentDollars),
  ]);
  return Math.min(taxCents, baseTaxCents);
}

export function taxBeforeCreditCents(taxableCents: number, taxYear: TaxYear): number {
  const shiftDollars = SCHEDULES[taxYear].regularTableShiftDollars;
  const dollars = Math.floor(taxableCents / 100);
  if (shiftDollars === undefined || taxableCents <= 0 || dollars > SCHEDULES[taxYear].highIncome.thresholdDollars) {
    return bracketTaxCents(taxableCents, taxYear);
  }
  const bandStartDollars = dollars < shiftDollars ? Math.floor(dollars / 100) * 100 : Math.floor((dollars - 1) / 100) * 100 + 1;
  const midpointTaxCents = bracketTaxCents(d(bandStartDollars + 50), taxYear);
  return Math.floor((midpointTaxCents + 50) / 100) * 100;
}

function bracketTaxCents(taxableCents: number, taxYear: TaxYear): number {
  const schedule = SCHEDULES[taxYear];
  const lowerLimitCents = d(schedule.lowerLimit);
  if (taxableCents > lowerLimitCents) return upperIncomeTaxCents(taxableCents, schedule);
  return Math.min(
    computeBracketTaxCents(taxableCents, schedule.lowerBrackets, "perBracket"),
    upperIncomeTaxCents(lowerLimitCents + 1, schedule),
  );
}
