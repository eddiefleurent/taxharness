import type { EngineWarning } from "./core/engine-warning.js";
import type { LineMath } from "./core/line-math.js";
import { allocateProportionallyExact, expectDefined, formatUsd, sumSafeCents } from "./core/money.js";
import type { OilGasBreaksInput, OilGasPropertyInput } from "./core/schemas.js";

interface AttachedOilGasPropertyInput {
  property: OilGasPropertyInput;
  owner: "primary" | "spouse";
  businessIndex: number;
}

export interface OilGasPropertyResult {
  id?: string;
  propertyName: string;
  owner: "primary" | "spouse";
  source: "standalone" | "schedule_c";
  businessIndex?: number;
  isWorkingInterest: boolean;
  nonpassiveWorkingInterest: boolean;
  grossIncomeCents: number;
  operatingExpensesCents: number;
  idcIncurredCents: number;
  idcDeductionCents: number;
  excessIdcCents: number;
  tentativePercentageDepletionCents: number;
  propertyNetIncomeLimitCents: number;
  propertyLimitedPercentageDepletionCents: number;
  allowedPercentageDepletionCents: number;
  allowedDepletionCents: number;
  depletionCarryforwardOutCents: number;
  isIndependentProducer: boolean;
  idcAmtPreferenceCents: number;
  independentProducerExcessIdcCents: number;
  excessDepletionAmtPreferenceCents: number;
  netOilGasIncomeCents: number;
}

export interface OilGasBreaksResult {
  properties: OilGasPropertyResult[];
  totalGrossIncomeCents: number;
  totalIdcDeductionCents: number;
  totalTentativePercentageDepletionCents: number;
  taxableIncome65PercentCapCents: number;
  totalAllowedPercentageDepletionCents: number;
  totalAllowedDepletionCents: number;
  depletionCarryforwardOutCents: number;
  nonIndependentIdcAmtPreferenceCents: number;
  independentProducerExcessIdcCents: number;
  totalIdcAmtPreferenceCents: number;
  totalExcessDepletionAmtPreferenceCents: number;
  passiveAmtAdjustmentCents?: number;
  passiveDepletionAmtAdjustmentCents?: number;
  totalAmtPreferenceCents: number;
  totalDeductionDeltaCents: number;
}

export function capIndependentProducerIdcPreferenceCents(
  amtiBeforeIndependentIdcCents: number,
  independentProducerExcessIdcCents: number | undefined,
  math: Pick<LineMath, "line" | "applyRationalRate">,
): number {
  const excessIdcCents = Math.max(0, math.line(independentProducerExcessIdcCents ?? 0));
  if (excessIdcCents === 0) return 0;
  const amtiWithout57a2eCents = sumSafeCents([amtiBeforeIndependentIdcCents, excessIdcCents]);
  const exclusionCapCents = math.applyRationalRate(Math.max(0, amtiWithout57a2eCents), 40n, 100n);
  return Math.max(0, sumSafeCents([excessIdcCents, -exclusionCapCents]));
}

function oilGasIdcWarningMessage(
  totalIdcDeductionCents: number,
  properties: readonly OilGasPropertyResult[],
  totalIdcAmtPreferenceCents: number,
  passiveAmtAdjustmentCents = 0,
): string {
  const hasNonpassive = properties.some((p) => p.nonpassiveWorkingInterest);
  const hasPassiveWorking = properties.some((p) => p.isWorkingInterest && !p.nonpassiveWorkingInterest);
  const passiveDetail =
    hasNonpassive && hasPassiveWorking
      ? " qualifies for the IRC 469(c)(3) nonpassive working-interest exception for unlimited-liability interests; limited-liability working interests are passive under IRC 469(c)(3)(A) and tracked on Form 8582"
      : hasNonpassive
        ? " qualifies for the IRC 469(c)(3) nonpassive working-interest exception"
        : hasPassiveWorking
          ? " is from a limited-liability working interest, which is passive under IRC 469(c)(3)(A) and tracked on Form 8582"
          : "";
  const idcDetail =
    totalIdcAmtPreferenceCents > 0
      ? ` Excess IDC AMT preference of ${formatUsd(totalIdcAmtPreferenceCents)} is included on Form 6251, line 2t.`
      : "";
  const passiveAmtDetail =
    passiveAmtAdjustmentCents > 0
      ? ` Passive oil and gas AMT adjustment of ${formatUsd(passiveAmtAdjustmentCents)} is included on Form 6251, line 2m.`
      : "";
  return `IRC 263(c) intangible drilling costs deduction (${formatUsd(totalIdcDeductionCents)})${passiveDetail}.${idcDetail}${passiveAmtDetail}`;
}

function oilGasDepletionWarningMessage(
  totalAllowedDepletionCents: number,
  depletionCarryforwardOutCents: number,
  totalExcessDepletionAmtPreferenceCents: number,
): string {
  return `IRC 613A oil and gas depletion allowed: ${formatUsd(totalAllowedDepletionCents)}${depletionCarryforwardOutCents > 0 ? ` (${formatUsd(depletionCarryforwardOutCents)} disallowed by the 65% taxable-income limit and carried forward)` : ""}.${totalExcessDepletionAmtPreferenceCents > 0 ? ` Excess depletion AMT preference of ${formatUsd(totalExcessDepletionAmtPreferenceCents)} is included on Form 6251, line 2d.` : ""}`;
}

export function updateOilGasWarnings(result: OilGasBreaksResult, warnings: EngineWarning[]): void {
  const idcIdx = warnings.findIndex((w) => w.code === "OIL_GAS_IDC_WORKING_INTEREST");
  if (idcIdx >= 0) {
    warnings[idcIdx] = {
      code: "OIL_GAS_IDC_WORKING_INTEREST",
      message: oilGasIdcWarningMessage(
        result.totalIdcDeductionCents,
        result.properties,
        result.totalIdcAmtPreferenceCents,
        result.passiveAmtAdjustmentCents ?? 0,
      ),
    };
  }
  const depIdx = warnings.findIndex((w) => w.code === "OIL_GAS_PERCENTAGE_DEPLETION");
  if (depIdx >= 0) {
    warnings[depIdx] = {
      code: "OIL_GAS_PERCENTAGE_DEPLETION",
      message: oilGasDepletionWarningMessage(
        result.totalAllowedDepletionCents,
        result.depletionCarryforwardOutCents,
        result.totalExcessDepletionAmtPreferenceCents,
      ),
    };
  }
}

export function applyCappedIndependentIdcPreference(
  oilGasBreaks: OilGasBreaksResult | undefined,
  cappedIndependentIdcCents: number,
  warnings: EngineWarning[],
): OilGasBreaksResult | undefined {
  if (!oilGasBreaks || cappedIndependentIdcCents <= 0) return oilGasBreaks;
  const totalIdcAmtPreferenceCents = sumSafeCents([oilGasBreaks.nonIndependentIdcAmtPreferenceCents, cappedIndependentIdcCents]);
  const totalAmtPreferenceCents = sumSafeCents([
    totalIdcAmtPreferenceCents,
    oilGasBreaks.totalExcessDepletionAmtPreferenceCents,
    oilGasBreaks.passiveAmtAdjustmentCents ?? 0,
  ]);
  const updated: OilGasBreaksResult = { ...oilGasBreaks, totalIdcAmtPreferenceCents, totalAmtPreferenceCents };
  updateOilGasWarnings(updated, warnings);
  return updated;
}

export function oilGasIdcDeductionCents(
  prop: OilGasPropertyInput,
  { line, applyRationalRate }: Pick<LineMath, "line" | "applyRationalRate">,
): number {
  const idcIncurredCents = line(prop.intangibleDrillingCostsCents);
  return prop.electIdcAmortization60Months ? applyRationalRate(idcIncurredCents, 1n, 5n) : idcIncurredCents;
}

export interface OilGasBreaksEvaluation {
  result: OilGasBreaksResult;
  warnings: EngineWarning[];
}

export function calculateOilGasBreaks(
  input: OilGasBreaksInput | undefined,
  extraProperties: readonly (OilGasPropertyInput | AttachedOilGasPropertyInput)[],
  taxableIncomeBeforeDepletionCents: number,
  math: LineMath,
): OilGasBreaksEvaluation | undefined {
  const allProps = [
    ...(input?.properties ?? []).map((prop) => ({
      prop,
      owner: "primary" as const,
      source: "standalone" as const,
      businessIndex: undefined,
    })),
    ...extraProperties.map((entry) =>
      "property" in entry
        ? { prop: entry.property, owner: entry.owner, source: "schedule_c" as const, businessIndex: entry.businessIndex }
        : { prop: entry, owner: "primary" as const, source: "schedule_c" as const, businessIndex: undefined },
    ),
  ];
  if (allProps.length === 0) return undefined;

  const { line, applyRationalRate } = math;
  const preliminary = allProps.map(({ prop, owner, source, businessIndex }) => {
    const grossIncomeCents = line(prop.grossIncomeCents);
    const operatingExpensesCents = line(prop.operatingExpensesCents);
    const idcIncurredCents = line(prop.intangibleDrillingCostsCents);
    const idcDeductionCents = oilGasIdcDeductionCents(prop, math);
    const netIncomeBeforeDepletionCents = Math.max(0, sumSafeCents([grossIncomeCents, -operatingExpensesCents, -idcDeductionCents]));
    const rate = BigInt(prop.percentageDepletionRatePercent);
    const tentativePercentageDepletionCents = prop.isIndependentProducer ? applyRationalRate(grossIncomeCents, rate, 100n) : 0;
    const propertyLimitedPercentageDepletionCents = Math.min(tentativePercentageDepletionCents, netIncomeBeforeDepletionCents);
    const priorCarry = line(prop.priorDepletionCarryforwardCents);
    const availablePercentageDepletionCents = sumSafeCents([propertyLimitedPercentageDepletionCents, priorCarry]);

    let excessIdcCents = 0;
    if (!prop.electIdcAmortization60Months && idcIncurredCents > 0) {
      const straightLine10YrCents = applyRationalRate(idcIncurredCents, 1n, 10n);
      excessIdcCents = Math.max(0, sumSafeCents([idcIncurredCents, -straightLine10YrCents]));
    }

    return {
      prop,
      owner,
      source,
      businessIndex,
      grossIncomeCents,
      operatingExpensesCents,
      idcIncurredCents,
      idcDeductionCents,
      netIncomeBeforeDepletionCents,
      tentativePercentageDepletionCents,
      propertyLimitedPercentageDepletionCents,
      availablePercentageDepletionCents,
      costDepletionCents: line(prop.costDepletionCents),
      adjustedBasisBeforeDepletionCents: line(prop.adjustedBasisBeforeDepletionCents),
      excessIdcCents,
    };
  });

  const totalGrossIncomeCents = sumSafeCents(preliminary.map((p) => p.grossIncomeCents));
  const totalIdcDeductionCents = sumSafeCents(preliminary.map((p) => p.idcDeductionCents));
  const totalTentativePercentageDepletionCents = sumSafeCents(preliminary.map((p) => p.tentativePercentageDepletionCents));
  const effectiveTaxableBaseCents =
    input?.taxableIncomeBeforeDepletionOverrideCents !== undefined
      ? line(input.taxableIncomeBeforeDepletionOverrideCents)
      : Math.max(0, taxableIncomeBeforeDepletionCents);
  const taxableIncome65PercentCapCents = applyRationalRate(effectiveTaxableBaseCents, 65n, 100n);

  const activePct = preliminary.map((p) => p.availablePercentageDepletionCents > p.costDepletionCents);
  let totalAvailablePercentageDepletionCents = 0;
  let totalAllowedPercentageDepletionCents = 0;
  let pctShares: number[] = preliminary.map(() => 0);

  for (;;) {
    totalAvailablePercentageDepletionCents = sumSafeCents(
      preliminary.map((p, idx) => (activePct[idx] ? p.availablePercentageDepletionCents : 0)),
    );
    totalAllowedPercentageDepletionCents = Math.min(totalAvailablePercentageDepletionCents, taxableIncome65PercentCapCents);
    const weights = preliminary.map((p, idx) => (activePct[idx] ? p.availablePercentageDepletionCents : 0));
    pctShares =
      totalAllowedPercentageDepletionCents < totalAvailablePercentageDepletionCents && totalAvailablePercentageDepletionCents > 0
        ? allocateProportionallyExact(totalAllowedPercentageDepletionCents, weights, (num, den) => Number((num * 2n + den) / (den * 2n)))
        : weights;
    let droppedAny = false;
    for (let idx = 0; idx < preliminary.length; idx += 1) {
      const item = preliminary[idx];
      if (item && activePct[idx] && item.costDepletionCents > 0 && expectDefined(pctShares[idx]) <= item.costDepletionCents) {
        activePct[idx] = false;
        droppedAny = true;
      }
    }
    if (!droppedAny) break;
  }

  const depletionCarryforwardOutCents = Math.max(
    0,
    sumSafeCents([totalAvailablePercentageDepletionCents, -totalAllowedPercentageDepletionCents]),
  );

  const depleted = preliminary.map((item, idx) => {
    const allowedPercentageDepletionCents = expectDefined(pctShares[idx]);
    const allowedDepletionCents = Math.max(item.costDepletionCents, allowedPercentageDepletionCents);
    const excessDepletionAmtPreferenceCents = item.prop.isIndependentProducer
      ? 0
      : Math.max(0, sumSafeCents([allowedDepletionCents, -item.adjustedBasisBeforeDepletionCents]));
    return { ...item, allowedPercentageDepletionCents, allowedDepletionCents, excessDepletionAmtPreferenceCents };
  });

  const amtNetOilGasIncomeCents = sumSafeCents(
    depleted.map((item) =>
      sumSafeCents([
        item.grossIncomeCents,
        -item.operatingExpensesCents,
        -item.idcDeductionCents,
        item.excessIdcCents,
        -item.allowedDepletionCents,
        item.excessDepletionAmtPreferenceCents,
      ]),
    ),
  );
  const excessIdcByProperty = depleted.map((item) => item.excessIdcCents);
  const idcPreferenceShares = allocateIdcPreferenceCents(excessIdcByProperty, amtNetOilGasIncomeCents, math);

  const properties: OilGasPropertyResult[] = depleted.map((item, idx) => {
    const { allowedPercentageDepletionCents, allowedDepletionCents, excessDepletionAmtPreferenceCents } = item;
    const nonpassiveWorkingInterest = item.prop.isWorkingInterest && !item.prop.limitedLiability;
    const netOilGasIncomeCents = sumSafeCents([
      item.grossIncomeCents,
      -item.operatingExpensesCents,
      -item.idcDeductionCents,
      -allowedDepletionCents,
    ]);
    return {
      ...(item.prop.id && { id: item.prop.id }),
      propertyName: item.prop.propertyName.trim(),
      owner: item.owner,
      source: item.source,
      ...(item.businessIndex !== undefined && { businessIndex: item.businessIndex }),
      isWorkingInterest: item.prop.isWorkingInterest,
      nonpassiveWorkingInterest,
      grossIncomeCents: item.grossIncomeCents,
      operatingExpensesCents: item.operatingExpensesCents,
      idcIncurredCents: item.idcIncurredCents,
      idcDeductionCents: item.idcDeductionCents,
      excessIdcCents: item.excessIdcCents,
      tentativePercentageDepletionCents: item.tentativePercentageDepletionCents,
      propertyNetIncomeLimitCents: item.netIncomeBeforeDepletionCents,
      propertyLimitedPercentageDepletionCents: item.propertyLimitedPercentageDepletionCents,
      allowedPercentageDepletionCents,
      allowedDepletionCents,
      depletionCarryforwardOutCents: activePct[idx]
        ? Math.max(0, sumSafeCents([item.availablePercentageDepletionCents, -allowedPercentageDepletionCents]))
        : 0,
      isIndependentProducer: item.prop.isIndependentProducer,
      idcAmtPreferenceCents: item.prop.isIndependentProducer ? 0 : expectDefined(idcPreferenceShares[idx]),
      independentProducerExcessIdcCents: item.prop.isIndependentProducer ? expectDefined(idcPreferenceShares[idx]) : 0,
      excessDepletionAmtPreferenceCents,
      netOilGasIncomeCents,
    };
  });

  const totalAllowedDepletionCents = sumSafeCents(properties.map((p) => p.allowedDepletionCents));
  const nonIndependentIdcAmtPreferenceCents = sumSafeCents(properties.map((p) => p.idcAmtPreferenceCents));
  const independentProducerExcessIdcCents = sumSafeCents(properties.map((p) => p.independentProducerExcessIdcCents));
  const totalIdcAmtPreferenceCents = nonIndependentIdcAmtPreferenceCents;
  const totalExcessDepletionAmtPreferenceCents = sumSafeCents(properties.map((p) => p.excessDepletionAmtPreferenceCents));
  const totalAmtPreferenceCents = sumSafeCents([totalIdcAmtPreferenceCents, totalExcessDepletionAmtPreferenceCents]);
  const totalDeductionDeltaCents = sumSafeCents([totalIdcDeductionCents, totalAllowedDepletionCents]);

  const warnings: EngineWarning[] = [];
  if (totalIdcDeductionCents > 0) {
    warnings.push({
      code: "OIL_GAS_IDC_WORKING_INTEREST",
      message: oilGasIdcWarningMessage(totalIdcDeductionCents, properties, totalIdcAmtPreferenceCents),
    });
  }
  if (totalAllowedDepletionCents > 0 || depletionCarryforwardOutCents > 0) {
    warnings.push({
      code: "OIL_GAS_PERCENTAGE_DEPLETION",
      message: oilGasDepletionWarningMessage(
        totalAllowedDepletionCents,
        depletionCarryforwardOutCents,
        totalExcessDepletionAmtPreferenceCents,
      ),
    });
  }

  return {
    result: {
      properties,
      totalGrossIncomeCents,
      totalIdcDeductionCents,
      totalTentativePercentageDepletionCents,
      taxableIncome65PercentCapCents,
      totalAllowedPercentageDepletionCents,
      totalAllowedDepletionCents,
      depletionCarryforwardOutCents,
      nonIndependentIdcAmtPreferenceCents,
      independentProducerExcessIdcCents,
      totalIdcAmtPreferenceCents,
      totalExcessDepletionAmtPreferenceCents,
      totalAmtPreferenceCents,
      totalDeductionDeltaCents,
    },
    warnings,
  };
}

export function allocateIdcPreferenceCents(
  excessIdcByProperty: readonly number[],
  amtNetOilGasIncomeCents: number,
  { applyRationalRate, roundRational }: Pick<LineMath, "applyRationalRate" | "roundRational">,
): number[] {
  const idcPreferenceBeforeExceptionCents = Math.max(
    0,
    sumSafeCents([sumSafeCents(excessIdcByProperty), -applyRationalRate(Math.max(0, amtNetOilGasIncomeCents), 65n, 100n)]),
  );
  return allocateProportionallyExact(idcPreferenceBeforeExceptionCents, excessIdcByProperty, roundRational);
}
