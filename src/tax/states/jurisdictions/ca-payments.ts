import type { StateReturnResult } from "../../core/index.js";
import { sumSafeCents } from "../../core/money.js";

export function applyCaUseTaxSettlement(state: StateReturnResult, useTaxCents: number): StateReturnResult {
  if (useTaxCents <= 0) return state;
  const balanceCents = sumSafeCents([state.refundCents, -state.amountOwedCents, -useTaxCents]);
  return {
    ...state,
    paymentsAdjustmentCents: -useTaxCents,
    refundCents: Math.max(0, balanceCents),
    amountOwedCents: Math.max(0, -balanceCents),
    lines: state.lines.map((row) =>
      row.line === "114" || row.line === "115"
        ? {
            ...row,
            line: balanceCents >= 0 ? "115" : "114",
            label: balanceCents >= 0 ? "State-only refund" : "State-only amount owed",
            amountCents: Math.abs(balanceCents),
          }
        : row,
    ),
  };
}
