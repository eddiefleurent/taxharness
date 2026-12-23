import { roundToWholeDollarsCents, sumSafeCents } from "../../tax/core/money.js";
import type { CapitalLot } from "../../tax/core/schemas.js";
import {
  effectiveWashSaleCents,
  form8949AdjustmentCents,
  form8949Box,
  form8949GainLossCents,
  LONG_TERM_LINE_BOXES,
  type ReportingBox,
  SHORT_TERM_LINE_BOXES,
} from "../../tax/index.js";
import { exactLotColumns, roundColumnTotals, sumColumns } from "./capital-form-amounts.js";

export function txfWashCents(lot: CapitalLot): number {
  const wash = effectiveWashSaleCents(lot);
  if (wash <= 0) return 0;
  const netGainLoss = BigInt(lot.proceedsCents) - BigInt(lot.costBasisCents) + BigInt(form8949AdjustmentCents(lot));
  return netGainLoss <= 0n ? wash : 0;
}

export function txfCostBasisCents(lot: CapitalLot): number {
  const nonWashAdjustmentCents = sumSafeCents([form8949AdjustmentCents(lot), -txfWashCents(lot)]);
  return sumSafeCents([lot.costBasisCents, -nonWashAdjustmentCents]);
}

export function reconcileTxfBasisAdjustments(lots: readonly CapitalLot[]): Map<number, number> {
  const adjustments = new Map<number, number>();
  const lotAt = (index: number): CapitalLot => {
    const lot = lots[index];
    if (!lot) throw new RangeError(`No capital lot at index ${index}`);
    return lot;
  };
  const boxGroups: readonly (readonly ReportingBox[])[] = [...SHORT_TERM_LINE_BOXES, ...LONG_TERM_LINE_BOXES];
  for (const boxes of boxGroups) {
    const indices: number[] = [];
    for (let i = 0; i < lots.length; i++) {
      if (boxes.includes(form8949Box(lotAt(i)))) indices.push(i);
    }
    if (indices.length === 0) continue;
    const origTotals = roundColumnTotals(sumColumns(indices.map((i) => exactLotColumns(lotAt(i)))), "wholeDollar");
    const txfRows = indices.map((i) => {
      const lot = lotAt(i);
      const basisCents = txfCostBasisCents(lot);
      const adjustmentCents = txfWashCents(lot);
      return {
        proceedsCents: lot.proceedsCents,
        basisCents,
        adjustmentCents,
        gainLossCents: form8949GainLossCents(lot.proceedsCents, basisCents, adjustmentCents),
      };
    });
    const txfExactSum = sumColumns(txfRows);
    const txfTotals = roundColumnTotals(txfExactSum, "wholeDollar");
    const targetBasisCents = sumSafeCents([origTotals.basisCents, -origTotals.adjustmentCents, txfTotals.adjustmentCents]);
    if (txfTotals.basisCents === targetBasisCents) continue;

    let delta = sumSafeCents([targetBasisCents, -txfTotals.basisCents]);
    const roundedWithDelta = roundToWholeDollarsCents(sumSafeCents([txfExactSum.basisCents, delta]));
    if (roundedWithDelta !== targetBasisCents) {
      const altDelta = sumSafeCents([delta, roundedWithDelta < targetBasisCents ? 100 : -100]);
      if (roundToWholeDollarsCents(sumSafeCents([txfExactSum.basisCents, altDelta])) === targetBasisCents) {
        delta = altDelta;
      } else {
        delta = sumSafeCents([targetBasisCents, -txfExactSum.basisCents]);
      }
    }

    const foldedIndices = indices.filter((i) => form8949AdjustmentCents(lotAt(i)) !== txfWashCents(lotAt(i)));
    const isSafe = (i: number) => {
      const lot = lotAt(i);
      const wash = txfWashCents(lot);
      return wash === 0 || BigInt(txfCostBasisCents(lot)) + BigInt(delta) - BigInt(lot.proceedsCents) >= BigInt(wash);
    };
    const targetIndex = foldedIndices.find(isSafe) ?? indices.find(isSafe) ?? foldedIndices[0] ?? indices[0];
    if (targetIndex === undefined) continue;
    adjustments.set(targetIndex, delta);
  }
  return adjustments;
}
