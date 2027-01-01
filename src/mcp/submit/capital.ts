import {
  capitalLotSupersessionScope,
  collectSupersedingCorrectedLotScopes,
  hasCompatibleCorrectedScope,
} from "../../pipeline/corrected-supersession.js";
import { hasVerifiedLotIdentity, isMaskedAccountId, structuredLotKey } from "../../pipeline/dedupe-lots.js";
import { isCorrectedDraftRecord, reconcileCrossBatchKind, withCorrectedDedupKey } from "../../pipeline/draft-lifecycle-merge.js";
import { carryDroppedLotWithholding, LOT_WITHHOLDING_CONFLICT_MESSAGE } from "../../pipeline/lot-withholding-merge.js";
import { maskedLotMatcher } from "../../pipeline/masked-lot-key.js";
import { RECORD_KEYS, uniqueId } from "../../pipeline/return-merge.js";
import type { CapitalLot } from "../../tax/core/schemas.js";

interface SubmittedLotState {
  pathDigest: string | null;
  pageNumber?: number;
  extracted: readonly object[];
  counts?: Record<string, number>;
  findings?: readonly SubmittedLotWarning[];
}

interface SubmittedLotWarning {
  code: string;
  message: string;
  pageNumber?: number;
  pathDigest?: string | null;
}

export function prepareEngineCapitalBox(record: Record<string, unknown>, warn: (message: string) => void) {
  const box = record.form8949Box;
  if (box === undefined) return;
  if (typeof box !== "string" || !/^[A-L]$/.test(box)) {
    warn("The Form 8949 box is not recognized. Verify the submitted sale category.");
    return;
  }
  const canonical = {
    source: box < "G" ? "1099-b" : "crypto",
    term: "ABCGHI".includes(box) ? "short" : "long",
    covered: "ADGJ".includes(box),
    reportedOn1099B: !"CFIL".includes(box),
  };
  if (Object.entries(canonical).some(([key, value]) => record[key] !== undefined && record[key] !== value))
    warn("Submitted source, term, coverage or reporting conflicts with the printed Form 8949 box. The printed box was used.");
  Object.assign(record, canonical);
}

export function applyBrokerWrapperSource(arrays: Partial<Record<string, unknown[]>>, formType: string | undefined) {
  const source = formType === "1099-da" ? "crypto" : formType === "1099-b" ? "1099-b" : undefined;
  if (source)
    for (const key of ["capitalLots", "form1099BSummaries"]) {
      const rows = arrays[key];
      if (rows) arrays[key] = rows.map((row) => (row && typeof row === "object" && !Array.isArray(row) ? { source, ...row } : row));
    }
  return arrays;
}

export interface EngineSaleEvidence {
  unnamed: boolean;
  gainLossCents?: number;
  form8949Box?: string;
  covered?: boolean;
  reportedOn1099B?: boolean;
}

export function engineSaleEvidence(prepared: Record<string, unknown>, gain: unknown, unnamed: boolean): EngineSaleEvidence {
  return {
    unnamed,
    gainLossCents: typeof gain === "number" && Number.isSafeInteger(gain) ? gain : undefined,
    form8949Box: typeof prepared.form8949Box === "string" && /^[A-L]$/.test(prepared.form8949Box) ? prepared.form8949Box : undefined,
    covered: typeof prepared.covered === "boolean" ? prepared.covered : undefined,
    reportedOn1099B: typeof prepared.reportedOn1099B === "boolean" ? prepared.reportedOn1099B : undefined,
  };
}

const LOT_PROVENANCE_RE = /^doc:([0-9a-f]{16}):/;
const submittedLotKey = withCorrectedDedupKey(structuredLotKey);

function lotProvenancePrefix(id: string): string | null {
  return LOT_PROVENANCE_RE.exec(id)?.[1] ?? null;
}

export function mergeSubmittedLots(
  existing: CapitalLot[],
  incoming: object[],
  states: readonly SubmittedLotState[],
  warnings?: SubmittedLotWarning[],
): { lots: CapitalLot[]; warnedExisting: Set<object>; keptOriginals: Set<object>; supersededExisting: Set<object> } {
  const rows = [...existing];
  const takenIds = new Set(existing.map((row) => row.id));
  const nextSuffix = new Map<string, number>();
  const keptOriginals = new Set<CapitalLot>();
  const pushLot = (lot: CapitalLot) => {
    const id = uniqueId(lot.id, takenIds, nextSuffix);
    takenIds.add(id);
    keptOriginals.add(lot);
    rows.push(id !== lot.id ? { ...lot, id } : lot);
  };
  const warnedExisting = new Set<object>();
  const submitted = new Set(incoming);
  const submittedLots = states.flatMap((state) => state.extracted.filter(isSubmittedLot));
  const lotMatcher = maskedLotMatcher(existing, submittedLots, submittedLotKey, RECORD_KEYS.capitalLots);
  const foldedKeyOf = (lot: CapitalLot) => lotMatcher.keyOf(lot);
  const stripCorrected = ({ corrected: _c, ...rest }: CapitalLot) => rest;
  const hasCorrected = existing.some(isCorrectedDraftRecord) || submittedLots.some(isCorrectedDraftRecord);
  const correctedReplayMatcher = hasCorrected
    ? maskedLotMatcher(
        existing.filter(isCorrectedDraftRecord).map(stripCorrected),
        submittedLots.filter(isCorrectedDraftRecord).map(stripCorrected),
        structuredLotKey,
        RECORD_KEYS.capitalLots,
      )
    : null;
  const replayKeyOf = (lot: CapitalLot) =>
    correctedReplayMatcher && isCorrectedDraftRecord(lot)
      ? JSON.stringify([correctedReplayMatcher.keyOf(stripCorrected(lot)), "corrected"])
      : foldedKeyOf(lot);
  const existingVerifiedCount = new Map<string, number>();
  const existingByProvenance = new Map<string, number>();
  const existingProvenancesByKey = new Map<string, Set<string | null>>();
  for (const row of existing) {
    const exactKey = submittedLotKey(row);
    const foldedKey = foldedKeyOf(row);
    const replayKey = replayKeyOf(row);
    if (hasVerifiedLotIdentity(row)) existingVerifiedCount.set(exactKey, (existingVerifiedCount.get(exactKey) ?? 0) + 1);
    const prov = lotProvenancePrefix(row.id);
    if (prov !== null) {
      const provKey = JSON.stringify([prov, replayKey]);
      existingByProvenance.set(provKey, (existingByProvenance.get(provKey) ?? 0) + 1);
    }
    const provs = existingProvenancesByKey.get(foldedKey) ?? new Set<string | null>();
    provs.add(prov);
    existingProvenancesByKey.set(foldedKey, provs);
  }
  const ambiguousSeen = new Map<string, { docKey: string | null; masked: boolean }[]>();
  const noteAmbiguous = (lot: CapitalLot, docKey: string | null) => {
    const ambiguity = lotMatcher.ambiguityOf(lot);
    if (!ambiguity) return;
    const seen = ambiguousSeen.get(ambiguity.key) ?? [];
    seen.push({ docKey, masked: ambiguity.masked });
    ambiguousSeen.set(ambiguity.key, seen);
  };
  const ambiguousPartners = (lot: CapitalLot, docKey: string) => {
    const ambiguity = lotMatcher.ambiguityOf(lot);
    if (!ambiguity) return [];
    return (ambiguousSeen.get(ambiguity.key) ?? []).filter((prior) => prior.docKey !== docKey && (prior.masked || ambiguity.masked));
  };
  for (const row of existing) noteAmbiguous(row, null);
  const inExistingDoc = (prov: string | null, lotKey: string) =>
    prov !== null ? (existingByProvenance.get(JSON.stringify([prov, lotKey])) ?? 0) : 0;
  const docCounts = new Map<string, number>();
  const bump = (k: string) => {
    const next = (docCounts.get(k) ?? 0) + 1;
    docCounts.set(k, next);
    return next;
  };
  const statePlans = states.map((state, index) => {
    const docKey = state.pathDigest ?? `single:${index}`;
    const incomingProv = state.pathDigest ? state.pathDigest.slice(0, 16) : null;
    const entries = state.extracted.filter(isSubmittedLot).map((row) => {
      const exactKey = submittedLotKey(row);
      const foldedKey = foldedKeyOf(row);
      const replayKey = replayKeyOf(row);
      const exactCount = bump(JSON.stringify([docKey, "exact", exactKey]));
      const replayCount = bump(JSON.stringify([docKey, "replay", replayKey]));
      const isSameDocReplay = replayCount <= inExistingDoc(incomingProv, replayKey);
      return { row, exactKey, foldedKey, exactCount, isSameDocReplay };
    });
    return { state, docKey, incomingProv, entries };
  });
  const supersedingCorrectedScopes = collectSupersedingCorrectedLotScopes({
    existingCountByKey: existingVerifiedCount,
    incoming: statePlans.flatMap((plan) => plan.entries),
    keyOf: (item) => item.exactKey,
    parsedOf: (item) => item.row,
    isCorrected: (item) => isCorrectedDraftRecord(item.row),
    isExcluded: (item) => item.isSameDocReplay,
    countOf: (item) => item.exactCount,
    includeUnverified: (_parsed, item) => !hasVerifiedLotIdentity(item.row),
  });
  const incomingVerifiedSeen = new Map<string, number>();
  const seenDocsByKey = new Map<string, Set<string>>();
  for (const { state, docKey, incomingProv, entries } of statePlans) {
    let verifiedDropped = 0;
    let maskedKept = 0;
    let unverifiedKept = 0;
    const priorRowCount = rows.length;
    const droppedLots: CapitalLot[] = [];
    for (const { row, exactKey, foldedKey, exactCount, isSameDocReplay } of entries) {
      const inOtherDoc = [...(existingProvenancesByKey.get(foldedKey) ?? [])].some((prov) => prov === null || prov !== incomingProv);
      const priorDocs = seenDocsByKey.get(foldedKey);
      const matchesEarlierDoc = priorDocs !== undefined && [...priorDocs].some((prior) => prior !== docKey);
      const supersedesPriorCorrected =
        !isSameDocReplay &&
        isCorrectedDraftRecord(row) &&
        hasCompatibleCorrectedScope(capitalLotSupersessionScope(row), supersedingCorrectedScopes);
      const partners = ambiguousPartners(row, docKey);
      const matchesAmbiguous = partners.length > 0;
      const matchesExistingOther = (inOtherDoc || partners.some((prior) => prior.docKey === null)) && !supersedesPriorCorrected;
      if (hasVerifiedLotIdentity(row)) {
        if (isSameDocReplay) {
          droppedLots.push(row);
          continue;
        }
        const dupIncoming = exactCount <= (incomingVerifiedSeen.get(exactKey) ?? 0);
        const dupExisting = exactCount <= (existingVerifiedCount.get(exactKey) ?? 0);
        if (dupIncoming || (dupExisting && !supersedesPriorCorrected)) {
          verifiedDropped++;
          droppedLots.push(row);
          continue;
        }
        incomingVerifiedSeen.set(exactKey, Math.max(incomingVerifiedSeen.get(exactKey) ?? 0, exactCount));
        pushLot(row);
        noteAmbiguous(row, docKey);
        if (matchesAmbiguous || (foldedKey !== exactKey && (matchesEarlierDoc || matchesExistingOther))) {
          maskedKept++;
          if (matchesExistingOther) warnedExisting.add(row);
        }
      } else {
        if (isSameDocReplay) {
          droppedLots.push(row);
          continue;
        }
        pushLot(row);
        noteAmbiguous(row, docKey);
        if (matchesAmbiguous || matchesEarlierDoc || matchesExistingOther) {
          if (matchesAmbiguous || isMaskedAccountId(row.accountId) || foldedKey !== exactKey) maskedKept++;
          else unverifiedKept++;
          if (matchesExistingOther) warnedExisting.add(row);
        }
      }
      const docs = seenDocsByKey.get(foldedKey) ?? new Set<string>();
      docs.add(docKey);
      seenDocsByKey.set(foldedKey, docs);
    }
    const { conflicts } = carryDroppedLotWithholding(rows, priorRowCount, droppedLots, replayKeyOf);
    if (conflicts > 0) {
      warnings?.push({
        code: "duplicate_lot",
        message: `${conflicts} ${LOT_WITHHOLDING_CONFLICT_MESSAGE}`,
        pageNumber: state.pageNumber,
        pathDigest: state.pathDigest,
      });
    }
    if (maskedKept > 0) {
      warnings?.push({
        code: "ambiguous_duplicate_lot",
        message:
          `${maskedKept} lot(s) match an earlier lot except for a masked account identifier. ` +
          "TaxHarness kept them because a masked identifier cannot establish the same account. Compare the source documents before filing.",
        pageNumber: state.pageNumber,
        pathDigest: state.pathDigest,
      });
    }
    if (unverifiedKept > 0) {
      warnings?.push({
        code: "ambiguous_duplicate_lot",
        message:
          `${unverifiedKept} lot(s) match an earlier lot but have no verified account identifier. ` +
          "TaxHarness kept them because the same account cannot be established. Compare the source documents before filing.",
        pageNumber: state.pageNumber,
        pathDigest: state.pathDigest,
      });
    }
    if (verifiedDropped > 0) {
      warnings?.push({
        code: "duplicate_lot",
        message:
          `${verifiedDropped} lot(s) duplicate lots from an earlier document with the same verified account identifier and were dropped. ` +
          "Check that the submitted documents do not overlap.",
        pageNumber: state.pageNumber,
        pathDigest: state.pathDigest,
      });
    }
  }
  const reconciledLots = reconcileCrossBatchKind({
    kind: "capitalLots",
    existingCount: existing.length,
    merged: rows,
    keptIncoming: [...keptOriginals],
  });
  for (const warning of reconciledLots.warnings) {
    warnings?.push({ code: "statement_lifecycle", message: warning.message });
  }
  const finalKeptOriginals = new Set<object>(reconciledLots.keptIncoming);
  return {
    lots: reconciledLots.records,
    warnedExisting,
    keptOriginals: finalKeptOriginals,
    supersededExisting: new Set<object>(reconciledLots.supersededExisting),
  };
  function isSubmittedLot(row: object): row is CapitalLot {
    return submitted.has(row);
  }
}
