import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxYear } from "../../core/schemas.js";

export type NySchedule = "single" | "mfj" | "hoh";

const NY_BASES_2023: Record<NySchedule, readonly number[]> = {
  single: [0, 340, 484, 600, 4_271, 12_356, 71_413, 449_929, 2_509_929],
  mfj: [0, 686, 976, 1_202, 8_553, 18_252, 143_754, 418_263, 2_478_263],
  hoh: [0, 512, 730, 901, 5_672, 15_371, 107_651, 434_163, 2_494_163],
};

const NY_SCHEDULE_BASE_DOLLARS: Record<TaxYear, Record<NySchedule, readonly number[]>> = {
  2022: {
    single: [0, 340, 484, 600, 4_504, 12_926, 71_984, 450_500, 2_510_500],
    mfj: [0, 686, 976, 1_202, 9_021, 19_124, 144_626, 419_135, 2_479_135],
    hoh: [0, 512, 730, 901, 5_976, 16_079, 108_359, 434_871, 2_494_871],
  },
  2023: NY_BASES_2023,
  2024: NY_BASES_2023,
  2025: NY_BASES_2023,
  2026: {
    single: [0, 332, 473, 586, 4_191, 12_141, 71_198, 449_714, 2_509_714],
    mfj: [0, 669, 953, 1_174, 8_391, 17_928, 143_430, 417_939, 2_477_939],
    hoh: [0, 499, 712, 879, 5_564, 15_101, 107_381, 433_894, 2_493_894],
  },
};

export function nyRateScheduleTaxCents(
  taxableIncomeCents: number,
  taxYear: TaxYear,
  schedule: NySchedule,
  edgesDollars: readonly number[],
  ratesMillionths: readonly number[],
  math: LineMath,
): number {
  const band = edgesDollars.filter((edge) => taxableIncomeCents > d(edge)).length;
  const lowerCents = band === 0 ? 0 : d(edgesDollars[band - 1] ?? 0);
  const baseCents = d(NY_SCHEDULE_BASE_DOLLARS[taxYear][schedule][band] ?? 0);
  const overCents = sumSafeCents([taxableIncomeCents, -lowerCents]);
  return sumSafeCents([baseCents, math.applyRationalRate(overCents, BigInt(ratesMillionths[band] ?? 0), 1_000_000n)]);
}
