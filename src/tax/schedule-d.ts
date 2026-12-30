import { buildCapitalLotContext, type CapitalLotContext } from "./capital-lot-context.js";
import { effectiveWashSaleCents, form8949GainLossCents } from "./core/capital-adjustments.js";
import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import { excludeSpouseW2sAndMiscs, type ReturnTaxParams } from "./core/params.js";
import type { CapitalLot, TaxReturnInput } from "./core/schemas.js";
import { exactLotColumns, sumColumns } from "./form-8949-allocation.js";
import { LONG_TERM_LINE_BOXES, lotsInBoxes, type ReportingBox, SHORT_TERM_LINE_BOXES } from "./form-8949-boxes.js";
import { passThroughBasisGains, section1231Netting } from "./pass-through-gains.js";
import type { ScheduleDSummary } from "./results.js";
import { type WashSaleChainResult, washSaleChainSummary, withoutLossLots, withWashSaleChains } from "./wash-sale-chains.js";

interface PrintedColumns {
  proceedsCents: number;
  basisCents: number;
  washSalesCents: number;
  adjustmentsCents: number;
}

function printedColumns(lots: readonly CapitalLot[], groups: readonly (readonly ReportingBox[])[], line: LineMath["line"]): PrintedColumns {
  const rows = groups.map((boxes) => {
    const matched = lotsInBoxes(lots, boxes);
    const totals = sumColumns(matched.map(exactLotColumns));
    return {
      proceedsCents: line(totals.proceedsCents),
      basisCents: line(totals.basisCents),
      washSalesCents: line(sumSafeCents(matched.map(effectiveWashSaleCents))),
      adjustmentsCents: line(totals.adjustmentCents),
    };
  });
  return {
    proceedsCents: sumSafeCents(rows.map((row) => row.proceedsCents)),
    basisCents: sumSafeCents(rows.map((row) => row.basisCents)),
    washSalesCents: sumSafeCents(rows.map((row) => row.washSalesCents)),
    adjustmentsCents: sumSafeCents(rows.map((row) => row.adjustmentsCents)),
  };
}

function netSection1231(input: TaxReturnInput, line: LineMath["line"], form4684Section1231GainCents: number) {
  const net = sumSafeCents([line(input.form4797Section1231GainCents), line(form4684Section1231GainCents)]);
  return section1231Netting(net, line(input.priorNonrecapturedSection1231LossCents));
}

export function section1231OrdinaryLossCents(input: TaxReturnInput, { line }: LineMath, form4684Section1231GainCents = 0): number {
  return sumSafeCents([
    netSection1231(input, line, form4684Section1231GainCents).ordinaryCents,
    line(passThroughBasisGains(input).ordinaryCents),
  ]);
}

interface ScheduleDExtraGains {
  form6252ShortTermGainCents?: number;
  form6252LongTermGainCents?: number;
  form8824ShortTermGainCents?: number;
  form8824LongTermGainCents?: number;
  form6781ShortTermGainLossCents?: number;
  form6781LongTermGainLossCents?: number;
  section1244ShortTermLossCents?: number;
  section1244LongTermLossCents?: number;
  involuntaryConversionShortTermGainCents?: number;
  involuntaryConversionLongTermGainCents?: number;
  capitalLossSpecialShortTermLossCents?: number;
  capitalLossSpecialLongTermLossCents?: number;
  form4684ShortTermGainCents?: number;
  form4684LongTermGainCents?: number;
  form4684Section1231GainCents?: number;
  qofInclusionShortTermGainCents?: number;
  qofInclusionLongTermGainCents?: number;
  giftAnnuityShortTermGainCents?: number;
  giftAnnuityLongTermGainCents?: number;
}

export function calculateScheduleD(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  capitalGainDistributionsCents: number,
  { line }: LineMath,
  homeSaleShortTermGainCents = 0,
  homeSaleLongTermGainCents = 0,
  extraGains: ScheduleDExtraGains = {},
): ScheduleDSummary {
  const form6252ShortTermGainCents = extraGains.form6252ShortTermGainCents ?? 0;
  const form6252LongTermGainCents = extraGains.form6252LongTermGainCents ?? 0;
  const form8824ShortTermGainCents = extraGains.form8824ShortTermGainCents ?? 0;
  const form8824LongTermGainCents = extraGains.form8824LongTermGainCents ?? 0;
  const form6781ShortTermGainLossCents = extraGains.form6781ShortTermGainLossCents ?? 0;
  const form6781LongTermGainLossCents = extraGains.form6781LongTermGainLossCents ?? 0;
  const section1244ShortTermLossCents = extraGains.section1244ShortTermLossCents ?? 0;
  const section1244LongTermLossCents = extraGains.section1244LongTermLossCents ?? 0;
  const involuntaryConversionShortTermGainCents = extraGains.involuntaryConversionShortTermGainCents ?? 0;
  const involuntaryConversionLongTermGainCents = extraGains.involuntaryConversionLongTermGainCents ?? 0;
  const capitalLossSpecialShortTermLossCents = extraGains.capitalLossSpecialShortTermLossCents ?? 0;
  const capitalLossSpecialLongTermLossCents = extraGains.capitalLossSpecialLongTermLossCents ?? 0;
  const form4684ShortTermGainCents = extraGains.form4684ShortTermGainCents ?? 0;
  const form4684LongTermGainCents = extraGains.form4684LongTermGainCents ?? 0;
  const form4684Section1231GainCents = extraGains.form4684Section1231GainCents ?? 0;
  const qofInclusionShortTermGainCents = extraGains.qofInclusionShortTermGainCents ?? 0;
  const qofInclusionLongTermGainCents = extraGains.qofInclusionLongTermGainCents ?? 0;
  const giftAnnuityShortTermGainCents = extraGains.giftAnnuityShortTermGainCents ?? 0;
  const giftAnnuityLongTermGainCents = extraGains.giftAnnuityLongTermGainCents ?? 0;
  const short = printedColumns(input.capitalLots, SHORT_TERM_LINE_BOXES, line);
  const long = printedColumns(input.capitalLots, LONG_TERM_LINE_BOXES, line);
  const {
    proceedsCents: shortTermProceedsCents,
    basisCents: shortTermBasisCents,
    washSalesCents: shortTermWashSalesCents,
    adjustmentsCents: shortTermAdjustmentsCents,
  } = short;
  const k1ShortTermGainLossCents = line(input.k1ShortTermCapitalGainCents);
  const basisGains = passThroughBasisGains(input);
  const passThroughBasisShortTermGainCents = line(basisGains.shortTermCents);
  const passThroughBasisLongTermGainCents = line(basisGains.longTermCents);
  const netShortTermGainLossCents = sumSafeCents([
    form8949GainLossCents(shortTermProceedsCents, shortTermBasisCents, shortTermAdjustmentsCents),
    k1ShortTermGainLossCents,
    passThroughBasisShortTermGainCents,
    homeSaleShortTermGainCents,
    form6252ShortTermGainCents,
    form8824ShortTermGainCents,
    form6781ShortTermGainLossCents,
    section1244ShortTermLossCents,
    involuntaryConversionShortTermGainCents,
    capitalLossSpecialShortTermLossCents,
    form4684ShortTermGainCents,
    qofInclusionShortTermGainCents,
    giftAnnuityShortTermGainCents,
    -line(input.priorShortTermLossCarryforwardCents),
  ]);

  const {
    proceedsCents: longTermProceedsCents,
    basisCents: longTermBasisCents,
    washSalesCents: longTermWashSalesCents,
    adjustmentsCents: longTermAdjustmentsCents,
  } = long;
  const section1231 = netSection1231(input, line, form4684Section1231GainCents);
  const form4797Section1231GainLossCents = section1231.scheduleDGainCents;
  const k1LongTermGainLossCents = line(input.k1LongTermCapitalGainCents);
  const netLongTermGainLossCents = sumSafeCents([
    form8949GainLossCents(longTermProceedsCents, longTermBasisCents, longTermAdjustmentsCents),
    form4797Section1231GainLossCents,
    k1LongTermGainLossCents,
    passThroughBasisLongTermGainCents,
    capitalGainDistributionsCents,
    homeSaleLongTermGainCents,
    form6252LongTermGainCents,
    form8824LongTermGainCents,
    form6781LongTermGainLossCents,
    section1244LongTermLossCents,
    involuntaryConversionLongTermGainCents,
    capitalLossSpecialLongTermLossCents,
    form4684LongTermGainCents,
    qofInclusionLongTermGainCents,
    giftAnnuityLongTermGainCents,
    -line(input.priorLongTermLossCarryforwardCents),
  ]);

  const combinedCapitalGainLossCents = sumSafeCents([netShortTermGainLossCents, netLongTermGainLossCents]);
  const maxLoss = -params.federal.capitalLossDeductionLimitCents;
  const allowableCapitalGainLossCents = Math.max(combinedCapitalGainLossCents, maxLoss);

  return {
    shortTermProceedsCents,
    shortTermBasisCents,
    shortTermWashSalesCents,
    shortTermAdjustmentsCents,
    k1ShortTermGainLossCents,
    ...(passThroughBasisShortTermGainCents > 0 && { passThroughBasisShortTermGainCents }),
    ...(homeSaleShortTermGainCents > 0 && { homeSaleShortTermGainCents }),
    ...(form6252ShortTermGainCents > 0 && { form6252ShortTermGainCents }),
    ...(form8824ShortTermGainCents > 0 && { form8824ShortTermGainCents }),
    ...(form6781ShortTermGainLossCents !== 0 && { form6781ShortTermGainLossCents }),
    ...(section1244ShortTermLossCents !== 0 && { section1244ShortTermLossCents }),
    ...(involuntaryConversionShortTermGainCents > 0 && { involuntaryConversionShortTermGainCents }),
    ...(capitalLossSpecialShortTermLossCents !== 0 && { capitalLossSpecialShortTermLossCents }),
    ...(form4684ShortTermGainCents > 0 && { form4684ShortTermGainCents }),
    ...(qofInclusionShortTermGainCents > 0 && { qofInclusionShortTermGainCents }),
    ...(giftAnnuityShortTermGainCents > 0 && { giftAnnuityShortTermGainCents }),
    netShortTermGainLossCents,
    longTermProceedsCents,
    longTermBasisCents,
    longTermWashSalesCents,
    longTermAdjustmentsCents,
    form4797Section1231GainLossCents,
    ...(section1231.recapturedCents > 0 && { section1231RecapturedCents: section1231.recapturedCents }),
    k1LongTermGainLossCents,
    ...(passThroughBasisLongTermGainCents > 0 && { passThroughBasisLongTermGainCents }),
    capitalGainDistributionsCents,
    ...(homeSaleLongTermGainCents > 0 && { homeSaleTaxableGainCents: homeSaleLongTermGainCents }),
    ...(form6252LongTermGainCents > 0 && { form6252LongTermGainCents }),
    ...(form8824LongTermGainCents > 0 && { form8824LongTermGainCents }),
    ...(form6781LongTermGainLossCents !== 0 && { form6781LongTermGainLossCents }),
    ...(section1244LongTermLossCents !== 0 && { section1244LongTermLossCents }),
    ...(involuntaryConversionLongTermGainCents > 0 && { involuntaryConversionLongTermGainCents }),
    ...(capitalLossSpecialLongTermLossCents !== 0 && { capitalLossSpecialLongTermLossCents }),
    ...(form4684LongTermGainCents > 0 && { form4684LongTermGainCents }),
    ...(qofInclusionLongTermGainCents > 0 && { qofInclusionLongTermGainCents }),
    ...(giftAnnuityLongTermGainCents > 0 && { giftAnnuityLongTermGainCents }),
    netLongTermGainLossCents,
    combinedCapitalGainLossCents,
    allowableCapitalGainLossCents,
    capitalLossCarryforwardCents: 0,
    shortTermCapitalLossCarryforwardCents: 0,
    longTermCapitalLossCarryforwardCents: 0,
  };
}

export function applyCapitalLossCarryforward(scheduleD: ScheduleDSummary, taxableIncomeBeforeLossLimitCents: number): void {
  const { combinedCapitalGainLossCents, allowableCapitalGainLossCents, netShortTermGainLossCents, netLongTermGainLossCents } = scheduleD;
  if (combinedCapitalGainLossCents >= 0) return;
  const lossLine2 = -allowableCapitalGainLossCents;
  const lossLine3 = Math.max(0, taxableIncomeBeforeLossLimitCents + lossLine2);
  const carryforwardUsedCents = Math.min(lossLine2, lossLine3);
  const stLossCents = Math.max(0, -netShortTermGainLossCents);
  const ltGainCents = Math.max(0, netLongTermGainLossCents);
  const stCarry = Math.max(0, stLossCents - (carryforwardUsedCents + ltGainCents));
  const ltLossCents = Math.max(0, -netLongTermGainLossCents);
  const stGainCents = Math.max(0, netShortTermGainLossCents);
  const usedBeyondStCents = Math.max(0, carryforwardUsedCents - stLossCents);
  const ltCarry = Math.max(0, ltLossCents - (stGainCents + usedBeyondStCents));
  scheduleD.shortTermCapitalLossCarryforwardCents = stCarry;
  scheduleD.longTermCapitalLossCarryforwardCents = ltCarry;
  scheduleD.capitalLossCarryforwardCents = stCarry + ltCarry;
}

export function attachWashSaleChains(scheduleD: ScheduleDSummary, chain: WashSaleChainResult): void {
  const summary = washSaleChainSummary(chain);
  if (summary) scheduleD.washSaleChains = summary;
  if (chain.rollover) scheduleD.washSaleRollover = chain.rollover;
}

export function scheduleDReturnInput(
  sourceInput: TaxReturnInput,
  includesSpouseWages: boolean,
  providedLotContext?: CapitalLotContext,
): { input: TaxReturnInput; chain: WashSaleChainResult; rawChain: WashSaleChainResult; lotContext: CapitalLotContext } {
  const provided = providedLotContext ?? buildCapitalLotContext(sourceInput.capitalLots, sourceInput.capitalAcquisitions);
  const { context: lotContext, ...chained } = withWashSaleChains(sourceInput, provided);
  if (includesSpouseWages) return { ...chained, rawChain: chained.chain, lotContext };
  const spouseLots = new Set(lotContext.rawLots.filter((lot) => lot.owner === "spouse").map((lot) => lot.id));
  return {
    input: excludeSpouseW2sAndMiscs(chained.input),
    chain: withoutLossLots(chained.chain, spouseLots),
    rawChain: chained.chain,
    lotContext,
  };
}
