import type { Form1099Div, Form1099Int } from "../tax/core/schemas.js";
import { normState, type StateLocalSnapshot, sortedAdditionalStates } from "./copy-supersession.js";
import {
  type AccountIds,
  buildPartialReadIndex,
  coversEntries,
  type DocIds,
  forEachCompatibleCandidate,
  hasProvenanceMismatch,
  type IndexedPartialRecord,
  type NativeRecordSet,
  type Owners,
  type PartialReadBucket,
} from "./partial-reads-index.js";
import type { RecordLifecycleLike } from "./types.js";

export type { NativeRecordSet };

type Lifecycles = RecordLifecycleLike;

function dropPartialNativeReads<T extends object>(
  records: readonly T[],
  native: NativeRecordSet | undefined,
  accountIds: AccountIds | undefined,
  payer: (r: T) => string,
  anchor: (r: T) => number,
  amounts: (r: T) => readonly number[],
  stateLocal: (r: T) => StateLocalSnapshot,
  identities?: WeakMap<object, string>,
  docIds?: DocIds,
  owners?: Owners,
  docIdSets?: WeakMap<object, Set<string>>,
  lifecycles?: Lifecycles,
  ambiguities?: Array<{ filename: string; message: string }>,
  formLabel = "Form 1099",
): T[] {
  if (!native) return [...records];
  const { entries, bucketByIndex } = buildPartialReadIndex(
    records,
    native,
    accountIds,
    payer,
    anchor,
    amounts,
    stateLocal,
    identities,
    docIds,
    owners,
    docIdSets,
    lifecycles,
  );
  const hasAmbiguousAccounts = (u: IndexedPartialRecord<T>, bucket: PartialReadBucket<T>): boolean => {
    if (u.accountAmbiguous !== undefined) return u.accountAmbiguous;
    const accounts = new Set<string>();
    const ambiguous = forEachCompatibleCandidate(bucket, u, (candidate) => {
      if (candidate.record === u.record || candidate.account === "") return false;
      if (!coversEntries(u, candidate) && !coversEntries(candidate, u)) return false;
      if (hasProvenanceMismatch(u, candidate)) return false;
      accounts.add(candidate.account);
      return accounts.size >= 2;
    });
    u.accountAmbiguous = ambiguous;
    return ambiguous;
  };
  const coversMultipleOwners = (other: IndexedPartialRecord<T>, bucket: PartialReadBucket<T>): boolean => {
    if (other.ownerAmbiguous !== undefined) return other.ownerAmbiguous;
    const seen = new Set<string>();
    const ambiguous = forEachCompatibleCandidate(bucket, other, (candidate) => {
      if (candidate.record === other.record || candidate.owner === "" || !coversEntries(other, candidate)) return false;
      if (hasProvenanceMismatch(other, candidate)) return false;
      seen.add(candidate.owner);
      return seen.size >= 2;
    });
    other.ownerAmbiguous = ambiguous;
    return ambiguous;
  };
  const coversMultipleRecipients = (other: IndexedPartialRecord<T>, bucket: PartialReadBucket<T>): boolean => {
    if (other.recipientAmbiguous !== undefined) return other.recipientAmbiguous;
    const seen = new Set<string>();
    const ambiguous = forEachCompatibleCandidate(bucket, other, (candidate) => {
      if (candidate.record === other.record || candidate.recipient === "" || !coversEntries(other, candidate)) return false;
      if (hasProvenanceMismatch(other, candidate)) return false;
      seen.add(candidate.recipient);
      return seen.size >= 2;
    });
    other.recipientAmbiguous = ambiguous;
    return ambiguous;
  };
  const coversMultipleNamedPayers = (other: IndexedPartialRecord<T>, bucket: PartialReadBucket<T>): boolean => {
    if (other.payerAmbiguous !== undefined) return other.payerAmbiguous;
    const distinctNamedPayers = new Set<string>();
    let ambiguous = false;
    for (const candidate of bucket.namedPayers) {
      if (candidate.record === other.record || !coversEntries(other, candidate)) continue;
      distinctNamedPayers.add(candidate.normPayer);
      if (distinctNamedPayers.size >= 2) {
        ambiguous = true;
        break;
      }
    }
    other.payerAmbiguous = ambiguous;
    return ambiguous;
  };
  const pendingAmbiguities: Array<{ record: T; other: T; target: IndexedPartialRecord<T>; reason: string }> = [];
  const kept: T[] = [];
  for (let index = 0; index < records.length; index++) {
    const record = records[index];
    if (!record) continue;
    const entry = entries[index];
    const bucket = bucketByIndex[index];
    if (!entry || !bucket) {
      kept.push(record);
      continue;
    }
    const dropped = forEachCompatibleCandidate(bucket, entry, (other) => {
      if (!coversEntries(other, entry)) return false;
      if (hasProvenanceMismatch(other, entry)) return false;
      if (other.owner === "" && entry.owner !== "" && coversMultipleOwners(other, bucket)) {
        if (ambiguities) pendingAmbiguities.push({ record, other: other.record, target: other, reason: "owner" });
        return false;
      }
      if (other.recipient === "" && entry.recipient !== "" && coversMultipleRecipients(other, bucket)) {
        if (ambiguities) pendingAmbiguities.push({ record, other: other.record, target: other, reason: "recipient" });
        return false;
      }
      if (other.isUnknownPayer && entry.isNamedPayer && coversMultipleNamedPayers(other, bucket)) {
        if (ambiguities) pendingAmbiguities.push({ record, other: other.record, target: other, reason: "payer" });
        return false;
      }
      if (!other.account && hasAmbiguousAccounts(other, bucket)) {
        if (ambiguities) pendingAmbiguities.push({ record, other: other.record, target: other, reason: "account" });
        return false;
      }
      if (!entry.account && hasAmbiguousAccounts(entry, bucket)) {
        if (ambiguities) pendingAmbiguities.push({ record, other: other.record, target: entry, reason: "account" });
        return false;
      }
      if (other.weight > entry.weight) return true;
      if (!coversEntries(entry, other)) return true;
      if (other.isUnknownPayer && entry.isNamedPayer) return false;
      if (other.isNamedPayer && entry.isUnknownPayer) return true;
      if (other.owner === "" && entry.owner !== "") return false;
      if (other.owner !== "" && entry.owner === "") return true;
      if (other.recipient === "" && entry.recipient !== "") return false;
      if (other.recipient !== "" && entry.recipient === "") return true;
      return other.index < entry.index;
    });
    if (!dropped) kept.push(record);
  }
  if (ambiguities && pendingAmbiguities.length > 0) {
    const keptSet = new Set(kept);
    const seenTargets = new Set<string>();
    const messages = new Set<string>();
    for (const { record, other, target, reason } of pendingAmbiguities) {
      if (!keptSet.has(record) || !keptSet.has(other)) continue;
      const targetKey = `${target.index}:${reason}`;
      if (seenTargets.has(targetKey)) continue;
      seenTargets.add(targetKey);
      const filename = target.firstDoc ?? formLabel;
      const label = target.rawPayer.trim() || "Unknown payer";
      const message = `${formLabel} for ${label} has ambiguous ${reason} attribution across matching records. TaxHarness kept the matching records; review for possible duplicates before filing.`;
      const key = JSON.stringify([filename, message]);
      if (messages.has(key)) continue;
      messages.add(key);
      ambiguities.push({ filename, message });
    }
  }
  return kept;
}

export function dropPartialNativeInts(
  records: readonly Form1099Int[],
  native: NativeRecordSet | undefined,
  accountIds?: AccountIds,
  identities?: WeakMap<object, string>,
  docIds?: DocIds,
  owners?: Owners,
  docIdSets?: WeakMap<object, Set<string>>,
  lifecycles?: Lifecycles,
  ambiguities?: Array<{ filename: string; message: string }>,
): Form1099Int[] {
  return dropPartialNativeReads(
    records,
    native,
    accountIds,
    (r) => r.payer,
    (r) => r.box1InterestCents,
    (r) => [
      r.box2EarlyWithdrawalPenaltyCents ?? 0,
      r.box3UsTreasuryInterestCents,
      r.box4FedWithheldCents,
      r.box6ForeignTaxPaidCents ?? 0,
      r.box8TaxExemptInterestCents,
      r.box9PrivateActivityBondInterestCents ?? 0,
    ],
    (r) => ({
      state: normState(r.state),
      stateWithheld: r.box17StateWithholdingCents ?? 0,
      additionalStates: sortedAdditionalStates(r.additionalStates),
    }),
    identities,
    docIds,
    owners,
    docIdSets,
    lifecycles,
    ambiguities,
    "Form 1099-INT",
  );
}

export function dropPartialNativeDivs(
  records: readonly Form1099Div[],
  native: NativeRecordSet | undefined,
  accountIds?: AccountIds,
  identities?: WeakMap<object, string>,
  docIds?: DocIds,
  owners?: Owners,
  docIdSets?: WeakMap<object, Set<string>>,
  lifecycles?: Lifecycles,
  ambiguities?: Array<{ filename: string; message: string }>,
): Form1099Div[] {
  return dropPartialNativeReads(
    records,
    native,
    accountIds,
    (r) => r.payer,
    (r) => r.box1aOrdinaryDividendsCents,
    (r) => [
      r.box1bQualifiedDividendsCents,
      r.box2aCapitalGainDistCents,
      r.box2bUnrecap1250GainCents ?? 0,
      r.box2dCollectiblesGainCents ?? 0,
      r.box3NondividendDistributionsCents ?? 0,
      r.box4FedWithheldCents,
      r.section199aDividendsCents,
      r.box7ForeignTaxPaidCents,
      r.exemptInterestDividendsCents,
      r.usTreasuryDividendCents,
      r.foreignPassiveIncomeCents ?? 0,
      r.foreignQualifiedDividendsAndLtcgCents ?? 0,
      r.box13SpecifiedPrivateActivityBondInterestCents ?? 0,
    ],
    (r) => ({
      state: normState(r.state),
      stateWithheld: r.box16StateWithholdingCents ?? 0,
      additionalStates: sortedAdditionalStates(r.additionalStates),
    }),
    identities,
    docIds,
    owners,
    docIdSets,
    lifecycles,
    ambiguities,
    "Form 1099-DIV",
  );
}
