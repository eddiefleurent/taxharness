import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput } from "../../core/schemas.js";
import { applyMillionths, computeBracketTaxCents, computeFlatTaxCents, exemptionCount, type ProgressiveBracket } from "../brackets.js";
import { excludedDependentCareBenefitsCents } from "../dependent-care-benefits.js";
import { dayOfYear, daysInTaxYear, parseIsoDate } from "../move-dates.js";
import { preObbbaDependentCareExclusionLimitCents } from "../pre-obbba-dependent-care.js";
import type { StateFederalContext } from "../types.js";

const HI_CAPITAL_GAIN_RATE = 72_500;
const HI_CDCC_ONE_CAP_CENTS = d(10_000);
const HI_CDCC_TWO_CAP_CENTS = d(20_000);

const HI_FOOD_EXCISE_CEILING_CENTS: Record<FilingStatus, number> = { single: d(40_000), mfj: d(60_000), hoh: d(60_000), mfs: d(60_000) };

const HI_FOOD_EXCISE_TIERS: readonly { belowCents: number; creditDollars: number }[] = [
  { belowCents: d(15_000), creditDollars: 220 },
  { belowCents: d(20_000), creditDollars: 200 },
  { belowCents: d(25_000), creditDollars: 170 },
  { belowCents: d(30_000), creditDollars: 140 },
  { belowCents: d(40_000), creditDollars: 110 },
  { belowCents: d(50_000), creditDollars: 90 },
  { belowCents: d(60_000), creditDollars: 70 },
];

const HI_FOOD_EXCISE_2022 = [
  { belowCents: d(5_000), creditDollars: 110 },
  { belowCents: d(10_000), creditDollars: 100 },
  { belowCents: d(15_000), creditDollars: 85 },
  { belowCents: d(20_000), creditDollars: 70 },
  { belowCents: d(30_000), creditDollars: 55 },
  { belowCents: d(40_000), creditDollars: 45 },
  { belowCents: d(50_000), creditDollars: 35 },
] as const;

const HI_CDCC_TIERS: readonly { maxAgiCents: number; rateMillionths: number }[] = [
  { maxAgiCents: d(25_000), rateMillionths: 250_000 },
  { maxAgiCents: d(30_000), rateMillionths: 240_000 },
  { maxAgiCents: d(35_000), rateMillionths: 230_000 },
  { maxAgiCents: d(40_000), rateMillionths: 220_000 },
  { maxAgiCents: d(45_000), rateMillionths: 210_000 },
  { maxAgiCents: d(50_000), rateMillionths: 200_000 },
  { maxAgiCents: Number.POSITIVE_INFINITY, rateMillionths: 150_000 },
];

const HI_CDCC_MFS_BLOCKED: Partial<Record<FilingStatus, boolean>> = { mfs: true };

const HI_CAPITAL_GAIN_THRESHOLDS_CENTS: Record<FilingStatus, number> = {
  single: d(24_000),
  mfs: d(24_000),
  hoh: d(36_000),
  mfj: d(48_000),
};

export function hiTaxWithCapitalGainCapCents(
  taxableCents: number,
  capitalGainCents: number,
  filingStatus: FilingStatus,
  brackets: readonly ProgressiveBracket[],
): number {
  const capitalGainThresholdCents = HI_CAPITAL_GAIN_THRESHOLDS_CENTS[filingStatus];
  const regularCents = computeBracketTaxCents(taxableCents, brackets, "cents");
  const eligibleGainCents =
    taxableCents > capitalGainThresholdCents && capitalGainCents > 0
      ? Math.min(
          Math.min(taxableCents, capitalGainCents),
          Math.max(0, sumSafeCents([taxableCents, -Math.max(capitalGainThresholdCents, sumSafeCents([taxableCents, -capitalGainCents]))])),
        )
      : 0;
  return eligibleGainCents > 0
    ? Math.min(
        regularCents,
        sumSafeCents([
          computeBracketTaxCents(sumSafeCents([taxableCents, -eligibleGainCents]), brackets, "cents"),
          computeFlatTaxCents(eligibleGainCents, HI_CAPITAL_GAIN_RATE, "cents"),
        ]),
      )
    : regularCents;
}

export function hiFoodExcisePresence(input: TaxReturnInput): { eligible: boolean; needsWarning: boolean } {
  const entry = input.partYearStates?.find((item) => item.state === "HI");
  if (!entry || entry.residency === "full_year") return { eligible: true, needsWarning: false };
  if (entry.residency === "nonresident") return { eligible: false, needsWarning: false };
  let days = entry.residentDays;
  if (days === undefined && entry.startDate && entry.endDate) {
    const start = parseIsoDate(entry.startDate);
    const end = parseIsoDate(entry.endDate);
    const startDoy = dayOfYear(entry.startDate);
    const endDoy = dayOfYear(entry.endDate);
    if (
      start &&
      end &&
      start.year === input.taxYear &&
      end.year === input.taxYear &&
      startDoy !== null &&
      endDoy !== null &&
      endDoy >= startDoy
    ) {
      days = endDoy - startDoy + 1;
    }
  }
  if (days !== undefined) return { eligible: days * 4 > daysInTaxYear(input.taxYear) * 3, needsWarning: false };
  if (entry.residentMonths !== undefined) return { eligible: entry.residentMonths > 9, needsWarning: false };
  return { eligible: false, needsWarning: true };
}

export function hiFoodExciseCreditCents(input: TaxReturnInput, agiCents: number): number {
  const legacy = input.taxYear === 2022;
  const ceiling = legacy ? d(input.filingStatus === "single" ? 30_000 : 50_000) : HI_FOOD_EXCISE_CEILING_CENTS[input.filingStatus];
  if (agiCents >= ceiling) return 0;
  const tier = (legacy ? HI_FOOD_EXCISE_2022 : HI_FOOD_EXCISE_TIERS).find((row) => agiCents < row.belowCents);
  if (!tier) return 0;
  return exemptionCount(input) * d(tier.creditDollars);
}

export function hiCdccQualifyingPersons(input: TaxReturnInput): { count: number; hasDepAges: boolean } {
  const deps = input.federalDependentCredits?.dependents ?? [];
  const hasDepAges = deps.some((dep) => dep.age !== undefined);
  const computedCount = deps.filter((dep) => (dep.age !== undefined && dep.age < 13) || dep.isDisabled === true).length;
  const count = Math.max(computedCount, input.dependentCareQualifyingPersons ?? 0);
  return { count, hasDepAges };
}

export function hiCdccCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  hiAgiCents: number,
  qualifyingPersons: number,
  math: LineMath,
): number {
  const mfsBlocked = (HI_CDCC_MFS_BLOCKED[input.filingStatus] ?? false) && !input.dependentCareMfsException;
  if (mfsBlocked || qualifyingPersons <= 0 || input.dependentCareExpensesCents <= 0) return 0;
  const capCents = qualifyingPersons >= 2 ? HI_CDCC_TWO_CAP_CENTS : HI_CDCC_ONE_CAP_CENTS;
  const earnedLimitCents = federal.form2441EarnedIncomeLimitCents ?? Number.MAX_SAFE_INTEGER;
  const excludedCents = Math.min(
    excludedDependentCareBenefitsCents(input, federal, input.dependentCareExpensesCents, earnedLimitCents, math),
    preObbbaDependentCareExclusionLimitCents(input),
  );
  const reducedCapCents = Math.max(0, sumSafeCents([capCents, -excludedCents]));
  const netExpensesCents = Math.max(0, sumSafeCents([input.dependentCareExpensesCents, -excludedCents]));
  const eligibleCents = Math.min(netExpensesCents, reducedCapCents, earnedLimitCents);
  if (eligibleCents <= 0) return 0;
  const rateMillionths = HI_CDCC_TIERS.find((tier) => hiAgiCents <= tier.maxAgiCents)?.rateMillionths ?? 150_000;
  return applyMillionths(eligibleCents, rateMillionths, math);
}
