import type { CapitalLot } from "../tax/core/schemas.js";
import { dropMatchedByKey, hasVerifiedAccountId, saleMatchKey } from "./dedupe-lots.js";
import { carryDroppedLotWithholding } from "./lot-withholding-merge.js";
import type { IngestPipelineResult, PdfSource, RecordAccountIds, SourceFormat } from "./types.js";

function nonEmptyTrimmed(value: string | undefined | null): string | null {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

export function fallbackLotKey(lot: CapitalLot): string {
  return lot.source === "1099-b" ? JSON.stringify([saleMatchKey(lot), lot.reportedOn1099B === false ? 0 : 1]) : saleMatchKey(lot);
}

export function fileKeyLabel(fileKey: string | undefined): string | undefined {
  if (!fileKey) return undefined;
  if (fileKey.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(fileKey);
      if (Array.isArray(parsed) && typeof parsed[0] === "string" && parsed[0].length > 0) return parsed[0];
    } catch {
      return fileKey;
    }
  }
  return fileKey;
}

function formatFromFilename(filename: string | undefined): SourceFormat | undefined {
  const lower = filename?.trim().toLowerCase() ?? "";
  if (lower.length === 0) return undefined;
  if (/\.pdf$/.test(lower)) return "ai-pdf";
  if (/\.csv$/.test(lower)) return "csv";
  if (/\.xlsx?$/.test(lower)) return "spreadsheet";
  if (/\.txf$/.test(lower)) return "txf";
  return undefined;
}

export function isStructuredLotFormat(format: SourceFormat | undefined): boolean {
  return format === "csv" || format === "spreadsheet" || format === "txf";
}

export function resolveCapitalLotFormat(source: PdfSource | undefined, fileKeys: readonly string[] | undefined): SourceFormat | undefined {
  if (source?.format) return source.format;
  if (source?.physicalPage !== undefined) return "ai-pdf";
  if (source?.uploadIndex !== undefined) return formatFromFilename(fileKeyLabel(fileKeys?.[source.uploadIndex]));
  if (!fileKeys || fileKeys.length === 0) return undefined;
  const inferred = fileKeys.map((key) => formatFromFilename(fileKeyLabel(key)));
  if (inferred.some((fmt) => fmt === undefined)) return undefined;
  if (inferred.every((fmt) => fmt === "ai-pdf")) return "ai-pdf";
  if (inferred.every((fmt) => isStructuredLotFormat(fmt))) return inferred[0];
  return undefined;
}

interface CrossFormatLotReconcileOptions {
  accountIds?: RecordAccountIds;
  brokerIdentities?: WeakMap<object, string>;
  excludeStructured?: ReadonlySet<CapitalLot>;
  claimedWithholdingIndices?: Set<number>;
  warningFilename?: string;
}

interface CrossFormatLotReconcileResult {
  keptPdfLots: CapitalLot[];
  droppedPdfLots: CapitalLot[];
  droppedCryptoCount: number;
  droppedBrokerCount: number;
  structuredLots: CapitalLot[];
  stateCarried: Set<CapitalLot>;
  withholdingConflicts: number;
  warnings: IngestPipelineResult["importWarnings"];
}

export function reconcileCrossFormatCapitalLots(
  pdfLots: readonly CapitalLot[],
  structuredLots: readonly CapitalLot[],
  options: CrossFormatLotReconcileOptions = {},
): CrossFormatLotReconcileResult {
  const { accountIds, brokerIdentities, excludeStructured, warningFilename = "Import" } = options;
  const nextStructured = [...structuredLots];
  const claimedWithholdingIndices = options.claimedWithholdingIndices ?? new Set<number>();

  const lotEntry = (lot: CapitalLot) => {
    const trackedBroker = brokerIdentities?.has(lot) ? brokerIdentities.get(lot) : undefined;
    return {
      key: fallbackLotKey(lot),
      account: nonEmptyTrimmed(accountIds?.get(lot)) ?? nonEmptyTrimmed(lot.accountId) ?? nonEmptyTrimmed(lot.accountLast4) ?? "",
      owner: lot.owner,
      broker: trackedBroker !== undefined ? trackedBroker : lot.broker,
    };
  };

  const lotIdentityKey = (source: CapitalLot["source"], corrected: boolean, entry: ReturnType<typeof lotEntry>) =>
    JSON.stringify([source, corrected ? 1 : 0, entry.key, entry.account, entry.owner, entry.broker]);

  const matchPartition = (source: CapitalLot["source"], corrected: boolean) => {
    const poolIndices: number[] = [];
    const poolLots: CapitalLot[] = [];
    nextStructured.forEach((lot, index) => {
      if (lot.source === source && Boolean(lot.corrected) === corrected && !excludeStructured?.has(lot)) {
        poolIndices.push(index);
        poolLots.push(lot);
      }
    });
    const pool = poolLots.map(lotEntry);
    const match = dropMatchedByKey(
      pdfLots.filter((lot) => lot.source === source && Boolean(lot.corrected) === corrected),
      pool,
      lotEntry,
    );
    const poolKeys = pool.map((entry) => lotIdentityKey(source, corrected, entry));
    const identityKeys = new Map<CapitalLot, string>();
    for (const lot of nextStructured) {
      if (lot.source === source && Boolean(lot.corrected) === corrected) {
        identityKeys.set(lot, lotIdentityKey(source, corrected, lotEntry(lot)));
      }
    }
    for (const [lot, index] of match.matches) identityKeys.set(lot, poolKeys[index] ?? "");
    return { ...match, poolIndices, poolLots, identityKeys };
  };

  const partitions = [
    matchPartition("crypto", false),
    matchPartition("crypto", true),
    matchPartition("1099-b", false),
    matchPartition("1099-b", true),
  ] as const;
  const [cryptoNormal, cryptoCorrected, brokerNormal, brokerCorrected] = partitions;
  const droppedCryptoCount = cryptoNormal.dropped.length + cryptoCorrected.dropped.length;
  const droppedBrokerCount = brokerNormal.dropped.length + brokerCorrected.dropped.length;
  const droppedPdfLots = partitions.flatMap((part) => part.dropped);
  const droppedSet = new Set<CapitalLot>(droppedPdfLots);
  const keptPdfLots = pdfLots.filter((lot) => !droppedSet.has(lot));

  const stateCarried = new Set<CapitalLot>();
  let withholdingConflicts = 0;
  for (const part of partitions) {
    const carried = carryDroppedLotWithholding(
      nextStructured,
      nextStructured.length,
      part.dropped,
      (lot) => part.identityKeys.get(lot) ?? "",
      claimedWithholdingIndices,
    );
    for (const lot of carried.stateCarried) stateCarried.add(lot);
    withholdingConflicts += carried.conflicts;
  }

  for (const { matches, poolIndices, poolLots } of partitions) {
    for (const [droppedLot, poolIndex] of matches) {
      const structuredIndex = poolIndices[poolIndex];
      const matchedOrig = poolLots[poolIndex];
      if (structuredIndex === undefined || !matchedOrig) continue;
      const current = nextStructured[structuredIndex];
      if (!current) continue;
      const currentAccount = nonEmptyTrimmed(current.accountId);
      const droppedAccount = nonEmptyTrimmed(droppedLot.accountId);
      const carryAccount =
        droppedAccount !== null &&
        (currentAccount === null || (!hasVerifiedAccountId(currentAccount) && hasVerifiedAccountId(droppedAccount)));
      const currentLast4 = nonEmptyTrimmed(current.accountLast4);
      const droppedLast4 = nonEmptyTrimmed(droppedLot.accountLast4);
      const carryLast4 = currentLast4 === null && droppedLast4 !== null;
      const nextLot =
        carryAccount || carryLast4
          ? { ...current, ...(carryAccount ? { accountId: droppedAccount } : {}), ...(carryLast4 ? { accountLast4: droppedLast4 } : {}) }
          : current;
      nextStructured[structuredIndex] = nextLot;
      const trackedDropped = nonEmptyTrimmed(accountIds?.get(droppedLot)) ?? droppedAccount;
      const trackedCurrent = nonEmptyTrimmed(accountIds?.get(matchedOrig));
      if (
        trackedDropped !== null &&
        (trackedCurrent === null || (!hasVerifiedAccountId(trackedCurrent) && hasVerifiedAccountId(trackedDropped)))
      ) {
        accountIds?.set(nextLot, trackedDropped);
      }
    }
  }

  const warnings: IngestPipelineResult["importWarnings"] = [];
  if (droppedCryptoCount > 0) {
    warnings.push({
      filename: warningFilename,
      message:
        `${droppedCryptoCount} PDF digital-asset lot(s) matched a CSV, spreadsheet, or TXF lot with the same asset, dates, ` +
        "proceeds, and cost basis and were dropped to avoid counting gains twice. Compare the source files before filing.",
    });
  }
  if (droppedBrokerCount > 0) {
    warnings.push({
      filename: warningFilename,
      message:
        `${droppedBrokerCount} PDF Form 1099-B lot(s) matched a CSV, spreadsheet, or TXF lot with the same sale details ` +
        "and were dropped to avoid counting gains twice. Compare the source files before filing.",
    });
  }

  return {
    keptPdfLots,
    droppedPdfLots,
    droppedCryptoCount,
    droppedBrokerCount,
    structuredLots: nextStructured,
    stateCarried,
    withholdingConflicts,
    warnings,
  };
}

interface CrossFormatPartitionOutcome<T> {
  droppedPdfIndices: Set<number>;
  updatedStructured: Map<number, CapitalLot>;
  skipped: T[];
  stateCarried: Set<T>;
  withholdingConflicts: number;
  warnings: IngestPipelineResult["importWarnings"];
}

export function reconcileCrossFormatPartition<T>(args: {
  pdfParsed: readonly (CapitalLot | undefined)[];
  pdfRaw: readonly T[];
  pdfMask: (index: number) => boolean;
  structParsed: readonly (CapitalLot | undefined)[];
  structMask: (index: number) => boolean;
}): CrossFormatPartitionOutcome<T> {
  const droppedPdfIndices = new Set<number>();
  const updatedStructured = new Map<number, CapitalLot>();
  const skipped: T[] = [];
  const stateCarried = new Set<T>();
  const pdfIndices: number[] = [];
  const pdfLots: CapitalLot[] = [];
  const structIndices: number[] = [];
  const structLots: CapitalLot[] = [];
  args.pdfParsed.forEach((lot, index) => {
    if (lot && args.pdfMask(index)) {
      pdfIndices.push(index);
      pdfLots.push(lot);
    }
  });
  args.structParsed.forEach((lot, index) => {
    if (lot && args.structMask(index)) {
      structIndices.push(index);
      structLots.push(lot);
    }
  });
  if (pdfLots.length === 0 || structLots.length === 0) {
    return { droppedPdfIndices, updatedStructured, skipped, stateCarried, withholdingConflicts: 0, warnings: [] };
  }
  const pdfIndexByLot = new Map<CapitalLot, number>();
  for (let i = 0; i < pdfLots.length; i++) {
    const lot = pdfLots[i];
    const origIdx = pdfIndices[i];
    if (lot && origIdx !== undefined) pdfIndexByLot.set(lot, origIdx);
  }
  const res = reconcileCrossFormatCapitalLots(pdfLots, structLots);
  for (const dropped of res.droppedPdfLots) {
    const origIndex = pdfIndexByLot.get(dropped);
    if (origIndex === undefined) continue;
    droppedPdfIndices.add(origIndex);
    const origRecord = args.pdfRaw[origIndex];
    if (origRecord) {
      skipped.push(origRecord);
      if (res.stateCarried.has(dropped)) stateCarried.add(origRecord);
    }
  }
  res.structuredLots.forEach((lot, k) => {
    if (lot !== structLots[k]) {
      const origIndex = structIndices[k];
      if (origIndex !== undefined) updatedStructured.set(origIndex, lot);
    }
  });
  return {
    droppedPdfIndices,
    updatedStructured,
    skipped,
    stateCarried,
    withholdingConflicts: res.withholdingConflicts,
    warnings: res.warnings,
  };
}
