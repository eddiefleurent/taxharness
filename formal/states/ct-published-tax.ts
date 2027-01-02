import type { FilingStatus, RoundingMode, TaxYear } from "../../src/tax/core/schemas.js";
import { bigBrackets, bigCeilDiv, bigRational, bigStepped, type StepSpec } from "./state-oracle-math.js";

const CT_TOPS: Record<FilingStatus, readonly number[]> = {
  single: [1_000_000, 5_000_000, 10_000_000, 20_000_000, 25_000_000, 50_000_000],
  mfs: [1_000_000, 5_000_000, 10_000_000, 20_000_000, 25_000_000, 50_000_000],
  hoh: [1_600_000, 8_000_000, 16_000_000, 32_000_000, 40_000_000, 80_000_000],
  mfj: [2_000_000, 10_000_000, 20_000_000, 40_000_000, 50_000_000, 100_000_000],
};
const CT_RATES_EARLY = [30_000, 50_000, 55_000, 60_000, 65_000, 69_000, 69_900];
const CT_RATES_LATE = [20_000, 45_000, 55_000, 60_000, 65_000, 69_000, 69_900];
const CT_EXEMPTION: Record<FilingStatus, readonly [number, number]> = {
  single: [1_500_000, 3_000_000],
  mfj: [2_400_000, 4_800_000],
  hoh: [1_900_000, 3_800_000],
  mfs: [1_200_000, 2_400_000],
};
const CT_ADD_EARLY: Record<FilingStatus, StepSpec> = {
  single: [56_500, 5_000, 20, 200],
  mfj: [100_500, 5_000, 40, 400],
  mfs: [50_250, 2_500, 20, 200],
  hoh: [78_500, 4_000, 32, 320],
};
const CT_ADD_LATE: Record<FilingStatus, StepSpec> = {
  single: [56_500, 5_000, 25, 250],
  mfj: [100_500, 5_000, 50, 500],
  mfs: [50_250, 2_500, 25, 250],
  hoh: [78_500, 4_000, 40, 400],
};
const CT_RECAPTURE_BASE: Record<FilingStatus, readonly StepSpec[]> = {
  single: [[200_000, 5_000, 90, 2_700], [500_000, 5_000, 50, 450]],
  mfs: [[200_000, 5_000, 90, 2_700], [500_000, 5_000, 50, 450]],
  mfj: [[400_000, 10_000, 180, 5_400], [1_000_000, 10_000, 100, 900]],
  hoh: [[320_000, 8_000, 140, 4_200], [800_000, 8_000, 80, 720]],
};
const CT_RECAPTURE_RATE_CUT: Record<FilingStatus, StepSpec> = {
  single: [105_000, 5_000, 25, 250],
  mfs: [105_000, 5_000, 25, 250],
  mfj: [210_000, 10_000, 50, 500],
  hoh: [168_000, 8_000, 40, 400],
};

const CT_CREDIT_FLAT: Record<FilingStatus, readonly number[]> = {
  single: [
    18_800, 75, 19_300, 70, 19_800, 65, 20_300, 60, 20_800, 55, 21_300, 50, 21_800, 45, 22_300, 40, 25_000, 35, 25_500, 30, 26_000, 25,
    26_500, 20, 31_300, 15, 31_800, 14, 32_300, 13, 32_800, 12, 33_300, 11, 60_000, 10, 60_500, 9, 61_000, 8, 61_500, 7, 62_000, 6, 62_500,
    5, 63_000, 4, 63_500, 3, 64_000, 2, 64_500, 1,
  ],
  mfj: [
    30_000, 75, 30_500, 70, 31_000, 65, 31_500, 60, 32_000, 55, 32_500, 50, 33_000, 45, 33_500, 40, 40_000, 35, 40_500, 30, 41_000, 25,
    41_500, 20, 50_000, 15, 50_500, 14, 51_000, 13, 51_500, 12, 52_000, 11, 96_000, 10, 96_500, 9, 97_000, 8, 97_500, 7, 98_000, 6, 98_500,
    5, 99_000, 4, 99_500, 3, 100_000, 2, 100_500, 1,
  ],
  mfs: [
    15_000, 75, 15_500, 70, 16_000, 65, 16_500, 60, 17_000, 55, 17_500, 50, 18_000, 45, 18_500, 40, 20_000, 35, 20_500, 30, 21_000, 25,
    21_500, 20, 25_000, 15, 25_500, 14, 26_000, 13, 26_500, 12, 27_000, 11, 48_000, 10, 48_500, 9, 49_000, 8, 49_500, 7, 50_000, 6, 50_500,
    5, 51_000, 4, 51_500, 3, 52_000, 2, 52_500, 1,
  ],
  hoh: [
    24_000, 75, 24_500, 70, 25_000, 65, 25_500, 60, 26_000, 55, 26_500, 50, 27_000, 45, 27_500, 40, 34_000, 35, 34_500, 30, 35_000, 25,
    35_500, 20, 44_000, 15, 44_500, 14, 45_000, 13, 45_500, 12, 46_000, 11, 74_000, 10, 74_500, 9, 75_000, 8, 75_500, 7, 76_000, 6, 76_500,
    5, 77_000, 4, 77_500, 3, 78_000, 2, 78_500, 1,
  ],
};

function ctPersonalCreditPct(agiCents: number, filingStatus: FilingStatus): number {
  const flat = CT_CREDIT_FLAT[filingStatus];
  for (let i = 0; i < flat.length; i += 2) {
    const upperDollars = flat[i] ?? 0;
    const pct = flat[i + 1] ?? 0;
    if (agiCents <= upperDollars * 100) return pct;
  }
  return 0;
}

export const CT_2026_TABLE_AUTHORITY =
  "2026 Connecticut Income Tax Tables: https://portal.ct.gov/-/media/drs/forms/2026/income/2026-income-tax-tables.pdf";
export const CT_2026_TABLE_CEILING_CENTS = 10_200_000;

function ctTaxable(agiCents: number, filingStatus: FilingStatus): number {
  const [maxEx, exStart] = CT_EXEMPTION[filingStatus];
  const exDrop = bigCeilDiv(agiCents - exStart, 100_000) * 100_000;
  return Math.max(0, agiCents - Math.max(0, maxEx - exDrop));
}

function ct2026PublishedTaxCents(agiCents: number, filingStatus: FilingStatus): number {
  if (agiCents <= 1_200_000) return 0;
  const rowUpper = Math.ceil(agiCents / 5_000) * 5_000;
  const basis = rowUpper - 2_500;
  const taxable = ctTaxable(basis, filingStatus);
  const upperBounds = CT_TOPS[filingStatus];
  const initial = upperBounds.reduce(
    (tax, edge, index) => {
      const previousRate = CT_RATES_LATE[index];
      const nextRate = CT_RATES_LATE[index + 1];
      if (previousRate === undefined || nextRate === undefined) throw new Error("Missing Connecticut schedule rate");
      return tax + BigInt(Math.max(0, taxable - edge)) * BigInt(nextRate - previousRate);
    },
    BigInt(taxable) * 20_000n,
  );
  const phaseout = bigStepped(basis, CT_ADD_LATE[filingStatus]);
  const afterCredit = (initial + BigInt(phaseout) * 1_000_000n) * BigInt(100 - ctPersonalCreditPct(basis, filingStatus));
  return Number((afterCredit + 5_000_000_000n) / 10_000_000_000n) * 100;
}

export function ct2026TableIncreaseCents(nextAgiCents: number, filingStatus: FilingStatus): number {
  if (nextAgiCents <= 1_200_000 || nextAgiCents > CT_2026_TABLE_CEILING_CENTS + 1 || nextAgiCents % 5_000 !== 1) return 0;
  return oracleCtBaseline(nextAgiCents, 2026, filingStatus, "cents").totalTax
    - ct2026PublishedTaxCents(nextAgiCents - 1, filingStatus);
}

export function ct2026TableCliffs(filingStatus: FilingStatus) {
  const edges: { income: number; maxDropCents: number; rule: string }[] = [];
  for (let lower = 1_200_000; lower <= CT_2026_TABLE_CEILING_CENTS; lower += 5_000) {
    const income = lower + 1;
    const increase = ct2026TableIncreaseCents(income, filingStatus);
    if (increase <= 1) continue;
    const rule = lower === CT_2026_TABLE_CEILING_CENTS ? "Connecticut tax table ceiling transition" : "Connecticut tax table band";
    edges.push({ income, maxDropCents: increase - 1, rule });
  }
  return edges;
}

export function oracleCtBaseline(
  agiCents: number,
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  mode: RoundingMode,
): { taxable: number; totalTax: number } {
  const taxable = ctTaxable(agiCents, filingStatus);
  if (taxYear === 2026 && agiCents <= CT_2026_TABLE_CEILING_CENTS) {
    return { taxable, totalTax: ct2026PublishedTaxCents(agiCents, filingStatus) };
  }
  const inTable = taxYear < 2026 && taxable < 10_200_000;
  const tableIncome = inTable && taxable > 0 ? Math.floor(taxable / 5_000) * 5_000 + 2_500 : taxable;
  const initial = bigBrackets(
    tableIncome,
    CT_TOPS[filingStatus],
    taxYear >= 2024 ? CT_RATES_LATE : CT_RATES_EARLY,
    inTable ? "wholeDollar" : mode,
  );
  const addBack = bigStepped(agiCents, (taxYear >= 2024 ? CT_ADD_LATE : CT_ADD_EARLY)[filingStatus]);
  const recSpecs = taxYear >= 2024
    ? [CT_RECAPTURE_RATE_CUT[filingStatus], ...CT_RECAPTURE_BASE[filingStatus]]
    : CT_RECAPTURE_BASE[filingStatus];
  const recapture = recSpecs.reduce((sum, spec) => sum + bigStepped(agiCents, spec), 0);
  const beforeCredit = initial + addBack + recapture;
  const pct = ctPersonalCreditPct(agiCents, filingStatus);
  const credit = pct > 0 ? bigRational(beforeCredit, BigInt(pct), 100n, mode) : 0;
  return { taxable, totalTax: beforeCredit - credit };
}
