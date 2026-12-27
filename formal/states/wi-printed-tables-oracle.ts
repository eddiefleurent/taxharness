import type { FilingStatus, TaxYear } from "../../src/tax/core/schemas.js";

export const WI_TABLE_AUTHORITY =
  "Wisconsin Form 1 instructions, Standard Deduction Table and Tax Table (https://www.revenue.wi.gov/TaxForms2025/2025-Form1-inst.pdf)";

type Column = "single" | "mfj" | "mfs" | "hoh";
const YEARS = [2022, 2023, 2024, 2025, 2026] as const;

const MAXIMUM: Record<Column, readonly number[]> = {
  single: [11_790, 12_760, 13_230, 13_560, 13_960],
  mfj: [21_820, 23_620, 24_490, 25_110, 25_840],
  mfs: [10_370, 11_220, 11_630, 11_930, 12_280],
  hoh: [15_230, 16_480, 17_090, 17_520, 18_030],
};
const FULL_UP_TO: Record<Column, readonly number[]> = {
  single: [16_990, 18_400, 19_070, 19_550, 20_120],
  mfj: [24_520, 26_550, 27_520, 28_210, 29_040],
  mfs: [11_640, 12_600, 13_060, 13_390, 13_780],
  hoh: [16_990, 18_400, 19_070, 19_550, 20_120],
};
const LOSS_PER_100K: Record<Column, number> = { single: 12_000, mfj: 19_778, mfs: 19_778, hoh: 22_515 };
const SEPARATE_FIRST_REDUCED_ROW: readonly (number | undefined)[] = [undefined, 12_599, undefined, 13_390, 13_779];

const EDGES: Record<Exclude<Column, "hoh">, readonly (readonly [number, number, number])[]> = {
  single: [[12_760, 25_520, 280_950], [13_810, 27_630, 304_170], [14_320, 28_640, 315_310], [14_680, 50_480, 323_290], [15_110, 51_950, 332_720]],
  mfj: [[17_010, 34_030, 374_600], [18_420, 36_840, 405_550], [19_090, 38_190, 420_420], [19_580, 67_300, 431_060], [20_150, 69_260, 443_630]],
  mfs: [[8_510, 17_010, 187_300], [9_210, 18_420, 202_780], [9_550, 19_090, 210_210], [9_790, 33_650, 215_530], [10_080, 34_630, 221_820]],
};

const halfUp = (num: bigint, den: bigint): bigint => (2n * num + den) / (2n * den);

const goneAtDollars = (column: "mfj", index: number): number =>
  (FULL_UP_TO[column][index] ?? 0) + Number(halfUp(BigInt(MAXIMUM[column][index] ?? 0) * 100_000n, BigInt(LOSS_PER_100K[column])));

function reducedDollars(column: Column, index: number, doubledMidpoint: number): number {
  const maximum = MAXIMUM[column][index] ?? 0;
  const doubledExcess = doubledMidpoint - 2 * (FULL_UP_TO[column][index] ?? 0);
  if (doubledExcess <= 0) return maximum;
  const left = BigInt(maximum) * 200_000n - BigInt(doubledExcess) * BigInt(LOSS_PER_100K[column]);
  return left <= 0n ? 0 : Number(halfUp(left, 200_000n));
}

export function wiPublishedDeductionCents(taxYear: TaxYear, status: FilingStatus, incomeCents: number): number {
  const index = YEARS.indexOf(taxYear);
  const row = Math.floor(Math.max(0, incomeCents) / 50_000) * 500;
  const midpoint = 2 * row + 500;
  if (status === "single") return reducedDollars("single", index, midpoint) * 100;
  if (status === "hoh") return Math.max(reducedDollars("hoh", index, midpoint), reducedDollars("single", index, midpoint)) * 100;
  if (status === "mfs") {
    const first = SEPARATE_FIRST_REDUCED_ROW[index];
    if (first !== undefined && incomeCents < first * 100) return (MAXIMUM.mfs[index] ?? 0) * 100;
    if (first !== undefined && first > row) return reducedDollars("mfs", index, first + row + 500) * 100;
    return reducedDollars("mfs", index, midpoint) * 100;
  }
  const goneAt = goneAtDollars("mfj", index);
  if (incomeCents >= goneAt * 100) return 0;
  return reducedDollars("mfj", index, goneAt < row + 500 ? row + goneAt : midpoint) * 100;
}

export function wiPublishedTaxCents(taxYear: TaxYear, status: FilingStatus, taxableCents: number): number {
  if (taxableCents < 2_000) return 0;
  if (taxableCents < 4_000) return 100;
  if (taxableCents < 10_000) return 200;
  const index = YEARS.indexOf(taxYear);
  const [first, second, third] = EDGES[status === "hoh" ? "single" : status][index] ?? [0, 0, 0];
  const rates = taxYear === 2022 ? [354n, 465n, 530n, 765n] : [350n, 440n, 530n, 765n];
  const inTable = taxableCents < 10_000_000;
  const base = BigInt(inTable ? Math.floor(taxableCents / 10_000) * 10_000 + 5_000 : taxableCents);
  const tops = [first, second, third].map((edge) => BigInt(edge) * 100n);
  const slices = rates.map((rate, bracket) => {
    const low = tops[bracket - 1] ?? 0n;
    const high = tops[bracket] ?? base;
    const width = (base < high ? base : high) - low;
    return width > 0n ? width * rate : 0n;
  });
  if (inTable) return Number(halfUp(slices.reduce((sum, slice) => sum + slice, 0n), 1_000_000n)) * 100;
  return slices.reduce((sum, slice) => sum + Number(halfUp(slice, 10_000n)), 0);
}

export function wiDeductionRowStartsCents(taxYear: TaxYear, status: FilingStatus): number[] {
  const rowStarts = new Set(Array.from({ length: 400 }, (_, row) => row * 50_000));
  const index = YEARS.indexOf(taxYear);
  if (status === "mfs") rowStarts.add((SEPARATE_FIRST_REDUCED_ROW[index] ?? 0) * 100);
  if (status === "mfj") rowStarts.add(goneAtDollars("mfj", index) * 100);
  return [...rowStarts]
    .filter((start) => start > 0 && wiPublishedDeductionCents(taxYear, status, start) < wiPublishedDeductionCents(taxYear, status, start - 1))
    .sort((left, right) => left - right);
}
