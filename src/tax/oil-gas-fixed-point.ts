import { standaloneOilGasRoyaltiesFor } from "./business-investor-breaks.js";
import type { EngineWarning } from "./core/engine-warning.js";
import type { LineMath } from "./core/line-math.js";
import { expectDefined, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";
import type { calculateFederalAdjustedIncome } from "./federal-adjusted-income.js";
import { MAX_FIXED_POINT_ITERATIONS } from "./federal-adjusted-income-fixed-point.js";
import { calculateFederalDeductions } from "./federal-deductions.js";
import { calculateFederalIncomeSources } from "./federal-income-sources.js";
import { tips8919IncomeCents } from "./federal-other-taxes.js";
import { form1116GrossIncome } from "./form-1116-gross-income.js";
import type { Form8582Result } from "./form-8582.js";
import { resolveDeductionsWithIrc1341 } from "./irc-1341.js";
import { allocateIdcPreferenceCents, type OilGasBreaksResult, type OilGasPropertyResult, updateOilGasWarnings } from "./oil-gas-breaks.js";
import { limitPassiveLossWithSection1231 } from "./pass-through-gains.js";
import { applyQcdScheduleAGuard } from "./qcd.js";
import type { ExpandedScheduleK1s } from "./schedule-k1-routing.js";
import { calculateCoordinatedAdjustedIncome } from "./se-health-ptc-iteration.js";
import type { WashSaleChainResult } from "./wash-sale-chains.js";

function passiveOilGasDisallowedCents(
  sources: ReturnType<typeof calculateFederalIncomeSources>,
  form8582: Form8582Result | undefined,
): Map<OilGasPropertyResult, number> {
  const disallowed = new Map<OilGasPropertyResult, number>();
  for (const act of form8582?.activities ?? []) {
    if (act.sourceKind !== "oil_gas_working_interest" || act.sourceIndex === undefined) continue;
    const prop = sources.standalonePassiveOilGasWorkingInterests[act.sourceIndex];
    if (prop) disallowed.set(prop, act.disallowedCarryforwardOutCents);
  }
  return disallowed;
}

function percentageDepletionAddBackCents(
  oilGas: OilGasBreaksResult,
  sources: ReturnType<typeof calculateFederalIncomeSources>,
  form8582: Form8582Result | undefined,
  input: TaxReturnInput,
  math: LineMath,
): number {
  const activeRoyalties = new Set(standaloneOilGasRoyaltiesFor(oilGas.properties, input, math.line));
  const passiveDisallowed = passiveOilGasDisallowedCents(sources, form8582);
  return sumSafeCents(
    oilGas.properties.map((prop) => {
      const pctDep = prop.allowedDepletionCents === prop.allowedPercentageDepletionCents ? prop.allowedPercentageDepletionCents : 0;
      if (pctDep === 0) return 0;
      if (prop.source === "schedule_c" || prop.nonpassiveWorkingInterest || activeRoyalties.has(prop)) return pctDep;
      const disallowed = passiveDisallowed.get(prop);
      if (disallowed === undefined) return 0;
      return Math.max(0, sumSafeCents([pctDep, -disallowed]));
    }),
  );
}

export function resolveFederalIncomeAndDeductions(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  math: LineMath,
  chain?: WashSaleChainResult,
  k1Expansion?: ExpandedScheduleK1s,
) {
  const evaluatePass = (oilGasTaxableBaseOverrideCents?: number) => {
    const sources = calculateFederalIncomeSources(input, params, math, chain, oilGasTaxableBaseOverrideCents, k1Expansion);
    const effectiveInput = sources.effectiveInput;
    const wagesCents = sumSafeCents([sources.wagesBeforeTipsCents, tips8919IncomeCents(input, params, math)]);
    const unmergedK1CharitableCashCents = k1Expansion?.unmergedCharitableCashCents ?? 0;
    const adj = calculateCoordinatedAdjustedIncome(effectiveInput, params, math, wagesCents, sources, unmergedK1CharitableCashCents);
    const effSources = { ...sources, taxableInterestCents: adj.taxableInterestCents, usTreasuryInterestCents: adj.usTreasuryInterestCents };
    const qcdDeductionGuard = applyQcdScheduleAGuard(effectiveInput, adj.qcd, math);
    const dedEval = resolveDeductionsWithIrc1341(effectiveInput, params, math, adj.agiCents, adj.specialLine16Extras, (x) =>
      calculateFederalDeductions(qcdDeductionGuard.input, params, math, effSources, adj.agiCents, adj, x, unmergedK1CharitableCashCents),
    );
    const { ded } = dedEval;
    const taxableBeforeQbiCents = sumSafeCents([adj.agiCents, -ded.deductionCents, -ded.obbbDeductionsCents]);
    const taxableIncomeBeforeFloorCents = sumSafeCents([taxableBeforeQbiCents, -ded.qbiDeductionCents]);
    return {
      sources,
      effectiveInput,
      wagesCents,
      adj,
      effSources,
      qcdDeductionGuard,
      dedEval,
      taxableBeforeQbiCents,
      taxableIncomeBeforeFloorCents,
      form1116Gross: form1116GrossIncome(input, params.includesSpouseWages, math, sources, adj, k1Expansion),
    };
  };

  let pass = evaluatePass();
  if (input.oilGasBreaks?.taxableIncomeBeforeDepletionOverrideCents !== undefined) {
    return pass;
  }

  let curBaseCents = -1;
  const seenBases = new Set<number>();
  for (let step = 0; step < MAX_FIXED_POINT_ITERATIONS; step++) {
    const { oilGasBreaks } = pass.sources;
    if (!oilGasBreaks) break;
    const pctDepletionCents = percentageDepletionAddBackCents(oilGasBreaks, pass.sources, pass.adj.form8582, input, math);
    const nextBaseCents = Math.max(0, sumSafeCents([pass.taxableIncomeBeforeFloorCents, pctDepletionCents]));
    if (nextBaseCents === curBaseCents || seenBases.has(nextBaseCents)) break;
    seenBases.add(nextBaseCents);
    curBaseCents = nextBaseCents;
    pass = evaluatePass(curBaseCents);
  }
  return pass;
}

function computePassiveOilGasAmtAdjustments(
  sources: ReturnType<typeof calculateFederalIncomeSources>,
  adj: ReturnType<typeof calculateFederalAdjustedIncome>,
) {
  const passiveProps = sources.standalonePassiveOilGasWorkingInterests;
  const [passiveInput, params, incomeBefore, adjustments, math, addRental, royalties, halfSe] = adj.passiveArgs;
  const scheduleEWithPreferences = (preferenceCents: (prop: OilGasPropertyResult) => number): number => {
    if (passiveProps.every((p) => preferenceCents(p) === 0)) return adj.scheduleEOrdinaryIncomeCents;
    const props = passiveProps.map((p) => ({ ...p, netOilGasIncomeCents: sumSafeCents([p.netOilGasIncomeCents, preferenceCents(p)]) }));
    return limitPassiveLossWithSection1231(passiveInput, params, incomeBefore, adjustments, math, addRental, royalties, halfSe, props)
      .scheduleEOrdinaryIncomeCents;
  };
  const depletionOnlyCents = scheduleEWithPreferences((p) => p.excessDepletionAmtPreferenceCents);
  const with57a2eCents = scheduleEWithPreferences((p) => sumSafeCents([p.idcAmtPreferenceCents, p.excessDepletionAmtPreferenceCents]));
  const without57a2eCents = scheduleEWithPreferences((p) =>
    sumSafeCents([p.idcAmtPreferenceCents, p.excessDepletionAmtPreferenceCents, p.independentProducerExcessIdcCents]),
  );
  return {
    passiveDepletionAmtAdjustmentCents: sumSafeCents([depletionOnlyCents, -adj.scheduleEOrdinaryIncomeCents]),
    passiveAmtAdjustmentCents: sumSafeCents([with57a2eCents, -adj.scheduleEOrdinaryIncomeCents]),
    passiveIndependentIdcAmtDeltaCents: sumSafeCents([without57a2eCents, -with57a2eCents]),
  };
}

function reallocateIdcPreferencesForSuspendedLosses(
  properties: readonly OilGasPropertyResult[],
  passiveDisallowed: ReadonlyMap<OilGasPropertyResult, number>,
  math: LineMath,
): OilGasPropertyResult[] {
  const allowed = properties.map((prop) => {
    const suspendedCents = passiveDisallowed.get(prop) ?? 0;
    const deductionsCents = sumSafeCents([prop.operatingExpensesCents, prop.idcDeductionCents, prop.allowedDepletionCents]);
    const allowedPortion = (cents: number): number =>
      suspendedCents === 0
        ? cents
        : math.roundRational(BigInt(cents) * BigInt(sumSafeCents([deductionsCents, -suspendedCents])), BigInt(deductionsCents));
    const excessIdcCents = allowedPortion(prop.excessIdcCents);
    const amtNetCents = sumSafeCents([
      prop.netOilGasIncomeCents,
      suspendedCents,
      excessIdcCents,
      allowedPortion(prop.excessDepletionAmtPreferenceCents),
    ]);
    return { excessIdcCents, amtNetCents };
  });
  const shares = allocateIdcPreferenceCents(
    allowed.map((a) => a.excessIdcCents),
    sumSafeCents(allowed.map((a) => a.amtNetCents)),
    math,
  );
  return properties.map((prop, index) => {
    if (passiveDisallowed.has(prop)) return prop;
    const shareCents = expectDefined(shares[index]);
    return prop.independentProducerExcessIdcCents > 0
      ? { ...prop, independentProducerExcessIdcCents: shareCents }
      : prop.idcAmtPreferenceCents > 0
        ? { ...prop, idcAmtPreferenceCents: shareCents }
        : prop;
  });
}

export function reconcilePassiveOilGasAmt(
  sources: ReturnType<typeof calculateFederalIncomeSources>,
  adj: ReturnType<typeof calculateFederalAdjustedIncome>,
  warnings: EngineWarning[],
): OilGasBreaksResult | undefined {
  const { oilGasBreaks } = sources;
  if (!oilGasBreaks || sources.standalonePassiveOilGasWorkingInterests.length === 0) return oilGasBreaks;
  const { passiveAmtAdjustmentCents, passiveDepletionAmtAdjustmentCents, passiveIndependentIdcAmtDeltaCents } =
    computePassiveOilGasAmtAdjustments(sources, adj);
  const passiveDisallowed = passiveOilGasDisallowedCents(sources, adj.form8582);
  const properties = [...passiveDisallowed.values()].some((cents) => cents > 0)
    ? reallocateIdcPreferencesForSuspendedLosses(oilGasBreaks.properties, passiveDisallowed, adj.passiveArgs[4])
    : oilGasBreaks.properties;
  const nonPassive = properties.filter((p) => !passiveDisallowed.has(p));
  const nonIndependentIdcAmtPreferenceCents = sumSafeCents(nonPassive.map((p) => p.idcAmtPreferenceCents));
  const totalExcessDepletionAmtPreferenceCents = sumSafeCents(nonPassive.map((p) => p.excessDepletionAmtPreferenceCents));
  const updated: OilGasBreaksResult = {
    ...oilGasBreaks,
    properties,
    nonIndependentIdcAmtPreferenceCents,
    independentProducerExcessIdcCents: sumSafeCents([
      ...nonPassive.map((p) => p.independentProducerExcessIdcCents),
      passiveIndependentIdcAmtDeltaCents,
    ]),
    totalIdcAmtPreferenceCents: nonIndependentIdcAmtPreferenceCents,
    totalExcessDepletionAmtPreferenceCents,
    ...(passiveAmtAdjustmentCents !== 0 && { passiveAmtAdjustmentCents }),
    ...(passiveDepletionAmtAdjustmentCents !== 0 && { passiveDepletionAmtAdjustmentCents }),
    totalAmtPreferenceCents: sumSafeCents([
      nonIndependentIdcAmtPreferenceCents,
      totalExcessDepletionAmtPreferenceCents,
      passiveAmtAdjustmentCents,
    ]),
  };
  updateOilGasWarnings(updated, warnings);
  return updated;
}

export function oilGasDeferralAmtPreferenceCents(oilGasBreaks: OilGasBreaksResult | undefined): number {
  return sumSafeCents([
    oilGasBreaks?.nonIndependentIdcAmtPreferenceCents ?? 0,
    oilGasBreaks?.passiveAmtAdjustmentCents ?? 0,
    -(oilGasBreaks?.passiveDepletionAmtAdjustmentCents ?? 0),
  ]);
}
