import { FORM_8962_YEAR_PARAMS, type RepaymentCapTier } from "./form-8962-params.js";
import type { TaxYear } from "./tax-year.js";

export function applicableFigureBpsFor(taxYear: TaxYear, fplPercent: number): number | null {
  const yearParams = FORM_8962_YEAR_PARAMS[taxYear];
  if (fplPercent > 400) {
    return yearParams.atOrAbove400Bps;
  }
  if (fplPercent === 400) {
    const lastTier = yearParams.tiers.at(-1);
    return yearParams.has400Cliff && lastTier ? lastTier.endBps : yearParams.atOrAbove400Bps;
  }
  const clamped = Math.max(0, Math.floor(fplPercent));
  for (const tier of yearParams.tiers) {
    if (clamped >= tier.minFplPercent && clamped < tier.maxFplPercent) {
      if (tier.startBps === tier.endBps) {
        return tier.startBps;
      }
      const span = tier.maxFplPercent - tier.minFplPercent;
      const offset = clamped - tier.minFplPercent;
      const delta = tier.endBps - tier.startBps;
      return tier.startBps + Math.floor((2 * delta * offset + span) / (2 * span));
    }
  }
  return yearParams.atOrAbove400Bps;
}

export function repaymentCapCentsFor(taxYear: TaxYear, tier: RepaymentCapTier, fplPercent: number): number | null {
  const yearCaps = FORM_8962_YEAR_PARAMS[taxYear].repaymentCaps;
  if (!yearCaps || fplPercent >= 400) {
    return null;
  }
  const caps = yearCaps[tier];
  if (fplPercent < 200) return caps.under200Cents;
  if (fplPercent < 300) return caps.under300Cents;
  return caps.under400Cents;
}
