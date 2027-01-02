import {
  capitalLotSupersessionScope,
  collectSupersedingCorrectedLotScopes,
  hasCompatibleCorrectedScope,
} from "../../pipeline/corrected-supersession.js";
import { hasVerifiedLotIdentity, isMaskedAccountId, structuredLotKey } from "../../pipeline/dedupe-lots.js";
import { isCorrectedDraftRecord, reconcileCrossBatchKind, withCorrectedDedupKey } from "../../pipeline/draft-lifecycle-merge.js";
import { carryDroppedLotWithholding, LOT_WITHHOLDING_CONFLICT_MESSAGE } from "../../pipeline/lot-withholding-merge.js";
import { maskedLotMatcher } from "../../pipeline/masked-lot-key.js";
import { canonicalRecipientName } from "../../pipeline/owner.js";
import { RECORD_KEYS, uniqueId } from "../../pipeline/return-merge.js";
import type { CapitalLot } from "../../tax/core/schemas.js";

interface SubmittedLotState {
  pathDigest: string | null;
  pageNumber?: number;
  extracted: readonly object[];
  legacyCryptoReplayLots?: WeakSet<object>;
  counts?: Record<string, number>;
  findings?: readonly SubmittedLotWarning[];
}

interface SubmittedLotWarning {
  code: string;
  message: string;
  pageNumber?: number;
  pathDigest?: string | null;
}

export { applyBrokerWrapperSource, type EngineSaleEvidence, engineSaleEvidence, prepareEngineCapitalBox } from "./capital-prep.js";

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
  const stripOwner = ({ owner: _o, ...rest }: CapitalLot): CapitalLot => rest;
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
  const legacyEligible = new Set<CapitalLot>();
  for (const state of states) {
    if (!state.legacyCryptoReplayLots) continue;
    for (const row of state.extracted) {
      if (
        isSubmittedLot(row) &&
        state.legacyCryptoReplayLots.has(row) &&
        row.source === "crypto" &&
        row.covered === false &&
        row.reportedOn1099B !== false
      ) {
        legacyEligible.add(row);
      }
    }
  }
  const hasLegacyCrypto = legacyEligible.size > 0;
  const legacyShadows = hasLegacyCrypto ? [...legacyEligible].map((lot) => ({ ...lot, covered: true })) : [];
  const legacyLotMatcher = hasLegacyCrypto ? maskedLotMatcher(existing, legacyShadows, submittedLotKey, RECORD_KEYS.capitalLots) : null;
  const legacyCorrectedMatcher =
    hasLegacyCrypto && hasCorrected
      ? maskedLotMatcher(
          existing.filter(isCorrectedDraftRecord).map(stripCorrected),
          legacyShadows.filter(isCorrectedDraftRecord).map(stripCorrected),
          structuredLotKey,
          RECORD_KEYS.capitalLots,
        )
      : null;
  const legacyKeyOf = (lot: CapitalLot, matcher: ReturnType<typeof maskedLotMatcher>): string =>
    legacyCorrectedMatcher && isCorrectedDraftRecord(lot)
      ? JSON.stringify([legacyCorrectedMatcher.keyOf(stripCorrected(lot)), "corrected"])
      : matcher.keyOf(lot);
  const existingReplayKeys = existing.map(replayKeyOf);
  const existingVerifiedCount = new Map<string, number>();
  const existingProvSlots = new Map<string, { slots: number[]; head: number }>();
  const existingOwnerlessProvSlots = new Map<string, { slots: number[]; head: number }>();
  const existingOwnerlessVerifiedSlots = new Map<string, { slots: number[]; head: number }>();
  const existingLegacyProvSlots = new Map<string, { slots: number[]; head: number }>();
  const existingLegacyOwnerlessProvSlots = new Map<string, { slots: number[]; head: number }>();
  const existingProvenancesByKey = new Map<string, Set<string | null>>();
  const pushSlot = (indexMap: Map<string, { slots: number[]; head: number }>, key: string, slot: number) => {
    const entry = indexMap.get(key);
    if (entry) entry.slots.push(slot);
    else indexMap.set(key, { slots: [slot], head: 0 });
  };
  existing.forEach((row, slot) => {
    const exactKey = submittedLotKey(row);
    const foldedKey = foldedKeyOf(row);
    const replayKey = existingReplayKeys[slot] ?? foldedKey;
    if (hasVerifiedLotIdentity(row)) {
      existingVerifiedCount.set(exactKey, (existingVerifiedCount.get(exactKey) ?? 0) + 1);
      if (row.owner === undefined && (!row.ownerHint || row.ownerHint === "unknown")) {
        pushSlot(existingOwnerlessVerifiedSlots, replayKey, slot);
      }
    }
    const prov = lotProvenancePrefix(row.id);
    if (prov !== null) {
      pushSlot(existingProvSlots, JSON.stringify([prov, replayKey]), slot);
      if (row.owner === undefined) {
        pushSlot(existingOwnerlessProvSlots, JSON.stringify([prov, replayKey]), slot);
      }
      if (legacyLotMatcher && row.source === "crypto" && row.covered === true && row.reportedOn1099B !== false) {
        const legacyKey = legacyKeyOf(row, legacyLotMatcher);
        pushSlot(existingLegacyProvSlots, JSON.stringify([prov, legacyKey]), slot);
        if (row.owner === undefined) {
          pushSlot(existingLegacyOwnerlessProvSlots, JSON.stringify([prov, legacyKey]), slot);
        }
      }
    }
    const provs = existingProvenancesByKey.get(foldedKey) ?? new Set<string | null>();
    provs.add(prov);
    existingProvenancesByKey.set(foldedKey, provs);
  });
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
  const claimedExisting = new Uint8Array(existing.length);
  const claimSlot = (indexMap: Map<string, { slots: number[]; head: number }>, prov: string | null, lotKey: string): number => {
    if (prov === null) return -1;
    const entry = indexMap.get(JSON.stringify([prov, lotKey]));
    if (!entry) return -1;
    while (entry.head < entry.slots.length) {
      const slot = entry.slots[entry.head];
      entry.head++;
      if (slot === undefined || claimedExisting[slot]) continue;
      claimedExisting[slot] = 1;
      return slot;
    }
    return -1;
  };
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
      return { row, exactKey, foldedKey, replayKey, exactCount, isSameDocReplay: false };
    });
    return { state, docKey, incomingProv, entries };
  });
  for (const plan of statePlans) {
    for (const entry of plan.entries) {
      if (claimSlot(existingProvSlots, plan.incomingProv, entry.replayKey) >= 0) entry.isSameDocReplay = true;
    }
  }
  const claimVerifiedOwnerlessSlot = (lotKey: string, incomingLot: CapitalLot): number => {
    const entry = existingOwnerlessVerifiedSlots.get(lotKey);
    if (!entry) return -1;
    const inRecip = incomingLot.recipientName?.trim() ? canonicalRecipientName(incomingLot.recipientName) : undefined;
    for (let i = entry.head; i < entry.slots.length; i++) {
      const slot = entry.slots[i];
      if (slot === undefined || claimedExisting[slot]) continue;
      const exLot = rows[slot];
      const exRecip = exLot?.recipientName?.trim() ? canonicalRecipientName(exLot.recipientName) : undefined;
      if (exRecip !== undefined && inRecip !== undefined && exRecip !== inRecip) continue;
      claimedExisting[slot] = 1;
      return slot;
    }
    return -1;
  };
  for (const plan of statePlans) {
    for (const entry of plan.entries) {
      if (entry.isSameDocReplay || entry.row.owner === undefined) continue;
      const slot = claimSlot(existingOwnerlessProvSlots, plan.incomingProv, replayKeyOf(stripOwner(entry.row)));
      if (slot < 0) continue;
      entry.isSameDocReplay = true;
      const current = rows[slot];
      if (current !== undefined) rows[slot] = { ...current, owner: entry.row.owner };
    }
  }
  for (const plan of statePlans) {
    for (const entry of plan.entries) {
      if (entry.isSameDocReplay || entry.row.owner === undefined || !hasVerifiedLotIdentity(entry.row)) continue;
      const slot = claimVerifiedOwnerlessSlot(replayKeyOf(stripOwner(entry.row)), entry.row);
      if (slot < 0) continue;
      entry.isSameDocReplay = true;
      const current = rows[slot];
      if (current !== undefined) rows[slot] = { ...current, owner: entry.row.owner };
    }
  }
  const matchedLegacyReplayKeys = new WeakMap<CapitalLot, string>();
  if (legacyLotMatcher) {
    for (const plan of statePlans) {
      for (const entry of plan.entries) {
        if (entry.isSameDocReplay || !legacyEligible.has(entry.row)) continue;
        const slot = claimSlot(existingLegacyProvSlots, plan.incomingProv, legacyKeyOf({ ...entry.row, covered: true }, legacyLotMatcher));
        if (slot < 0) continue;
        entry.isSameDocReplay = true;
        const existingReplayKey = existingReplayKeys[slot];
        if (existingReplayKey !== undefined) matchedLegacyReplayKeys.set(entry.row, existingReplayKey);
      }
    }
    for (const plan of statePlans) {
      for (const entry of plan.entries) {
        if (entry.isSameDocReplay || !legacyEligible.has(entry.row) || entry.row.owner === undefined) continue;
        const slot = claimSlot(
          existingLegacyOwnerlessProvSlots,
          plan.incomingProv,
          legacyKeyOf({ ...stripOwner(entry.row), covered: true }, legacyLotMatcher),
        );
        if (slot < 0) continue;
        entry.isSameDocReplay = true;
        const current = rows[slot];
        if (current !== undefined) {
          const updated = { ...current, owner: entry.row.owner };
          rows[slot] = updated;
          matchedLegacyReplayKeys.set(entry.row, replayKeyOf(updated));
        }
      }
    }
  }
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
    const { conflicts } = carryDroppedLotWithholding(
      rows,
      priorRowCount,
      droppedLots,
      (lot) => matchedLegacyReplayKeys.get(lot) ?? replayKeyOf(lot),
    );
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
