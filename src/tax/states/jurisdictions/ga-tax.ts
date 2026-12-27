import type { LineMath } from "../../core/line-math.js";
import type { FilingStatus, RoundingMode, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { computeFlatTaxCents, computeProgressiveTaxCents, taxableAfter } from "../brackets.js";

const GA_FLAT: Partial<Record<TaxYear, number>> = { 2024: 53_900, 2025: 51_900, 2026: 49_900 };

const GA_JOINT_BOUNDS = [1_000, 3_000, 5_000, 7_000, 10_000];
const GA_BOUNDS: Record<FilingStatus, readonly number[]> = {
  single: [750, 2_250, 3_750, 5_250, 7_000],
  mfj: GA_JOINT_BOUNDS,
  hoh: GA_JOINT_BOUNDS,
  mfs: [500, 1_500, 2_500, 3_500, 5_000],
};
const GA_PROGRESSIVE_RATES = [10_000, 20_000, 30_000, 40_000, 50_000, 57_500];

export function computeGaTaxCents(
  taxableIncomeCents: number,
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  roundingMode: RoundingMode,
): { totalTaxCents: number; rateLabel: string } {
  const flatRate = GA_FLAT[taxYear];
  const totalTaxCents =
    flatRate === undefined
      ? computeProgressiveTaxCents(taxableIncomeCents, GA_BOUNDS[filingStatus], GA_PROGRESSIVE_RATES, roundingMode)
      : computeFlatTaxCents(taxableIncomeCents, flatRate, roundingMode);
  const rateLabel = flatRate === undefined ? "Georgia income tax" : `Georgia income tax (${(flatRate / 10_000).toFixed(2)}%)`;
  return { totalTaxCents, rateLabel };
}

export function gaTaxOnOtherStateIncomeCents(
  incomeCents: number,
  agiCents: number,
  deductionsCents: number,
  input: TaxReturnInput,
  math: LineMath,
): number {
  if (agiCents <= 0) return 0;
  const taxedCents = Math.min(incomeCents, agiCents);
  const shareCents = math.applyRationalRate(deductionsCents, BigInt(taxedCents), BigInt(agiCents));
  return computeGaTaxCents(taxableAfter(taxedCents, shareCents), input.taxYear, input.filingStatus, input.roundingMode).totalTaxCents;
}
