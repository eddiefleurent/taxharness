import type { EngineWarning } from "./core/engine-warning.js";
import { sumSafeCents } from "./core/money.js";
import type { ScheduleK1Detail } from "./core/schemas-k1.js";
import { proRataShares } from "./form-7203.js";

type Owner = "primary" | "spouse";

export interface K1ScheduleSe {
  scheduleSeCents: number;
  derivedFromBoxes: boolean;
  excludedLimitedPartnerCents: number;
  ignoredNonPartnershipCents: number;
}

function gpSplitKnown(k1: ScheduleK1Detail): boolean {
  return k1.guaranteedPaymentsServicesCents > 0 || k1.guaranteedPaymentsCapitalCents > 0;
}

function limitedPartnerSe(k1: ScheduleK1Detail): K1ScheduleSe {
  const services = gpSplitKnown(k1) ? k1.guaranteedPaymentsServicesCents : k1.guaranteedPaymentsCents;
  const reported = k1.selfEmploymentEarningsCents;
  const scheduleSeCents = gpSplitKnown(k1) ? services : Math.min(Math.max(0, reported), services);
  return {
    scheduleSeCents,
    derivedFromBoxes: false,
    excludedLimitedPartnerCents: Math.max(0, sumSafeCents([reported, -scheduleSeCents])),
    ignoredNonPartnershipCents: 0,
  };
}

function generalPartnerSe(k1: ScheduleK1Detail, allowedSection179Cents: number): K1ScheduleSe {
  const reported = k1.selfEmploymentEarningsCents !== 0;
  const derivedFromBoxes = !reported && k1.guaranteedPaymentsCents > 0;
  return {
    scheduleSeCents: reported
      ? sumSafeCents([k1.selfEmploymentEarningsCents, -allowedSection179Cents])
      : derivedFromBoxes
        ? k1.guaranteedPaymentsCents
        : 0,
    derivedFromBoxes,
    excludedLimitedPartnerCents: 0,
    ignoredNonPartnershipCents: 0,
  };
}

export function k1ScheduleSeCents(k1: ScheduleK1Detail, allowedSection179Cents: number): K1ScheduleSe {
  if (k1.form !== "1065")
    return {
      scheduleSeCents: 0,
      derivedFromBoxes: false,
      excludedLimitedPartnerCents: 0,
      ignoredNonPartnershipCents: Math.abs(k1.selfEmploymentEarningsCents),
    };
  return k1.limitedPartner ? limitedPartnerSe(k1) : generalPartnerSe(k1, allowedSection179Cents);
}

export function k1SelfEmploymentWarnings(k1s: readonly ScheduleK1Detail[], results: readonly K1ScheduleSe[]): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  if (results.some((r) => r.ignoredNonPartnershipCents > 0))
    warnings.push({
      code: "PASS_THROUGH_K1_SE_NOT_PARTNERSHIP",
      message:
        "An S corporation or trust K-1 reports self-employment earnings. Only partnership K-1s carry self-employment earnings to Schedule SE, so that amount was left off.",
    });
  if (results.some((r) => r.derivedFromBoxes))
    warnings.push({
      code: "PASS_THROUGH_K1_SE_DERIVED",
      message:
        "A partnership K-1 reports guaranteed payments but leaves box 14 code A blank, so Schedule SE uses the box 4c guaranteed payments. Confirm the amount with the partnership.",
    });
  if (results.some((r) => r.excludedLimitedPartnerCents > 0))
    warnings.push({
      code: "PASS_THROUGH_K1_SE_LIMITED_PARTNER",
      message:
        "A limited partner's K-1 reports more self-employment earnings than its guaranteed payments for services. Under IRC section 1402(a)(13) only those payments go on Schedule SE.",
    });
  if (k1s.some((k1) => k1.limitedPartner && k1.guaranteedPaymentsCents > 0 && !gpSplitKnown(k1) && k1.selfEmploymentEarningsCents === 0))
    warnings.push({
      code: "PASS_THROUGH_K1_SE_GP_SPLIT_MISSING",
      message:
        "A limited partner's K-1 shows guaranteed payments without the box 4a and 4b split or a box 14 code A amount, so no self-employment earnings were figured. Enter the guaranteed payments for services.",
    });
  if (results.some((r) => r.scheduleSeCents < 0))
    warnings.push({
      code: "PASS_THROUGH_K1_SE_LOSS_REVIEW",
      message:
        "A partnership K-1 reports a self-employment loss. Schedule SE uses it as reported; confirm that none of it is a loss suspended by basis or at-risk limits.",
    });
  return warnings;
}

interface K1SeEarnings {
  primaryK1SeEarningsCents: number;
  spouseK1SeEarningsCents: number;
  primaryK1PositiveSeEarningsCents: number;
  spouseK1PositiveSeEarningsCents: number;
}

type LegacyK1Se = { owner?: Owner | undefined; selfEmploymentEarningsCents?: number | undefined };

function ownerTotal(k1s: readonly LegacyK1Se[], owner: Owner): number {
  return sumSafeCents(k1s.filter((k1) => (k1.owner ?? "primary") === owner).map((k1) => k1.selfEmploymentEarningsCents ?? 0));
}

function ownerPositiveTotal(k1s: readonly LegacyK1Se[], owner: Owner, line: (cents: number) => number): number {
  return sumSafeCents(
    k1s.filter((k1) => (k1.owner ?? "primary") === owner).map((k1) => Math.max(0, line(k1.selfEmploymentEarningsCents ?? 0))),
  );
}

export function k1SeEarnings(k1s: readonly LegacyK1Se[], includesSpouse: boolean, line: (cents: number) => number): K1SeEarnings {
  return {
    primaryK1SeEarningsCents: line(ownerTotal(k1s, "primary")),
    spouseK1SeEarningsCents: includesSpouse ? line(ownerTotal(k1s, "spouse")) : 0,
    primaryK1PositiveSeEarningsCents: ownerPositiveTotal(k1s, "primary", line),
    spouseK1PositiveSeEarningsCents: includesSpouse ? ownerPositiveTotal(k1s, "spouse", line) : 0,
  };
}

export function profitsWithK1Se(earnings: K1SeEarnings, primaryCents: number, spouseCents: number): [number, number] {
  return [sumSafeCents([primaryCents, earnings.primaryK1SeEarningsCents]), sumSafeCents([spouseCents, earnings.spouseK1SeEarningsCents])];
}

function k1HalfSeShareCents(deductibleHalfSeTaxCents: number, otherSeBaseCents: number, k1SeBaseCents: number): number {
  const [, k1Share = 0] = proRataShares(deductibleHalfSeTaxCents, [Math.max(0, otherSeBaseCents), Math.max(0, k1SeBaseCents)]);
  return k1Share;
}

interface OwnerSeProfits {
  primarySeProfitCents: number;
  spouseSeProfitCents: number;
  primaryFarmProfitCents: number;
  spouseFarmProfitCents: number;
}

export function k1SeSources(
  se: { primaryDeductibleHalfSeTaxCents: number; spouseDeductibleHalfSeTaxCents: number },
  earnings: K1SeEarnings,
  profits: OwnerSeProfits,
): K1SeEarnings & {
  k1DeductibleHalfSeTaxCents: number;
  primaryK1DeductibleHalfSeTaxCents: number;
  spouseK1DeductibleHalfSeTaxCents: number;
} {
  const primaryOtherCents = sumSafeCents([profits.primarySeProfitCents, profits.primaryFarmProfitCents]);
  const spouseOtherCents = sumSafeCents([profits.spouseSeProfitCents, profits.spouseFarmProfitCents]);
  const primaryK1DeductibleHalfSeTaxCents = k1HalfSeShareCents(
    se.primaryDeductibleHalfSeTaxCents,
    primaryOtherCents,
    earnings.primaryK1SeEarningsCents,
  );
  const spouseK1DeductibleHalfSeTaxCents = k1HalfSeShareCents(
    se.spouseDeductibleHalfSeTaxCents,
    spouseOtherCents,
    earnings.spouseK1SeEarningsCents,
  );
  return {
    ...earnings,
    primaryK1DeductibleHalfSeTaxCents,
    spouseK1DeductibleHalfSeTaxCents,
    k1DeductibleHalfSeTaxCents: sumSafeCents([primaryK1DeductibleHalfSeTaxCents, spouseK1DeductibleHalfSeTaxCents]),
  };
}
