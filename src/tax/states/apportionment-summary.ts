import type { LineMath } from "../core/line-math.js";
import { sumSafeCents } from "../core/money.js";
import type { StateResidency, TaxReturnInput } from "../core/schemas.js";
import type {
  ApportionedStateReturn,
  MultiStateSummary,
  OtherStateTaxCreditItem,
  StateModule,
  StateReturnLine,
  StateReturnResult,
  StatutoryStateApportionment,
} from "./types.js";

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
