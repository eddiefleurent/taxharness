import {
  effectiveWashSaleCents,
  form8949AdjustmentCents,
  form8949AdjustmentCode,
  form8949GainLossCents,
} from "./core/capital-adjustments.js";
import { makeLineMath } from "./core/line-math.js";
import { allocateWholeDollarsCents, expectDefined, roundToWholeDollarsCents, sumSafeCents } from "./core/money.js";
import type { CapitalLot, RoundingMode, TaxReturnInput } from "./core/schemas.js";
import { form8949Box, LONG_TERM_LINE_BOXES, type ReportingBox, SHORT_TERM_LINE_BOXES } from "./form-8949-boxes.js";
import type { HomeSaleExclusionResult } from "./home-sale-exclusion.js";
import { applyOpportunityZones } from "./opportunity-zones.js";
import { applyQsbsToLots } from "./qsbs.js";
import { evaluateTraderMtm } from "./trader-mtm.js";
import { chainedCapitalLots } from "./wash-sale-chains.js";

const roundLine = (cents: number, mode: RoundingMode) => (mode === "wholeDollar" ? roundToWholeDollarsCents(cents) : cents);

export interface ColumnCents {
  proceedsCents: number;
  basisCents: number;
  adjustmentCents: number;
  gainLossCents: number;
}

export interface AllocatedForm8949Lot {
  lotIndex: number;
  box: ReportingBox;
  lot: CapitalLot;
  amount: ColumnCents;
}

const DEFAULT_FORM_8949_BOX_GROUPS: readonly (readonly ReportingBox[])[] = [...SHORT_TERM_LINE_BOXES, ...LONG_TERM_LINE_BOXES];

export function exactLotColumns(lot: CapitalLot): ColumnCents {
  const proceedsCents = lot.proceedsCents;
  let basisCents = lot.costBasisCents;
  let adjustmentCents = form8949AdjustmentCents(lot);
  const box = form8949Box(lot);
  if (box === "B" || box === "E" || box === "H" || box === "K") {
    const code = form8949AdjustmentCode(lot);
    if (code === "B" || code === "BW") {
      const wash = effectiveWashSaleCents(lot);
      basisCents = sumSafeCents([basisCents, -adjustmentCents, wash]);
      adjustmentCents = wash;
    }
  }
  return { proceedsCents, basisCents, adjustmentCents, gainLossCents: form8949GainLossCents(proceedsCents, basisCents, adjustmentCents) };
}

export function sumColumns(rows: readonly ColumnCents[]): ColumnCents {
  const proceedsCents = sumSafeCents(rows.map((row) => row.proceedsCents));
  const basisCents = sumSafeCents(rows.map((row) => row.basisCents));
  const adjustmentCents = sumSafeCents(rows.map((row) => row.adjustmentCents));
  return { proceedsCents, basisCents, adjustmentCents, gainLossCents: form8949GainLossCents(proceedsCents, basisCents, adjustmentCents) };
}

export function roundColumnTotals(totals: ColumnCents, mode: RoundingMode): ColumnCents {
  const proceedsCents = roundLine(totals.proceedsCents, mode);
  const basisCents = roundLine(totals.basisCents, mode);
  const adjustmentCents = roundLine(totals.adjustmentCents, mode);
  return { proceedsCents, basisCents, adjustmentCents, gainLossCents: form8949GainLossCents(proceedsCents, basisCents, adjustmentCents) };
}

export function allocateForm8949Lots(
  lots: readonly CapitalLot[],
  mode: RoundingMode,
  boxGroups: readonly (readonly ReportingBox[])[] = DEFAULT_FORM_8949_BOX_GROUPS,
): AllocatedForm8949Lot[] {
  const result: AllocatedForm8949Lot[] = [];
  for (const boxes of boxGroups) {
    const ordered: Array<{ lotIndex: number; box: ReportingBox; lot: CapitalLot }> = [];
    for (const box of boxes) {
      lots.forEach((lot, lotIndex) => {
        if (form8949Box(lot) === box) ordered.push({ lotIndex, box, lot });
      });
    }
    if (ordered.length === 0) continue;
    const exact = ordered.map((item) => exactLotColumns(item.lot));
    const allocated: ColumnCents[] =
      mode === "wholeDollar"
        ? (() => {
            const target = roundColumnTotals(sumColumns(exact), mode);
            const proceeds = allocateWholeDollarsCents(
              exact.map((row) => row.proceedsCents),
              target.proceedsCents,
            );
            const basis = allocateWholeDollarsCents(
              exact.map((row) => row.basisCents),
              target.basisCents,
            );
            const adjustments = allocateWholeDollarsCents(
              exact.map((row) => row.adjustmentCents),
              target.adjustmentCents,
            );
            return exact.map((_, idx) => {
              const proceedsCents = expectDefined(proceeds[idx]);
              const basisCents = expectDefined(basis[idx]);
              const adjustmentCents = expectDefined(adjustments[idx]);
              return {
                proceedsCents,
                basisCents,
                adjustmentCents,
                gainLossCents: form8949GainLossCents(proceedsCents, basisCents, adjustmentCents),
              };
            });
          })()
        : exact;
    ordered.forEach((item, idx) => {
      const amount = allocated[idx];
      if (amount === undefined) return;
      result.push({ lotIndex: item.lotIndex, box: item.box, lot: item.lot, amount });
    });
  }
  return result;
}

export type Form8949ShortBox = "A" | "B" | "C" | "G" | "H" | "I";
export type Form8949LongBox = "D" | "E" | "F" | "J" | "K" | "L";
export const FORM_8949_SHORT_BOXES: readonly Form8949ShortBox[] = ["A", "B", "C", "G", "H", "I"];
export const FORM_8949_LONG_BOXES: readonly Form8949LongBox[] = ["D", "E", "F", "J", "K", "L"];
export const FORM_8949_ROWS_PER_PAGE = 11;

export function form8949Lots(input: TaxReturnInput, mode: RoundingMode): CapitalLot[] {
  const math = makeLineMath(mode);
  const nonMtmLots = evaluateTraderMtm(chainedCapitalLots(input), input.traderMtm, math).nonMtmLots;
  const qsbsLots = applyQsbsToLots(nonMtmLots, input.filingStatus, input.taxYear, math).lots;
  return applyOpportunityZones(qsbsLots, input.opportunityZones, math).lots;
}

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

export function partitionForm8949(input: TaxReturnInput, mode: RoundingMode) {
  const lots = form8949Lots(input, mode);
  const byBox = new Map<ReportingBox, AllocatedForm8949Lot[]>();
  for (const entry of allocateForm8949Lots(lots, mode)) {
    const list = byBox.get(entry.box) ?? [];
    list.push(entry);
    byBox.set(entry.box, list);
  }
  const overflow: { part: "I" | "II"; box: ReportingBox; count: number }[] = [];
  function paginate<Box extends ReportingBox>(part: "I" | "II", boxes: readonly Box[]) {
    return boxes.flatMap((box) => {
      const rows = byBox.get(box) ?? [];
      if (rows.length > FORM_8949_ROWS_PER_PAGE) overflow.push({ part, box, count: rows.length });
      const pages = [];
      for (let start = 0; start < rows.length; start += FORM_8949_ROWS_PER_PAGE) {
        const entries = rows.slice(start, start + FORM_8949_ROWS_PER_PAGE);
        pages.push({ box, entries, totals: sumColumns(entries.map(({ amount }) => amount)) });
      }
      return pages;
    });
  }
  return { short: paginate("I", FORM_8949_SHORT_BOXES), long: paginate("II", FORM_8949_LONG_BOXES), overflow };
}
