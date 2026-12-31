import { sumSafeCents } from "../tax/core/money.js";
import type { PriorYearReturnSummary } from "../tax/prior-return-summary.js";

type DeferredWashSaleLot = NonNullable<PriorYearReturnSummary["deferredWashSaleLots"]>[number];

const MAX_DEFERRED_WASH_SALE_LOTS = 500;

interface MergedPriorReturnSummary {
  summary: PriorYearReturnSummary;
  conflicts: string[];
}

function deferredWashSaleLotKey(lot: DeferredWashSaleLot): string {
  return JSON.stringify([
    lot.acquisitionId,
    lot.lossLotId,
    lot.securityKey,
    lot.microShares,
    lot.basisAdjustmentCents,
    lot.tackedAcquiredDate,
    lot.replacementAcquiredDate ?? "",
  ]);
}

function lotBasisCents(lots: readonly DeferredWashSaleLot[]): number {
  return sumSafeCents(lots.map((lot) => lot.basisAdjustmentCents));
}

function distinctLots(lots: readonly DeferredWashSaleLot[]): Map<string, DeferredWashSaleLot> {
  return new Map(lots.map((lot) => [deferredWashSaleLotKey(lot), lot]));
}

function recordWashBasis(summary: PriorYearReturnSummary): { total: number; unexplained: boolean } {
  const rows = summary.deferredWashSaleLots ?? [];
  const itemized = lotBasisCents([...distinctLots(rows).values()]);
  const reported = summary.deferredWashSaleBasisCents;
  const total = reported === undefined || reported === lotBasisCents(rows) ? itemized : reported;
  return { total, unexplained: total !== itemized };
}

function mergeDeferredWashSales(sameYear: readonly PriorYearReturnSummary[]): {
  deferredWashSaleLots?: DeferredWashSaleLot[];
  deferredWashSaleBasisCents?: number;
} {
  const uniqueLots = distinctLots(sameYear.flatMap((s) => s.deferredWashSaleLots ?? []));
  const allLots = [...uniqueLots.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, lot]) => lot);
  const basisCents = Math.max(lotBasisCents(allLots), ...sameYear.map((s) => recordWashBasis(s).total));
  return {
    ...(allLots.length > 0 ? { deferredWashSaleLots: allLots.slice(0, MAX_DEFERRED_WASH_SALE_LOTS) } : {}),
    ...(allLots.length > 0 || basisCents > 0 ? { deferredWashSaleBasisCents: basisCents } : {}),
  };
}

function overlappingLotsDisagree(sameYear: readonly PriorYearReturnSummary[]): boolean {
  const seen = new Map<string, string>();
  for (const summary of sameYear) {
    const versions = new Map<string, string[]>();
    for (const lot of distinctLots(summary.deferredWashSaleLots ?? []).values()) {
      const identity = JSON.stringify([lot.acquisitionId, lot.lossLotId, lot.securityKey]);
      versions.set(identity, [...(versions.get(identity) ?? []), deferredWashSaleLotKey(lot)]);
    }
    for (const [identity, keys] of versions) {
      const version = keys.sort().join();
      const prior = seen.get(identity);
      if (prior !== undefined && prior !== version) return true;
      seen.set(identity, version);
    }
  }
  return false;
}

function washSaleConflicts(sameYear: readonly PriorYearReturnSummary[]): string[] {
  const conflicts: string[] = [];
  if (overlappingLotsDisagree(sameYear)) conflicts.push("deferredWashSaleLots (overlapping lots disagree)");
  const reported = sameYear.map(recordWashBasis).filter((r) => r.total > 0);
  const totals = [...new Set(reported.map((r) => r.total))];
  if (totals.length > 1 && reported.some((r) => r.unexplained)) {
    conflicts.push(`deferredWashSaleBasisCents (${totals.join(" vs ")} cents)`);
  }
  return conflicts;
}

function priorReturnConflicts(sameYear: readonly PriorYearReturnSummary[]): string[] {
  const conflicts: string[] = [];
  const carryKeys = [
    "shortTermLossCarryforwardCents",
    "longTermLossCarryforwardCents",
    "qbiLossCarryforwardCents",
    "charitableCarryoverCents",
  ] as const;
  for (const key of carryKeys) {
    const values = [...new Set(sameYear.map((s) => s[key]).filter((v) => v !== undefined && v !== 0))];
    if (values.length > 1) conflicts.push(`${key} (${values.join(" vs ")} cents)`);
  }
  conflicts.push(...washSaleConflicts(sameYear));
  for (const key of ["agiCents", "totalTaxCents"] as const) {
    const values = [...new Set(sameYear.map((s) => s[key]).filter((v) => v !== undefined))];
    if (values.length > 1) conflicts.push(`${key} (${values.join(" vs ")} cents)`);
  }
  const filingStatuses = [...new Set(sameYear.map((s) => s.filingStatus).filter((v) => v !== undefined))];
  if (filingStatuses.length > 1) conflicts.push(`filingStatus (${filingStatuses.join(" vs ")})`);
  const dependentCounts = [...new Set(sameYear.map((s) => s.dependentCount).filter((v) => v !== undefined))];
  if (dependentCounts.length > 1) conflicts.push(`dependentCount (${dependentCounts.join(" vs ")})`);
  return conflicts;
}

export function mergePriorReturnSummaries(summaries: readonly PriorYearReturnSummary[]): MergedPriorReturnSummary | undefined {
  if (summaries.length === 0) return undefined;
  if (summaries.length === 1) return summaries[0] ? { summary: summaries[0], conflicts: [] } : undefined;
  const sorted = [...summaries].sort((a, b) => (b.priorTaxYear ?? -1) - (a.priorTaxYear ?? -1));
  const primary = sorted[0];
  if (!primary) return undefined;
  const detectedPayers = [...new Set(sorted.flatMap((s) => s.detectedPayers))];
  const sameYear = sorted.filter(
    (s) => s === primary || s.priorTaxYear === undefined || (primary.priorTaxYear !== undefined && s.priorTaxYear === primary.priorTaxYear),
  );
  const wash = mergeDeferredWashSales(sameYear);
  const fill = <K extends "filingStatus" | "dependentCount" | "agiCents" | "totalTaxCents">(
    key: K,
  ): PriorYearReturnSummary[K] | undefined => primary[key] ?? sameYear.find((s) => s[key] !== undefined)?.[key];
  const carryMax = (
    key: "shortTermLossCarryforwardCents" | "longTermLossCarryforwardCents" | "qbiLossCarryforwardCents" | "charitableCarryoverCents",
  ) => Math.max(primary[key], ...sameYear.map((s) => s[key]));
  return {
    summary: {
      ...primary,
      ...(wash.deferredWashSaleBasisCents !== undefined ? { deferredWashSaleBasisCents: wash.deferredWashSaleBasisCents } : {}),
      ...(wash.deferredWashSaleLots?.length ? { deferredWashSaleLots: wash.deferredWashSaleLots } : {}),
      ...(fill("filingStatus") ? { filingStatus: fill("filingStatus") } : {}),
      ...(fill("dependentCount") !== undefined ? { dependentCount: fill("dependentCount") } : {}),
      ...(fill("agiCents") !== undefined ? { agiCents: fill("agiCents") } : {}),
      ...(fill("totalTaxCents") !== undefined ? { totalTaxCents: fill("totalTaxCents") } : {}),
      shortTermLossCarryforwardCents: carryMax("shortTermLossCarryforwardCents"),
      longTermLossCarryforwardCents: carryMax("longTermLossCarryforwardCents"),
      qbiLossCarryforwardCents: carryMax("qbiLossCarryforwardCents"),
      charitableCarryoverCents: carryMax("charitableCarryoverCents"),
      detectedPayers,
      hadBrokerage: sorted.some((s) => s.hadBrokerage),
      hadBankInterest: sorted.some((s) => s.hadBankInterest),
      hadSideGig: sorted.some((s) => s.hadSideGig),
      hadRetirement: sorted.some((s) => s.hadRetirement),
    },
    conflicts: priorReturnConflicts(sameYear),
  };
}

export function priorReturnConflictWarnings(
  merged: MergedPriorReturnSummary | undefined,
  filename = "Prior-year Form 1040",
): Array<{ filename: string; message: string }> {
  if (!merged || merged.conflicts.length === 0) return [];
  return [
    {
      filename,
      message:
        `Conflicting prior-year Form 1040 values for tax year ${merged.summary.priorTaxYear ?? "unknown"} across pages: ` +
        `${merged.conflicts.join(", ")}. Review before filing: verify the correct carryforward/wash-sale basis/filing status/dependents/AGI/total tax before relying on the merged prior-year summary.`,
    },
  ];
}
