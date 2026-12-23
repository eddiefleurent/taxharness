import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import type { StateFederalContext } from "../types.js";

const FATC_UNDER_6 = [3_273, 3_048, 2_823, 2_598, 2_373, 2_148, 1_923, 1_698, 1_473, 1_248, 1_023, 798, 573, 348, 123] as const;
const FATC_6_TO_16 = [2_455, 2_286, 2_117, 1_949, 1_780, 1_611, 1_442, 1_274, 1_105, 936, 767, 598, 430, 261, 92] as const;
const FATC_FIRST_BAND_DOLLARS: Record<FilingStatus, number> = { single: 15_000, hoh: 15_000, mfs: 15_000, mfj: 26_000 };
const FATC_BAND_DOLLARS = 5_000;

const FATC_2024_FIRST: Record<FilingStatus, number> = { single: 15000, hoh: 15000, mfs: 15000, mfj: 25000 };
const FATC_2024_YOUNG = [3200, 2980, 2760, 2540, 2320, 2100, 1880, 1660, 1440, 1220, 1000, 780, 560, 340, 120] as const;
const FATC_2024_OLDER = [2400, 2235, 2070, 1905, 1740, 1575, 1410, 1245, 1080, 915, 750, 585, 420, 255, 90] as const;

const REGULAR_CTC_2022_2023_PCT_BANDS: Record<FilingStatus, readonly (readonly [maxAgiDollars: number, percent: number])[]> = {
  single: [
    [25_000, 60],
    [50_000, 30],
    [75_000, 10],
  ],
  hoh: [
    [25_000, 60],
    [50_000, 30],
    [75_000, 10],
  ],
  mfs: [
    [25_000, 60],
    [50_000, 30],
    [75_000, 10],
  ],
  mfj: [
    [35_000, 60],
    [60_000, 30],
    [85_000, 10],
  ],
};

const REGULAR_CTC_2024_BANDS: Record<FilingStatus, readonly (readonly [maxAgiDollars: number, perChildDollars: number])[]> = {
  single: [
    [25_000, 1_200],
    [50_000, 600],
    [75_000, 200],
  ],
  hoh: [
    [25_000, 1_200],
    [50_000, 600],
    [75_000, 200],
  ],
  mfs: [
    [25_000, 1_200],
    [50_000, 600],
    [75_000, 200],
  ],
  mfj: [
    [35_000, 1_200],
    [60_000, 600],
    [85_000, 200],
  ],
};

const REGULAR_CTC_BANDS: Record<FilingStatus, readonly (readonly [maxAgiDollars: number, perChildDollars: number])[]> = {
  single: [
    [26_000, 1_200],
    [51_000, 600],
    [77_000, 200],
  ],
  hoh: [
    [26_000, 1_200],
    [51_000, 600],
    [77_000, 200],
  ],
  mfs: [
    [26_000, 1_200],
    [51_000, 600],
    [77_000, 200],
  ],
  mfj: [
    [36_000, 1_200],
    [61_000, 600],
    [87_000, 200],
  ],
};

interface CoChildCounts {
  under6: number;
  age6To16: number;
}

function dependentAge(dep: { age?: number; eicDetails?: { birthYear?: number } }, taxYear: TaxYear): number | undefined {
  return dep.age ?? (dep.eicDetails?.birthYear === undefined ? undefined : taxYear - dep.eicDetails.birthYear);
}

export function coChildCounts(input: TaxReturnInput): CoChildCounts {
  let under6 = 0;
  let age6To16 = 0;
  for (const dep of input.federalDependentCredits?.dependents ?? []) {
    if (dep.qualifyingChildUnder17 !== true && dep.eicDetails?.qualifyingForEic !== true) continue;
    const age = dependentAge(dep, input.taxYear);
    if (age !== undefined && age >= 17) continue;
    if (age !== undefined && age < 6) under6 += 1;
    else age6To16 += 1;
  }
  return { under6, age6To16 };
}

function wholeDollarAgi(agiCents: number): number {
  return Math.floor((agiCents + 50) / 100);
}

function fatcPerChildDollars(table: readonly number[], agiDollars: number, filingStatus: FilingStatus): number {
  const first = FATC_FIRST_BAND_DOLLARS[filingStatus];
  const band = agiDollars <= first ? 0 : Math.ceil((agiDollars - first) / FATC_BAND_DOLLARS);
  return table[band] ?? 0;
}

interface CoChildCreditsCents {
  regularCents: number;
  familyAffordabilityCents: number;
}

export function coChildCredits2025Cents(agiCents: number, filingStatus: FilingStatus, counts: CoChildCounts): CoChildCreditsCents {
  const agiDollars = wholeDollarAgi(agiCents);
  const regularPerChild = counts.under6 > 0 ? (REGULAR_CTC_BANDS[filingStatus].find(([max]) => agiDollars <= max)?.[1] ?? 0) : 0;
  const fatcUnder6 = fatcPerChildDollars(FATC_UNDER_6, agiDollars, filingStatus);
  const fatc6To16 = fatcPerChildDollars(FATC_6_TO_16, agiDollars, filingStatus);
  return {
    regularCents: d(regularPerChild * counts.under6),
    familyAffordabilityCents: sumSafeCents([d(fatcUnder6 * counts.under6), d(fatc6To16 * counts.age6To16)]),
  };
}

export function coRegularChildCredit2022To2024Cents(
  input: TaxReturnInput,
  federal: Pick<StateFederalContext, "agiCents" | "underSixCreditBaseCents">,
  filingStatus: FilingStatus,
  counts: CoChildCounts,
  math: LineMath,
): number {
  if (input.taxYear > 2024 || counts.under6 <= 0) return 0;
  const agiDollars = wholeDollarAgi(federal.agiCents);
  if (input.taxYear === 2024) {
    const perChild = REGULAR_CTC_2024_BANDS[filingStatus].find(([max]) => agiDollars <= max)?.[1] ?? 0;
    return d(perChild * counts.under6);
  }
  const percent = REGULAR_CTC_2022_2023_PCT_BANDS[filingStatus].find(([max]) => agiDollars <= max)?.[1] ?? 0;
  if (percent <= 0) return 0;
  return math.applyRationalRate(federal.underSixCreditBaseCents ?? 0, BigInt(percent), 100n);
}

export function coFamilyAffordabilityCreditCents(
  agiCents: number,
  year: TaxYear,
  filingStatus: FilingStatus,
  counts: CoChildCounts,
): number {
  if (year === 2025) return coChildCredits2025Cents(agiCents, filingStatus, counts).familyAffordabilityCents;
  if (year !== 2024 || (counts.under6 <= 0 && counts.age6To16 <= 0)) return 0;
  const band = Math.max(0, Math.ceil((wholeDollarAgi(agiCents) - FATC_2024_FIRST[filingStatus]) / FATC_BAND_DOLLARS));
  return sumSafeCents([d((FATC_2024_YOUNG[band] ?? 0) * counts.under6), d((FATC_2024_OLDER[band] ?? 0) * counts.age6To16)]);
}
