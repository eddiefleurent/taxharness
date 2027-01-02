import type { EngineWarning, EngineWarningCode } from "../core/engine-warning.js";
import type { NcD400Result } from "../core/index.js";
import type { LineMath } from "../core/line-math.js";
import { type Rational, sumSafeCents } from "../core/money.js";
import type { StateResidency, TaxReturnInput } from "../core/schemas.js";
import { w2WithholdingForState } from "./brackets.js";
import { computeOutOfStatePtetAddback } from "./ptet-out-of-state.js";
import { ptetOutOfStateAddbackTreatmentFor } from "./ptet-rules.js";
import type { WageReciprocity } from "./reciprocity.js";
import type {
  ApportionedStateReturn,
  FilingStateCode,
  MultiStateSummary,
  OtherStateTaxCreditItem,
  StateFederalContext,
  StateModule,
  StateModuleOutput,
  StateReturnLine,
  StateReturnResult,
  StatutoryStateApportionment,
} from "./types.js";

export interface ApportionmentDraftRow {
  entry: StateResidency;
  ratio: Rational;
  apportionmentRatio: number;
  state: StateReturnResult;
  nc: NcD400Result | null;
  taxableIncomeCents: number;
  stateIncomeCents: number;
  ostcIncomeBaseCents: number;
  worldwideIncomeCents?: number;
  hasFormIncomeBase: boolean;
  enteredShareIncomeCents?: number;
  otherStateIncomeTaxCents?: (incomeCents: number, otherState: string) => number;
  otherStatesIncomeTaxCents?: (entries: readonly { otherState: string; incomeCents: number }[]) => number;
  ostcEligibleTaxCents: number;
  barsOtherStateCredit: boolean;
  ptetCreditEligibleTaxCents?: number;
  absorbedRefundableCreditsCents: number;
  apportionedTaxBeforeCreditsCents: number;
  withholdingCents: number;
  estimatedPaymentsCents: number;
  refundableCreditsCents: number;
  totalPaymentsCents: number;
  statutory?: StatutoryStateApportionment;
  stateModule?: StateModule;
  reciprocity: WageReciprocity;
}

export function buildApportionmentDraftRow(
  recip: WageReciprocity,
  ratio: Rational,
  scoped: TaxReturnInput,
  base: StateModuleOutput | undefined,
  state: StateReturnResult,
  stateModule: StateModule | undefined,
  federal: StateFederalContext,
  math: LineMath,
): ApportionmentDraftRow {
  const { entry } = recip;
  const reciprocalWageExempt = recip.exempt;
  const reciprocalFullExempt = recip.exempt && recip.localExempt;
  const isFull = entry.residency === "full_year";
  const statutory = isFull ? undefined : base?.apportionment?.calculate(entry, ratio, recip);
  const taxableIncomeCents = reciprocalFullExempt
    ? 0
    : (statutory?.taxableIncomeCents ??
      (reciprocalWageExempt ? 0 : math.applyRationalRate(state.taxableIncomeCents, ratio.num, ratio.den)));
  const apportionedTaxBeforeCreditsCents = reciprocalFullExempt
    ? 0
    : (statutory?.totalTaxCents ?? (reciprocalWageExempt ? 0 : math.applyRationalRate(state.totalTaxCents, ratio.num, ratio.den)));
  const withholdingCents = state.status === "no_income_tax" ? w2WithholdingForState(scoped, entry.state, math) : state.withholdingCents;
  const estimatedPaymentsCents = state.status === "calculated" || state.formName !== null ? state.estimatedPaymentsCents : 0;
  const refundableCreditsCents = reciprocalFullExempt
    ? 0
    : isFull
      ? (state.refundableCreditsCents ?? 0)
      : statutory
        ? (statutory.refundableCreditsCents ?? 0)
        : reciprocalWageExempt
          ? 0
          : math.applyRationalRate(state.refundableCreditsCents ?? 0, ratio.num, ratio.den);
  const localWithholdingCents = isFull
    ? (state.localWithholdingCents ?? 0)
    : reciprocalFullExempt
      ? 0
      : (statutory?.localWithholdingCents ?? 0);
  const ostcEligibleTaxCents = reciprocalWageExempt
    ? 0
    : isFull
      ? (base?.ostcEligibleTaxCents ?? apportionedTaxBeforeCreditsCents)
      : statutory
        ? (statutory.ostcEligibleTaxCents ?? apportionedTaxBeforeCreditsCents)
        : base?.ostcEligibleTaxCents !== undefined
          ? math.applyRationalRate(base.ostcEligibleTaxCents, ratio.num, ratio.den)
          : apportionedTaxBeforeCreditsCents;
  const worldwideIncomeCents = base?.apportionment?.worldwideIncomeCents(entry) ?? federal.agiCents;
  const fullYearOstcIncome =
    base?.ostcIncomeBaseCents ?? base?.stateIncomeCents ?? base?.apportionment?.worldwideIncomeCents(entry) ?? federal.agiCents;
  const ostcIncomeBaseCents = isFull
    ? fullYearOstcIncome
    : (statutory?.ostcIncomeBaseCents ??
      (entry.stateSourceIncomeCents !== undefined
        ? Math.max(0, entry.stateSourceIncomeCents)
        : math.applyRationalRate(fullYearOstcIncome, ratio.num, ratio.den)));
  const ptetCreditEligibleTaxCents = reciprocalWageExempt
    ? 0
    : isFull
      ? base?.ptetCreditEligibleTaxCents
      : statutory
        ? statutory.ptetCreditEligibleTaxCents
        : base?.ptetCreditEligibleTaxCents !== undefined
          ? math.applyRationalRate(base.ptetCreditEligibleTaxCents, ratio.num, ratio.den)
          : undefined;
  const absorbedRefundableCreditsCents = reciprocalFullExempt
    ? 0
    : isFull
      ? (base?.absorbedRefundableCreditsCents ?? 0)
      : statutory
        ? (statutory.absorbedRefundableCreditsCents ?? 0)
        : reciprocalWageExempt
          ? 0
          : math.applyRationalRate(base?.absorbedRefundableCreditsCents ?? 0, ratio.num, ratio.den);
  return {
    entry,
    ratio,
    apportionmentRatio: Number(ratio.num) / Number(ratio.den),
    statutory,
    ...(stateModule ? { stateModule } : {}),
    reciprocity: recip,
    state,
    nc: base?.nc ?? null,
    taxableIncomeCents,
    stateIncomeCents: base?.stateIncomeCents ?? taxableIncomeCents,
    ostcIncomeBaseCents,
    worldwideIncomeCents,
    ...(entry.apportionmentRatio !== undefined && {
      enteredShareIncomeCents: math.applyRationalRate(worldwideIncomeCents, ratio.num, ratio.den),
    }),
    hasFormIncomeBase: base?.ostcIncomeBaseCents !== undefined && base.ostcBaseOmitsBusinessIncome !== true,
    ...(isFull && base?.otherStateIncomeTaxCents ? { otherStateIncomeTaxCents: base.otherStateIncomeTaxCents } : {}),
    ...(isFull && base?.otherStatesIncomeTaxCents ? { otherStatesIncomeTaxCents: base.otherStatesIncomeTaxCents } : {}),
    ostcEligibleTaxCents,
    barsOtherStateCredit: (isFull ? base?.barsOtherStateCredit : statutory?.barsOtherStateCredit) === true,
    ...(ptetCreditEligibleTaxCents !== undefined ? { ptetCreditEligibleTaxCents } : {}),
    absorbedRefundableCreditsCents,
    apportionedTaxBeforeCreditsCents,
    withholdingCents,
    estimatedPaymentsCents,
    refundableCreditsCents,
    totalPaymentsCents: sumSafeCents([withholdingCents, localWithholdingCents, estimatedPaymentsCents, refundableCreditsCents]),
  };
}

export function collectConfirmedOstcPtetStates(
  drafts: readonly ApportionmentDraftRow[],
  creditsByState: ReadonlyMap<FilingStateCode, readonly OtherStateTaxCreditItem[]>,
  input: TaxReturnInput,
  math: LineMath,
): Map<FilingStateCode, ReadonlySet<FilingStateCode>> {
  const confirmed = new Map<FilingStateCode, ReadonlySet<FilingStateCode>>();
  for (const row of drafts) {
    const stateCode = row.entry.state;
    if (row.entry.residency === "nonresident") continue;
    const treatment = ptetOutOfStateAddbackTreatmentFor(stateCode, input.taxYear);
    if (treatment !== "when_ostc_creditable" && treatment !== "when_ostc_claimed") continue;
    const claimedSources = new Set<FilingStateCode>();
    for (const item of creditsByState.get(stateCode) ?? []) {
      if (item.creditCents > 0 && (treatment === "when_ostc_claimed" || (item.entityLevelPtetPaidCents ?? 0) > 0)) {
        claimedSources.add(item.otherState);
      }
    }
    if (claimedSources.size === 0) continue;
    if (computeOutOfStatePtetAddback(input, stateCode, math, claimedSources).outOfStateAddbackCents > 0) {
      confirmed.set(stateCode, claimedSources);
    }
  }
  return confirmed;
}

export function runPostOstcAdjustment(
  row: {
    entry: StateResidency;
    state: StateReturnResult;
    statutory?: StatutoryStateApportionment;
    stateModule?: StateModule;
    ostcEligibleTaxCents: number;
  },
  input: TaxReturnInput,
  otherStateTaxCreditCents: number,
  math: LineMath,
): { deltaCents: number; state: StateReturnResult; statutory?: StatutoryStateApportionment; localTaxCents?: number } {
  const { entry, state, statutory, stateModule, ostcEligibleTaxCents } = row;
  if (
    (entry.residency !== "full_year" && entry.residency !== "part_year") ||
    otherStateTaxCreditCents <= 0 ||
    !stateModule?.adjustAfterOtherStateCredit
  ) {
    return { deltaCents: 0, state, ...(statutory ? { statutory } : {}) };
  }
  const adjusted = stateModule.adjustAfterOtherStateCredit({
    input,
    residency: entry.residency,
    state,
    ...(statutory ? { statutory } : {}),
    otherStateTaxCreditCents,
    ostcEligibleTaxCents,
    math,
  });
  const deltaCents = adjusted.deltaCents;
  const nextFullLocalTax =
    adjusted.localTaxCents ??
    (state.localTaxCents !== undefined && deltaCents > 0
      ? Math.max(0, sumSafeCents([state.localTaxCents, -deltaCents]))
      : state.localTaxCents);
  const nextState: StateReturnResult = {
    ...state,
    ...(adjusted.lines ? { lines: adjusted.lines } : {}),
    ...(nextFullLocalTax !== undefined ? { localTaxCents: nextFullLocalTax } : {}),
  };
  const nextStatutory = statutory
    ? {
        ...statutory,
        lines: adjusted.statutoryLines ?? statutory.lines,
        ...(statutory.localTaxCents !== undefined && deltaCents > 0
          ? { localTaxCents: adjusted.localTaxCents ?? Math.max(0, sumSafeCents([statutory.localTaxCents, -deltaCents])) }
          : {}),
      }
    : undefined;
  return {
    deltaCents,
    state: nextState,
    ...(nextStatutory ? { statutory: nextStatutory } : {}),
    ...(adjusted.localTaxCents !== undefined ? { localTaxCents: adjusted.localTaxCents } : {}),
  };
}

export function customOstcPresentation(
  row: { entry: StateResidency; stateModule?: StateModule },
  formName: string,
  baseLines: StateReturnLine[],
  creditCents: number,
  credits: readonly OtherStateTaxCreditItem[],
  localTaxCents?: number,
): { lines: StateReturnLine[]; localTaxCents?: number } | undefined {
  if (creditCents <= 0) return undefined;
  return row.stateModule?.formatOtherStateCreditPresentation?.({
    residency: row.entry.residency,
    formName,
    baseLines,
    creditCents,
    creditStatesLabel: credits.map((item) => item.otherState).join(", "),
    ...(localTaxCents !== undefined ? { localTaxCents } : {}),
  });
}

export function summarizeMultiStateReturns(stateReturns: readonly ApportionedStateReturn[]): MultiStateSummary {
  const totalTaxBeforeCreditsCents = sumSafeCents(stateReturns.map((row) => row.apportionedTaxBeforeCreditsCents));
  const totalOtherStateTaxCreditCents = sumSafeCents(stateReturns.map((row) => row.otherStateTaxCreditCents));
  const totalTaxCents = sumSafeCents(stateReturns.map((row) => row.totalTaxCents));
  const totalLocalTaxCents = sumSafeCents(stateReturns.map((row) => row.localTaxCents ?? 0));
  const totalWithholdingCents = sumSafeCents(stateReturns.map((row) => row.withholdingCents));
  const totalEstimatedPaymentsCents = sumSafeCents(stateReturns.map((row) => row.estimatedPaymentsCents));
  const totalPaymentsCents = sumSafeCents([
    totalWithholdingCents,
    sumSafeCents(stateReturns.map((row) => row.localWithholdingCents ?? 0)),
    totalEstimatedPaymentsCents,
    sumSafeCents(stateReturns.map((row) => sumSafeCents([row.refundableCreditsCents ?? 0, row.paymentsAdjustmentCents ?? 0]))),
  ]);
  return {
    stateCount: stateReturns.length,
    totalTaxBeforeCreditsCents,
    totalOtherStateTaxCreditCents,
    totalTaxCents,
    totalLocalTaxCents,
    totalWithholdingCents,
    totalEstimatedPaymentsCents,
    totalPaymentsCents,
    totalRefundCents: sumSafeCents(stateReturns.map((row) => row.refundCents)),
    totalAmountOwedCents: sumSafeCents(stateReturns.map((row) => row.amountOwedCents)),
    netBalanceCents: sumSafeCents([totalPaymentsCents, -totalTaxCents]),
  };
}

interface NcLineDraft {
  state: StateReturnResult;
  statutory?: StatutoryStateApportionment;
  totalPaymentsCents: number;
}

const NC_PAYMENT_LINE_NUMBERS = new Set(["18", "20", "27", "28", "29", "30", "31", "32", "33", "34"]);

export function mergeApportionedStateWarnings(
  entry: StateResidency,
  state: StateReturnResult,
  statutoryWarnings: readonly EngineWarning[] | undefined,
  ptetOstcWarnings: readonly EngineWarning[] | undefined,
  otherStateTaxCreditCents: number,
  otherStateTaxCredits: readonly OtherStateTaxCreditItem[],
  postOstcEligibleTaxCents: number,
  withholdingCents: number,
  excludeResidentWarningCodes?: readonly EngineWarningCode[],
): EngineWarning[] {
  const dropResidentIaSurtax = entry.state === "IA" && entry.residency !== "full_year";
  const dropZeroPostOstcIaSurtax = entry.state === "IA" && postOstcEligibleTaxCents <= 0;
  const excludedCodes = new Set(excludeResidentWarningCodes ?? []);
  const warnings = [
    ...state.warnings.filter(
      ({ code }) =>
        code !== "STATE_W2_STATE_MISMATCH" &&
        !excludedCodes.has(code) &&
        (!dropResidentIaSurtax || code !== "IA_LOCAL_SURTAX_NOT_INCLUDED"),
    ),
    ...(statutoryWarnings ?? []),
    ...(ptetOstcWarnings ?? []),
  ].filter(({ code }) => !dropZeroPostOstcIaSurtax || code !== "IA_LOCAL_SURTAX_NOT_INCLUDED");
  if (state.status === "no_income_tax" && withholdingCents > 0) {
    warnings.push({
      code: "STATE_WITHHOLDING_NO_INCOME_TAX",
      message: `Verify ${entry.state} W-2 Box 17 withholding and confirm how to recover it.`,
    });
  }
  if (otherStateTaxCreditCents > 0 && !warnings.some((item) => item.code === "STATE_OTHER_STATE_TAX_CREDIT_ESTIMATE")) {
    const rev = otherStateTaxCredits.some((item) => item.reverseCredit);
    const label = otherStateTaxCredits.map((item) => item.otherState).join(", ");
    warnings.push({
      code: "STATE_OTHER_STATE_TAX_CREDIT_ESTIMATE",
      message: rev
        ? `Estimated ${entry.state} reverse credit for income tax paid to ${label}. Verify nonresident reverse-credit forms before filing.`
        : `Estimated ${entry.state} credit for income tax paid to ${label}. Verify resident-credit forms and state reciprocity rules before filing.`,
    });
  }
  return warnings;
}

export function buildNcLines(
  row: NcLineDraft,
  creditCents: number,
  credits: readonly OtherStateTaxCreditItem[],
  totalTaxCents: number,
  balanceCents: number,
): StateReturnLine[] {
  const baseLines = row.statutory?.lines ?? row.state.lines.filter((item) => !NC_PAYMENT_LINE_NUMBERS.has(item.line));
  const refund = balanceCents >= 0;
  const creditStatesLabel = credits.map((item) => item.otherState).join(", ");
  return [
    ...baseLines,
    ...(creditCents > 0
      ? [
          { line: "16", label: `Credit for income tax paid to other state (${creditStatesLabel})`, amountCents: creditCents },
          { line: "17", label: "Net NC income tax after credits", amountCents: totalTaxCents },
        ]
      : []),
    { line: "20", label: "NC withholding & estimated payments", amountCents: row.totalPaymentsCents },
    {
      line: refund ? "28" : "27",
      label: refund ? "NC overpayment before optional fund contributions" : "NC amount owed",
      amountCents: Math.abs(balanceCents),
    },
  ];
}
