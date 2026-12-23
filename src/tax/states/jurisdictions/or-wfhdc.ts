import type { EngineWarning } from "../../core/engine-warning.js";
import { d } from "../../core/index.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { isJointSpouseReturn } from "../joint-spouse.js";
import { provisional2026WarningsIf } from "../provisional-params.js";
import type { StateFederalContext } from "../types.js";

const OR_WFHDC_PERCENT: readonly (readonly number[])[] = [
  [10, 8, 5, 5],
  [20, 18, 15, 15],
  [30, 28, 25, 25],
  [40, 38, 35, 35],
  [50, 48, 45, 45],
  [55, 53, 50, 50],
  [60, 58, 55, 55],
  [65, 63, 60, 60],
  [70, 68, 65, 65],
  [75, 73, 70, 70],
  [71, 69, 66, 66],
  [66, 64, 61, 61],
  [61, 59, 56, 56],
  [55, 53, 50, 50],
  [50, 48, 45, 45],
  [47, 45, 42, 42],
  [45, 43, 40, 40],
  [40, 38, 35, 35],
  [35, 33, 30, 30],
  [30, 28, 25, 25],
  [20, 18, 15, 15],
  [10, 8, 5, 5],
  [6, 6, 4, 4],
  [4, 4, 4, 4],
  [0, 0, 0, 0],
];

const OR_WFHDC_UNIT_DOLLARS_2025: readonly number[] = [2_115, 2_665, 3_215, 3_765, 4_315, 4_865, 5_415];

const OR_WFHDC_UNIT_DOLLARS: Record<TaxYear, readonly number[]> = {
  2022: [1_831, 2_303, 2_775, 3_247, 3_719, 4_191, 4_663],
  2023: [1_972, 2_486, 3_000, 3_514, 4_028, 4_542, 5_056],
  2024: [2_044, 2_582, 3_120, 3_658, 4_196, 4_734, 5_272],
  2025: OR_WFHDC_UNIT_DOLLARS_2025,
  2026: OR_WFHDC_UNIT_DOLLARS_2025,
};

function orWfhdcUnitDollars(taxYear: TaxYear): readonly number[] {
  return OR_WFHDC_UNIT_DOLLARS[taxYear];
}

const OR_WFHDC_ROW_MAX_UNITS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15, 16, 20, 21, 22, 23, 24, 25, 26, 28, 30];

function orDependentAgeValue(dependent: { age?: number; eicDetails?: { birthYear?: number } }, taxYear: number): number | undefined {
  const birthYear = dependent.eicDetails?.birthYear;
  return dependent.age ?? (birthYear === undefined ? undefined : taxYear - birthYear);
}

function orWfhdcEarnedLimitCents(input: TaxReturnInput, federal: StateFederalContext): number {
  const earnedByOwner = (["primary", "spouse"] as const).map((owner) =>
    sumSafeCents([
      ...input.w2s.filter((w2) => w2.owner === owner).map((w2) => w2.box1WagesCents),
      owner === "primary" ? (federal.primarySeProfitCents ?? 0) : (federal.spouseSeProfitCents ?? 0),
      -(owner === "primary" ? (federal.primaryDeductibleHalfSeTaxCents ?? 0) : (federal.spouseDeductibleHalfSeTaxCents ?? 0)),
    ]),
  );
  return isJointSpouseReturn(input)
    ? Math.max(0, Math.min(earnedByOwner[0] ?? 0, earnedByOwner[1] ?? 0))
    : Math.max(0, earnedByOwner[0] ?? 0);
}

export function orWfhdcCreditCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  applyRationalRate: (baseCents: number, num: bigint, den: bigint) => number,
): number {
  if (input.filingStatus === "mfs") return 0;
  const dependents = input.federalDependentCredits?.dependents ?? [];
  const qualifyingAges = dependents
    .map((dep) => orDependentAgeValue(dep, input.taxYear))
    .filter((age): age is number => age !== undefined && age >= 0 && age < 13);
  if (qualifyingAges.length === 0) return 0;
  const householdSize = sumSafeCents([1, isJointSpouseReturn(input) ? 1 : 0, dependents.length]);
  if (householdSize < 2) return 0;
  const unitCents = d(orWfhdcUnitDollars(input.taxYear)[Math.min(householdSize, 8) - 2] ?? 0);
  const rowIndex = OR_WFHDC_ROW_MAX_UNITS.findIndex((maxUnits) => federal.agiCents <= unitCents * maxUnits);
  if (rowIndex < 0) return 0;
  const youngestAge = Math.min(...qualifyingAges);
  const columnIndex = youngestAge < 3 ? 0 : youngestAge < 6 ? 1 : youngestAge < 13 ? 2 : 3;
  const percent = OR_WFHDC_PERCENT[rowIndex]?.[columnIndex] ?? 0;
  if (percent <= 0) return 0;
  const earnedLimitCents = orWfhdcEarnedLimitCents(input, federal);
  if (earnedLimitCents <= 0) return 0;
  const expenseCapCents = d(qualifyingAges.length >= 2 ? 24_000 : 12_000);
  const nontaxableBenefitsCents = sumSafeCents([
    input.employerDependentCareBenefitsCents ?? 0,
    ...input.w2s.map((w2) =>
      Math.max(0, sumSafeCents([w2.box10DependentCareBenefitsCents ?? 0, -(w2.dependentCareBenefitsIncludedInBox1Cents ?? 0)])),
    ),
  ]);
  const creditBaseCents = Math.max(
    0,
    sumSafeCents([Math.min(input.dependentCareExpensesCents ?? 0, expenseCapCents, earnedLimitCents), -nontaxableBenefitsCents]),
  );
  return applyRationalRate(creditBaseCents, BigInt(percent), 100n);
}

export function orWfhdcWarnings(input: TaxReturnInput, federal: StateFederalContext, wfhdcCreditCents: number): EngineWarning[] {
  if (input.taxYear !== 2026 || input.filingStatus === "mfs") return [];
  if (wfhdcCreditCents > 0) return provisional2026WarningsIf(input.taxYear, true, "OR_WFHDC_2026_ESTIMATE");
  const dependents = input.federalDependentCredits?.dependents ?? [];
  const hasQualifyingChild = dependents.some((dep) => {
    const age = orDependentAgeValue(dep, input.taxYear);
    return age !== undefined && age >= 0 && age < 13;
  });
  const householdSize = sumSafeCents([1, isJointSpouseReturn(input) ? 1 : 0, dependents.length]);
  if (!hasQualifyingChild || householdSize < 2 || (input.dependentCareExpensesCents ?? 0) <= 0) return [];
  if (orWfhdcEarnedLimitCents(input, federal) <= 0) return [];
  const maxUnitCents = d(orWfhdcUnitDollars(input.taxYear)[Math.min(householdSize, 8) - 2] ?? 0) * 30;
  const nearMaxCents = Math.floor((maxUnitCents * 105) / 100);
  return provisional2026WarningsIf(input.taxYear, federal.agiCents <= nearMaxCents, "OR_WFHDC_2026_ESTIMATE");
}
