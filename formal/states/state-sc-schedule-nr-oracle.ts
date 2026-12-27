import type { FilingStatus, RoundingMode, TaxYear } from "../../src/tax/core/schemas.js";
import type { calculateReturn } from "../../src/tax/engine.js";
import { bigLine, bigRational, bigRoundRatio } from "./state-oracle-math.js";
import { scPublishedTaxCents } from "./state-thresholds.js";

const SC_LINE_46_DOLLARS: Record<Exclude<TaxYear, 2026>, Record<FilingStatus, number>> = {
  2022: { single: 12_950, mfj: 25_900, hoh: 19_400, mfs: 12_950 },
  2023: { single: 13_850, mfj: 27_700, hoh: 20_800, mfs: 13_850 },
  2024: { single: 14_600, mfj: 29_200, hoh: 21_900, mfs: 14_600 },
  2025: { single: 15_000, mfj: 30_000, hoh: 22_500, mfs: 15_000 },
};
const SC_2026_DEDUCTION_DOLLARS: Record<FilingStatus, readonly [number, number, number]> = {
  single: [15_000, 40_000, 55_000], mfs: [15_000, 40_000, 55_000], hoh: [22_500, 60_000, 82_500], mfj: [30_000, 80_000, 110_000],
};

function scScheduleNrLine46Cents(year: TaxYear, status: FilingStatus, agiCents: number): number {
  if (year !== 2026) return SC_LINE_46_DOLLARS[year][status] * 100;
  const [maximum, start, span] = SC_2026_DEDUCTION_DOLLARS[status];
  const over = Math.min(span * 100, Math.max(0, agiCents - start * 100));
  const reduction = (BigInt(over) * BigInt(maximum)) / (BigInt(span) * 1_000n);
  return (maximum - Number(reduction) * 10) * 100;
}

// Schedule NR lines 31, 34, 45 to 48: https://dor.sc.gov/sites/dor/files/forms/SchNRInst_2025.pdf
export function scScheduleNrOracle(params: {
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  mode: RoundingMode;
  residency: "part_year" | "nonresident";
  resident: ReturnType<typeof calculateReturn>;
  treasuryCents: number;
  ratio: { num: bigint; den: bigint };
  sourceCents?: number;
}): { taxable: number; totalTax: number } {
  const { taxYear, filingStatus, mode, residency, resident, treasuryCents, ratio, sourceCents } = params;
  const agiCents = resident.federal.agiCents;
  const partYear = residency === "part_year";
  const columnB = sourceCents !== undefined
    ? Math.max(0, bigLine(sourceCents, mode))
    : bigRational(partYear ? agiCents - treasuryCents : agiCents, ratio.num, ratio.den, mode);
  const percent = columnB <= 0 ? 0n : bigRoundRatio(BigInt(columnB), BigInt(agiCents), 100n, false);
  const federalGainCents = Math.max(0, resident.federal.scheduleD.netLongTermGainLossCents);
  const scGainCents = partYear ? bigRational(federalGainCents, ratio.num, ratio.den, mode) : 0;
  const line47 = bigRational(scScheduleNrLine46Cents(taxYear, filingStatus, agiCents), percent, 100n, mode);
  const taxable = bigLine(Math.max(0, columnB - bigRational(scGainCents, 44n, 100n, mode) - line47), mode);
  return { taxable, totalTax: bigLine(scPublishedTaxCents(taxYear, taxable), mode) };
}
