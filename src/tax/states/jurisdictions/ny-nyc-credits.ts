import type { EngineWarning } from "../../core/engine-warning.js";
import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { mulRateHalfUp, sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput } from "../../core/schemas.js";
import { dependentCount, exemptionCount } from "../brackets.js";
import type { StateFederalContext } from "../types.js";
import { NYC_HOUSEHOLD_FAMILY_BANDS, NYC_HOUSEHOLD_SINGLE_BANDS } from "./ny-local-tables.js";
import type { NySchedule } from "./ny-rate-schedule.js";

export const NY_HOUSEHOLD_TABLE: Record<FilingStatus, "single" | "family" | "mfs"> = {
  single: "single",
  mfj: "family",
  hoh: "family",
  mfs: "mfs",
};
const NYC_SCHOOL_FIXED_DOLLARS: Record<FilingStatus, number> = { single: 63, hoh: 63, mfs: 63, mfj: 125 };
const NYC_SCHOOL_RATE_REDUCTION_PARAMS: Record<NySchedule, { thresholdDollars: number; baseDollars: number }> = {
  single: { thresholdDollars: 12_000, baseDollars: 21 },
  mfj: { thresholdDollars: 21_600, baseDollars: 37 },
  hoh: { thresholdDollars: 14_400, baseDollars: 25 },
};

export function nycHouseholdCreditCents(input: TaxReturnInput, fedAgiCents: number): number {
  if (input.primaryClaimable === true) return 0;
  const table = NY_HOUSEHOLD_TABLE[input.filingStatus];
  if (table === "mfs") return 0;
  if (table === "single") {
    for (const [maxDollars, creditDollars] of NYC_HOUSEHOLD_SINGLE_BANDS) {
      if (fedAgiCents <= d(maxDollars)) return d(creditDollars);
    }
    return 0;
  }
  const exemptions = Math.max(1, exemptionCount(input));
  for (const [maxDollars, perPersonDollars] of NYC_HOUSEHOLD_FAMILY_BANDS) {
    if (fedAgiCents <= d(maxDollars)) return d(exemptions * perPersonDollars);
  }
  return 0;
}

export function nycSchoolTaxCreditsCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  taxableIncomeCents: number,
  schedule: NySchedule,
  math: LineMath,
): { fixedCents: number; rateReductionCents: number } {
  if (input.primaryClaimable === true) return { fixedCents: 0, rateReductionCents: 0 };
  const taxableIraCents = federal.taxableIraDistributionsCents ?? 0;
  const schoolIncomeCents = Math.max(0, sumSafeCents([federal.agiCents, -taxableIraCents]));
  const fixedCents = schoolIncomeCents <= d(250_000) ? d(NYC_SCHOOL_FIXED_DOLLARS[input.filingStatus]) : 0;
  if (schoolIncomeCents > d(500_000) || taxableIncomeCents <= 0 || taxableIncomeCents > d(500_000)) {
    return { fixedCents, rateReductionCents: 0 };
  }
  const { thresholdDollars, baseDollars } = NYC_SCHOOL_RATE_REDUCTION_PARAMS[schedule];
  const thresholdCents = d(thresholdDollars);
  const rateReductionCents =
    taxableIncomeCents <= thresholdCents
      ? math.applyRationalRate(taxableIncomeCents, 1_710n, 1_000_000n)
      : sumSafeCents([d(baseDollars), math.applyRationalRate(sumSafeCents([taxableIncomeCents, -thresholdCents]), 2_280n, 1_000_000n)]);
  return { fixedCents, rateReductionCents };
}

const NYC_EITC_BANDS: readonly { fromDollars: number; toDollars: number; startTenThousandths: number }[] = [
  { fromDollars: 5_000, toDollars: 7_500, startTenThousandths: 3_000 },
  { fromDollars: 15_000, toDollars: 17_500, startTenThousandths: 2_500 },
  { fromDollars: 20_000, toDollars: 22_500, startTenThousandths: 2_000 },
  { fromDollars: 40_000, toDollars: 42_500, startTenThousandths: 1_500 },
];

function nycEitcRateTenThousandths(nyAgiCents: number): number {
  let rate = 3_000;
  for (const { fromDollars, toDollars, startTenThousandths } of NYC_EITC_BANDS) {
    if (nyAgiCents < d(fromDollars)) return rate;
    if (nyAgiCents < d(toDollars)) {
      const overCents = sumSafeCents([nyAgiCents, -d(fromDollars - 1)]);
      return startTenThousandths - mulRateHalfUp(overCents, 2, 1_000);
    }
    rate = startTenThousandths - 500;
  }
  return rate;
}

export function nycEitcCents(federalEitcCents: number, nyAgiCents: number, math: LineMath): number {
  if (federalEitcCents <= 0) return 0;
  return math.applyRationalRate(federalEitcCents, BigInt(nycEitcRateTenThousandths(Math.max(0, nyAgiCents))), 10_000n);
}

function dependentAge(input: TaxReturnInput, dep: { age?: number; eicDetails?: { birthYear?: number } }): number | undefined {
  return dep.age ?? (dep.eicDetails?.birthYear === undefined ? undefined : sumSafeCents([input.taxYear, -dep.eicDetails.birthYear]));
}

function nycCareFactorThousandths(federalAgiCents: number): bigint {
  if (federalAgiCents <= d(25_000)) return 750n;
  if (federalAgiCents > d(30_000)) return 0n;
  return BigInt(765 - 30 * Math.ceil((federalAgiCents - d(25_000)) / d(200)));
}

export function nycCdccCents(
  input: TaxReturnInput,
  federalAgiCents: number,
  nysCdccCents: number,
  math: LineMath,
): { cents: number; warning?: EngineWarning } {
  if (nysCdccCents <= 0 || federalAgiCents > d(30_000)) return { cents: 0 };
  const ages = (input.federalDependentCredits?.dependents ?? []).map((dep) => dependentAge(input, dep));
  const under4Count = ages.filter((age) => age !== undefined && age >= 0 && age < 4).length;
  if (under4Count === 0) return { cents: 0 };
  const factor = nycCareFactorThousandths(federalAgiCents);
  const explicitUnder4Cents = input.nyLocalResidency?.nycUnder4CareExpensesCents;
  if (explicitUnder4Cents !== undefined) {
    const totalCareCents = math.line(input.dependentCareExpensesCents ?? 0);
    const under4Cents = Math.min(math.line(explicitUnder4Cents), totalCareCents);
    if (under4Cents <= 0) return { cents: 0 };
    const shareTenThousandths = mulRateHalfUp(under4Cents, 10_000, totalCareCents);
    const attributableCents = math.applyRationalRate(nysCdccCents, BigInt(shareTenThousandths), 10_000n);
    return { cents: math.applyRationalRate(attributableCents, factor, 1_000n) };
  }
  const has4to12 = ages.some((age) => age !== undefined && age >= 4 && age < 13);
  if (!has4to12) return { cents: math.applyRationalRate(nysCdccCents, factor, 1_000n) };
  return {
    cents: 0,
    warning: {
      code: "NY_NYC_CDCC_UNDER4_EXPENSES_REQUIRED",
      message:
        "Enter qualifying child care expenses specifically for children under age 4 to calculate the New York City Child and Dependent Care Credit (Form IT-216).",
    },
  };
}

const ELIMINATION_THRESHOLD_DOLLARS: Record<2025 | 2026, { joint: readonly number[]; other: readonly number[] }> = {
  2025: {
    joint: [36_789, 46_350, 54_545, 61_071, 68_403, 75_204, 91_902],
    other: [31_503, 36_824, 46_512, 53_711, 59_928, 65_712, 74_565, 88_361],
  },
  2026: {
    joint: [37_765, 47_580, 55_992, 62_691, 70_218, 77_199, 94_340],
    other: [32_339, 37_801, 47_746, 55_136, 61_518, 67_455, 76_543, 90_705],
  },
};

export function nycTaxEliminationCreditCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  amounts: { netNycTaxCents: number; refundableCareCreditCents: number; eitcCents: number },
  math: LineMath,
): number {
  if (input.taxYear !== 2025 && input.taxYear !== 2026) return 0;
  const dependents = dependentCount(input);
  if (dependents === 0 || (federal.investmentIncomeCents ?? 0) > d(10_000)) return 0;
  const table = ELIMINATION_THRESHOLD_DOLLARS[input.taxYear][input.filingStatus === "mfj" ? "joint" : "other"];
  const thresholdCents = d(table[Math.min(dependents, table.length) - 1] ?? 0);
  const phaseRangeCents = d(5_000);
  const remainingCents = Math.min(phaseRangeCents, sumSafeCents([phaseRangeCents, thresholdCents, -federal.agiCents]));
  if (remainingCents <= 0) return 0;
  const taxLeftCents = sumSafeCents([amounts.netNycTaxCents, -amounts.refundableCareCreditCents, -amounts.eitcCents]);
  const share = mulRateHalfUp(remainingCents, 10_000, phaseRangeCents);
  return math.applyRationalRate(Math.max(0, taxLeftCents), BigInt(share), 10_000n);
}
