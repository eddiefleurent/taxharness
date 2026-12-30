import { sumSafeCents } from "./money.js";
import type { CapitalLot } from "./schemas.js";

interface EsppDisqualifyingAdjustment {
  ordinaryIncomeCents: number;
  adjustmentCents: number;
  adjustmentCode: "B" | undefined;
}

export function calculateEsppDisqualifyingAdjustment(
  purchaseDateFmvCents: number,
  purchasePriceCents: number,
): EsppDisqualifyingAdjustment {
  const ordinaryIncomeCents = Math.max(0, sumSafeCents([purchaseDateFmvCents, -purchasePriceCents]));
  return {
    ordinaryIncomeCents,
    adjustmentCents: ordinaryIncomeCents > 0 ? -ordinaryIncomeCents : 0,
    adjustmentCode: ordinaryIncomeCents > 0 ? "B" : undefined,
  };
}

function basisIncreaseCents(lot: CapitalLot): number {
  return sumSafeCents([lot.esppOrdinaryIncomeCents ?? 0, lot.washBasisAdjustmentCents ?? 0]);
}

export function basisChangeCents(lot: CapitalLot): number {
  return sumSafeCents([basisIncreaseCents(lot), -(lot.basisReductionCents ?? 0)]);
}

export function esppBasisAdjustmentCents(lot: CapitalLot): number {
  if (lot.adjustmentCents !== undefined && lot.adjustmentCode !== "W") return 0;
  const changeCents = basisChangeCents(lot);
  return changeCents === 0 ? 0 : -changeCents;
}

const hasWashCode = (code: string | undefined): boolean => code?.includes("W") === true;

export const uncodedAdjustmentIsWash = (lot: CapitalLot): boolean =>
  lot.adjustmentCents !== undefined &&
  lot.adjustmentCode === undefined &&
  lot.washSaleDisallowedCents > 0 &&
  lot.adjustmentCents === lot.washSaleDisallowedCents;

export function printedWashSaleCents(lot: CapitalLot): number {
  return lot.adjustmentCode === "W" && lot.adjustmentCents !== undefined ? Math.max(0, lot.adjustmentCents) : lot.washSaleDisallowedCents;
}

export function effectiveWashSaleCents(lot: CapitalLot): number {
  if (uncodedAdjustmentIsWash(lot)) return 0;
  if (lot.adjustmentCents !== undefined && lot.adjustmentCode !== "W" && hasWashCode(lot.adjustmentCode)) {
    return lot.washSaleDisallowedCents;
  }
  const raw =
    lot.adjustmentCents !== undefined && lot.adjustmentCode === "W" ? Math.max(0, lot.adjustmentCents) : lot.washSaleDisallowedCents;
  if (raw <= 0) return 0;
  const nonWashAdjustment =
    lot.adjustmentCents !== undefined && lot.adjustmentCode !== "W" ? BigInt(lot.adjustmentCents) : BigInt(esppBasisAdjustmentCents(lot));
  const adjustedBasis = BigInt(lot.costBasisCents) - nonWashAdjustment;
  const economicLoss = adjustedBasis - BigInt(lot.proceedsCents);
  if (economicLoss <= 0n) return 0;
  const wash = BigInt(raw);
  return Number(wash < economicLoss ? wash : economicLoss);
}

export function form8949AdjustmentCents(lot: CapitalLot): number {
  if (lot.adjustmentCents !== undefined) {
    if (lot.adjustmentCode === "W") {
      return sumSafeCents([effectiveWashSaleCents(lot), esppBasisAdjustmentCents(lot)]);
    }
    if (hasWashCode(lot.adjustmentCode)) return lot.adjustmentCents;
    return sumSafeCents([lot.adjustmentCents, effectiveWashSaleCents(lot)]);
  }
  return sumSafeCents([effectiveWashSaleCents(lot), esppBasisAdjustmentCents(lot)]);
}

export function form8949AdjustmentCode(lot: CapitalLot): string {
  const codes = new Set<string>(lot.adjustmentCode && lot.adjustmentCode !== "W" ? [...lot.adjustmentCode] : []);
  if (effectiveWashSaleCents(lot) > 0) codes.add("W");
  if ((lot.adjustmentCents === undefined || lot.adjustmentCode === "W") && basisChangeCents(lot) !== 0) {
    codes.add("B");
  }
  return [...codes].sort().join("");
}

export function form8949GainLossCents(proceedsCents: number, costBasisCents: number, totalAdjustmentCents: number): number {
  return sumSafeCents([proceedsCents, -costBasisCents, totalAdjustmentCents]);
}
