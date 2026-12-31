import { sumSafeCents } from "../../tax/core/money.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import {
  ptetCreditAppliedCentsOf,
  ptetCreditRefundableCentsOf,
  ptetCreditTotalCentsOf,
  statePaymentsTotal,
} from "./state-field-map-kit.js";
import type { StateFieldReconcileCheck } from "./state-pdf-plan.js";

export interface PtetPaymentExportAmounts {
  readonly ptetAppliedCents: number;
  readonly ptetRefundableCents: number;
  readonly ptetTotalCents: number;
  readonly prePtetTaxCents: number;
  readonly nonPtetRefundableCents: number;
  readonly totalPaymentsCents: number;
}

export interface PtetCreditExportAmounts {
  readonly ptetAppliedCents: number;
  readonly prePtetTaxCents: number;
  readonly combinedNonrefundableCents: number;
  readonly warning?: string;
}

export function ptetPaymentExportAmounts(s: StateReturnResult): PtetPaymentExportAmounts {
  const ptetAppliedCents = ptetCreditAppliedCentsOf(s);
  const ptetRefundableCents = ptetCreditRefundableCentsOf(s);
  const ptetTotalCents = ptetCreditTotalCentsOf(s);
  const prePtetTaxCents = sumSafeCents([s.totalTaxCents, ptetAppliedCents]);
  const nonPtetRefundableCents = Math.max(0, sumSafeCents([s.refundableCreditsCents ?? 0, -ptetRefundableCents]));
  const totalPaymentsCents = sumSafeCents([statePaymentsTotal(s), ptetAppliedCents]);
  return { ptetAppliedCents, ptetRefundableCents, ptetTotalCents, prePtetTaxCents, nonPtetRefundableCents, totalPaymentsCents };
}

export function ptetCreditExportAmounts(
  s: StateReturnResult,
  baseNonrefundableCents = 0,
  bundledWarning?: string,
): PtetCreditExportAmounts {
  const ptetAppliedCents = ptetCreditAppliedCentsOf(s);
  const prePtetTaxCents = sumSafeCents([s.totalTaxCents, ptetAppliedCents]);
  const combinedNonrefundableCents = sumSafeCents([baseNonrefundableCents, ptetAppliedCents]);
  return {
    ptetAppliedCents,
    prePtetTaxCents,
    combinedNonrefundableCents,
    ...(ptetAppliedCents > 0 && bundledWarning ? { warning: bundledWarning } : {}),
  };
}

export const prePtetTaxCents = (s: StateReturnResult): number => sumSafeCents([s.totalTaxCents, ptetCreditAppliedCentsOf(s)]);

export const prePtetTaxExpected: StateFieldReconcileCheck["expectedCents"] = (_i, s) => prePtetTaxCents(s);

export const prePtetPaymentsExpected: StateFieldReconcileCheck["expectedCents"] = (_i, s) =>
  sumSafeCents([statePaymentsTotal(s), ptetCreditAppliedCentsOf(s)]);

export const prePtetPairChecks = (taxField: string, payField: string): StateFieldReconcileCheck[] => [
  { field: taxField, expectedCents: prePtetTaxExpected },
  { field: payField, expectedCents: prePtetPaymentsExpected },
];
