import type { EngineWarning } from "./core/engine-warning.js";
import { individualBreaksParamsFor } from "./core/individual-breaks-params.js";
import type { LineMath } from "./core/line-math.js";
import {
  allocateProportionallyExact,
  expectDefined,
  formatUsd,
  rateToRational,
  roundRationalHalfUpToCents,
  sumSafeCents,
} from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import { type Form4562VehicleCategory, TAX_YEARS, type TaxYear } from "./core/schemas.js";
import type { Form4562AssetInput, Form4562Method, Form4562RecoveryPeriod } from "./core/schemas-individual-breaks.js";

interface ExpandedForm4562Asset {
  asset: Form4562AssetInput;
  exactDepreciableBasisCents?: number;
  costSegComponent?: "5yr" | "7yr" | "15yr" | "building";
}

interface CostSegregationExpansion {
  expanded: ExpandedForm4562Asset[];
  warnings: EngineWarning[];
}

export function classifyVehicleCategory(asset: Form4562AssetInput): Form4562VehicleCategory {
  if (asset.vehicleCategory === "none") return "none";
  if (asset.vehicleCategory !== undefined) return asset.vehicleCategory;
  if (asset.gvwrLbs !== undefined && asset.gvwrLbs > 0) {
    if (asset.gvwrLbs <= 6_000) return "passenger_auto";
    if (asset.gvwrLbs <= 14_000) return "heavy_suv";
    return "heavy_non_suv";
  }
  return "none";
}

function depreciableBasisForPercent(costBasisCents: number, businessUsePercent: number, math: LineMath): number {
  const useRate = rateToRational(businessUsePercent);
  const useScaled = BigInt(roundRationalHalfUpToCents(useRate.num * 10_000n, useRate.den));
  return math.applyRationalRate(costBasisCents, useScaled, 1_000_000n);
}

export function expandCostSegregationAssets(assets: readonly Form4562AssetInput[], math: LineMath): CostSegregationExpansion {
  const expanded: ExpandedForm4562Asset[] = [];
  const warnings: EngineWarning[] = [];

  for (const asset of assets) {
    const cs = asset.costSegregation;
    if (!cs) {
      expanded.push({ asset });
      continue;
    }
    const rawFive = math.line(cs.fiveYearCents);
    const rawSeven = math.line(cs.sevenYearCents);
    const rawFifteen = math.line(cs.fifteenYearCents);
    const rawSegTotal = sumSafeCents([rawFive, rawSeven, rawFifteen]);
    const parentCost = math.line(asset.costBasisCents);
    if (rawSegTotal <= 0 || parentCost <= 0) {
      expanded.push({ asset });
      continue;
    }
    if (!cs.studyCompleted) {
      const label = asset.description?.trim() || "Building";
      warnings.push({
        code: "FORM_4562_COST_SEG_STUDY_INCOMPLETE",
        message: `Cost segregation for ${label} (${formatUsd(rawSegTotal)} preliminary components) was not applied because studyCompleted is not true (missing or false); full basis remains in ${asset.recoveryPeriodYears}-year recovery until an engineering study is completed.`,
      });
      expanded.push({ asset });
      continue;
    }

    let five = rawFive;
    let seven = rawSeven;
    let fifteen = rawFifteen;
    if (rawSegTotal > parentCost) {
      const [allocFive, allocSeven, allocFifteen] = allocateProportionallyExact(
        parentCost,
        [rawFive, rawSeven, rawFifteen],
        math.roundRational,
      );
      five = allocFive;
      seven = allocSeven;
      fifteen = allocFifteen;
      warnings.push({
        code: "FORM_4562_COST_SEG_BASIS_EXCEEDED",
        message: `Cost segregation components (${formatUsd(rawSegTotal)}) exceeded parent building cost basis (${formatUsd(parentCost)}) and were scaled proportionally to conserve basis.`,
      });
    }
    const allocatedSegTotal = sumSafeCents([five, seven, fifteen]);
    const remainingBuilding = Math.max(0, sumSafeCents([parentCost, -allocatedSegTotal]));
    const label = asset.description?.trim() || "Building";

    warnings.push({
      code: "FORM_4562_COST_SEGREGATION_STUDY",
      message: `Cost segregation applied to ${label} (${formatUsd(allocatedSegTotal)} reclassified into shorter-life components; ${formatUsd(remainingBuilding)} retained as ${asset.recoveryPeriodYears}-year property). Retain an engineering-based cost segregation study.`,
    });

    const parts: Array<{
      costBasisCents: number;
      recoveryPeriodYears: Form4562RecoveryPeriod;
      bonusEligible: boolean;
      tag: "5yr" | "7yr" | "15yr" | "building";
      suffix: string;
    }> = [];
    if (five > 0)
      parts.push({ costBasisCents: five, recoveryPeriodYears: 5, bonusEligible: asset.bonusEligible, tag: "5yr", suffix: "5-yr cost seg" });
    if (seven > 0)
      parts.push({
        costBasisCents: seven,
        recoveryPeriodYears: 7,
        bonusEligible: asset.bonusEligible,
        tag: "7yr",
        suffix: "7-yr cost seg",
      });
    if (fifteen > 0)
      parts.push({
        costBasisCents: fifteen,
        recoveryPeriodYears: 15,
        bonusEligible: asset.bonusEligible,
        tag: "15yr",
        suffix: "15-yr cost seg",
      });
    if (remainingBuilding > 0) {
      parts.push({
        costBasisCents: remainingBuilding,
        recoveryPeriodYears: asset.recoveryPeriodYears,
        bonusEligible: false,
        tag: "building",
        suffix: `${asset.recoveryPeriodYears}-yr building`,
      });
    }

    const parentDepreciable = depreciableBasisForPercent(parentCost, asset.businessUsePercent, math);
    const componentCosts = parts.map((p) => p.costBasisCents);
    const componentDepreciable = allocateProportionallyExact(parentDepreciable, componentCosts, math.roundRational);
    const parentPriorDep = math.line(asset.priorDepreciationCents);
    const componentPriorDep =
      parentPriorDep > 0 ? allocateProportionallyExact(parentPriorDep, componentCosts, math.roundRational) : parts.map(() => 0);
    const parentPriorExpensing = asset.priorExpensingCents === undefined ? 0 : math.line(asset.priorExpensingCents);
    const componentPriorExpensing =
      parentPriorExpensing > 0 ? allocateProportionallyExact(parentPriorExpensing, componentCosts, math.roundRational) : undefined;
    const parentSection179 = math.line(asset.section179ElectedCents);
    const parentSection179Carry = math.line(asset.priorYearSection179CarryforwardCents);
    const shortLifeWeights = parts.map((p, idx) => (p.tag !== "building" ? expectDefined(componentDepreciable[idx]) : 0));
    const totalShortLifeDepreciable = sumSafeCents(shortLifeWeights);
    const allocatable179 = Math.min(parentSection179, totalShortLifeDepreciable);
    const component179 =
      allocatable179 > 0 && totalShortLifeDepreciable > 0
        ? allocateProportionallyExact(allocatable179, shortLifeWeights, math.roundRational)
        : parts.map(() => 0);
    const component179Carry =
      parentSection179Carry > 0 && totalShortLifeDepreciable > 0
        ? allocateProportionallyExact(parentSection179Carry, shortLifeWeights, math.roundRational)
        : parts.map(() => 0);

    parts.forEach((part, idx) => {
      expanded.push({
        asset: {
          ...asset,
          description: `${label} (${part.suffix})`,
          costBasisCents: part.costBasisCents,
          recoveryPeriodYears: part.recoveryPeriodYears,
          convention: part.tag === "building" ? asset.convention : undefined,
          method: part.tag === "building" ? asset.method : undefined,
          bonusEligible: part.bonusEligible,
          section179ElectedCents: expectDefined(component179[idx]),
          priorDepreciationCents: expectDefined(componentPriorDep[idx]),
          priorExpensingCents: componentPriorExpensing ? expectDefined(componentPriorExpensing[idx]) : asset.priorExpensingCents,
          priorYearSection179CarryforwardCents: expectDefined(component179Carry[idx]),
          costSegregation: undefined,
        },
        exactDepreciableBasisCents: expectDefined(componentDepreciable[idx]),
        costSegComponent: part.tag,
      });
    });
  }

  return { expanded, warnings };
}

interface VehiclePreRulesResult {
  eligible179Cents: number;
  allowBonus: boolean;
  method: Form4562Method;
}

export function applyIrc280fVehiclePreRules(
  asset: Form4562AssetInput,
  vehicleCategory: Form4562VehicleCategory,
  eligible179Cents: number,
  method: Form4562Method,
  params: ReturnTaxParams,
  warnings: EngineWarning[],
): VehiclePreRulesResult {
  if (vehicleCategory === "none") {
    return { eligible179Cents, allowBonus: true, method };
  }
  if (asset.businessUsePercent <= 50) {
    warnings.push({
      code: "FORM_4562_VEHICLE_BUSINESS_USE_50_OR_LESS",
      message: `Vehicle "${asset.description || "Listed vehicle"}" has ${asset.businessUsePercent}% business use (<= 50%): IRC 280F(b) disallows Section 179 and bonus depreciation and requires straight-line MACRS.`,
    });
    return { eligible179Cents: 0, allowBonus: false, method: "SL" };
  }
  const irc280f = individualBreaksParamsFor(params.taxYear).form4562.irc280f;
  if (vehicleCategory === "heavy_suv" && eligible179Cents > irc280f.heavySuvSection179CapCents) {
    warnings.push({
      code: "FORM_4562_HEAVY_SUV_179_CAPPED",
      message: `Heavy SUV Section 179 election was capped at ${formatUsd(irc280f.heavySuvSection179CapCents)} for ${params.taxYear} under IRC 179(b)(5); remaining basis remains eligible for bonus and MACRS depreciation.`,
    });
    return { eligible179Cents: irc280f.heavySuvSection179CapCents, allowBonus: true, method };
  }
  return { eligible179Cents, allowBonus: true, method };
}

function irc280fTableYear(placedYear: number, taxYear: TaxYear): TaxYear {
  if (placedYear < TAX_YEARS[0]) return TAX_YEARS[0];
  return TAX_YEARS.find((year) => year === placedYear) ?? taxYear;
}

interface PassengerAutoCapResult {
  section179TentativeAssetCents: number;
  bonusCents: number;
  macrsCents: number;
  capAppliedCents?: number;
}

export function applyIrc280fPassengerAutoCap(
  vehicleCategory: Form4562VehicleCategory,
  placedYear: number,
  taxYear: number,
  businessUsePercent: number,
  bonusEligibleNow: boolean,
  section179TentativeAssetCents: number,
  bonusCents: number,
  macrsCents: number,
  params: ReturnTaxParams,
  math: LineMath,
  warnings: EngineWarning[],
): PassengerAutoCapResult {
  if (vehicleCategory !== "passenger_auto" || placedYear > taxYear) {
    return { section179TentativeAssetCents, bonusCents, macrsCents };
  }
  const irc280f = individualBreaksParamsFor(irc280fTableYear(placedYear, params.taxYear)).form4562.irc280f;
  const recoveryYear = taxYear - placedYear + 1;
  const fullUseCapCents =
    recoveryYear <= 1
      ? bonusEligibleNow && businessUsePercent > 50
        ? irc280f.passengerAutoYear1WithBonusCents
        : irc280f.passengerAutoYear1WithoutBonusCents
      : recoveryYear === 2
        ? irc280f.passengerAutoYear2Cents
        : recoveryYear === 3
          ? irc280f.passengerAutoYear3Cents
          : irc280f.passengerAutoYear4PlusCents;
  const proratedCapCents = depreciableBasisForPercent(fullUseCapCents, businessUsePercent, math);
  const combinedCents = sumSafeCents([section179TentativeAssetCents, bonusCents, macrsCents]);
  if (combinedCents <= proratedCapCents) {
    return { section179TentativeAssetCents, bonusCents, macrsCents };
  }
  const capped179 = Math.min(section179TentativeAssetCents, proratedCapCents);
  const remAfter179 = Math.max(0, sumSafeCents([proratedCapCents, -capped179]));
  const cappedBonus = Math.min(bonusCents, remAfter179);
  const remAfterBonus = Math.max(0, sumSafeCents([remAfter179, -cappedBonus]));
  const cappedMacrs = Math.min(macrsCents, remAfterBonus);
  warnings.push({
    code: "FORM_4562_PASSENGER_AUTO_280F_CAPPED",
    message: `Passenger automobile depreciation was limited to ${formatUsd(proratedCapCents)} for ${params.taxYear} (recovery year ${recoveryYear} of a vehicle placed in service in ${placedYear}) under IRC 280F(a) (${businessUsePercent}% business use).`,
  });
  return { section179TentativeAssetCents: capped179, bonusCents: cappedBonus, macrsCents: cappedMacrs, capAppliedCents: proratedCapCents };
}

const OBBBA_BONUS_CUTOFF_DATE = "2025-01-19";

interface PlacedDate {
  year: number;
  month: number;
}

export function parsePlacedDate(asset: Form4562AssetInput, fallbackYear: number): PlacedDate {
  const m = asset.placedInServiceDate ? /^(\d{4})-(\d{2})-\d{2}$/.exec(asset.placedInServiceDate) : null;
  if (m) return { year: Number(m[1]), month: Math.max(1, Math.min(12, Number(m[2]))) };
  return { year: asset.placedInServiceYear ?? fallbackYear, month: 1 };
}

interface BonusRateResolution {
  bonusRatePercent: number;
  electedForty: boolean;
  acquisitionDateUnconfirmed: boolean;
}

export function resolveBonusDepreciationRate(asset: Form4562AssetInput, taxYear: TaxYear): BonusRateResolution {
  const { acquisitionDate, placedInServiceDate } = asset;
  const { defaultRatePercent, preJan20RatePercent } = individualBreaksParamsFor(taxYear).form4562.bonusDepreciation;
  const acquiredAfterPlaced = acquisitionDate !== undefined && acquisitionDate > (placedInServiceDate ?? `${taxYear}-12-31`);
  const preCutoff = [acquisitionDate, placedInServiceDate].some((date) => date !== undefined && date <= OBBBA_BONUS_CUTOFF_DATE);
  if (taxYear < 2025 || preCutoff) {
    return {
      bonusRatePercent: preJan20RatePercent ?? defaultRatePercent,
      electedForty: false,
      acquisitionDateUnconfirmed: acquiredAfterPlaced,
    };
  }
  const electedForty = taxYear === 2025 && asset.bonusElection === "40_percent";
  return {
    bonusRatePercent: electedForty ? 40 : defaultRatePercent,
    electedForty,
    acquisitionDateUnconfirmed: acquiredAfterPlaced || (!electedForty && acquisitionDate === undefined),
  };
}

export function bonusAcquisitionDateWarning(asset: Form4562AssetInput): EngineWarning {
  return {
    code: "FORM_4562_BONUS_ACQUISITION_DATE_UNCONFIRMED",
    message: `${asset.description?.trim() || "Bonus-eligible asset"} has no acquisitionDate, or one after its placed-in-service date; property acquired (or under a written binding contract) by January 19, 2025 does not get 100% bonus depreciation (IRS Notice 2026-11).`,
  };
}

export interface BonusClaim {
  owner: "primary" | "spouse";
  electedForty: boolean;
  bonusRatePercent: number;
}

export function bonusFortyPercentElectionWarnings(claims: readonly BonusClaim[]): EngineWarning[] {
  const electingOwners = new Set(claims.filter((claim) => claim.electedForty).map((claim) => claim.owner));
  if (electingOwners.size === 0) return [];
  const warnings: EngineWarning[] = [
    {
      code: "FORM_4562_BONUS_40_PERCENT_ELECTION_STATEMENT",
      message: "Attach the IRC 168(k)(10) 40% bonus election statement to the timely filed 2025 return (IRS Notice 2026-11).",
    },
  ];
  if (claims.some((claim) => electingOwners.has(claim.owner) && claim.bonusRatePercent === 100)) {
    warnings.push({
      code: "FORM_4562_BONUS_40_PERCENT_ELECTION_INCONSISTENT",
      message:
        "Some 2025 assets elect 40% bonus while others claim 100%; the IRC 168(k)(10) election covers all of a taxpayer's property acquired after January 19, 2025.",
    });
  }
  return warnings;
}
