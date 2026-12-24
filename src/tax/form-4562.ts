import type { EngineWarning } from "./core/engine-warning.js";
import { individualBreaksParamsFor } from "./core/individual-breaks-params.js";
import type { LineMath } from "./core/line-math.js";
import { allocateProportionally, formatUsd, rateToRational, roundRationalHalfUpToCents, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { Form4562Convention, Form4562Input, Form4562Method, Form4562RecoveryPeriod } from "./core/schemas-individual-breaks.js";
import type { Form4562AssetResult, Form4562Result } from "./form-4562-types.js";
import {
  applyIrc280fPassengerAutoCap,
  applyIrc280fVehiclePreRules,
  type BonusClaim,
  bonusAcquisitionDateWarning,
  bonusFortyPercentElectionWarnings,
  classifyVehicleCategory,
  expandCostSegregationAssets,
  parsePlacedDate,
  resolveBonusDepreciationRate,
} from "./form-4562-vehicles-costseg.js";

export type { Form4562AssetResult, Form4562Result } from "./form-4562-types.js";

interface Form4562Evaluation {
  result: Form4562Result;
  warnings: EngineWarning[];
}

interface Form4562Context {
  defaultScheduleCOwner: "primary" | "spouse";
  scheduleCNetProfitBefore179Cents: number;
  w2WagesCents: number;
  scheduleFNetProfitCents?: number;
  activeK1BusinessIncomeCents?: number;
  k1Section179Cents?: readonly number[];
}

function defaultConventionFor(recovery: Form4562RecoveryPeriod): Form4562Convention {
  return recovery === 27.5 || recovery === 39 ? "MM" : "HY";
}

function defaultMethodFor(recovery: Form4562RecoveryPeriod): Form4562Method {
  return recovery === 27.5 || recovery === 39 ? "SL" : recovery === 15 || recovery === 20 ? "150DB" : "200DB";
}

function firstYearUnits(convention: Form4562Convention, month: number): bigint {
  const m = Math.max(1, Math.min(12, month));
  if (convention === "MM") return BigInt(25 - 2 * m);
  if (convention === "MQ") return ([21n, 15n, 9n, 3n] as const)[Math.min(4, Math.floor((m - 1) / 3) + 1) - 1] ?? 12n;
  return 12n;
}

function methodFactorRational(method: Form4562Method): { num: bigint; den: bigint } {
  return method === "200DB" ? { num: 2n, den: 1n } : method === "150DB" ? { num: 3n, den: 2n } : { num: 1n, den: 1n };
}

function macrsCurrentYearCents(
  macrsBasisCents: number,
  placedYear: number,
  taxYear: number,
  recovery: Form4562RecoveryPeriod,
  convention: Form4562Convention,
  method: Form4562Method,
  month: number,
  math: LineMath,
): number {
  if (macrsBasisCents <= 0 || placedYear > taxYear) return 0;
  const recoveryRate = rateToRational(recovery);
  const recoveryUnits = BigInt(roundRationalHalfUpToCents(recoveryRate.num * 24n, recoveryRate.den));
  const firstUnits = firstYearUnits(convention, month);
  const { num: factorNum, den: factorDen } = methodFactorRational(method);
  let bookCents = macrsBasisCents;
  let convertedUnits = 0n;
  let straightLine = method === "SL";
  let currentCents = 0;
  for (let year = placedYear; year <= taxYear; year++) {
    if (bookCents <= 0 || convertedUnits >= recoveryUnits) return 0;
    const remainingUnits = recoveryUnits - convertedUnits;
    const fractionUnits = year === placedYear ? firstUnits : remainingUnits < 24n ? remainingUnits : 24n;
    const dbNum = BigInt(bookCents) * factorNum * fractionUnits;
    const dbDen = factorDen * recoveryUnits;
    const slNum = BigInt(bookCents) * fractionUnits;
    if (!straightLine && slNum * dbDen > dbNum * remainingUnits) straightLine = true;
    const rawCents = straightLine ? math.roundRational(slNum, remainingUnits) : math.roundRational(dbNum, dbDen);
    currentCents = Math.min(bookCents, Math.max(0, rawCents));
    bookCents = sumSafeCents([bookCents, -currentCents]);
    convertedUnits += fractionUnits;
  }
  return currentCents;
}

export function calculateForm4562(
  input: Form4562Input | undefined,
  params: ReturnTaxParams,
  ctx: Form4562Context,
  math: LineMath,
): Form4562Evaluation | undefined {
  const { line, applyRationalRate, roundRational } = math;
  const k1Requested = (ctx.k1Section179Cents ?? []).map((cents) => Math.max(0, line(cents)));
  const k1Section179RequestedCents = sumSafeCents(k1Requested);
  const rawAssets = input?.assets ?? [];
  const priorCfIn = input?.priorYearSection179CarryforwardCents ?? 0;
  const includeW2 = input?.includeW2WagesInSection179Limit ?? true;
  if (rawAssets.length === 0 && priorCfIn <= 0 && k1Section179RequestedCents <= 0) return undefined;

  const warnings: EngineWarning[] = [];
  const {
    dollarLimitCents: section179DollarLimitCents,
    phaseoutThresholdCents: section179PhaseoutThresholdCents,
    allocationSharePercent: section179AllocationSharePercent,
  } = individualBreaksParamsFor(params.taxYear).form4562.section179[params.filingStatus];

  const costSegExpansion = expandCostSegregationAssets(rawAssets, math);
  warnings.push(...costSegExpansion.warnings);

  const prepared = costSegExpansion.expanded.map(({ asset, exactDepreciableBasisCents, costSegComponent }) => {
    const placed = parsePlacedDate(asset, params.taxYear);
    const inCurrentYear = placed.year === params.taxYear;
    const futurePlaced = placed.year > params.taxYear;
    const costBasisCents = line(asset.costBasisCents);
    const useRate = rateToRational(asset.businessUsePercent);
    const useScaled = BigInt(roundRationalHalfUpToCents(useRate.num * 10_000n, useRate.den));
    const depreciableBasisCents = exactDepreciableBasisCents ?? applyRationalRate(costBasisCents, useScaled, 1_000_000n);
    const priorDepreciationCents = Math.min(depreciableBasisCents, line(asset.priorDepreciationCents));
    const convention = asset.convention ?? defaultConventionFor(asset.recoveryPeriodYears);
    const baseMethod = asset.method ?? defaultMethodFor(asset.recoveryPeriodYears);
    const owner = asset.owner ?? ctx.defaultScheduleCOwner;
    const isRealProperty = asset.recoveryPeriodYears === 27.5 || asset.recoveryPeriodYears === 39;
    const vehicleCategory = classifyVehicleCategory(asset);
    const requested179Cents = line(asset.section179ElectedCents);
    let eligible179Cents = 0;
    if (requested179Cents > 0) {
      if (!inCurrentYear || isRealProperty) {
        warnings.push({
          code: "FORM_4562_SECTION_179_INELIGIBLE_ASSET",
          message: `Section 179 election (${formatUsd(requested179Cents)}) was disallowed for an asset that is real property or not placed in service in ${params.taxYear}.`,
        });
      } else {
        eligible179Cents = Math.min(requested179Cents, Math.max(0, sumSafeCents([depreciableBasisCents, -priorDepreciationCents])));
      }
    }
    const vehiclePre = applyIrc280fVehiclePreRules(asset, vehicleCategory, eligible179Cents, baseMethod, params, warnings);
    return {
      asset,
      placed,
      inCurrentYear,
      futurePlaced,
      costBasisCents,
      depreciableBasisCents,
      priorDepreciationCents,
      convention,
      method: vehiclePre.method,
      owner,
      isRealProperty,
      vehicleCategory,
      allowBonusByVehicleRule: vehiclePre.allowBonus,
      costSegComponent,
      requested179Cents,
      eligible179Cents: vehiclePre.eligible179Cents,
    };
  });

  const section179TotalPropertyCostCents = sumSafeCents(
    prepared.filter((p) => p.inCurrentYear && !p.isRealProperty).map((p) => p.depreciableBasisCents),
  );
  const section179PhaseoutReductionCents = Math.max(0, sumSafeCents([section179TotalPropertyCostCents, -section179PhaseoutThresholdCents]));
  const section179PreSplitLimitCents = Math.max(0, sumSafeCents([section179DollarLimitCents, -section179PhaseoutReductionCents]));
  const section179ReducedDollarLimitCents =
    section179AllocationSharePercent === 100
      ? section179PreSplitLimitCents
      : applyRationalRate(section179PreSplitLimitCents, BigInt(section179AllocationSharePercent), 100n);

  let remaining179DollarCap = section179ReducedDollarLimitCents;
  const assetTentative179 = prepared.map((p) => {
    const tentative = Math.min(p.eligible179Cents, remaining179DollarCap);
    remaining179DollarCap = sumSafeCents([remaining179DollarCap, -tentative]);
    return tentative;
  });

  const section179PriorCarryforwardInCents = sumSafeCents([
    line(priorCfIn),
    ...rawAssets.map((a) => line(a.priorYearSection179CarryforwardCents)),
  ]);
  const claimsSection179 =
    prepared.some((p) => p.requested179Cents > 0) || k1Section179RequestedCents > 0 || section179PriorCarryforwardInCents > 0;
  if (section179AllocationSharePercent < 100 && claimsSection179) {
    warnings.push({
      code: "FORM_4562_SECTION_179_MFS_DEFAULT_SPLIT",
      message: `Married Filing Separately Section 179 limit assumes the default ${section179AllocationSharePercent}% split under IRC § 179(b)(4) and does not combine a spouse's separate Section 179 property costs.`,
    });
  }

  const bonusClaims: BonusClaim[] = [];
  const assetBonusAndMacrs = prepared.map((p, idx) => {
    const rawTentative179Cents = assetTentative179[idx] ?? 0;
    const unrecoveredBeforeBonusCents = Math.max(
      0,
      sumSafeCents([p.depreciableBasisCents, -p.priorDepreciationCents, -rawTentative179Cents]),
    );
    const bonusEligibleNow = p.inCurrentYear && p.asset.bonusEligible && !p.isRealProperty && p.allowBonusByVehicleRule;
    const bonusResolution = bonusEligibleNow
      ? resolveBonusDepreciationRate(p.asset, params.taxYear)
      : { bonusRatePercent: 0, electedForty: false, acquisitionDateUnconfirmed: false };
    const bonusRatePercent = bonusResolution.bonusRatePercent;
    const rawBonusCents =
      bonusEligibleNow && bonusRatePercent > 0 ? applyRationalRate(unrecoveredBeforeBonusCents, BigInt(bonusRatePercent), 100n) : 0;
    if (rawBonusCents > 0) {
      bonusClaims.push({ ...bonusResolution, owner: p.owner === "spouse" && params.includesSpouseWages ? "spouse" : "primary" });
      if (bonusResolution.acquisitionDateUnconfirmed) warnings.push(bonusAcquisitionDateWarning(p.asset));
    }
    const priorExpCents = Math.min(p.asset.priorExpensingCents ?? 0, p.priorDepreciationCents);
    const macrsBasisCents = Math.max(0, sumSafeCents([p.depreciableBasisCents, -priorExpCents, -rawTentative179Cents, -rawBonusCents]));
    const unrecoveredForMacrsCents = Math.max(0, sumSafeCents([unrecoveredBeforeBonusCents, -rawBonusCents]));
    const rawMacrsCents = p.futurePlaced
      ? 0
      : macrsCurrentYearCents(
          macrsBasisCents,
          p.placed.year,
          params.taxYear,
          p.asset.recoveryPeriodYears,
          p.convention,
          p.method,
          p.placed.month,
          math,
        );
    const uncappedMacrsCents = Math.min(unrecoveredForMacrsCents, rawMacrsCents);
    const capped = applyIrc280fPassengerAutoCap(
      p.vehicleCategory,
      p.placed.year,
      params.taxYear,
      p.asset.businessUsePercent,
      bonusEligibleNow,
      rawTentative179Cents,
      rawBonusCents,
      uncappedMacrsCents,
      params,
      math,
      warnings,
    );
    assetTentative179[idx] = capped.section179TentativeAssetCents;
    return {
      section179TentativeAssetCents: capped.section179TentativeAssetCents,
      bonusRatePercent,
      bonusCents: capped.bonusCents,
      macrsBasisCents,
      macrsCents: capped.macrsCents,
      capAppliedCents: capped.capAppliedCents,
    };
  });
  warnings.push(...bonusFortyPercentElectionWarnings(bonusClaims));
  const effectiveCurrentYearTentative179Cents = sumSafeCents(assetTentative179);
  const remainingCapForK1Cents = Math.max(0, sumSafeCents([section179ReducedDollarLimitCents, -effectiveCurrentYearTentative179Cents]));
  const k1Section179TentativeCents = Math.min(k1Section179RequestedCents, remainingCapForK1Cents);
  const k1Tentative179 = k1Requested.length > 0 ? allocateProportionally(k1Section179TentativeCents, k1Requested, roundRational) : [];
  const k1Section179DollarCapDisallowedCents = sumSafeCents([k1Section179RequestedCents, -k1Section179TentativeCents]);
  if (k1Section179DollarCapDisallowedCents > 0)
    warnings.push({
      code: "FORM_4562_SECTION_179_DOLLAR_LIMIT_EXCEEDED",
      message: `Pass-through K-1 section 179 exceeded the ${formatUsd(section179ReducedDollarLimitCents)} annual dollar limit; ${formatUsd(k1Section179DollarCapDisallowedCents)} is permanently disallowed and does not carry forward.`,
    });
  const section179TentativeCents = sumSafeCents([
    effectiveCurrentYearTentative179Cents,
    k1Section179TentativeCents,
    section179PriorCarryforwardInCents,
  ]);
  const scheduleCBonusAndMacrsCents = sumSafeCents(
    assetBonusAndMacrs.map(({ bonusCents, macrsCents }, idx) =>
      prepared[idx]?.asset.activity === "scheduleC" ? sumSafeCents([bonusCents, macrsCents]) : 0,
    ),
  );
  const section179BusinessIncomeLimitCents = Math.max(
    0,
    sumSafeCents([
      ctx.scheduleCNetProfitBefore179Cents,
      -scheduleCBonusAndMacrsCents,
      includeW2 ? ctx.w2WagesCents : 0,
      ctx.scheduleFNetProfitCents ?? 0,
      ctx.activeK1BusinessIncomeCents ?? 0,
    ]),
  );
  const section179AllowedCents = Math.min(section179TentativeCents, section179ReducedDollarLimitCents, section179BusinessIncomeLimitCents);
  const section179CarryforwardOutCents = sumSafeCents([section179TentativeCents, -section179AllowedCents]);
  if (section179CarryforwardOutCents > 0) {
    warnings.push({
      code: "FORM_4562_SECTION_179_CARRYFORWARD",
      message: `Section 179 deduction was limited by active business taxable income; carry forward ${formatUsd(section179CarryforwardOutCents)} to next year.`,
    });
  }

  const section179Weights = [section179PriorCarryforwardInCents, ...assetTentative179, ...k1Tentative179];
  const section179Allocated = allocateProportionally(section179AllowedCents, section179Weights, roundRational);
  const priorCarryforwardAllowedCents = section179Allocated[0] ?? 0;
  const k1Section179AllowedByIndexCents = section179Allocated.slice(prepared.length + 1);
  const k1Section179AllowedCents = sumSafeCents(k1Section179AllowedByIndexCents);

  let bonusDepreciationCents = 0;
  let macrsDepreciationCents = 0;
  let primaryScheduleCDepreciationCents = ctx.defaultScheduleCOwner === "primary" ? priorCarryforwardAllowedCents : 0;
  let spouseScheduleCDepreciationCents =
    ctx.defaultScheduleCOwner === "spouse" && params.includesSpouseWages ? priorCarryforwardAllowedCents : 0;
  let scheduleEDepreciationCents = 0;
  const scheduleEDepreciationByActivityCents: Record<number, number> = {};

  const assets: Form4562AssetResult[] = prepared.map((p, idx) => {
    const amounts = assetBonusAndMacrs[idx];
    if (!amounts) throw new RangeError("Missing calculated depreciation for a prepared asset.");
    const { section179TentativeAssetCents, bonusRatePercent, bonusCents, macrsBasisCents, macrsCents, capAppliedCents } = amounts;
    const section179AllowedAssetCents = section179Allocated[idx + 1] ?? 0;
    const totalAssetDepreciationCents = sumSafeCents([section179AllowedAssetCents, bonusCents, macrsCents]);
    const remainingBasisCents = Math.max(
      0,
      sumSafeCents([p.depreciableBasisCents, -p.priorDepreciationCents, -section179TentativeAssetCents, -bonusCents, -macrsCents]),
    );

    bonusDepreciationCents = sumSafeCents([bonusDepreciationCents, bonusCents]);
    macrsDepreciationCents = sumSafeCents([macrsDepreciationCents, macrsCents]);

    if (p.asset.activity === "scheduleC") {
      if (p.owner === "spouse" && params.includesSpouseWages) {
        spouseScheduleCDepreciationCents = sumSafeCents([spouseScheduleCDepreciationCents, totalAssetDepreciationCents]);
      } else {
        primaryScheduleCDepreciationCents = sumSafeCents([primaryScheduleCDepreciationCents, totalAssetDepreciationCents]);
      }
    } else {
      scheduleEDepreciationCents = sumSafeCents([scheduleEDepreciationCents, totalAssetDepreciationCents]);
      const activityIndex = p.asset.activityIndex ?? 0;
      scheduleEDepreciationByActivityCents[activityIndex] = sumSafeCents([
        scheduleEDepreciationByActivityCents[activityIndex] ?? 0,
        totalAssetDepreciationCents,
      ]);
    }

    return {
      ...(p.asset.description !== undefined && { description: p.asset.description }),
      activity: p.asset.activity,
      ...(p.asset.activityIndex !== undefined && { activityIndex: p.asset.activityIndex }),
      owner: p.owner,
      ...(p.vehicleCategory !== "none" && { vehicleCategory: p.vehicleCategory }),
      ...(capAppliedCents !== undefined && { irc280fCapAppliedCents: capAppliedCents }),
      ...(p.costSegComponent !== undefined && { costSegComponent: p.costSegComponent }),
      costBasisCents: p.costBasisCents,
      businessUsePercent: p.asset.businessUsePercent,
      depreciableBasisCents: p.depreciableBasisCents,
      placedInServiceYear: p.placed.year,
      recoveryPeriodYears: p.asset.recoveryPeriodYears,
      convention: p.convention,
      method: p.method,
      section179ElectedCents: p.requested179Cents,
      section179TentativeCents: section179TentativeAssetCents,
      section179AllowedCents: section179AllowedAssetCents,
      bonusRatePercent,
      bonusDepreciationCents: bonusCents,
      macrsBasisCents,
      macrsDepreciationCents: macrsCents,
      totalDepreciationCents: totalAssetDepreciationCents,
      priorDepreciationCents: p.priorDepreciationCents,
      remainingBasisCents,
    };
  });

  const scheduleCDepreciationCents = sumSafeCents([primaryScheduleCDepreciationCents, spouseScheduleCDepreciationCents]);
  const totalDepreciationCents = sumSafeCents([section179AllowedCents, bonusDepreciationCents, macrsDepreciationCents]);

  return {
    result: {
      section179DollarLimitCents,
      section179PhaseoutThresholdCents,
      section179TotalPropertyCostCents,
      section179PhaseoutReductionCents,
      section179ReducedDollarLimitCents,
      section179PriorCarryforwardInCents,
      section179TentativeCents,
      section179BusinessIncomeLimitCents,
      section179AllowedCents,
      section179CarryforwardOutCents,
      bonusDepreciationCents,
      macrsDepreciationCents,
      totalDepreciationCents,
      scheduleCDepreciationCents,
      primaryScheduleCDepreciationCents,
      spouseScheduleCDepreciationCents,
      scheduleEDepreciationCents,
      scheduleEDepreciationByActivityCents,
      ...(k1Section179RequestedCents > 0 && {
        k1Section179RequestedCents,
        k1Section179TentativeCents,
        k1Section179AllowedCents,
        k1Section179DollarCapDisallowedCents,
        k1Section179AllowedByIndexCents,
      }),
      assets,
    },
    warnings,
  };
}

export { type ApplyScheduleEDepreciationResult, applyScheduleEDepreciation } from "./form-8582.js";
