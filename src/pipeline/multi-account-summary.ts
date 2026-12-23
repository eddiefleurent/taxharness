import { hasExplicitSummaryEvidence } from "../ai/native-pdf/native-pdf-summary-evidence.js";
import { isNonNullObject } from "../tax/core/guards.js";
import { sumSafeCents } from "../tax/core/money.js";
import type { Form1099Div, Form1099Int } from "../tax/core/schemas.js";
import {
  buildDivResidualRecords,
  buildIntResidualRecords,
  coversStateWithholding,
  reconcileMatchedSummaries,
  type StateWithholdingRecordLike,
  type SummaryStateWithholdingEvent,
  stateWithholdingMap,
} from "./multi-account-summary-state.js";
import type {
  RecordAccountIds,
  RecordDocIdSets,
  RecordDocIds,
  RecordIdentities,
  RecordLifecycleLike,
  RecordOwners,
  RecordSummaryFlags,
} from "./types.js";

export const normalizeParty = (text: string): string => text.replace(/\s+/g, " ").trim().toLowerCase();
const normalizePartyLoose = (text: string): string => normalizeParty(text).replace(/\.$/, "");
const normalizeMeta = (value: string | undefined): string => value?.trim().toLowerCase() ?? "";

export const intMoneyBoxes = (f: Form1099Int): readonly number[] => [
  f.box1InterestCents,
  f.box2EarlyWithdrawalPenaltyCents ?? 0,
  f.box3UsTreasuryInterestCents,
  f.box4FedWithheldCents,
  f.box6ForeignTaxPaidCents ?? 0,
  f.box8TaxExemptInterestCents,
  f.box9PrivateActivityBondInterestCents ?? 0,
];

export const divMoneyBoxes = (f: Form1099Div): readonly number[] => [
  f.box1aOrdinaryDividendsCents,
  f.box1bQualifiedDividendsCents,
  f.box2aCapitalGainDistCents,
  f.box2bUnrecap1250GainCents ?? 0,
  f.box2dCollectiblesGainCents ?? 0,
  f.box3NondividendDistributionsCents ?? 0,
  f.box4FedWithheldCents,
  f.section199aDividendsCents,
  f.box7ForeignTaxPaidCents,
  f.exemptInterestDividendsCents,
  f.box13SpecifiedPrivateActivityBondInterestCents,
  f.usTreasuryDividendCents,
  f.foreignPassiveIncomeCents ?? 0,
  f.foreignQualifiedDividendsAndLtcgCents ?? 0,
];

const PLACEHOLDER_ACCOUNTS = new Set(["", "unknown", "n/a", "na", "none", "redacted", "missing", "unassigned", "-"]);

function accountLabelOf(record: object, accountIds?: RecordAccountIds): string {
  const fromMap = accountIds?.get(record);
  const raw = fromMap ?? ("accountLast4" in record ? record.accountLast4 : undefined);
  const normalized = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return PLACEHOLDER_ACCOUNTS.has(normalized) ? "" : normalized;
}

function textProp(record: object, keys: readonly string[]): string {
  if (!isNonNullObject(record)) return "";
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim().toLowerCase();
  }
  return "";
}

function docIdOf(record: object, docIds?: RecordDocIds): string {
  return normalizeMeta(docIds?.get(record)) || textProp(record, ["sourceDocId", "docId", "documentId"]);
}

function ownerOf(record: object, recordOwners?: RecordOwners): string {
  return normalizeMeta(recordOwners?.get(record)) || textProp(record, ["ownerHint", "owner"]);
}

function knownOwner(owner: string): string {
  return owner === "primary" || owner === "spouse" || owner === "joint" ? owner : "";
}
export function knownOwnerOf(record: object, recordOwners?: RecordOwners): string {
  return knownOwner(ownerOf(record, recordOwners));
}
export function normalizedRecipientOf(record: object, lifecycles?: RecordLifecycleLike): string {
  return normalizeParty(lifecycles?.get(record)?.recipient ?? "");
}

export { hasExplicitSummaryEvidence };

export function isSummaryRow(record: object, summaryFlags?: RecordSummaryFlags): boolean {
  if (!isNonNullObject(record)) return summaryFlags?.get(record) === true;
  if (record.isSummary === false) return false;
  const label = typeof record.copyLabel === "string" ? record.copyLabel : undefined;
  return hasExplicitSummaryEvidence(record.isSummary === true ? true : undefined, label) || summaryFlags?.get(record) === true;
}

const PLACEHOLDER_PAYERS = new Set(["", "unknown payer", "unknown", "n/a", "none", "na", "-"]);

const isPlaceholderPayer = (payer: string): boolean => PLACEHOLDER_PAYERS.has(normalizePartyLoose(payer));

interface SummaryDropSpec<T extends StateWithholdingRecordLike & { id: string; payer: string }> {
  form: "1099_int" | "1099_div";
  moneyBoxes: (r: T) => readonly number[];
  primaryWithheldOf: (r: T) => number | undefined;
  buildResiduals: (source: T, payer: string, deltas: ReadonlyMap<string, number>) => T[];
}

function dropMultiAccountSummary<T extends StateWithholdingRecordLike & { id: string; payer: string }>(
  records: readonly T[],
  spec: SummaryDropSpec<T>,
  ...args: SummaryDedupeArgs
): T[] {
  const [identities, accountIds, docIds, recordOwners, summaryFlags, docIdSets, payers = records, events, , summaryWarnings] = args;
  const { moneyBoxes } = spec;
  const stateMapOf = (r: T) => stateWithholdingMap(r, spec.primaryWithheldOf);
  const numbered = records.filter((r) => accountLabelOf(r, accountIds) !== "");
  if (numbered.length < 2) return [...records];
  const unnumbered = records.filter((r) => accountLabelOf(r, accountIds) === "");
  if (unnumbered.length === 0) return [...records];

  const groups = new Map<string, { docId: string; payer: string; pool: T[] }>();
  for (const record of numbered) {
    const docId = docIdOf(record, docIds);
    if (docId === "" || isPlaceholderPayer(record.payer)) continue;
    const payer = normalizePartyLoose(record.payer);
    const key = JSON.stringify([docId, payer]);
    const group = groups.get(key) ?? { docId, payer, pool: [] };
    if (!groups.has(key)) groups.set(key, group);
    group.pool.push(record);
  }

  const toDrop = new Set<T>();
  const replacements = new Map<T, T[]>();

  for (const { docId, payer, pool } of groups.values()) {
    if (pool.length < 2) continue;
    const copiesByLabel = new Map<string, T[]>();
    for (const record of pool) {
      const label = accountLabelOf(record, accountIds);
      const copies = copiesByLabel.get(label) ?? [];
      if (!copiesByLabel.has(label)) copiesByLabel.set(label, copies);
      copies.push(record);
    }
    const distinctByLabel = new Map<string, T>();
    let conflictingAmounts = false;
    const coversBoxes = (richBoxes: readonly number[], poorBoxes: readonly number[]): boolean =>
      poorBoxes.every((value, i) => (i === 0 ? value === richBoxes[i] : value === 0 || value === richBoxes[i]));
    const coversCopy = (rich: T, poor: T): boolean =>
      coversBoxes(moneyBoxes(rich), moneyBoxes(poor)) && coversStateWithholding(stateMapOf(rich), stateMapOf(poor));
    for (const [label, copies] of copiesByLabel) {
      if (copies.length === 1) {
        const [only] = copies;
        if (only) distinctByLabel.set(label, only);
        continue;
      }
      const richest = copies.filter((candidate) => copies.every((other) => coversCopy(candidate, other)));
      if (richest.length === 0) {
        conflictingAmounts = true;
        break;
      }
      const [best] = richest;
      if (best) distinctByLabel.set(label, best);
    }
    if (conflictingAmounts) continue;
    const distinctPool = [...distinctByLabel.values()];
    if (distinctPool.length < 2) continue;
    const poolOwners = new Set(pool.map((r) => knownOwnerOf(r, recordOwners)).filter(Boolean));
    if (poolOwners.size > 1) continue;
    let sums: number[];
    const first = distinctPool[0];
    if (!first) continue;
    try {
      const width = moneyBoxes(first).length;
      sums = Array.from({ length: width }, (_, i) => sumSafeCents(distinctPool.map((r) => moneyBoxes(r)[i] ?? 0)));
    } catch {
      continue;
    }
    if (!sums.some((v) => v > 0)) continue;
    const singlePayer = payers.every(
      (r) => docIdOf(r, docIds) !== docId || isPlaceholderPayer(r.payer) || normalizePartyLoose(r.payer) === payer,
    );
    const inferPayer = singlePayer && !numbered.some((r) => docIdOf(r, docIds) === docId && isPlaceholderPayer(r.payer));
    const candidates = unnumbered.filter(
      (r) => docIdOf(r, docIds) === docId && (normalizePartyLoose(r.payer) === payer || (inferPayer && isPlaceholderPayer(r.payer))),
    );
    const exact = candidates.filter((r) => moneyBoxes(r).every((value, i) => value === sums[i]));
    if (!exact.length) {
      if (summaryWarnings && candidates.some((r) => isSummaryRow(r, summaryFlags))) {
        const label = spec.form === "1099_int" ? "Form 1099-INT" : "Form 1099-DIV";
        summaryWarnings.push({
          filename: docId,
          message: `Consolidated ${label} summary for ${distinctPool[0]?.payer ?? payer} does not equal the sum of its numbered accounts. TaxHarness kept every record to avoid dropping income; verify for missing accounts or double-counted summaries before filing.`,
        });
      }
      continue;
    }
    if (exact.some((r) => !isSummaryRow(r, summaryFlags))) continue;
    if (new Set(exact.map((r) => identities?.get(r)?.trim() ?? "")).size > 1) continue;
    const matchOwners = new Set(exact.map((r) => knownOwnerOf(r, recordOwners)).filter(Boolean));
    if (matchOwners.size > 1) continue;
    const ownerCompatible = (owner: string, owners: ReadonlySet<string>): boolean => owner === "" || ![...owners].some((o) => o !== owner);
    const compatible = (r: T) => {
      const state = textProp(r, ["stateCode", "state"]);
      const hasStateWithholding = stateMapOf(r).size > 0;
      return (
        ownerCompatible(knownOwnerOf(r, recordOwners), poolOwners) &&
        (hasStateWithholding || !state || pool.some((account) => textProp(account, ["stateCode", "state"]) === state))
      );
    };
    const matches = exact.filter(compatible);
    if (!matches.length) continue;
    const coveredPartials = candidates.filter((candidate) => {
      if (matches.includes(candidate) || !isSummaryRow(candidate, summaryFlags) || !compatible(candidate)) return false;
      const boxes = moneyBoxes(candidate);
      const covered = boxes.some((v) => v > 0) && boxes.every((value, i) => (value ?? 0) === 0 || (value ?? 0) === sums[i]);
      return covered && ownerCompatible(knownOwnerOf(candidate, recordOwners), matchOwners);
    });
    const coveredOwners = new Set(coveredPartials.map((c) => knownOwner(ownerOf(c, recordOwners))).filter((v) => v !== ""));
    if (coveredOwners.size < 2) matches.push(...coveredPartials);
    reconcileMatchedSummaries({
      form: spec.form,
      docId,
      matches,
      distinctPool,
      primaryWithheldOf: spec.primaryWithheldOf,
      buildResiduals: spec.buildResiduals,
      isPlaceholderPayer,
      identities,
      docIds,
      recordOwners,
      docIdSets,
      events,
      replacements,
    });
    for (const match of matches) toDrop.add(match);
  }
  return records.flatMap((r) => replacements.get(r) ?? (toDrop.has(r) ? [] : [r]));
}

export function derivedDocIds(nativeRecords: unknown): RecordDocIds | undefined {
  if (!(nativeRecords instanceof Map)) return undefined;
  const derived: RecordDocIds = new WeakMap();
  for (const [record, source] of nativeRecords) {
    if (isNonNullObject(record) && isNonNullObject(source) && typeof source.documentIndex === "number") {
      derived.set(record, `doc:${source.documentIndex}`);
    }
  }
  return derived;
}

export function identityKey(identity: string | undefined, valueKey: string): string {
  return identity === undefined ? valueKey : JSON.stringify([identity, valueKey]);
}

function dedupeExactOwnerAware<T extends object>(
  records: readonly T[],
  baseKeyOf: (r: T) => string,
  recordOwners?: RecordOwners,
  docIds?: RecordDocIds,
  docIdSets?: RecordDocIdSets,
): T[] {
  const groups = new Map<string, T[]>();
  for (const record of records) {
    const key = baseKeyOf(record);
    const group = groups.get(key) ?? [];
    if (!groups.has(key)) groups.set(key, group);
    group.push(record);
  }
  const kept = new Set<T>();
  for (const group of groups.values()) {
    const knownOwners = new Set(group.map((r) => knownOwnerOf(r, recordOwners)).filter(Boolean));
    const repByOwner = new Map<string, T>();
    let unknownRep: T | undefined;
    for (const record of group) {
      const owner = knownOwnerOf(record, recordOwners);
      if (owner !== "" && !repByOwner.has(owner)) repByOwner.set(owner, record);
      else if (owner === "" && unknownRep === undefined) unknownRep = record;
    }
    const reps = knownOwners.size > 0 ? [...repByOwner.values()] : unknownRep ? [unknownRep] : [];
    for (const rep of reps) kept.add(rep);
    if (!docIdSets) continue;
    const setFor = (rep: T): Set<string> => {
      let set = docIdSets.get(rep);
      if (!set) {
        const own = docIdOf(rep, docIds);
        set = new Set(own ? [own] : []);
        docIdSets.set(rep, set);
      }
      return set;
    };
    for (const rep of reps) setFor(rep);
    for (const record of group) {
      if (kept.has(record)) continue;
      const doc = docIdOf(record, docIds);
      if (!doc) continue;
      const owner = knownOwnerOf(record, recordOwners);
      const target =
        owner !== ""
          ? repByOwner.get(owner)
          : knownOwners.size === 1
            ? [...repByOwner.values()][0]
            : knownOwners.size === 0
              ? unknownRep
              : undefined;
      if (target) setFor(target).add(doc);
    }
  }
  return records.filter((r) => kept.has(r));
}

const INT_SUMMARY_SPEC: SummaryDropSpec<Form1099Int> = {
  form: "1099_int",
  moneyBoxes: intMoneyBoxes,
  primaryWithheldOf: (r) => r.box17StateWithholdingCents,
  buildResiduals: buildIntResidualRecords,
};

const DIV_SUMMARY_SPEC: SummaryDropSpec<Form1099Div> = {
  form: "1099_div",
  moneyBoxes: divMoneyBoxes,
  primaryWithheldOf: (r) => r.box16StateWithholdingCents,
  buildResiduals: buildDivResidualRecords,
};

function accountAwareExactKey(
  record: object,
  valueKey: string,
  identities?: RecordIdentities,
  accountIds?: RecordAccountIds,
  lifecycles?: RecordLifecycleLike,
): string {
  const rawAccount = accountLabelOf(record, accountIds);
  if (!rawAccount) return identityKey(identities?.get(record), valueKey);
  const lifecycle = lifecycles?.get(record)?.lifecycle ?? "normal";
  return JSON.stringify(["acct", rawAccount, lifecycle, normalizedRecipientOf(record, lifecycles), valueKey]);
}

type SummaryDedupeArgs = [
  identities?: RecordIdentities,
  accountIds?: RecordAccountIds,
  docIds?: RecordDocIds,
  recordOwners?: RecordOwners,
  summaryFlags?: RecordSummaryFlags,
  docIdSets?: RecordDocIdSets,
  payers?: readonly { payer: string }[],
  events?: SummaryStateWithholdingEvent[],
  lifecycles?: RecordLifecycleLike,
  summaryWarnings?: Array<{ filename: string; message: string }>,
];

function dedupeWithSummary<T extends StateWithholdingRecordLike & { id: string; payer: string }>(
  records: readonly T[],
  valueKeyOf: (r: T) => string,
  spec: SummaryDropSpec<T>,
  ...args: SummaryDedupeArgs
): T[] {
  const [identities, accountIds, docIds, recordOwners, , docIdSets, , , lifecycles] = args;
  const afterSummary = dropMultiAccountSummary(records, spec, ...args);
  return dedupeExactOwnerAware(
    afterSummary,
    (record) => accountAwareExactKey(record, valueKeyOf(record), identities, accountIds, lifecycles),
    recordOwners,
    docIds,
    docIdSets,
  );
}

export const dedupeForm1099IntsWithSummary = (
  records: readonly Form1099Int[],
  valueKeyOf: (r: Form1099Int) => string,
  ...args: SummaryDedupeArgs
): Form1099Int[] => dedupeWithSummary(records, valueKeyOf, INT_SUMMARY_SPEC, ...args);

export const dedupeForm1099DivsWithSummary = (
  records: readonly Form1099Div[],
  valueKeyOf: (r: Form1099Div) => string,
  ...args: SummaryDedupeArgs
): Form1099Div[] => dedupeWithSummary(records, valueKeyOf, DIV_SUMMARY_SPEC, ...args);
