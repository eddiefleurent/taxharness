import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput } from "../../core/schemas.js";
import { itemizableScheduleA, resolveStateScheduleAComponents } from "../brackets.js";
import type { StateFederalContext } from "../types.js";

const DC_ITEMIZED_PHASE_START: Record<FilingStatus, number> = { single: d(200_000), hoh: d(200_000), mfj: d(200_000), mfs: d(100_000) };

export function dcItemizedDeductionCents(input: TaxReturnInput, dcAgiCents: number, federal: StateFederalContext, math: LineMath): number {
  const components = resolveStateScheduleAComponents(input, federal.agiCents, math, federal);
  if (!components) return 0;
  const { line, applyRationalRate } = math;
  const exemptCents = sumSafeCents([
    components.medicalDeductibleCents,
    line(Math.max(0, federal.investmentInterestCents ?? components.investmentInterestCents)),
    line(federal.casualtyAndDisasterLossCents ?? input.qualifiedDisasterLossCents ?? 0),
  ]);
  const reducibleCents = sumSafeCents([
    line(itemizableScheduleA(input, federal)?.realEstateTaxesCents ?? 0),
    components.otherTaxesCents,
    components.mortgageInterestCents,
    line(federal.charitableDeductionCents ?? components.charitableDeductibleCents),
    components.gamblingLossesCents,
    components.otherItemizedCents,
  ]);
  const excessAgiCents = Math.max(0, sumSafeCents([dcAgiCents, -DC_ITEMIZED_PHASE_START[input.filingStatus]]));
  const reductionCents = applyRationalRate(excessAgiCents, 1n, 20n);
  return sumSafeCents([exemptCents, Math.max(0, sumSafeCents([reducibleCents, -reductionCents]))]);
}
