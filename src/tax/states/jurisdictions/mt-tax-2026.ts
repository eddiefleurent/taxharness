import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import type { FilingStatus, TaxReturnInput } from "../../core/schemas.js";
import { computeBracketTaxCents, type ProgressiveBracket } from "../brackets.js";

const MT_PRINTED_SUBTRACTION: Record<FilingStatus, number> = { single: d(451), mfs: d(451), mfj: d(903), hoh: d(677) };

export function mtOrdinaryTaxCents(
  taxableCents: number,
  brackets: readonly ProgressiveBracket[],
  { filingStatus, taxYear }: TaxReturnInput,
  math: LineMath,
): number {
  if (taxYear !== 2026 || !math.wholeDollar) return computeBracketTaxCents(taxableCents, brackets, "cents");
  const lowerThresholdCents = brackets[0]?.upToCents ?? 0;
  if (taxableCents < lowerThresholdCents) return math.applyRationalRate(taxableCents, 47n, 1_000n);
  return math.roundRational(BigInt(taxableCents) * 565n - BigInt(MT_PRINTED_SUBTRACTION[filingStatus]) * 10_000n, 10_000n);
}
