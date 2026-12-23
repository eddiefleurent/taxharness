import { form8949AdjustmentCents, form8949AdjustmentCode, form8949GainLossCents } from "./core/capital-adjustments.js";
import type { EngineWarning } from "./core/engine-warning.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { CapitalLot } from "./core/schemas.js";
import { dayNumber, parseDate } from "./holding-period.js";

const SECTION_1045_WINDOW_DAYS = 60;

export interface Section1045LotResult {
  lotId: string;
  relinquishedIssuer: string;
  replacementIssuer: string;
  realizedGainCents: number;
  replacementCostCents: number;
  deferredGainCents: number;
  recognizedGainCents: number;
  replacementAdjustedBasisCents: number;
  tackedHoldingStartDate?: string;
  replacementDate?: string;
  within60DayWindow: boolean;
  heldMoreThanSixMonths: boolean;
  qualified: boolean;
}

export interface Section1045SummaryResult {
  totalRealizedGainCents: number;
  totalDeferredGainCents: number;
  totalRecognizedGainCents: number;
  totalReplacementBasisCents: number;
  lots: Section1045LotResult[];
}

export interface Section1045Evaluation {
  lots: CapitalLot[];
  summary?: Section1045SummaryResult;
  warnings: EngineWarning[];
}

function mergeAdjustmentCode(existing: string, code: string): string {
  return [...new Set([...existing, code])].sort().join("");
}

function isHeldMoreThanSixMonths(acquired: string | undefined, sold: string | undefined): boolean {
  if (!acquired || !sold) return true;
  const start = parseDate(acquired);
  const end = parseDate(sold);
  if (!start || !end) return true;
  const totalMonths = start.year * 12 + (start.month - 1) + 6;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = (totalMonths % 12) + 1;
  const endKey = end.year * 10_000 + end.month * 100 + end.day;
  const targetKey = targetYear * 10_000 + targetMonth * 100 + start.day;
  return endKey > targetKey;
}

function isWithin60DayWindow(sold: string | undefined, replacement: string | undefined): boolean {
  if (!sold || !replacement) return true;
  const soldDay = dayNumber(sold);
  const replacementDay = dayNumber(replacement);
  if (soldDay === undefined || replacementDay === undefined) return true;
  const delta = replacementDay - soldDay;
  return delta >= 0 && delta <= SECTION_1045_WINDOW_DAYS;
}

export function applySection1045ToLots(lots: readonly CapitalLot[]): Section1045Evaluation {
  const hasRollover = lots.some((lot) => (lot.section1045RolloverCostCents ?? 0) > 0);
  if (!hasRollover) {
    return { lots: [...lots], summary: undefined, warnings: [] };
  }

  const adjustedLots: CapitalLot[] = [];
  const results: Section1045LotResult[] = [];
  const warnings: EngineWarning[] = [];

  for (const lot of lots) {
    const replacementCostCents = lot.section1045RolloverCostCents ?? 0;
    if (replacementCostCents <= 0) {
      adjustedLots.push(lot);
      continue;
    }

    const existingCode = form8949AdjustmentCode(lot);
    const existingAdjCents = form8949AdjustmentCents(lot);
    const realizedGainCents = form8949GainLossCents(lot.proceedsCents, lot.costBasisCents, existingAdjCents);
    const acquiredDate = lot.qsbsAcquiredDate ?? lot.dateAcquired;
    const heldMoreThanSixMonths = isHeldMoreThanSixMonths(acquiredDate, lot.dateSold);
    const within60DayWindow = isWithin60DayWindow(lot.dateSold, lot.section1045ReplacementDate);
    const relinquishedIssuer = (lot.qsbsIssuer ?? lot.symbol ?? lot.description).trim();
    const replacementIssuer = (lot.section1045ReplacementIssuer ?? relinquishedIssuer).trim();

    if (existingCode.includes("R") && lot.adjustmentCents !== undefined) {
      adjustedLots.push(lot);
      continue;
    }

    const isQsbs = lot.isQsbs === true;
    const qualified = isQsbs && realizedGainCents > 0 && heldMoreThanSixMonths && within60DayWindow;
    const recognizedGainCents = qualified
      ? Math.min(realizedGainCents, Math.max(0, sumSafeCents([lot.proceedsCents, -replacementCostCents])))
      : Math.max(0, realizedGainCents);
    const deferredGainCents = qualified ? Math.max(0, sumSafeCents([realizedGainCents, -recognizedGainCents])) : 0;
    const replacementAdjustedBasisCents = Math.max(0, sumSafeCents([replacementCostCents, -deferredGainCents]));

    if (!isQsbs) {
      warnings.push({
        code: "SECTION_1045_NOT_QSBS",
        message: `IRC 1045 rollover for ${lot.description}: only gain from the sale of qualified small business stock (IRC 1202(c)) can be rolled over; mark the lot as QSBS or remove the replacement cost. Rollover deferral was not applied.`,
      });
    }
    if (!heldMoreThanSixMonths) {
      warnings.push({
        code: "SECTION_1045_HOLDING_PERIOD_SHORT",
        message: `IRC 1045 rollover for ${lot.description}: relinquished QSBS must be held more than 6 months before sale; rollover deferral was not applied.`,
      });
    }
    if (!within60DayWindow) {
      warnings.push({
        code: "SECTION_1045_WINDOW_EXCEEDED",
        message: `IRC 1045 rollover for ${lot.description}: replacement QSBS must be purchased within 60 days of the sale date; rollover deferral was not applied.`,
      });
    }

    results.push({
      lotId: lot.id,
      relinquishedIssuer,
      replacementIssuer,
      realizedGainCents,
      replacementCostCents,
      deferredGainCents,
      recognizedGainCents,
      replacementAdjustedBasisCents,
      ...(acquiredDate && { tackedHoldingStartDate: acquiredDate }),
      ...(lot.section1045ReplacementDate && { replacementDate: lot.section1045ReplacementDate }),
      within60DayWindow,
      heldMoreThanSixMonths,
      qualified,
    });

    if (deferredGainCents > 0) {
      adjustedLots.push({
        ...lot,
        adjustmentCents: sumSafeCents([existingAdjCents, -deferredGainCents]),
        adjustmentCode: mergeAdjustmentCode(existingCode, "R"),
      });
    } else {
      adjustedLots.push(lot);
    }
  }

  if (results.length === 0) {
    return { lots: adjustedLots, summary: undefined, warnings };
  }

  const totalDeferredGainCents = sumSafeCents(results.map((r) => r.deferredGainCents));
  if (totalDeferredGainCents > 0) {
    warnings.push({
      code: "SECTION_1045_ROLLOVER_STATEMENT",
      message: `IRC 1045 QSBS rollover defers ${formatUsd(totalDeferredGainCents)} on Form 8949 (code R). Retain replacement QSBS basis reduction and tacked holding-period records per Rev. Proc. 98-48.`,
    });
  }

  return {
    lots: adjustedLots,
    summary: {
      totalRealizedGainCents: sumSafeCents(results.map((r) => r.realizedGainCents)),
      totalDeferredGainCents,
      totalRecognizedGainCents: sumSafeCents(results.map((r) => r.recognizedGainCents)),
      totalReplacementBasisCents: sumSafeCents(results.map((r) => r.replacementAdjustedBasisCents)),
      lots: results,
    },
    warnings,
  };
}
