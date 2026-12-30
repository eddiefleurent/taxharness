import type { CapitalLot } from "../../tax/core/schemas.js";

export function printedWashSaleCents(lot: CapitalLot): number {
  return lot.adjustmentCode === "W" && lot.adjustmentCents !== undefined ? Math.max(0, lot.adjustmentCents) : lot.washSaleDisallowedCents;
}
