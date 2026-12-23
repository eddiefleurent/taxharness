import type { StateReturnLine, StateReturnResult, TaxReturnInput } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";

function vaUseTaxCents(input: TaxReturnInput, math: Pick<LineMath, "line">): number {
  return Math.max(0, math.line(input.stateUseTaxCents?.VA ?? 0));
}

export function vaSettlementParts(input: TaxReturnInput, math: Pick<LineMath, "line">) {
  const useTaxCents = vaUseTaxCents(input, math);
  const priorCents = Math.max(0, math.line(input.statePriorYearAppliedCents?.VA ?? 0));
  const extensionCents = Math.max(0, math.line(input.stateExtensionPaymentsCents?.VA ?? 0));
  return { useTaxCents, priorCents, extensionCents, paymentsAdjustmentCents: sumSafeCents([priorCents, extensionCents, -useTaxCents]) };
}

export function vaSettlementLines(parts: ReturnType<typeof vaSettlementParts>): StateReturnLine[] {
  return [
    ...(parts.priorCents > 0 ? [{ line: "21", label: "Prior year overpayment applied", amountCents: parts.priorCents }] : []),
    ...(parts.extensionCents > 0 ? [{ line: "22", label: "Extension payment", amountCents: parts.extensionCents }] : []),
    { line: "33", label: "Consumer's use tax", amountCents: parts.useTaxCents },
  ];
}

export function vaLinesWithOtherStateCredit(
  lines: StateReturnLine[],
  creditCents: number,
  creditsLabel: string,
  line18Cents: number,
  preCreditLine26Cents: number,
): StateReturnLine[] {
  const line26Cents = sumSafeCents([preCreditLine26Cents, creditCents]);
  const preUseTaxCents = sumSafeCents([line26Cents, -line18Cents]);
  const creditLine: StateReturnLine = { line: "24", label: `Other-state tax credit (${creditsLabel})`, amountCents: creditCents };
  const rebuiltLines = lines.flatMap((row) => {
    if (row.line === "26") return [creditLine, { ...row, amountCents: line26Cents }];
    if (row.line === "27") return [{ ...row, amountCents: Math.max(0, -preUseTaxCents) }];
    if (row.line === "28") return [{ ...row, amountCents: Math.max(0, preUseTaxCents) }];
    return [row];
  });
  if (rebuiltLines.some((row) => row.line === "26")) return rebuiltLines;
  return [
    ...rebuiltLines,
    creditLine,
    { line: "26", label: "Total payments (lines 19a through 25)", amountCents: line26Cents },
    { line: "27", label: "Amount owed before line 33", amountCents: Math.max(0, -preUseTaxCents) },
    { line: "28", label: "Overpayment before line 33", amountCents: Math.max(0, preUseTaxCents) },
  ];
}

export function applyVaSettlement(state: StateReturnResult, input: TaxReturnInput, math: Pick<LineMath, "line">): StateReturnResult {
  const parts = vaSettlementParts(input, math);
  const line18Cents = state.lines.find((row) => row.line === "18")?.amountCents ?? state.totalTaxCents;
  const credit23Cents = state.lines.find((row) => row.line === "23")?.amountCents ?? state.refundableCreditsCents ?? 0;
  const line26Cents = sumSafeCents([
    state.withholdingCents,
    state.localWithholdingCents ?? 0,
    state.estimatedPaymentsCents,
    parts.priorCents,
    parts.extensionCents,
    credit23Cents,
  ]);
  const preUseBalanceCents = sumSafeCents([line26Cents, -line18Cents]);
  const balanceCents = sumSafeCents([preUseBalanceCents, -parts.useTaxCents]);
  const refund = balanceCents >= 0;
  const settlementLine: StateReturnLine = {
    line: refund ? "36" : "35",
    label: `State-only ${refund ? "refund" : "amount owed"}`,
    amountCents: Math.abs(balanceCents),
  };
  const extras: StateReturnLine[] = [
    { line: "26", label: "Total payments (lines 19a through 25)", amountCents: line26Cents },
    { line: "27", label: "Amount owed before line 33", amountCents: Math.max(0, -preUseBalanceCents) },
    { line: "28", label: "Overpayment before line 33", amountCents: Math.max(0, preUseBalanceCents) },
    ...vaSettlementLines(parts),
  ];
  return {
    ...state,
    ...(parts.paymentsAdjustmentCents !== 0 ? { paymentsAdjustmentCents: parts.paymentsAdjustmentCents } : {}),
    refundCents: Math.max(0, balanceCents),
    amountOwedCents: Math.max(0, -balanceCents),
    lines: [...state.lines.slice(0, -1), ...extras, settlementLine],
  };
}
