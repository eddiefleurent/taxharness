import type { LineMath } from "./core/line-math.js";
import { expectDefined, type Rational, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { QbiAggregationInput, QbiTradeInput, TaxReturnInput } from "./core/schemas.js";
import { zip } from "./core/zip.js";
import type { EngineWarning } from "./guards.js";
import { type QbiInputs, resolveTradeW2AndUbia } from "./qbi-inputs.js";
import { allocateCentsByBigIntWeights, allocateSharedSeDeductions, tradeTieKey } from "./qbi-shared-deductions.js";

export type { QbiInputs } from "./qbi-inputs.js";

export interface QbiTradeResult {
  id?: string;
  name?: string;
  aggregationId?: string;
  scaledQbiCents: number;
  sharedSeDeductionCents?: number;
  allocatedLossCents: number;
  netQbiCents: number;
  componentCents: number;
  materialParticipation: boolean;
  scaledW2WagesCents: number;
  scaledUbiaCents: number;
  isSstb: boolean;
}

export interface QbiDeduction {
  qbiDeductionCents: number;
  qbiLossCarryforwardOutCents: number;
  qbiSstbLossCarryforwardOutCents: number;
  tradeResults?: QbiTradeResult[];
  warnings?: EngineWarning[];
}

function sstbApplicablePercent(isSstb: boolean, excessCents: number, phaseoutRangeCents: number): Rational {
  return !isSstb || excessCents <= 0
    ? { num: 1n, den: 1n }
    : excessCents >= phaseoutRangeCents
      ? { num: 0n, den: 1n }
      : { num: BigInt(phaseoutRangeCents) - BigInt(excessCents), den: BigInt(phaseoutRangeCents) };
}

function tradeComponentCents(
  netQbiCents: number,
  w2WagesCents: number,
  ubiaCents: number,
  excessCents: number,
  phaseoutRangeCents: number,
  { applyRationalRate }: LineMath,
): number {
  const tentative = applyRationalRate(netQbiCents, 1n, 5n);
  const wageLimit = applyRationalRate(w2WagesCents, 1n, 2n);
  const wageUbiaLimit = sumSafeCents([applyRationalRate(w2WagesCents, 1n, 4n), applyRationalRate(ubiaCents, 1n, 40n)]);
  const greaterLimit = Math.max(wageLimit, wageUbiaLimit);
  const limited = Math.min(tentative, greaterLimit);
  const inPhaseIn = excessCents > 0 && excessCents < phaseoutRangeCents;
  const phasedIn =
    inPhaseIn && tentative > greaterLimit
      ? tentative - applyRationalRate(tentative - greaterLimit, BigInt(excessCents), BigInt(phaseoutRangeCents))
      : 0;
  return excessCents <= 0 ? tentative : Math.max(limited, phasedIn);
}

function aggregationAssignment(
  trades: readonly QbiTradeInput[],
  aggregations: readonly QbiAggregationInput[] | undefined,
): { groupKeys: (string | undefined)[]; groupLabels: Map<string, string>; warnings: EngineWarning[] } {
  const indexById = new Map<string, number>();
  trades.forEach((trade, index) => {
    if (trade.id !== undefined) indexById.set(trade.id, index);
  });
  const groupKeys: (string | undefined)[] = trades.map(() => undefined);
  const groupLabels = new Map<string, string>();
  const labelCounts = new Map<string, number>();
  const assigned = new Set<number>();
  const warnings: EngineWarning[] = [];
  (aggregations ?? []).forEach((aggregation, aggregationIndex) => {
    const label = aggregation.id ?? aggregation.name ?? `aggregation-${aggregationIndex + 1}`;
    const missing = aggregation.tradeIds.filter((id) => !indexById.has(id));
    const members = [
      ...new Set(aggregation.tradeIds.map((id) => indexById.get(id)).filter((index): index is number => index !== undefined)),
    ];
    if (missing.length > 0 || members.length < 2) {
      warnings.push({
        code: "QBI_AGGREGATION_IGNORED",
        message: `QBI aggregation ${label} references missing trade IDs or fewer than two distinct trades; it was ignored.`,
      });
      return;
    }
    if (members.some((index) => expectDefined(trades[index]).isSstb)) {
      warnings.push({
        code: "QBI_AGGREGATION_SSTB_REJECTED",
        message: `QBI aggregation ${label} includes an SSTB trade. SSTB trades cannot be aggregated with other trades under Treas. Reg. section 1.199A-4; it was ignored.`,
      });
      return;
    }
    if (members.some((index) => assigned.has(index))) {
      warnings.push({
        code: "QBI_AGGREGATION_DUPLICATE_TRADE",
        message: `QBI aggregation ${label} reuses a trade already in another aggregation; it was ignored.`,
      });
      return;
    }
    const priorUses = labelCounts.get(label) ?? 0;
    labelCounts.set(label, priorUses + 1);
    if (priorUses > 0) {
      warnings.push({
        code: "QBI_AGGREGATION_DUPLICATE_ID",
        message: `QBI aggregation ${label} reuses an earlier aggregation identifier; each such group is evaluated separately and their wages and UBIA are never pooled with each other.`,
      });
    }
    const key = `aggregation-${aggregationIndex + 1}`;
    groupLabels.set(key, label);
    for (const index of members) {
      assigned.add(index);
      groupKeys[index] = key;
    }
  });
  return { groupKeys, groupLabels, warnings };
}

function calculateMultiTradeQbi(
  trades: readonly QbiTradeInput[],
  priorQbiLossCarryforwardCents: number,
  priorSstbLossCarryforwardCents: number,
  aggregations: readonly QbiAggregationInput[] | undefined,
  params: ReturnTaxParams,
  q: QbiInputs,
  math: LineMath,
  input: Pick<TaxReturnInput, "scheduleCBusinesses" | "k1s">,
): QbiDeduction {
  const { line, applyRationalRate } = math;
  const { taxableIncomeBeforeQbiCents } = q;
  const excessCents = taxableIncomeBeforeQbiCents - params.federal.qbiThresholdCents;
  const phaseoutRangeCents = params.federal.qbiPhaseInRangeCents;

  const sharedSeShares = allocateSharedSeDeductions(trades, q, math);
  const scaled = trades.map((trade, index) => {
    const pct = sstbApplicablePercent(trade.isSstb, excessCents, phaseoutRangeCents);
    const sharedSeDeductionCents = expectDefined(sharedSeShares[index]);
    const { w2WagesCents, ubiaCents } = resolveTradeW2AndUbia(trade, input, params, math);
    return {
      trade,
      sharedSeDeductionCents,
      scaledQbiCents: applyRationalRate(sumSafeCents([line(trade.qbiCents), -sharedSeDeductionCents]), pct.num, pct.den),
      scaledWagesCents: applyRationalRate(w2WagesCents, pct.num, pct.den),
      scaledUbiaCents: applyRationalRate(ubiaCents, pct.num, pct.den),
    };
  });

  const tieKeys = trades.map(tradeTieKey);
  const unitCents = math.wholeDollar ? 100 : 1;
  const { groupKeys, groupLabels, warnings } = aggregationAssignment(trades, aggregations);
  const groups = new Map<string, number[]>();
  groupKeys.forEach((groupKey, index) => {
    const key = groupKey ?? `single-${index}`;
    groups.set(key, [...(groups.get(key) ?? []), index]);
  });
  const units = [...groups.values()].map((members) => {
    const memberTieKeys = members.map((index) => tieKeys[index] ?? "");
    const unitTieKey = members.length === 1 ? (memberTieKeys[0] ?? "") : [...memberTieKeys].sort().join("\u0001");
    const memberTrades = members.map((index) => expectDefined(scaled[index]));
    const memberQbiCents = memberTrades.map(({ scaledQbiCents }) => scaledQbiCents);
    return {
      members,
      memberTieKeys,
      unitTieKey,
      isSstb: memberTrades.length === 1 && memberTrades.some(({ trade }) => trade.isSstb),
      combinedQbiCents: sumSafeCents(memberQbiCents),
      combinedWagesCents: sumSafeCents(memberTrades.map(({ scaledWagesCents }) => scaledWagesCents)),
      combinedUbiaCents: sumSafeCents(memberTrades.map(({ scaledUbiaCents }) => scaledUbiaCents)),
      memberPosWeights: memberQbiCents.map((cents) => Math.max(0, cents)),
      memberNegCents: sumSafeCents(memberQbiCents.map((cents) => Math.max(0, -cents))),
    };
  });

  const positiveWeights = units.map((unit) => Math.max(0, unit.combinedQbiCents));
  const currentNegativeQbiCents = sumSafeCents(units.map((unit) => Math.max(0, -unit.combinedQbiCents)));
  const priorTotal = Math.max(0, priorQbiLossCarryforwardCents);
  const priorSstb = Math.min(priorTotal, Math.max(0, priorSstbLossCarryforwardCents));
  const priorNonSstbCents = sumSafeCents([priorTotal, -priorSstb]);

  const unitTieKeys = units.map((unit) => unit.unitTieKey);
  const sstbWeights = units.map((unit) => (unit.isSstb ? Math.max(0, unit.combinedQbiCents) : 0));
  const positiveSstbCents = sumSafeCents(sstbWeights);
  const sstbAppliedTotal = Math.min(priorSstb, positiveSstbCents);
  const strandedSstbCents = sumSafeCents([priorSstb, -sstbAppliedTotal]);
  const sstbApplied = allocateCentsByBigIntWeights(sstbAppliedTotal, sstbWeights, unitCents, unitTieKeys);
  const adjustedWeights = zip(positiveWeights, sstbApplied).map(([weight, applied]) => sumSafeCents([weight, -applied]));
  const lossPoolCents = sumSafeCents([currentNegativeQbiCents, priorNonSstbCents]);
  const adjustedPositiveCents = sumSafeCents(adjustedWeights);
  const netNonPositive = lossPoolCents > 0 && adjustedPositiveCents <= lossPoolCents;
  const poolAllocated = netNonPositive
    ? [...adjustedWeights]
    : allocateCentsByBigIntWeights(lossPoolCents, adjustedWeights, unitCents, unitTieKeys);
  const qbiLossCarryforwardOutCents = sumSafeCents([
    netNonPositive ? sumSafeCents([lossPoolCents, -adjustedPositiveCents]) : 0,
    strandedSstbCents,
  ]);

  const unitNetQbi = zip(adjustedWeights, poolAllocated).map(([weight, allocated]) => sumSafeCents([weight, -allocated]));
  const unitAllocatedLosses = zip(sstbApplied, poolAllocated).map(([applied, allocated]) => sumSafeCents([applied, allocated]));

  const allocatedLosses = scaled.map(() => 0);
  const netQbi = scaled.map(() => 0);
  const components = scaled.map(() => 0);
  units.forEach((unit, unitIndex) => {
    const groupNetQbiCents = expectDefined(unitNetQbi[unitIndex]);
    if (groupNetQbiCents <= 0) {
      for (const [index, weight] of zip(unit.members, unit.memberPosWeights)) allocatedLosses[index] = weight;
      return;
    }
    const groupTotalLossCents = sumSafeCents([unit.memberNegCents, expectDefined(unitAllocatedLosses[unitIndex])]);
    const lossShares = allocateCentsByBigIntWeights(groupTotalLossCents, unit.memberPosWeights, unitCents, unit.memberTieKeys);
    const memberNetQbi = zip(unit.memberPosWeights, lossShares).map(([weight, loss]) => sumSafeCents([weight, -loss]));
    for (const [index, loss] of zip(unit.members, lossShares)) allocatedLosses[index] = loss;
    for (const [index, net] of zip(unit.members, memberNetQbi)) netQbi[index] = net;
    const componentCents = tradeComponentCents(
      groupNetQbiCents,
      unit.combinedWagesCents,
      unit.combinedUbiaCents,
      excessCents,
      phaseoutRangeCents,
      math,
    );
    if (componentCents <= 0) return;
    const shares = allocateCentsByBigIntWeights(componentCents, memberNetQbi, unitCents, unit.memberTieKeys);
    for (const [index, share] of zip(unit.members, shares)) components[index] = share;
  });

  const tradeResults: QbiTradeResult[] = scaled.map((s, idx) => {
    const groupKey = groupKeys[idx];
    const aggregationId = groupKey === undefined ? undefined : groupLabels.get(groupKey);
    return {
      ...(s.trade.id !== undefined && { id: s.trade.id }),
      ...(s.trade.name !== undefined && { name: s.trade.name }),
      ...(aggregationId !== undefined && { aggregationId }),
      scaledQbiCents: s.scaledQbiCents,
      ...(s.sharedSeDeductionCents > 0 && { sharedSeDeductionCents: s.sharedSeDeductionCents }),
      allocatedLossCents: expectDefined(allocatedLosses[idx]),
      netQbiCents: expectDefined(netQbi[idx]),
      componentCents: expectDefined(components[idx]),
      materialParticipation: s.trade.materialParticipation,
      scaledW2WagesCents: s.scaledWagesCents,
      scaledUbiaCents: s.scaledUbiaCents,
      isSstb: s.trade.isSstb,
    };
  });

  const businessQbiComponentCents = sumSafeCents(tradeResults.map((r) => r.componentCents));
  const reitQbiComponentCents = applyRationalRate(q.section199aDividendsCents, 1n, 5n);
  const qbiComponentCents = sumSafeCents([businessQbiComponentCents, reitQbiComponentCents]);
  const qbiIncomeLimitCents = applyRationalRate(Math.max(0, taxableIncomeBeforeQbiCents - q.netCapitalGainCents), 1n, 5n);
  const activeNetQbiCents = sumSafeCents(tradeResults.map((r) => (r.materialParticipation ? r.netQbiCents : 0)));
  const { minimumQbi } = params.federal;
  const minimumDeductionCents = minimumQbi && activeNetQbiCents >= minimumQbi.activeQbiThresholdCents ? minimumQbi.deductionCents : 0;
  const qbiDeductionCents = Math.max(minimumDeductionCents, Math.min(qbiComponentCents, qbiIncomeLimitCents));
  return {
    qbiDeductionCents,
    qbiLossCarryforwardOutCents,
    qbiSstbLossCarryforwardOutCents: strandedSstbCents,
    tradeResults,
    ...(warnings.length > 0 && { warnings }),
  };
}

export function calculateQbiDeduction(input: TaxReturnInput, params: ReturnTaxParams, q: QbiInputs, math: LineMath): QbiDeduction {
  const { line, applyRationalRate } = math;
  const priorQbiLossCarryforwardCents = line(input.priorQbiLossCarryforwardCents);
  const priorSstbLossCarryforwardCents = line(input.priorQbiSstbLossCarryforwardCents);
  if (input.qbiTrades && input.qbiTrades.length > 0) {
    return calculateMultiTradeQbi(
      input.qbiTrades,
      priorQbiLossCarryforwardCents,
      priorSstbLossCarryforwardCents,
      input.qbiAggregations,
      params,
      q,
      math,
      input,
    );
  }
  const priorSstbInput = Math.min(Math.max(0, priorSstbLossCarryforwardCents), Math.max(0, priorQbiLossCarryforwardCents));
  const strandedPriorSstbCents = input.qbiIsSstb ? 0 : priorSstbInput;
  const applicablePriorLossCents = sumSafeCents([priorQbiLossCarryforwardCents, -strandedPriorSstbCents]);
  const { taxableIncomeBeforeQbiCents } = q;
  const currentBusinessQbiCents = sumSafeCents([
    q.scheduleCNetProfitCents,
    q.scheduleFNetProfitCents ?? 0,
    -q.deductibleHalfSeTaxCents,
    -(q.seRetirementDeductionCents ?? 0),
    -(q.seHealthInsuranceDeductionCents ?? 0),
  ]);
  const qbiExcessOverThresholdCents = taxableIncomeBeforeQbiCents - params.federal.qbiThresholdCents;
  const qbiPhaseoutRangeCents = params.federal.qbiPhaseInRangeCents;
  const sstbApplicablePercentage: Rational =
    !input.qbiIsSstb || qbiExcessOverThresholdCents <= 0
      ? { num: 1n, den: 1n }
      : qbiExcessOverThresholdCents >= qbiPhaseoutRangeCents
        ? { num: 0n, den: 1n }
        : { num: BigInt(qbiPhaseoutRangeCents) - BigInt(qbiExcessOverThresholdCents), den: BigInt(qbiPhaseoutRangeCents) };
  const scheduleALine = (cents: number): number => applyRationalRate(cents, sstbApplicablePercentage.num, sstbApplicablePercentage.den);
  const applicableBusinessQbiCents = scheduleALine(currentBusinessQbiCents);
  const rawW2WagesCents = input.qbiW2WagesCents > 0 ? line(input.qbiW2WagesCents) : line(q.extractedW2WagesCents ?? 0);
  const rawUbiaCents = input.qbiUbiaCents > 0 ? line(input.qbiUbiaCents) : line(q.extractedUbiaCents ?? 0);
  const qbiW2WagesCents = scheduleALine(rawW2WagesCents);
  const qbiUbiaCents = scheduleALine(rawUbiaCents);
  const netBusinessQbiCents = sumSafeCents([applicableBusinessQbiCents, -applicablePriorLossCents]);
  const tentativeBusinessQbiComponentCents = netBusinessQbiCents > 0 ? applyRationalRate(netBusinessQbiCents, 1n, 5n) : 0;
  const qbiWageLimitCents = applyRationalRate(qbiW2WagesCents, 1n, 2n);
  const qbiWageUbiaLimitCents = sumSafeCents([applyRationalRate(qbiW2WagesCents, 1n, 4n), applyRationalRate(qbiUbiaCents, 1n, 40n)]);
  const qbiGreaterLimitCents = Math.max(qbiWageLimitCents, qbiWageUbiaLimitCents);
  const qbiLimitedComponentCents = Math.min(tentativeBusinessQbiComponentCents, qbiGreaterLimitCents);
  const qbiInPhaseIn = qbiExcessOverThresholdCents > 0 && qbiExcessOverThresholdCents < qbiPhaseoutRangeCents;
  const qbiPhasedInComponentCents =
    qbiInPhaseIn && tentativeBusinessQbiComponentCents > qbiGreaterLimitCents
      ? tentativeBusinessQbiComponentCents -
        applyRationalRate(
          tentativeBusinessQbiComponentCents - qbiGreaterLimitCents,
          BigInt(qbiExcessOverThresholdCents),
          BigInt(qbiPhaseoutRangeCents),
        )
      : 0;
  const businessQbiComponentCents =
    qbiExcessOverThresholdCents <= 0 ? tentativeBusinessQbiComponentCents : Math.max(qbiLimitedComponentCents, qbiPhasedInComponentCents);
  const qbiLossCarryforwardOutCents = sumSafeCents([netBusinessQbiCents < 0 ? -netBusinessQbiCents : 0, strandedPriorSstbCents]);

  const reitQbiComponentCents = applyRationalRate(q.section199aDividendsCents, 1n, 5n);
  const qbiComponentCents = sumSafeCents([businessQbiComponentCents, reitQbiComponentCents]);
  const qbiIncomeLimitCents = applyRationalRate(Math.max(0, taxableIncomeBeforeQbiCents - q.netCapitalGainCents), 1n, 5n);
  const { minimumQbi } = params.federal;
  const minimumDeductionCents =
    minimumQbi && input.qbiMaterialParticipation && netBusinessQbiCents >= minimumQbi.activeQbiThresholdCents
      ? minimumQbi.deductionCents
      : 0;
  const qbiDeductionCents = Math.max(minimumDeductionCents, Math.min(qbiComponentCents, qbiIncomeLimitCents));
  return { qbiDeductionCents, qbiLossCarryforwardOutCents, qbiSstbLossCarryforwardOutCents: strandedPriorSstbCents };
}
