import { form8949AdjustmentCents, form8949AdjustmentCode, form8949GainLossCents } from "./core/capital-adjustments.js";
import type { EngineWarning } from "./core/engine-warning.js";
import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import type { CapitalLot, FilingStatus, TaxYear } from "./core/schemas.js";
import { parseDate } from "./holding-period.js";
import { applySection1045ToLots, type Section1045SummaryResult } from "./section-1045.js";

const PRE_OBBBA_DOLLAR_CAP_CENTS: Record<FilingStatus, number> = {
  single: 10_000_000_00,
  mfj: 10_000_000_00,
  hoh: 10_000_000_00,
  mfs: 5_000_000_00,
};

const POST_OBBBA_DOLLAR_CAP_CENTS: Record<FilingStatus, number> = {
  single: 15_000_000_00,
  mfj: 15_000_000_00,
  hoh: 15_000_000_00,
  mfs: 7_500_000_00,
};

const OBBBA_ENACTMENT_KEY = 2025_07_04;
const POST_2010_100_PCT_KEY = 2010_09_27;
const ARRA_75_PCT_START_KEY = 2009_02_18;

export interface QsbsLotResult {
  lotId: string;
  issuer: string;
  exclusionPercent: 0 | 50 | 75 | 100;
  isPostObbba: boolean;
  realizedGainCents: number;
  eligibleGainCents: number;
  excludedGainCents: number;
  taxable28RateGainCents: number;
  taxableRegularLtcgCents: number;
  amtPreferenceCents: number;
}

export interface QsbsSummaryResult {
  totalRealizedGainCents: number;
  totalEligibleGainCents: number;
  totalExcludedGainCents: number;
  total28RateGainCents: number;
  totalAmtPreferenceCents: number;
  lots: QsbsLotResult[];
}

interface ParsedDate {
  year: number;
  month: number;
  day: number;
}

function dateKey(d: ParsedDate): number {
  return d.year * 10_000 + d.month * 100 + d.day;
}

function isHeldAtLeastYears(start: ParsedDate, end: ParsedDate, years: number): boolean {
  return dateKey(end) >= dateKey({ year: start.year + years, month: start.month, day: start.day });
}

function isHeldMoreThanYears(start: ParsedDate, end: ParsedDate, years: number): boolean {
  return dateKey(end) > dateKey({ year: start.year + years, month: start.month, day: start.day });
}

function issuerKeyFor(lot: CapitalLot): string {
  return (lot.qsbsIssuer ?? lot.symbol ?? lot.cusip ?? lot.description).trim().toUpperCase();
}

function resolveQsbsExclusionPercent(
  lot: CapitalLot,
  acq: ParsedDate | undefined,
  sold: ParsedDate | undefined,
  isPostObbba: boolean,
  taxYear: TaxYear,
): 0 | 50 | 75 | 100 {
  if (lot.term !== "long") return 0;
  if (lot.qsbsExclusionPercent !== undefined) return lot.qsbsExclusionPercent;
  if (!acq) return 100;
  if (isPostObbba) {
    if (sold) {
      if (isHeldAtLeastYears(acq, sold, 5)) return 100;
      if (isHeldAtLeastYears(acq, sold, 4)) return 75;
      if (isHeldAtLeastYears(acq, sold, 3)) return 50;
      return 0;
    }
    const approxYears = taxYear - acq.year;
    if (approxYears >= 5) return 100;
    if (approxYears >= 4) return 75;
    if (approxYears >= 3) return 50;
    return 0;
  }
  if (sold && !isHeldMoreThanYears(acq, sold, 5)) return 0;
  const acqKey = dateKey(acq);
  if (acqKey > POST_2010_100_PCT_KEY) return 100;
  if (acqKey >= ARRA_75_PCT_START_KEY) return 75;
  return 50;
}

function mergeAdjustmentCode(existing: string, code: string): string {
  return [...new Set([...existing, code])].sort().join("");
}

export function applyQsbsToLots(
  lots: readonly CapitalLot[],
  filingStatus: FilingStatus,
  taxYear: TaxYear,
  math: LineMath,
): { lots: CapitalLot[]; summary?: QsbsSummaryResult; section1045?: Section1045SummaryResult; warnings: EngineWarning[] } {
  const rollover = applySection1045ToLots(lots);
  const workingLots = rollover.lots;
  if (!workingLots.some((lot) => lot.isQsbs)) {
    return { lots: workingLots, summary: undefined, section1045: rollover.summary, warnings: rollover.warnings };
  }

  const issuerState = new Map<string, { priorEligibleGainCents: number; aggregateBasisCents: number; usedEligibleGainCents: number }>();

  for (const lot of workingLots) {
    if (!lot.isQsbs) continue;
    const issuer = issuerKeyFor(lot);
    const prev = issuerState.get(issuer);
    const lotPrior = lot.qsbsPriorEligibleGainCents ?? lot.qsbsPriorExcludedCents ?? 0;
    const lotBasis = Math.max(0, lot.costBasisCents);
    if (!prev) {
      issuerState.set(issuer, {
        priorEligibleGainCents: lotPrior,
        aggregateBasisCents: lot.qsbsAggregateBasisCents ?? lotBasis,
        usedEligibleGainCents: 0,
      });
    } else {
      prev.priorEligibleGainCents = Math.max(prev.priorEligibleGainCents, lotPrior);
      if (lot.qsbsAggregateBasisCents !== undefined) {
        prev.aggregateBasisCents = Math.max(prev.aggregateBasisCents, lot.qsbsAggregateBasisCents);
      } else {
        prev.aggregateBasisCents = sumSafeCents([prev.aggregateBasisCents, lotBasis]);
      }
    }
  }

  const { applyRationalRate } = math;
  const adjustedLots: CapitalLot[] = [];
  const qsbsLotResults: QsbsLotResult[] = [];
  const warnings: EngineWarning[] = [...rollover.warnings];

  for (const lot of workingLots) {
    if (!lot.isQsbs) {
      adjustedLots.push(lot);
      continue;
    }
    const existingCode = form8949AdjustmentCode(lot);
    if ((existingCode.includes("Q") || existingCode.includes("R")) && lot.adjustmentCents !== undefined) {
      adjustedLots.push(lot);
      continue;
    }

    const issuer = issuerKeyFor(lot);
    const state = issuerState.get(issuer);
    if (state === undefined) throw new Error("Missing QSBS issuer state");
    const acqStr = lot.qsbsAcquiredDate ?? lot.dateAcquired;
    const acq = acqStr ? parseDate(acqStr) : undefined;
    const sold = lot.dateSold ? parseDate(lot.dateSold) : undefined;
    const acqKey = acq ? dateKey(acq) : undefined;
    const isPostObbba = acqKey !== undefined && acqKey > OBBBA_ENACTMENT_KEY;
    const exclusionPercent = resolveQsbsExclusionPercent(lot, acq, sold, isPostObbba, taxYear);

    if (
      lot.qsbsPriorEligibleGainCents === undefined &&
      (lot.qsbsPriorExcludedCents ?? 0) > 0 &&
      (exclusionPercent === 50 || exclusionPercent === 75)
    ) {
      warnings.push({
        code: "QSBS_LEGACY_PRIOR_EXCLUDED_USED",
        message: `QSBS lot "${lot.description}" (${issuer}) uses legacy qsbsPriorExcludedCents on a ${exclusionPercent}% exclusion tier; supply qsbsPriorEligibleGainCents (prior eligible gain taken into account under IRC 1202(b)(1)(A), not prior excluded gain) to compute the per-issuer dollar cap accurately.`,
      });
    }

    const existingAdjCents = form8949AdjustmentCents(lot);
    const realizedGainCents = form8949GainLossCents(lot.proceedsCents, lot.costBasisCents, existingAdjCents);

    let eligibleGainCents = 0;
    let excludedGainCents = 0;
    let taxable28RateGainCents = 0;
    let taxableRegularLtcgCents = Math.max(0, realizedGainCents);
    let amtPreferenceCents = 0;

    if (realizedGainCents > 0 && exclusionPercent > 0) {
      const dollarCapCents = isPostObbba ? POST_OBBBA_DOLLAR_CAP_CENTS[filingStatus] : PRE_OBBBA_DOLLAR_CAP_CENTS[filingStatus];
      const tenTimesBasisBig = BigInt(state.aggregateBasisCents) * 10n;
      const tenTimesBasisCapCents = tenTimesBasisBig > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(tenTimesBasisBig);
      const remainingDollarCapCents = Math.max(
        0,
        sumSafeCents([dollarCapCents, -state.priorEligibleGainCents, -state.usedEligibleGainCents]),
      );
      const remainingBasisCapCents = Math.max(0, sumSafeCents([tenTimesBasisCapCents, -state.usedEligibleGainCents]));
      const remainingCapCents = Math.max(remainingDollarCapCents, remainingBasisCapCents);

      eligibleGainCents = Math.min(realizedGainCents, remainingCapCents);
      state.usedEligibleGainCents = sumSafeCents([state.usedEligibleGainCents, eligibleGainCents]);
      excludedGainCents = applyRationalRate(eligibleGainCents, BigInt(exclusionPercent), 100n);
      taxable28RateGainCents = sumSafeCents([eligibleGainCents, -excludedGainCents]);
      taxableRegularLtcgCents = sumSafeCents([realizedGainCents, -eligibleGainCents]);

      const subjectToAmtPreference = exclusionPercent < 100 && (acqKey === undefined || acqKey <= POST_2010_100_PCT_KEY);
      if (subjectToAmtPreference && excludedGainCents > 0) {
        amtPreferenceCents = applyRationalRate(excludedGainCents, 7n, 100n);
      }
    }

    qsbsLotResults.push({
      lotId: lot.id,
      issuer,
      exclusionPercent,
      isPostObbba,
      realizedGainCents,
      eligibleGainCents,
      excludedGainCents,
      taxable28RateGainCents,
      taxableRegularLtcgCents,
      amtPreferenceCents,
    });

    if (excludedGainCents > 0) {
      adjustedLots.push({
        ...lot,
        adjustmentCents: sumSafeCents([existingAdjCents, -excludedGainCents]),
        adjustmentCode: mergeAdjustmentCode(existingCode, "Q"),
      });
    } else {
      adjustedLots.push(lot);
    }
  }

  if (qsbsLotResults.length === 0) {
    return { lots: adjustedLots, summary: undefined, section1045: rollover.summary, warnings };
  }

  return {
    lots: adjustedLots,
    summary: {
      totalRealizedGainCents: sumSafeCents(qsbsLotResults.map((r) => r.realizedGainCents)),
      totalEligibleGainCents: sumSafeCents(qsbsLotResults.map((r) => r.eligibleGainCents)),
      totalExcludedGainCents: sumSafeCents(qsbsLotResults.map((r) => r.excludedGainCents)),
      total28RateGainCents: sumSafeCents(qsbsLotResults.map((r) => r.taxable28RateGainCents)),
      totalAmtPreferenceCents: sumSafeCents(qsbsLotResults.map((r) => r.amtPreferenceCents)),
      lots: qsbsLotResults,
    },
    section1045: rollover.summary,
    warnings,
  };
}
