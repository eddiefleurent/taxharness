import { isNonNullObject } from "../tax/core/guards.js";
import type { Form1099Div, Form1099Int } from "../tax/core/schemas.js";
import { coversStateLocal, normState, type StateLocalSnapshot, sortedAdditionalStates, stateLocalWeight } from "./copy-supersession.js";
import { knownOwnerOf, normalizedRecipientOf } from "./multi-account-summary.js";
import type { RecordLifecycleLike } from "./types.js";

export type NativeRecordSet = { has(record: object): boolean };

type AccountIds = WeakMap<object, string>;
type DocIds = WeakMap<object, string>;
type Owners = WeakMap<object, string>;
type Lifecycles = RecordLifecycleLike;

const UNKNOWN_PAYER = "unknown payer";
const PLACEHOLDER_ACCOUNTS = new Set(["unknown", "n/a", "na", "none", "redacted", "missing", "unassigned", "-"]);

const normalizeText = (text: string): string => text.replace(/\s+/g, " ").trim().toLowerCase().replace(/\.$/, "");

function normalizeAccountLabel(raw: string | undefined): string {
  const normalized = raw?.trim().toLowerCase() ?? "";
  return PLACEHOLDER_ACCOUNTS.has(normalized) ? "" : normalized;
}

function partiesCompatible(a: string, b: string): boolean {
  const left = normalizeText(a);
  const right = normalizeText(b);
  return left === right || left === UNKNOWN_PAYER || right === UNKNOWN_PAYER;
}

function accountsCompatible(a: string | undefined, b: string | undefined): boolean {
  const left = a?.trim().toLowerCase();
  const right = b?.trim().toLowerCase();
  return !left || !right || left === right;
}

function textProp(record: object, keys: readonly string[]): string {
  if (!isNonNullObject(record)) return "";
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim().toLowerCase();
  }
  return "";
}

function knownDocId(record: object, docIds?: DocIds): string {
  return docIds?.get(record)?.trim().toLowerCase() || textProp(record, ["sourceDocId", "docId", "documentId"]);
}

function identityProvenance(identity: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(identity);
  } catch {
    return identity;
  }
  if (!Array.isArray(parsed)) return identity;
  if (parsed.length === 2 && typeof parsed[0] === "string") {
    try {
      const inner: unknown = JSON.parse(parsed[0]);
      if (Array.isArray(inner)) return JSON.stringify([[inner[0]], parsed[1]]);
    } catch {
      return identity;
    }
  }
  return JSON.stringify([parsed[0]]);
}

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
  const docsOf = (record: T): Set<string> => {
    const merged = docIdSets?.get(record);
    if (merged && merged.size > 0) return new Set([...merged].map((d) => d.trim().toLowerCase()).filter((d) => d !== ""));
    const single = knownDocId(record, docIds);
    return single ? new Set([single]) : new Set();
  };
  const accountOf = (r: T): string => normalizeAccountLabel(accountIds?.get(r) || textProp(r, ["accountLast4"]));
  const recipientOf = (r: T): string => normalizedRecipientOf(r, lifecycles);
  const covers = (rich: T, partial: T): boolean => {
    if (rich === partial || !native.has(rich) || !native.has(partial)) return false;
    const lifeA = lifecycles?.get(rich)?.lifecycle;
    const lifeB = lifecycles?.get(partial)?.lifecycle;
    if ((lifeA === "corrected") !== (lifeB === "corrected") || (lifeA && lifeB && lifeA !== lifeB)) return false;
    const richRecipient = recipientOf(rich);
    const partialRecipient = recipientOf(partial);
    if (richRecipient !== "" && partialRecipient !== "" && richRecipient !== partialRecipient) return false;
    const richDocs = docsOf(rich);
    const partialDocs = docsOf(partial);
    const accountA = accountOf(rich);
    const accountB = accountOf(partial);
    if ((!accountA || !accountB) && richDocs.size > 0 && partialDocs.size > 0 && ![...richDocs].some((d) => partialDocs.has(d)))
      return false;
    const richOwner = knownOwnerOf(rich, owners);
    const partialOwner = knownOwnerOf(partial, owners);
    if (richOwner !== "" && partialOwner !== "" && richOwner !== partialOwner) return false;
    if (anchor(rich) !== anchor(partial)) return false;
    if (!partiesCompatible(payer(rich), payer(partial))) return false;
    if (!accountsCompatible(accountA, accountB)) return false;
    const richAmounts = amounts(rich);
    const partialAmounts = amounts(partial);
    if (!partialAmounts.every((value, index) => value === 0 || value === richAmounts[index])) return false;
    if (!coversStateLocal(stateLocal(rich), stateLocal(partial))) return false;
    return (
      anchor(partial) !== 0 ||
      partialAmounts.some((value, index) => value !== 0 && value === richAmounts[index]) ||
      stateLocalWeight(stateLocal(partial)) > 0
    );
  };
  const weight = (r: T) => amounts(r).filter((value) => value !== 0).length + stateLocalWeight(stateLocal(r));
  const hasAmbiguousAccounts = (u: T): boolean => {
    const uIdentity = identities?.get(u)?.trim();
    const accounts = new Set<string>();
    for (const candidate of records) {
      if (candidate === u) continue;
      const candidateAccount = accountOf(candidate);
      if (candidateAccount === "" || (!covers(u, candidate) && !covers(candidate, u))) continue;
      const candidateIdentity = identities?.get(candidate)?.trim();
      const candidatePayer = normalizeText(payer(candidate));
      const candidateExact = candidatePayer !== UNKNOWN_PAYER && candidatePayer !== "" && normalizeText(payer(u)) === candidatePayer;
      if (candidateExact && uIdentity && candidateIdentity && identityProvenance(uIdentity) !== identityProvenance(candidateIdentity))
        continue;
      accounts.add(candidateAccount);
      if (accounts.size >= 2) return true;
    }
    return false;
  };
  const coversMultiple = (other: T, otherIdentity: string | undefined, attrOf: (r: T) => string): boolean => {
    const seen = new Set<string>();
    for (const candidate of records) {
      const value = attrOf(candidate);
      if (candidate === other || value === "" || !covers(other, candidate)) continue;
      const candidateIdentity = identities?.get(candidate)?.trim();
      const candidatePayer = normalizeText(payer(candidate));
      const candidateExact = candidatePayer !== UNKNOWN_PAYER && candidatePayer !== "" && normalizeText(payer(other)) === candidatePayer;
      if (
        candidateExact &&
        otherIdentity &&
        candidateIdentity &&
        identityProvenance(otherIdentity) !== identityProvenance(candidateIdentity)
      )
        continue;
      seen.add(value);
      if (seen.size >= 2) return true;
    }
    return false;
  };
  const pendingAmbiguities: Array<{ record: T; other: T; target: T; reason: string }> = [];
  const kept = records.filter(
    (record, index) =>
      !records.some((other, otherIndex) => {
        if (!covers(other, record)) return false;
        const otherIdentity = identities?.get(other)?.trim();
        const recordIdentity = identities?.get(record)?.trim();
        const normalizedPayer = normalizeText(payer(record));
        const exactExplicitPayer =
          normalizedPayer !== UNKNOWN_PAYER && normalizedPayer !== "" && normalizeText(payer(other)) === normalizedPayer;
        if (
          exactExplicitPayer &&
          otherIdentity &&
          recordIdentity &&
          identityProvenance(otherIdentity) !== identityProvenance(recordIdentity)
        )
          return false;
        const otherOwner = knownOwnerOf(other, owners);
        const recordOwner = knownOwnerOf(record, owners);
        if (otherOwner === "" && recordOwner !== "" && coversMultiple(other, otherIdentity, (r) => knownOwnerOf(r, owners))) {
          pendingAmbiguities.push({ record, other, target: other, reason: "owner" });
          return false;
        }
        const otherRecipient = recipientOf(other);
        const recordRecipient = recipientOf(record);
        if (otherRecipient === "" && recordRecipient !== "" && coversMultiple(other, otherIdentity, recipientOf)) {
          pendingAmbiguities.push({ record, other, target: other, reason: "recipient" });
          return false;
        }
        const otherPayer = normalizeText(payer(other));
        const recordPayer = normalizeText(payer(record));
        const otherUnknown = otherPayer === UNKNOWN_PAYER;
        const recordUnknown = recordPayer === UNKNOWN_PAYER;
        const otherNamed = !otherUnknown && otherPayer !== "";
        const recordNamed = !recordUnknown && recordPayer !== "";
        if (otherUnknown && recordNamed) {
          const distinctNamedPayers = new Set<string>();
          for (const candidate of records) {
            if (candidate === other) continue;
            const candidatePayer = normalizeText(payer(candidate));
            if (candidatePayer === "" || candidatePayer === UNKNOWN_PAYER) continue;
            if (!covers(other, candidate)) continue;
            distinctNamedPayers.add(candidatePayer);
            if (distinctNamedPayers.size >= 2) break;
          }
          if (distinctNamedPayers.size >= 2) {
            pendingAmbiguities.push({ record, other, target: other, reason: "payer" });
            return false;
          }
        }
        if (!accountOf(other) && hasAmbiguousAccounts(other)) {
          pendingAmbiguities.push({ record, other, target: other, reason: "account" });
          return false;
        }
        if (!accountOf(record) && hasAmbiguousAccounts(record)) {
          pendingAmbiguities.push({ record, other, target: record, reason: "account" });
          return false;
        }
        if (weight(other) > weight(record)) return true;
        if (!covers(record, other)) return true;
        if (otherUnknown && recordNamed) return false;
        if (otherNamed && recordUnknown) return true;
        if (otherOwner === "" && recordOwner !== "") return false;
        if (otherOwner !== "" && recordOwner === "") return true;
        if (otherRecipient === "" && recordRecipient !== "") return false;
        if (otherRecipient !== "" && recordRecipient === "") return true;
        return otherIndex < index;
      }),
  );
  const keptSet = new Set(kept);
  const messages = new Set<string>();
  for (const { record, other, target, reason } of pendingAmbiguities) {
    if (!ambiguities || !keptSet.has(record) || !keptSet.has(other)) continue;
    const filename = [...docsOf(target)][0] ?? formLabel;
    const label = payer(target).trim() || "Unknown payer";
    const message = `${formLabel} for ${label} has ambiguous ${reason} attribution across matching records. TaxHarness kept the matching records; review for possible duplicates before filing.`;
    const key = JSON.stringify([filename, message]);
    if (messages.has(key)) continue;
    messages.add(key);
    ambiguities.push({ filename, message });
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
