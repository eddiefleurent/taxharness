import { d } from "../../core/index.js";
import type { FilingStatus } from "../../core/schemas.js";

const NYC_SCHOOL_PART_YEAR_DOLLARS: Record<"single" | "joint", readonly number[]> = {
  single: [5, 10, 16, 21, 26, 31, 36, 42, 47, 52, 57, 63],
  joint: [10, 21, 31, 42, 52, 63, 73, 83, 94, 104, 115, 125],
};

export const NYC_HOUSEHOLD_SINGLE_BANDS: readonly (readonly [number, number])[] = [
  [10_000, 15],
  [12_500, 10],
];

export const NYC_HOUSEHOLD_FAMILY_BANDS: readonly (readonly [number, number])[] = [
  [15_000, 30],
  [17_500, 25],
  [20_000, 15],
  [22_500, 10],
];

export function nycSchoolPartYearFixedCents(status: FilingStatus, months: number): number {
  if (months <= 0) return 0;
  const table = NYC_SCHOOL_PART_YEAR_DOLLARS[status === "mfj" ? "joint" : "single"];
  return d(table[Math.min(12, months) - 1] ?? 0);
}
