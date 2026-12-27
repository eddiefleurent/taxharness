import type { FilingStatus, TaxYear } from "../../src/tax/core/schemas.js";

function roundMillionthsTo(unitCents: number, millionths: number): number {
  const unit = BigInt(unitCents) * 1_000_000n;
  return Number((BigInt(millionths) + unit / 2n) / unit) * unitCents;
}

const NY_PUBLISHED_SCHEDULE: Record<FilingStatus, "single" | "mfj" | "hoh"> = {
  single: "single", mfs: "single", mfj: "mfj", hoh: "hoh",
};
const NY_PUBLISHED_BOUNDS: Record<"single" | "mfj" | "hoh", readonly number[]> = {
  single: [850_000, 1_170_000, 1_390_000, 8_065_000, 21_540_000, 107_755_000, 500_000_000, 2_500_000_000],
  mfj: [1_715_000, 2_360_000, 2_790_000, 16_155_000, 32_320_000, 215_535_000, 500_000_000, 2_500_000_000],
  hoh: [1_280_000, 1_765_000, 2_090_000, 10_765_000, 26_930_000, 161_645_000, 500_000_000, 2_500_000_000],
};
const NY_PUBLISHED_RATES: Record<TaxYear, readonly number[]> = {
  2022: [40_000, 45_000, 52_500, 58_500, 62_500, 68_500, 96_500, 103_000, 109_000],
  2023: [40_000, 45_000, 52_500, 55_000, 60_000, 68_500, 96_500, 103_000, 109_000],
  2024: [40_000, 45_000, 52_500, 55_000, 60_000, 68_500, 96_500, 103_000, 109_000],
  2025: [40_000, 45_000, 52_500, 55_000, 60_000, 68_500, 96_500, 103_000, 109_000],
  2026: [39_000, 44_000, 51_500, 54_000, 59_000, 68_500, 96_500, 103_000, 109_000],
};
const NY_PUBLISHED_BASES: Record<TaxYear, Record<"single" | "mfj" | "hoh", readonly number[]>> = {
  2022: { single: [0, 34_000, 48_400, 60_000], mfj: [0, 68_600, 97_625, 120_200], hoh: [0, 51_200, 73_000, 90_100] },
  2023: { single: [0, 34_000, 48_400, 60_000], mfj: [0, 68_600, 97_625, 120_200], hoh: [0, 51_200, 73_000, 90_100] },
  2024: { single: [0, 34_000, 48_400, 60_000], mfj: [0, 68_600, 97_625, 120_200], hoh: [0, 51_200, 73_000, 90_100] },
  2025: { single: [0, 34_000, 48_400, 60_000], mfj: [0, 68_600, 97_625, 120_200], hoh: [0, 51_200, 73_000, 90_100] },
  2026: { single: [0, 33_200, 47_300, 58_600], mfj: [0, 66_900, 95_300, 117_400], hoh: [0, 49_900, 71_200, 87_900] },
};
const NY_PUBLISHED_UPPER_BASES: Record<TaxYear, Record<"single" | "mfj" | "hoh", readonly number[]>> = {
  2022: { single: [4_504, 12_926, 71_984, 450_500, 2_510_500], mfj: [9_021, 19_124, 144_626, 419_135, 2_479_135], hoh: [5_976, 16_079, 108_359, 434_871, 2_494_871] },
  2023: { single: [4_271, 12_356, 71_413, 449_929, 2_509_929], mfj: [8_553, 18_252, 143_754, 418_263, 2_478_263], hoh: [5_672, 15_371, 107_651, 434_163, 2_494_163] },
  2024: { single: [4_271, 12_356, 71_413, 449_929, 2_509_929], mfj: [8_553, 18_252, 143_754, 418_263, 2_478_263], hoh: [5_672, 15_371, 107_651, 434_163, 2_494_163] },
  2025: { single: [4_271, 12_356, 71_413, 449_929, 2_509_929], mfj: [8_553, 18_252, 143_754, 418_263, 2_478_263], hoh: [5_672, 15_371, 107_651, 434_163, 2_494_163] },
  2026: { single: [4_191, 12_141, 71_198, 449_714, 2_509_714], mfj: [8_391, 17_928, 143_430, 417_939, 2_477_939], hoh: [5_564, 15_101, 107_381, 433_894, 2_493_894] },
};

function nyScheduleTaxCents(taxYear: TaxYear, schedule: "single" | "mfj" | "hoh", taxableCents: number): number {
  const bounds = NY_PUBLISHED_BOUNDS[schedule];
  const lowerBases = NY_PUBLISHED_BASES[taxYear][schedule].map((base) => base - (base % 100));
  const bases = [...lowerBases, ...NY_PUBLISHED_UPPER_BASES[taxYear][schedule].map((dollars) => dollars * 100)];
  const upper = bounds.findIndex((bound) => taxableCents <= bound);
  const band = upper < 0 ? bounds.length : upper;
  const lower = band === 0 ? 0 : bounds[band - 1];
  const base = bases[band];
  const rate = NY_PUBLISHED_RATES[taxYear][band];
  if (lower === undefined || base === undefined || rate === undefined) throw new Error(`Missing NY schedule band ${band}`);
  return roundMillionthsTo(1, base * 1_000_000 + (taxableCents - lower) * rate);
}

export function nyBandStartCents(taxableCents: number): number {
  if (taxableCents <= 0 || taxableCents >= 6_500_000) return taxableCents;
  if (taxableCents < 1_300) return 0;
  if (taxableCents < 2_500) return 1_300;
  if (taxableCents < 5_000) return 2_500;
  return taxableCents - (taxableCents % 5_000);
}

function nyMidpointCents(taxableCents: number): number {
  if (taxableCents <= 0) return 0;
  if (taxableCents < 1_300) return 650;
  if (taxableCents < 2_500) return 1_900;
  if (taxableCents < 5_000) return 3_750;
  return taxableCents - (taxableCents % 5_000) + 2_500;
}

export function nyPublishedTaxCents(taxYear: TaxYear, filingStatus: FilingStatus, taxableCents: number): number {
  const schedule = NY_PUBLISHED_SCHEDULE[filingStatus];
  const bounds = NY_PUBLISHED_BOUNDS[schedule];
  const rates = NY_PUBLISHED_RATES[taxYear];
  if (taxableCents >= 6_500_000) return nyScheduleTaxCents(taxYear, schedule, taxableCents);
  const midpointCents = nyMidpointCents(taxableCents);
  const lowersCents = [0, ...bounds.slice(0, 3)];
  let segment = 0;
  for (const [index, lowerCents] of lowersCents.entries()) {
    if (midpointCents >= lowerCents) segment = index;
  }
  const baseCents = NY_PUBLISHED_BASES[taxYear][schedule][segment];
  const lowerCents = lowersCents[segment];
  const rate = rates[segment];
  if (baseCents === undefined || lowerCents === undefined || rate === undefined) {
    throw new Error(`Missing NY published tax segment ${segment}`);
  }
  const millionths = baseCents * 1_000_000 + (midpointCents - lowerCents) * rate;
  return roundMillionthsTo(100, millionths);
}
