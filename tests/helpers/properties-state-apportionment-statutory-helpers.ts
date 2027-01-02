import type { FilingStatus, RoundingMode, TaxYear } from "../../src/tax/core/schemas.js";

export const GREAT_LAKES_SOUTHWEST_STATES = ["PA", "OH", "MI", "AZ", "IN", "MN"] as const;
export type GreatLakesSouthwestState = (typeof GREAT_LAKES_SOUTHWEST_STATES)[number];

export const EXPECTED_FORMS: Record<GreatLakesSouthwestState, { part_year: string; nonresident: string }> = {
  PA: { part_year: "PA-40 (Schedule NRH)", nonresident: "PA-40 (Schedule NRH)" },
  OH: { part_year: "Ohio IT 1040 (Schedule IT NRC)", nonresident: "Ohio IT 1040 (Schedule IT NRC)" },
  MI: { part_year: "MI-1040 (Schedule NR)", nonresident: "MI-1040 (Schedule NR)" },
  AZ: { part_year: "Form 140PY", nonresident: "Form 140NR" },
  IN: { part_year: "Form IT-40PNR (Schedule A)", nonresident: "Form IT-40PNR (Schedule A)" },
  MN: { part_year: "Minnesota Form M1 (Schedule M1NR)", nonresident: "Minnesota Form M1 (Schedule M1NR)" },
};

export const RATIO_SCALE: Record<GreatLakesSouthwestState, bigint> = {
  PA: 10_000n,
  OH: 10_000n,
  MI: 10_000n,
  AZ: 1_000n,
  IN: 1_000n,
  MN: 100_000n,
};

export const MI_RATE: Record<TaxYear, bigint> = { 2022: 42_500n, 2023: 40_500n, 2024: 42_500n, 2025: 42_500n, 2026: 42_500n };
export const MI_EX: Record<TaxYear, number> = { 2022: 500_000, 2023: 540_000, 2024: 560_000, 2025: 580_000, 2026: 590_000 };
export const IN_RATE: Record<TaxYear, bigint> = { 2022: 32_300n, 2023: 31_500n, 2024: 30_500n, 2025: 30_000n, 2026: 29_500n };

export const FED_STD_DED: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 1_295_000, mfj: 2_590_000, hoh: 1_940_000, mfs: 1_295_000 },
  2023: { single: 1_385_000, mfj: 2_770_000, hoh: 2_080_000, mfs: 1_385_000 },
  2024: { single: 1_460_000, mfj: 2_920_000, hoh: 2_190_000, mfs: 1_460_000 },
  2025: { single: 1_575_000, mfj: 3_150_000, hoh: 2_362_500, mfs: 1_575_000 },
  2026: { single: 1_610_000, mfj: 3_220_000, hoh: 2_415_000, mfs: 1_610_000 },
};

export const OH_BANDS: Record<TaxYear, readonly (readonly [number, number, number])[]> = {
  2022: [
    [2_605_000, 0, 0],
    [4_610_000, 27_650, 36_069],
    [9_215_000, 32_260, 91_507],
    [11_530_000, 36_880, 240_064],
    [Infinity, 39_900, 325_441],
  ],
  2023: [
    [2_605_000, 0, 0],
    [10_000_000, 27_500, 36_069],
    [11_530_000, 36_880, 239_432],
    [Infinity, 37_500, 295_858],
  ],
  2024: [
    [2_605_000, 0, 0],
    [10_000_000, 27_500, 36_069],
    [Infinity, 35_000, 239_432],
  ],
  2025: [
    [2_605_000, 0, 0],
    [10_000_000, 27_500, 34_200],
    [Infinity, 31_250, 239_432],
  ],
  2026: [
    [2_605_000, 0, 0],
    [Infinity, 27_500, 33_200],
  ],
};

export const MN_EDGES: Record<TaxYear, Record<FilingStatus, readonly number[]>> = {
  2022: {
    single: [2_808_000, 9_223_000, 17_122_000],
    mfj: [4_105_000, 16_306_000, 28_481_000],
    hoh: [3_457_000, 13_889_000, 22_760_000],
    mfs: [2_052_500, 8_153_000, 14_240_500],
  },
  2023: {
    single: [3_007_000, 9_876_000, 18_334_000],
    mfj: [4_395_000, 17_461_000, 30_497_000],
    hoh: [3_701_000, 14_873_000, 24_372_000],
    mfs: [2_197_500, 8_730_500, 15_248_500],
  },
  2024: {
    single: [3_169_000, 10_409_000, 19_324_000],
    mfj: [4_633_000, 18_404_000, 32_145_000],
    hoh: [3_901_000, 15_676_000, 25_688_000],
    mfs: [2_316_500, 9_202_000, 16_072_500],
  },
  2025: {
    single: [3_257_000, 10_699_000, 19_863_000],
    mfj: [4_762_000, 18_918_000, 33_041_000],
    hoh: [4_010_000, 16_113_000, 26_405_000],
    mfs: [2_381_000, 9_459_000, 16_520_500],
  },
  2026: {
    single: [3_331_000, 10_943_000, 20_315_000],
    mfj: [4_870_000, 19_348_000, 33_793_000],
    hoh: [4_101_000, 16_480_000, 27_006_000],
    mfs: [2_435_000, 9_674_000, 16_896_500],
  },
};
export const MN_RATES = [53_500, 68_000, 78_500, 98_500] as const;

export const MN_TABLE_CEILING: Record<TaxYear, number> = {
  2022: 9_000_000,
  2023: 9_000_000,
  2024: 9_000_000,
  2025: 8_680_000,
  2026: 9_000_000,
};

export const MN_SCHEDULE_BASES: Partial<Record<TaxYear, Record<FilingStatus, readonly number[]>>> = {
  2025: {
    single: [0, 174_250, 680_306, 1_399_680],
    mfj: [0, 254_767, 1_217_375, 2_326_031],
    mfs: [0, 127_384, 608_688, 1_163_016],
    hoh: [0, 214_535, 1_037_539, 1_845_461],
  },
  2026: {
    single: [0, 178_209, 695_825, 1_431_527],
    mfj: [0, 260_545, 1_245_049, 2_378_982],
    mfs: [0, 130_273, 622_525, 1_189_491],
    hoh: [0, 219_404, 1_061_176, 1_887_467],
  },
};

export const MN_DED: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 1_290_000, mfj: 2_580_000, hoh: 1_940_000, mfs: 1_290_000 },
  2023: { single: 1_382_500, mfj: 2_765_000, hoh: 2_080_000, mfs: 1_382_500 },
  2024: { single: 1_457_500, mfj: 2_915_000, hoh: 2_190_000, mfs: 1_457_500 },
  2025: { single: 1_495_000, mfj: 2_990_000, hoh: 2_245_000, mfs: 1_495_000 },
  2026: { single: 1_530_000, mfj: 3_060_000, hoh: 2_295_000, mfs: 1_530_000 },
};

export const MN_DED_LIM: Record<TaxYear, { start: number; mfsStart: number; ten?: number; mfsTen?: number; full?: number }> = {
  2022: { start: 20_605_000, mfsStart: 10_302_500 },
  2023: { start: 22_065_000, mfsStart: 11_032_500, ten: 30_497_000, mfsTen: 15_248_500, full: 100_000_000 },
  2024: { start: 23_250_000, mfsStart: 11_625_000, ten: 32_135_000, mfsTen: 16_067_500, full: 105_375_000 },
  2025: { start: 23_895_000, mfsStart: 11_947_500, ten: 33_030_000, mfsTen: 16_515_000, full: 108_315_000 },
  2026: { start: 24_440_000, mfsStart: 12_220_000, ten: 33_780_000, mfsTen: 16_890_000, full: 110_775_000 },
};

export function wage(id: string, state: string, box1WagesCents: number, box17StateWithheldCents = 0) {
  return { id, owner: "primary" as const, employer: "Co", state, box1WagesCents, box2FedWithheldCents: 0, box17StateWithheldCents };
}

export function bigRoundRatio(num: bigint, den: bigint, scale: bigint): bigint {
  if (den <= 0n || num <= 0n) return 0n;
  if (num >= den) return scale;
  return (2n * num * scale + den) / (2n * den);
}

export function bigApply(cents: number, num: bigint, den: bigint, mode: RoundingMode): number {
  const a = BigInt(cents);
  if (a === 0n || num === 0n) return 0;
  if (mode === "wholeDollar") return Number(((a * num + 50n * den) / (100n * den)) * 100n);
  return Number((2n * a * num + den) / (2n * den));
}

export function bigLine(cents: number, mode: RoundingMode): number {
  if (mode === "cents" || cents === 0) return cents;
  const a = BigInt(cents);
  const abs = a < 0n ? -a : a;
  const rounded = ((abs + 50n) / 100n) * 100n;
  return Number(a < 0n && rounded > 0n ? -rounded : rounded);
}

export function bigBrackets(taxableCents: number, edgesCents: readonly number[], rates: readonly number[], mode: RoundingMode): number {
  if (taxableCents <= 0) return 0;
  let lower = 0;
  let total = 0n;
  for (let i = 0; i < rates.length; i++) {
    const upper = i < edgesCents.length ? Math.min(taxableCents, edgesCents[i]!) : taxableCents;
    total += BigInt(upper - lower) * BigInt(rates[i]!);
    if (upper === taxableCents) break;
    lower = upper;
  }
  return mode === "wholeDollar" ? Number(((total + 50_000_000n) / 100_000_000n) * 100n) : Number((total + 500_000n) / 1_000_000n);
}

export function bigPerBracket(taxableCents: number, edgesCents: readonly number[], rates: readonly number[], mode: RoundingMode): number {
  if (taxableCents <= 0) return 0;
  let lower = 0;
  let sumCents = 0;
  for (let i = 0; i < rates.length; i++) {
    const upper = i < edgesCents.length ? Math.min(taxableCents, edgesCents[i]!) : taxableCents;
    const slice = BigInt(upper - lower) * BigInt(rates[i]!);
    sumCents += Number((slice + 500_000n) / 1_000_000n);
    if (upper === taxableCents) break;
    lower = upper;
  }
  return bigLine(sumCents, mode);
}

export function bigMnSchedule(
  taxableCents: number,
  edgesCents: readonly number[],
  rates: readonly number[],
  basesCents: readonly number[],
  mode: RoundingMode,
): number {
  if (taxableCents <= 0) return 0;
  let lower = 0;
  for (let i = 0; i < rates.length; i++) {
    const upper = i < edgesCents.length ? edgesCents[i]! : Infinity;
    if (taxableCents <= upper) {
      const total = BigInt(basesCents[i]!) * 1_000_000n + BigInt(taxableCents - lower) * BigInt(rates[i]!);
      return mode === "wholeDollar" ? Number(((total + 50_000_000n) / 100_000_000n) * 100n) : Number((total + 500_000n) / 1_000_000n);
    }
    lower = upper;
  }
  return 0;
}

export function bigOhTax(taxableCents: number, year: TaxYear, mode: RoundingMode): number {
  const bands = OH_BANDS[year];
  let lower = 0;
  for (let i = 0; i < bands.length; i++) {
    const [upTo, rate, base] = bands[i]!;
    if (taxableCents <= upTo) {
      const inc = bigApply(Math.max(0, taxableCents - lower), BigInt(rate), 1_000_000n, "cents");
      const raw = base + inc;
      const capped = i + 1 < bands.length ? Math.min(raw, bands[i + 1]![2]) : raw;
      return bigLine(capped, mode);
    }
    lower = upTo;
  }
  return 0;
}
