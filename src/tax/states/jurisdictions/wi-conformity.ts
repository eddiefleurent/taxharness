import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import { personalLossesAboveEventFloor } from "../casualty-loss.js";
import type { StateFederalContext } from "../types.js";

export function wiDependentCareExclusionLimitCents(input: TaxReturnInput): number {
  if (input.taxYear < 2026) return Number.POSITIVE_INFINITY;
  return input.filingStatus === "mfs" && !input.dependentCareMfsException ? d(2_500) : d(5_000);
}

export function wiDependentCareAdditionCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  const excludedCents = Math.max(0, math.line(federal.form2441ExcludedEmployerBenefitsCents ?? 0));
  return sumSafeCents([excludedCents, -Math.min(excludedCents, wiDependentCareExclusionLimitCents(input))]);
}

export function wiDisasterLossCents(input: TaxReturnInput, federal: StateFederalContext, agiCents: number, math: LineMath): number {
  if (input.taxYear < 2026) return math.line(federal.casualtyAndDisasterLossCents ?? input.qualifiedDisasterLossCents ?? 0);
  const { declaredCents, undeclaredCents, gainsCents } = personalLossesAboveEventFloor(input, federal, math);
  const netLossCents = sumSafeCents([declaredCents, Math.min(undeclaredCents, gainsCents), -gainsCents]);
  return Math.max(0, sumSafeCents([netLossCents, -math.applyRationalRate(agiCents, 1n, 10n)]));
}
