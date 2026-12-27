import { d, taxTableBandMidpointCents } from "../../core/index.js";
import { mulRateHalfUp, roundToWholeDollarsCents, sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxYear } from "../../core/schemas.js";
import { bracketTable, computeBracketTaxCents, MILLIONTHS, type ProgressiveBracket } from "../brackets.js";

const HISTORICAL_SCHEDULES: Record<
  Exclude<TaxYear, 2026>,
  { brackets: readonly ProgressiveBracket[]; topThresholdCents: number; topRate: number; topSubtractionCents: number }
> = {
  2022: { brackets: bracketTable([3_200], [0, 30_000]), topThresholdCents: d(16_040), topRate: 65_000, topSubtractionCents: d(658) },
  2023: { brackets: bracketTable([3_330], [0, 30_000]), topThresholdCents: d(16_680), topRate: 64_000, topSubtractionCents: d(670) },
  2024: { brackets: bracketTable([3_460], [0, 30_000]), topThresholdCents: d(17_330), topRate: 62_000, topSubtractionCents: d(659) },
  2025: { brackets: bracketTable([3_560], [0, 30_000]), topThresholdCents: d(17_830), topRate: 60_000, topSubtractionCents: d(642) },
};

const BRACKETS_2026 = bracketTable([30_000], [19_900, 52_100]);
const SC_TAX_TABLE_BANDS = {
  firstBandWidthCents: d(50),
  firstBandCeilingCents: d(7_000),
  bandWidthCents: d(100),
  tableCeilingCents: d(100_000),
};

const DEDUCTIONS_2026 = {
  single: { maximum: 15_000, start: 40_000, end: 95_000 },
  mfs: { maximum: 15_000, start: 40_000, end: 95_000 },
  hoh: { maximum: 22_500, start: 60_000, end: 142_500 },
  mfj: { maximum: 30_000, start: 80_000, end: 190_000 },
};

export function incomeAdjustedDeductionCents(agiCents: number, filingStatus: FilingStatus): number {
  const { maximum, start, end } = DEDUCTIONS_2026[filingStatus];
  if (agiCents <= d(start)) return d(maximum);
  if (agiCents >= d(end)) return 0;
  const excessCents = BigInt(agiCents - d(start));
  const reductionTens = (excessCents * BigInt(maximum / 10)) / BigInt(d(end - start));
  return d(maximum) - Number(reductionTens) * d(10);
}

export function scIncomeTaxCents(taxableIncomeCents: number, year: TaxYear): number {
  const inTable = taxableIncomeCents < SC_TAX_TABLE_BANDS.tableCeilingCents;
  const incomeCents = taxTableBandMidpointCents(taxableIncomeCents, SC_TAX_TABLE_BANDS);
  if (year === 2026) return computeBracketTaxCents(incomeCents, BRACKETS_2026, inTable ? "wholeDollar" : "cents");

  const { brackets, topThresholdCents, topRate, topSubtractionCents } = HISTORICAL_SCHEDULES[year];
  const taxCents =
    incomeCents > topThresholdCents
      ? sumSafeCents([mulRateHalfUp(incomeCents, topRate, MILLIONTHS), -topSubtractionCents])
      : computeBracketTaxCents(incomeCents, brackets, "cents");
  if (!inTable) return taxCents;
  if (year === 2024 && taxCents % d(2) === 50) return sumSafeCents([taxCents, -50]);
  return roundToWholeDollarsCents(taxCents);
}
