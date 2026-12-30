import type { LineMath } from "../core/line-math.js";
import { sumSafeCents } from "../core/money.js";
import type { TaxReturnInput } from "../core/schemas.js";
import type { FilingStateCode, StateFederalContext } from "./types.js";

export function ownStateRefundCents(input: TaxReturnInput, federal: StateFederalContext, code: FilingStateCode, math: LineMath): number {
  const taxableCents = Math.max(0, math.line(federal.taxableStateTaxRefundCents ?? 0));
  if (!taxableCents) return 0;
  const refundOf = (form: TaxReturnInput["form1099Gs"][number]) => form.box2StateLocalRefundCents ?? 0;
  const singleState = !input.partYearStates || input.partYearStates.length <= 1;
  const isOwn = (state: string | undefined) => {
    const payerState = state?.trim().toUpperCase();
    return payerState ? payerState === code : singleState;
  };
  const totalCents = sumSafeCents(input.form1099Gs.map(refundOf));
  const ownCents = sumSafeCents(input.form1099Gs.filter((form) => isOwn(form.state)).map(refundOf));
  return totalCents > 0 ? math.applyRationalRate(taxableCents, BigInt(ownCents), BigInt(totalCents)) : 0;
}

export function otherStatesRefundCents(input: TaxReturnInput, federal: StateFederalContext, code: FilingStateCode, math: LineMath): number {
  const taxableCents = Math.max(0, math.line(federal.taxableStateTaxRefundCents ?? 0));
  const refundsOf = (forms: TaxReturnInput["form1099Gs"]) => sumSafeCents(forms.map((form) => form.box2StateLocalRefundCents ?? 0));
  const fromOtherStates = input.form1099Gs.filter((form) => ![undefined, "", code].includes(form.state?.trim().toUpperCase()));
  const totalCents = refundsOf(input.form1099Gs);
  return totalCents > 0 ? math.applyRationalRate(taxableCents, BigInt(refundsOf(fromOtherStates)), BigInt(totalCents)) : 0;
}

export function stateRefundSubtraction(cents: number) {
  const rows: readonly (readonly [string, string, number])[] =
    cents > 0 ? [["REFUND-SUB", "State income tax refund subtraction", cents]] : [];
  return { cents, rows };
}

export function everyStateRefundSubtraction(federal: { taxableStateTaxRefundCents?: number }, math: LineMath) {
  return stateRefundSubtraction(math.line(federal.taxableStateTaxRefundCents ?? 0));
}
