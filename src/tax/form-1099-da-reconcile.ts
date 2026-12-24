import { sumSafeCents } from "./core/money.js";
import type { CapitalLot } from "./core/schemas.js";
import { isBrokerReportedLot } from "./form-8949-boxes.js";
import { dayNumber } from "./holding-period.js";

export const FORM_1099_DA_DUPLICATE_TOLERANCE_CENTS = 100;

export interface Form1099DADuplicateDisposal {
  assetKey: string;
  dateSold: string;
  reportedLotId: string;
  csvLotId: string;
  reportedProceedsCents: number;
  csvProceedsCents: number;
  proceedsDiffCents: number;
}

export interface Form1099DAProceedsMismatch {
  assetKey: string;
  dateSold: string;
  reportedLotId: string;
  csvLotId: string;
  reportedProceedsCents: number;
  csvProceedsCents: number;
  proceedsDiffCents: number;
}

export interface Form1099DAMissingBasisLot {
  assetKey: string;
  dateSold: string;
  lotId: string;
  broker: string;
  proceedsCents: number;
}

interface Form1099DAReconciliation {
  duplicateDisposals: Form1099DADuplicateDisposal[];
  proceedsMismatches: Form1099DAProceedsMismatch[];
  missingBasisLots: Form1099DAMissingBasisLot[];
  totalDuplicateProceedsCents: number;
  totalMissingBasisProceedsCents: number;
}

interface NormalizedCryptoLot {
  lot: CapitalLot;
  assetKey: string;
  soldDay: number | undefined;
}

interface GroupBucket {
  assetKey: string;
  soldDay: number;
  reported: NormalizedCryptoLot[];
  csv: NormalizedCryptoLot[];
}

interface BucketCandidates {
  assetKey: string;
  soldDay: number;
  entries: NormalizedCryptoLot[];
}

interface AcceptedDuplicate {
  repIdx: number;
  csvIdx: number;
  proceedsDiffCents: number;
}

interface CsvProceedsBucket {
  indices: number[];
  head: number;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareNumber(a: number, b: number): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function form1099DAAssetKey(lot: CapitalLot): string {
  return (lot.symbol?.trim() || lot.cusip?.trim() || lot.description.trim()).toUpperCase();
}

function compareNormalizedLot(a: NormalizedCryptoLot, b: NormalizedCryptoLot): number {
  return (
    compareText(a.assetKey, b.assetKey) ||
    compareText(a.lot.dateSold ?? "", b.lot.dateSold ?? "") ||
    compareNumber(a.lot.proceedsCents, b.lot.proceedsCents) ||
    compareText(a.lot.id, b.lot.id)
  );
}

function peekAvailableBucket(csvByProceeds: ReadonlyMap<number, CsvProceedsBucket>, proceedsCents: number): CsvProceedsBucket | undefined {
  const entry = csvByProceeds.get(proceedsCents);
  return entry !== undefined && entry.head < entry.indices.length ? entry : undefined;
}

function claimClosestCsvIndex(
  csv: readonly NormalizedCryptoLot[],
  csvByProceeds: ReadonlyMap<number, CsvProceedsBucket>,
  repProceedsCents: number,
  dist: number,
): number | undefined {
  if (dist === 0) {
    const exact = peekAvailableBucket(csvByProceeds, repProceedsCents);
    return exact !== undefined ? exact.indices[exact.head++] : undefined;
  }
  const low = repProceedsCents >= Number.MIN_SAFE_INTEGER + dist ? peekAvailableBucket(csvByProceeds, repProceedsCents - dist) : undefined;
  const high = repProceedsCents <= Number.MAX_SAFE_INTEGER - dist ? peekAvailableBucket(csvByProceeds, repProceedsCents + dist) : undefined;
  if (low === undefined && high === undefined) return undefined;
  if (low !== undefined && high !== undefined) {
    const lowIdx = low.indices[low.head];
    const highIdx = high.indices[high.head];
    if (lowIdx === undefined || highIdx === undefined) return undefined;
    const lowLot = csv[lowIdx];
    const highLot = csv[highIdx];
    if (lowLot === undefined || highLot === undefined) return undefined;
    const pickLow = (compareText(lowLot.lot.id, highLot.lot.id) || compareNumber(lowIdx, highIdx)) <= 0;
    return pickLow ? low.indices[low.head++] : high.indices[high.head++];
  }
  return low !== undefined ? low.indices[low.head++] : high?.indices[high.head++];
}

function reconcileBucket(
  bucket: GroupBucket,
  duplicateDisposals: Form1099DADuplicateDisposal[],
  proceedsMismatches: Form1099DAProceedsMismatch[],
): void {
  const { assetKey, reported, csv } = bucket;
  for (const rep of reported) {
    sumSafeCents([rep.lot.proceedsCents]);
  }
  const csvByProceeds = new Map<number, CsvProceedsBucket>();
  for (const [csvIdx, csvLot] of csv.entries()) {
    const proceedsCents = sumSafeCents([csvLot.lot.proceedsCents]);
    let entry = csvByProceeds.get(proceedsCents);
    if (!entry) {
      entry = { indices: [], head: 0 };
      csvByProceeds.set(proceedsCents, entry);
    }
    entry.indices.push(csvIdx);
  }
  for (const entry of csvByProceeds.values()) {
    if (entry.indices.length > 1) {
      entry.indices.sort((a, b) => compareText(csv[a]?.lot.id ?? "", csv[b]?.lot.id ?? "") || compareNumber(a, b));
    }
  }

  const usedRep = new Set<number>();
  const usedCsv = new Set<number>();
  const accepted: AcceptedDuplicate[] = [];
  let unmatchedRepIndices = reported.map((_, idx) => idx);
  let remainingCsvCount = csv.length;

  for (let dist = 0; dist <= FORM_1099_DA_DUPLICATE_TOLERANCE_CENTS; dist++) {
    if (unmatchedRepIndices.length === 0 || remainingCsvCount === 0) break;
    const nextUnmatched: number[] = [];
    for (const repIdx of unmatchedRepIndices) {
      if (remainingCsvCount === 0) break;
      const rep = reported[repIdx];
      if (rep === undefined) continue;
      const repProceedsCents = rep.lot.proceedsCents;
      const csvIdx = claimClosestCsvIndex(csv, csvByProceeds, repProceedsCents, dist);
      if (csvIdx === undefined) {
        nextUnmatched.push(repIdx);
        continue;
      }
      usedRep.add(repIdx);
      usedCsv.add(csvIdx);
      remainingCsvCount--;
      accepted.push({ repIdx, csvIdx, proceedsDiffCents: sumSafeCents([repProceedsCents, -(csv[csvIdx]?.lot.proceedsCents ?? 0)]) });
    }
    unmatchedRepIndices = nextUnmatched;
  }
  accepted.sort((a, b) => compareNumber(a.repIdx, b.repIdx) || compareNumber(a.csvIdx, b.csvIdx));
  for (const match of accepted) {
    const rep = reported[match.repIdx];
    const csvEntry = csv[match.csvIdx];
    if (rep === undefined || csvEntry === undefined) continue;
    duplicateDisposals.push({
      assetKey,
      dateSold: rep.lot.dateSold ?? "",
      reportedLotId: rep.lot.id,
      csvLotId: csvEntry.lot.id,
      reportedProceedsCents: rep.lot.proceedsCents,
      csvProceedsCents: csvEntry.lot.proceedsCents,
      proceedsDiffCents: match.proceedsDiffCents,
    });
  }
  const remainingRep = reported.filter((_, idx) => !usedRep.has(idx));
  const remainingCsv = csv.filter((_, idx) => !usedCsv.has(idx));
  const mismatchCount = Math.min(remainingRep.length, remainingCsv.length);
  for (let i = 0; i < mismatchCount; i++) {
    const rep = remainingRep[i];
    const csvEntry = remainingCsv[i];
    if (rep === undefined || csvEntry === undefined) continue;
    proceedsMismatches.push({
      assetKey,
      dateSold: rep.lot.dateSold ?? "",
      reportedLotId: rep.lot.id,
      csvLotId: csvEntry.lot.id,
      reportedProceedsCents: rep.lot.proceedsCents,
      csvProceedsCents: csvEntry.lot.proceedsCents,
      proceedsDiffCents: sumSafeCents([rep.lot.proceedsCents, -csvEntry.lot.proceedsCents]),
    });
  }
}

export function reconcileForm1099DA(lots: readonly CapitalLot[]): Form1099DAReconciliation {
  const cryptoLots: NormalizedCryptoLot[] = [];
  for (const lot of lots) {
    if (lot.source !== "crypto") continue;
    cryptoLots.push({ lot, assetKey: form1099DAAssetKey(lot), soldDay: dayNumber(lot.dateSold) });
  }
  cryptoLots.sort(compareNormalizedLot);
  const reportedLots = cryptoLots.filter((entry) => isBrokerReportedLot(entry.lot));

  const buckets = new Map<string, BucketCandidates>();
  const getBucket = (entry: NormalizedCryptoLot, soldDay: number): BucketCandidates => {
    const key = `${entry.assetKey}\0${soldDay}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { assetKey: entry.assetKey, soldDay, entries: [] };
      buckets.set(key, bucket);
    }
    return bucket;
  };
  for (const entry of cryptoLots) {
    if (entry.soldDay === undefined) continue;
    getBucket(entry, entry.soldDay).entries.push(entry);
  }

  const orderedBuckets = [...buckets.values()].sort((a, b) => compareText(a.assetKey, b.assetKey) || compareNumber(a.soldDay, b.soldDay));
  const duplicateDisposals: Form1099DADuplicateDisposal[] = [];
  const proceedsMismatches: Form1099DAProceedsMismatch[] = [];
  for (const bucket of orderedBuckets) {
    const treatsUnspecifiedAsCsv = bucket.entries.some((entry) => entry.lot.reportedOn1099B === true);
    const reported: NormalizedCryptoLot[] = [];
    const csv: NormalizedCryptoLot[] = [];
    for (const entry of bucket.entries) {
      if (entry.lot.reportedOn1099B === true || (entry.lot.reportedOn1099B === undefined && !treatsUnspecifiedAsCsv)) {
        reported.push(entry);
      } else {
        csv.push(entry);
      }
    }
    if (reported.length === 0 || csv.length === 0) continue;
    reconcileBucket({ assetKey: bucket.assetKey, soldDay: bucket.soldDay, reported, csv }, duplicateDisposals, proceedsMismatches);
  }

  const missingBasisLots: Form1099DAMissingBasisLot[] = [];
  for (const entry of reportedLots) {
    if (entry.lot.proceedsCents > 0 && entry.lot.costBasisCents === 0 && !entry.lot.covered && entry.lot.basisAcquisitionId === undefined) {
      missingBasisLots.push({
        assetKey: entry.assetKey,
        dateSold: entry.lot.dateSold ?? "",
        lotId: entry.lot.id,
        broker: entry.lot.broker,
        proceedsCents: entry.lot.proceedsCents,
      });
    }
  }

  return {
    duplicateDisposals,
    proceedsMismatches,
    missingBasisLots,
    totalDuplicateProceedsCents: sumSafeCents(duplicateDisposals.map((entry) => entry.reportedProceedsCents)),
    totalMissingBasisProceedsCents: sumSafeCents(missingBasisLots.map((entry) => entry.proceedsCents)),
  };
}
