import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import { isJointSpouseReturn } from "../brackets.js";
import type { StateFederalContext } from "../types.js";

export function maHalfSeTaxAddbackCents(input: TaxReturnInput, federal: StateFederalContext): number {
  const primaryCents = federal.primaryDeductibleHalfSeTaxCents ?? federal.deductibleHalfSeTaxCents ?? 0;
  const spouseCents = isJointSpouseReturn(input) ? (federal.spouseDeductibleHalfSeTaxCents ?? 0) : 0;
  return Math.max(0, sumSafeCents([primaryCents, spouseCents]));
}

export function maRetirementContributionAddbackCents(federal: StateFederalContext): number {
  return sumSafeCents([
    federal.primaryIraDeductionCents ?? 0,
    federal.spouseIraDeductionCents ?? 0,
    federal.primarySeRetirementDeductionCents ?? 0,
    federal.spouseSeRetirementDeductionCents ?? 0,
  ]);
}
