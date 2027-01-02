import { d } from "../core/index.js";
import type { LineMath } from "../core/line-math.js";
import { sumSafeCents } from "../core/money.js";
import type { TaxReturnInput } from "../core/schemas.js";
import type { StateFederalContext } from "./types.js";

export function excludedDependentCareBenefitsCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  expensesCents: number,
  earnedLimitCents: number,
  math: LineMath,
): number {
  if (federal.form2441ExcludedEmployerBenefitsCents !== undefined) {
    return Math.max(0, math.line(federal.form2441ExcludedEmployerBenefitsCents));
  }
  const rawBenefits = sumSafeCents([
    math.line(input.employerDependentCareBenefitsCents),
    math.line(
      sumSafeCents(
        input.w2s.map((w) =>
          Math.max(0, sumSafeCents([w.box10DependentCareBenefitsCents ?? 0, -(w.dependentCareBenefitsIncludedInBox1Cents ?? 0)])),
        ),
      ),
    ),
  ]);
  if (rawBenefits <= 0) return 0;
  const isMfs = input.filingStatus === "mfs" && !input.dependentCareMfsException;
  const exclLimit = input.taxYear >= 2026 ? (isMfs ? d(3_750) : d(7_500)) : isMfs ? d(2_500) : d(5_000);
  return Math.min(rawBenefits, expensesCents, exclLimit, earnedLimitCents);
}
