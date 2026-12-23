import type { LineMath } from "../core/line-math.js";
import { sumSafeCents } from "../core/money.js";
import type { TaxReturnInput } from "../core/schemas.js";
import { runPostOstcAdjustment } from "./apportionment-summary.js";

type SettledDraft = Parameters<typeof runPostOstcAdjustment>[0];

export function ostcDraftRows<T extends SettledDraft>(drafts: readonly T[], input: TaxReturnInput, math: LineMath) {
  return drafts.map((row) => {
    const { deltaCents } = runPostOstcAdjustment(row, input, row.ostcEligibleTaxCents, math);
    return {
      ...row,
      apportionedTaxBeforeCreditsCents: row.ostcEligibleTaxCents,
      taxPaidCents: Math.max(0, sumSafeCents([row.ostcEligibleTaxCents, Math.min(0, deltaCents)])),
    };
  });
}
