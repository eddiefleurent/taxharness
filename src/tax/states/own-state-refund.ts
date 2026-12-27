import type { LineMath } from "../core/line-math.js";
import { sumSafeCents } from "../core/money.js";
import type { TaxReturnInput } from "../core/schemas.js";
import type { FilingStateCode, StateFederalContext } from "./types.js";

export function ownStateRefundCents(input: TaxReturnInput, federal: StateFederalContext, code: FilingStateCode, math: LineMath): number {
  const taxableCents = math.line(federal.taxableStateTaxRefundCents ?? 0);
  if (taxableCents <= 0) return 0;
  const refundOf = (form: TaxReturnInput["form1099Gs"][number]) => form.box2StateLocalRefundCents ?? 0;
  const singleState = (input.partYearStates?.length ?? 0) <= 1;
  const isOwn = (state: string | undefined) => {
    const payerState = state?.trim().toUpperCase();
    return payerState ? payerState === code : singleState;
  };
  const totalCents = sumSafeCents(input.form1099Gs.map(refundOf));
  const ownCents = sumSafeCents(input.form1099Gs.filter((form) => isOwn(form.state)).map(refundOf));
  return totalCents > 0 ? math.applyRationalRate(taxableCents, BigInt(ownCents), BigInt(totalCents)) : 0;
}
