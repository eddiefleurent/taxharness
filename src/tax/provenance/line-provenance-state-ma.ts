import { formatUsd, sumSafeCents } from "../core/index.js";
import { makeLineMath } from "../core/line-math.js";
import type { TaxReturnInput } from "../core/schemas.js";
import type { StateReturnResult } from "../core/state-types.js";
import { applyQcdScheduleAGuard } from "../qcd.js";
import type { TaxCalculationResult } from "../results.js";
import { maFloorlessCharitableDeductionCents } from "../states/index.js";
import { LineTrace } from "./line-provenance-trace.js";
import type { LineProvenance } from "./line-provenance-types.js";

export function maCharitableDeductionCents(input: TaxReturnInput, federal?: TaxCalculationResult["federal"]): number {
  if (input.taxYear < 2023) return 0;
  if (!input.scheduleA) return input.obbbDeductions?.nonItemizerCharitableCashCents ?? 0;
  if (input.taxYear >= 2026 && federal) {
    const math = makeLineMath(input.roundingMode);
    const enteredCashCents = applyQcdScheduleAGuard(input, federal.individualBreaks?.qcd, math).input.scheduleA?.charitableCashCents;
    return maFloorlessCharitableDeductionCents(input, federal.agiCents, enteredCashCents, math);
  }
  if (federal?.scheduleA) {
    return Math.max(
      0,
      sumSafeCents([
        federal.scheduleA.charitableCashDeductibleCents,
        federal.scheduleA.charitableNonCashDeductibleCents,
        federal.scheduleA.charitableConservationDeductibleCents,
      ]),
    );
  }
  if (federal?.stateScheduleA) return Math.max(0, federal.stateScheduleA.charitableDeductibleCents);
  return Math.max(0, sumSafeCents([input.scheduleA.charitableCashCents, input.scheduleA.charitableNonCashCents]));
}

export function maAllowedCharitableDeductionCents(
  input: TaxReturnInput,
  federal: TaxCalculationResult["federal"] | undefined,
  stateResult?: StateReturnResult,
): number {
  const requested = maCharitableDeductionCents(input, federal);
  if (requested <= 0) return 0;
  return Math.max(0, stateResult?.maCharitableDeductionAllowedCents ?? requested);
}

export function buildMaCharitableDeductionLine(
  input: TaxReturnInput,
  federal: TaxCalculationResult["federal"] | undefined,
  form: string,
  stateResult?: StateReturnResult,
): LineProvenance | undefined {
  const requested = maCharitableDeductionCents(input, federal);
  if (requested <= 0) return undefined;
  const cents = maAllowedCharitableDeductionCents(input, federal, stateResult);
  const itemized = Boolean(input.scheduleA);
  const t = new LineTrace("state.MA", form, "charitable-deduction", "Massachusetts charitable deduction");
  const fact = t.fact(
    "ma-charity",
    itemized ? "Massachusetts charitable deduction from Schedule A" : "Massachusetts non-itemizer charitable deduction",
    itemized ? "input.scheduleA" : "input.obbbDeductions",
    cents,
    itemized
      ? "Massachusetts charitable contribution deduction from Schedule A"
      : "Massachusetts non-itemizer charitable contribution deduction",
  );
  t.step(
    "charitable-deduction",
    "MA.charitable-deduction",
    `${form} charitable deduction`,
    cents < requested
      ? `Massachusetts charitable deduction of ${formatUsd(cents)} (limited to Part B taxable income after investment income)`
      : `Massachusetts charitable deduction of ${formatUsd(cents)}`,
    [fact],
    cents,
  );
  return t.build();
}

export function maPartBTaxStatement(
  afterExemptionCents: number,
  charityCents: number,
  taxCents: number,
  federal?: TaxCalculationResult["federal"],
): string {
  const shortTermGainCents = Math.min(
    Math.max(0, federal?.scheduleD.netShortTermGainLossCents ?? 0),
    Math.max(0, federal?.scheduleD.combinedCapitalGainLossCents ?? 0),
  );
  const partAAmountCents = Math.min(shortTermGainCents, afterExemptionCents);
  const baseCents = Math.max(0, sumSafeCents([afterExemptionCents, -partAAmountCents, -charityCents]));
  const partANote = partAAmountCents > 0 ? ` − ${formatUsd(partAAmountCents)} Part A short-term gain` : "";
  return `Part B income tax (5%): ${formatUsd(afterExemptionCents)}${partANote} − ${formatUsd(charityCents)} Massachusetts charitable deduction = ${formatUsd(baseCents)} × 5% = ${formatUsd(taxCents)}`;
}
