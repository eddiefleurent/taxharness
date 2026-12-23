import type { LineMath } from "../../tax/core/line-math.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { ApportionedStateReturn, StateReturnResult } from "../../tax/states/client.js";
import { formatRatio4 } from "./state-field-map-kit.js";

interface RiScheduleIiAmounts {
  otherStateIncomeCents: number;
  tentativeCreditCents: number;
  taxPaidCents: number;
  maxCreditCents: number;
  ratioText: string;
  abbrevText: string;
  summaryOnly: boolean;
  multiState: boolean;
}

function hasOtherStateTaxCredits(s: StateReturnResult): s is ApportionedStateReturn {
  return "otherStateTaxCredits" in s && Array.isArray(s.otherStateTaxCredits);
}

export function riScheduleIiAmounts(
  s: StateReturnResult,
  taxLessFedCreditCents: number,
  modifiedAgiCents: number,
  ostcCents: number,
  math: LineMath,
): RiScheduleIiAmounts {
  const items = hasOtherStateTaxCredits(s) ? s.otherStateTaxCredits : [];
  const multiState = items.length > 1;
  const hasDetail = items.length > 0 && items.every((item) => item.doubleTaxedIncomeCents !== undefined);
  const otherStateIncomeCents = sumSafeCents(items.map((item) => item.doubleTaxedIncomeCents ?? 0));
  const taxPaidCents = sumSafeCents(items.map((item) => item.actualOtherStateTaxPaidCents ?? item.nonresidentTaxPaidOnOverlapCents));
  const cappedIncomeCents = Math.min(otherStateIncomeCents, Math.max(0, modifiedAgiCents));
  const tentativeCreditCents =
    hasDetail && modifiedAgiCents > 0
      ? math.applyRationalRate(Math.max(0, taxLessFedCreditCents), BigInt(cappedIncomeCents), BigInt(modifiedAgiCents))
      : ostcCents;
  const formulaMaxCreditCents = Math.max(0, Math.min(Math.max(0, taxLessFedCreditCents), tentativeCreditCents, taxPaidCents));
  const detailReconciles = hasDetail && !multiState && formulaMaxCreditCents === ostcCents;
  const summaryOnly = ostcCents > 0 && !detailReconciles;
  const maxCreditCents = ostcCents;
  const ratioText = formatRatio4(modifiedAgiCents > 0 ? otherStateIncomeCents / modifiedAgiCents : 0);
  const abbrevText = multiState ? (items[0]?.otherState ?? "") : [...new Set(items.map((item) => item.otherState))].join(", ");
  return { otherStateIncomeCents, tentativeCreditCents, taxPaidCents, maxCreditCents, ratioText, abbrevText, summaryOnly, multiState };
}
