import { sumSafeCents } from "../core/money.js";
import type { CapitalLot, TaxReturnInput } from "../core/schemas.js";
import type { HomeSaleExclusionResult } from "../home-sale-exclusion.js";

export function homeSaleForm8949Lots(
  input: Pick<TaxReturnInput, "taxYear">,
  sd: { homeSaleShortTermGainCents?: number; homeSaleTaxableGainCents?: number },
  homeSale: HomeSaleExclusionResult | undefined,
): CapitalLot[] {
  if (!homeSale) return [];
  const dateSold = `${input.taxYear}-12-31`;
  const make = (term: "short" | "long", taxableCents: number): CapitalLot => {
    const adjustmentCents = sumSafeCents([taxableCents, -homeSale.realizedGainOrLossCents]);
    return {
      id: `home-sale-${term}`,
      source: "1099-b",
      broker: "IRS Form 1099-S",
      description: "Sale of main home (Sec. 121)",
      term,
      covered: false,
      reportedOn1099B: false,
      dateAcquired: "Various",
      dateSold,
      proceedsCents: homeSale.amountRealizedCents,
      costBasisCents: homeSale.adjustedBasisCents,
      washSaleDisallowedCents: 0,
      ...(adjustmentCents !== 0 ? { adjustmentCents, adjustmentCode: "H" } : {}),
    };
  };
  const shortCents = sd.homeSaleShortTermGainCents ?? 0;
  const longCents = sd.homeSaleTaxableGainCents ?? 0;
  return [...(shortCents > 0 ? [make("short", shortCents)] : []), ...(longCents > 0 ? [make("long", longCents)] : [])];
}
