import { form8949AdjustmentCents, form8949AdjustmentCode, effectiveWashSaleCents as washSale } from "../tax/core/capital-adjustments.js";
import { isInheritedDate } from "../tax/core/guards.js";
import type { CapitalLot } from "../tax/core/schemas.js";
import { AccountIndex, canonicalBrokerKey, getOrInit, minPos, normalizeAccount } from "./dedupe-payer-index.js";
import { normalizeParty } from "./multi-account-summary.js";

export function capitalLotValueKey({ id: _id, ...fields }: CapitalLot): string {
  return JSON.stringify(fields);
}

export function saleDateKey(date: string | undefined): string {
  const text = date?.trim().toLowerCase() ?? "";
  if (isInheritedDate(text)) return "inherited";
  if (!text.includes("/")) return text;
  const mdy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (!mdy) return text;
  const [, month, day, year] = mdy;
  return `${year}-${(month ?? "").padStart(2, "0")}-${(day ?? "").padStart(2, "0")}`;
}

export function normalizeAccountId(accountId: string | undefined): string {
  return accountId?.trim().toLowerCase() ?? "";
}
export function isTokenizedAccountId(accountId: string | undefined): boolean {
  return /^<[a-z0-9_]+_[0-9a-f]+>$/.test(normalizeAccountId(accountId));
}

const LABELED_LAST_FOUR = /\b(?:ending\s+in|last[\s-]*(?:4|four))\b/i;
const PLACEHOLDER_ACCOUNT_IDS = new Set(["unknown", "n/a", "na", "none", "redacted", "missing", "unassigned", "-"]);
const PLACEHOLDER_BROKERS = new Set([
  "",
  "unknown",
  "unknown broker",
  "unknown payer",
  "n/a",
  "na",
  "none",
  "redacted",
  "missing",
  "unassigned",
  "-",
]);

export function isMaskedAccountId(accountId: string | undefined): boolean {
  const normalized = normalizeAccountId(accountId);
  if (normalized === "" || isTokenizedAccountId(normalized)) return false;
  if (LABELED_LAST_FOUR.test(normalized)) return true;
  if (/[*•#]/.test(normalized)) return true;
  const stripped = normalized.replace(/[- \t_.]/g, "");
  if (/^[x*•#]{2,}\d+$/.test(stripped)) return true;
  if (/^[x*•#]{2,}[- \t_.]*[x*•#]*\d+/.test(normalized)) return true;
  const digits = normalized.replace(/\D/g, "");
  if (/x/.test(normalized) && digits.length <= 4) return true;
  return /^\d{1,4}$/.test(stripped);
}

export function hasVerifiedAccountId(accountId: string | undefined): boolean {
  const normalized = normalizeAccountId(accountId);
  if (normalized === "" || PLACEHOLDER_ACCOUNT_IDS.has(normalized) || isTokenizedAccountId(normalized) || isMaskedAccountId(normalized))
    return false;
  const stripped = normalized.replace(/[^\p{L}\p{N}]/gu, "");
  return stripped !== "" && !/^\d{1,4}$/.test(stripped);
}

export function canonicalAdjustmentKey(lot: CapitalLot): (string | number)[] {
  return [form8949AdjustmentCode(lot), form8949AdjustmentCents(lot)];
}

export function saleMatchKey(lot: CapitalLot): string {
  return JSON.stringify([
    lot.description.trim().replace(/\s+/g, " ").toLowerCase(),
    saleDateKey(lot.dateAcquired),
    saleDateKey(lot.dateSold),
    lot.term,
    lot.covered,
    lot.proceedsCents,
    lot.costBasisCents,
    canonicalAdjustmentKey(lot),
  ]);
}

export function partitionMatched<T>(
  incoming: readonly T[],
  poolSize: number,
  match: (record: T, claimed: Uint8Array) => number,
): { kept: T[]; dropped: T[]; matches: Map<T, number> } {
  const claimed = new Uint8Array(poolSize);
  const kept: T[] = [];
  const dropped: T[] = [];
  const matches = new Map<T, number>();
  for (const record of incoming) {
    const index = match(record, claimed);
    if (index < 0) kept.push(record);
    else {
      claimed[index] = 1;
      dropped.push(record);
      matches.set(record, index);
    }
  }
  return { kept, dropped, matches };
}

type KeyedMatchEntry = { key: string; account: string; owner?: CapitalLot["owner"]; broker?: string };
type OwnerAccountIndex = Map<CapitalLot["owner"], AccountIndex>;
type SaleKeyPool = { all: OwnerAccountIndex; byBroker: Map<string, OwnerAccountIndex> };

export function dropMatchedByKey<T>(
  incoming: readonly T[],
  pool: readonly KeyedMatchEntry[],
  entryOf: (record: T) => KeyedMatchEntry,
): { kept: T[]; dropped: T[]; matches: Map<T, number> } {
  if (incoming.length === 0) return { kept: [], dropped: [], matches: new Map() };
  if (pool.length === 0) return { kept: [...incoming], dropped: [], matches: new Map() };
  const byKey = new Map<string, SaleKeyPool>();
  for (let position = 0; position < pool.length; position++) {
    const candidate = pool[position];
    if (!candidate) continue;
    const bucket = getOrInit(byKey, candidate.key, () => ({ all: new Map(), byBroker: new Map() }));
    const account = normalizeAccount(candidate.account);
    getOrInit(bucket.all, candidate.owner, () => new AccountIndex()).add(account, position);
    const brokerOwners = getOrInit(bucket.byBroker, canonicalBrokerKey(candidate.broker), () => new Map());
    getOrInit(brokerOwners, candidate.owner, () => new AccountIndex()).add(account, position);
  }
  return partitionMatched(incoming, pool.length, (record, claimed) => {
    const entry = entryOf(record);
    const bucket = byKey.get(entry.key);
    if (!bucket) return -1;
    const account = normalizeAccount(entry.account);
    const ownerBest = (owners: OwnerAccountIndex | undefined): number => {
      if (!owners) return -1;
      if (entry.owner === undefined) {
        let best = -1;
        for (const index of owners.values()) best = minPos(best, index.firstUnclaimed(account, claimed));
        return best;
      }
      return minPos(
        owners.get(undefined)?.firstUnclaimed(account, claimed) ?? -1,
        owners.get(entry.owner)?.firstUnclaimed(account, claimed) ?? -1,
      );
    };
    const brokerKey = canonicalBrokerKey(entry.broker);
    if (brokerKey === "") return ownerBest(bucket.all);
    return minPos(ownerBest(bucket.byBroker.get(brokerKey)), ownerBest(bucket.byBroker.get("")));
  });
}
function encStr(value: string | undefined): string {
  return value === undefined ? "u" : `${value.length}:${value}`;
}

function encNum(value: number | undefined): string {
  return value === undefined ? "u" : String(value);
}

function encBool(value: boolean | undefined): string {
  return value === undefined ? "u" : value ? "1" : "0";
}

function encText(value: string | undefined): string {
  const normalized = value?.trim().replace(/\s+/g, " ").toLowerCase();
  return encStr(normalized || undefined);
}

function encDate(value: string | undefined): string {
  const normalized = saleDateKey(value);
  return encStr(normalized || undefined);
}

export function structuredLotKey(lot: CapitalLot): string {
  const accountId = normalizeAccountId(lot.accountId);
  const adjCents = form8949AdjustmentCents(lot);
  const adjCode = form8949AdjustmentCode(lot);
  return (
    `${encStr(lot.source)}|${encStr(normalizeParty(lot.broker))}|${encStr(lot.description)}` +
    `|${encStr(lot.symbol)}|${encStr(lot.cusip)}|${encStr(accountId || undefined)}` +
    `|${encStr(lot.accountType)}|${encNum(lot.quantity)}|${lot.term}|${lot.covered ? "1" : "0"}` +
    `|${lot.reportedOn1099B === false ? "0" : "1"}` +
    `|${lot.dateAcquired !== undefined ? encStr(saleDateKey(lot.dateAcquired)) : "u"}` +
    `|${lot.dateSold !== undefined ? encStr(saleDateKey(lot.dateSold)) : "u"}` +
    `|${lot.proceedsCents}|${lot.costBasisCents}|${adjCents}` +
    `|${encNum(lot.esppOrdinaryIncomeCents)}|${encNum(lot.washBasisAdjustmentCents)}` +
    `|${encNum(lot.basisReductionCents)}|${encStr(lot.basisAcquisitionId)}|${lot.owner ?? "primary"}` +
    `|${encStr(adjCode)}` +
    `|${encBool(lot.isQsbs)}|${encText(lot.qsbsIssuer)}|${encDate(lot.qsbsAcquiredDate)}` +
    `|${encNum(lot.qsbsExclusionPercent)}|${encNum(lot.qsbsPriorEligibleGainCents)}|${encNum(lot.qsbsPriorExcludedCents)}` +
    `|${encNum(lot.qsbsAggregateBasisCents)}|${encNum(lot.section1045RolloverCostCents)}` +
    `|${encDate(lot.section1045ReplacementDate)}|${encText(lot.section1045ReplacementIssuer)}` +
    `|${encNum(lot.qofDeferredGainCents)}|${encText(lot.qofEin)}|${encDate(lot.qofInvestmentDate)}` +
    `|${encBool(lot.isMarkToMarket)}`
  );
}
export function effectiveWashSaleCents(lot: CapitalLot): number {
  return washSale(lot);
}
export function hasVerifiedLotIdentity(lot: CapitalLot): boolean {
  const broker = normalizeParty(lot.broker);
  return !PLACEHOLDER_BROKERS.has(broker) && hasVerifiedAccountId(lot.accountId);
}
export function reconcileVerifiedExtractedLots(
  extractedLots: readonly CapitalLot[],
  structuredLots: readonly CapitalLot[],
  extractedAccounts?: WeakMap<object, string>,
  structuredAccounts?: WeakMap<object, string>,
): { kept: CapitalLot[]; dropped: number; ambiguous: number; matchedStructured: Set<CapitalLot> } {
  const availableByKey = new Map<string, CapitalLot[]>();
  const accountless = new Map<string, number>();
  for (const lot of structuredLots) {
    const structuredAccount = structuredAccounts?.get(lot) ?? lot.accountId;
    const withStructuredAccount = structuredAccount ? { ...lot, accountId: structuredAccount } : lot;
    const bare = structuredLotKey({ ...withStructuredAccount, accountId: undefined });
    accountless.set(bare, (accountless.get(bare) ?? 0) + 1);
    if (!hasVerifiedLotIdentity(withStructuredAccount)) continue;
    const key = structuredLotKey(withStructuredAccount);
    const list = availableByKey.get(key) ?? [];
    list.push(lot);
    availableByKey.set(key, list);
  }
  const kept: CapitalLot[] = [];
  const matchedStructured = new Set<CapitalLot>();
  let dropped = 0;
  let ambiguous = 0;
  for (const lot of extractedLots) {
    const accountId = extractedAccounts?.get(lot) ?? lot.accountId;
    const withAccount = accountId ? { ...lot, accountId } : lot;
    const bare = structuredLotKey({ ...withAccount, accountId: undefined });
    if (!hasVerifiedLotIdentity(withAccount)) {
      if ((accountless.get(bare) ?? 0) > 0) ambiguous++;
      kept.push(lot);
      continue;
    }
    const key = structuredLotKey(withAccount);
    const available = availableByKey.get(key);
    const matched = available?.shift();
    if (matched) {
      matchedStructured.add(matched);
      dropped++;
    } else {
      if ((accountless.get(bare) ?? 0) > 0) ambiguous++;
      kept.push(lot);
    }
  }
  return { kept, dropped, ambiguous, matchedStructured };
}

export function reconcileTxfLots(lots: readonly CapitalLot[], lotKeyCounts: Map<string, number>): { kept: CapitalLot[]; dropped: number } {
  const current = new Map<string, number>();
  const kept: CapitalLot[] = [];
  let dropped = 0;
  for (const lot of lots) {
    if (!hasVerifiedLotIdentity(lot)) {
      kept.push(lot);
      continue;
    }
    const key = structuredLotKey(lot);
    const occurrence = current.get(key) ?? 0;
    current.set(key, occurrence + 1);
    if (occurrence < (lotKeyCounts.get(key) ?? 0)) dropped++;
    else kept.push(lot);
  }
  for (const [key, count] of current) lotKeyCounts.set(key, Math.max(lotKeyCounts.get(key) ?? 0, count));
  return { kept, dropped };
}
