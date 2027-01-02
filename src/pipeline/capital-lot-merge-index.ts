import type { CapitalLot } from "../tax/core/schemas.js";
import { fallbackLotKey, nonEmptyTrimmed } from "./broker-lot-reconcile.js";
import { hasVerifiedLotIdentity } from "./dedupe-lots.js";
import { AccountIndex, accountsConflict, canonicalBrokerKey, getOrInit, minPos, normalizeAccount } from "./dedupe-payer-index.js";
import { isCorrectedDraftRecord } from "./draft-lifecycle-merge.js";
import { isLotElectionSubset } from "./lot-election-merge.js";

interface PositionList {
  positions: number[];
  head: number;
}

interface StringQueue {
  items: string[];
  head: number;
}

interface OwnerAccountBucket {
  allAccounts: AccountIndex;
  unverifiedAccounts: AccountIndex;
  accountNumbers: PositionList;
  accountNames: PositionList;
}

type OwnerBucketMap = Map<CapitalLot["owner"], OwnerAccountBucket>;

interface SalePartition {
  all: OwnerBucketMap;
  byBroker: Map<string, OwnerBucketMap>;
}

function nextUnclaimed(list: PositionList | undefined, claimed: Uint8Array): number {
  if (!list) return -1;
  while (list.head < list.positions.length) {
    const pos = list.positions[list.head];
    if (pos === undefined) return -1;
    if (claimed[pos] === 0) return pos;
    list.head += 1;
  }
  return -1;
}

function isAccountNumber(value: string): boolean {
  return value.replace(/\D/g, "").length >= 4;
}

function isAccountName(value: string, isNumber: boolean): boolean {
  return !isNumber && /\p{L}/u.test(value);
}

export function enqueueString(map: Map<string, StringQueue>, key: string, value: string): void {
  const queue = map.get(key);
  if (queue) queue.items.push(value);
  else map.set(key, { items: [value], head: 0 });
}

export function dequeueString(map: Map<string, StringQueue>, key: string): string | undefined {
  const queue = map.get(key);
  if (!queue || queue.head >= queue.items.length) return undefined;
  const value = queue.items[queue.head];
  queue.head += 1;
  return value;
}

interface ReplayEntry {
  key: string;
  accountId: string | undefined;
  lot: CapitalLot | undefined;
}

export class ReplayLotIndex {
  private readonly available = new Map<string, number>();
  private readonly untracked = new Map<string, number>();
  private readonly entries: ReplayEntry[] = [];
  private readonly positionsByKey = new Map<string, PositionList>();
  private readonly byBareKey = new Map<string, AccountIndex>();
  private readonly byElectionlessKey = new Map<string, PositionList>();
  private readonly byElectionlessBareKey = new Map<string, PositionList>();
  private claimed: Uint8Array | undefined;

  add(
    key: string,
    bareKey: string | undefined,
    accountId: string | undefined,
    lot?: CapitalLot,
    electionlessKey?: string,
    electionlessBareKey?: string,
  ): void {
    this.available.set(key, (this.available.get(key) ?? 0) + 1);
    const hasBare = bareKey !== undefined && accountId !== undefined;
    const hasElection = lot !== undefined && electionlessKey !== undefined && electionlessKey !== key;
    const hasElectionBare =
      lot !== undefined && accountId !== undefined && electionlessBareKey !== undefined && electionlessBareKey !== bareKey;
    if (!hasBare && !hasElection && !hasElectionBare) {
      this.untracked.set(key, (this.untracked.get(key) ?? 0) + 1);
      return;
    }
    const pos = this.entries.length;
    this.entries.push({ key, accountId, lot });
    getOrInit(this.positionsByKey, key, () => ({ positions: [], head: 0 })).positions.push(pos);
    if (hasBare) getOrInit(this.byBareKey, bareKey, () => new AccountIndex()).add(normalizeAccount(accountId), pos);
    if (hasElection) getOrInit(this.byElectionlessKey, electionlessKey, () => ({ positions: [], head: 0 })).positions.push(pos);
    if (hasElectionBare) getOrInit(this.byElectionlessBareKey, electionlessBareKey, () => ({ positions: [], head: 0 })).positions.push(pos);
  }

  private claimedFlags(): Uint8Array {
    if (!this.claimed) this.claimed = new Uint8Array(this.entries.length);
    return this.claimed;
  }

  private consumeMatching(list: PositionList | undefined, accepts: (entry: ReplayEntry) => boolean): string | undefined {
    if (!list) return undefined;
    const claimed = this.claimedFlags();
    while (list.head < list.positions.length) {
      const headPos = list.positions[list.head];
      if (headPos !== undefined && claimed[headPos] === 0) break;
      list.head += 1;
    }
    for (let i = list.head; i < list.positions.length; i++) {
      const pos = list.positions[i];
      if (pos === undefined || claimed[pos] !== 0) continue;
      const entry = this.entries[pos];
      if (!entry || !accepts(entry)) continue;
      claimed[pos] = 1;
      this.available.set(entry.key, (this.available.get(entry.key) ?? 1) - 1);
      return entry.key;
    }
    return undefined;
  }

  consumeExact(key: string): boolean {
    const remaining = this.available.get(key) ?? 0;
    if (remaining <= 0) return false;
    this.available.set(key, remaining - 1);
    const untrackedRemaining = this.untracked.get(key) ?? 0;
    if (untrackedRemaining > 0) {
      this.untracked.set(key, untrackedRemaining - 1);
      return true;
    }
    const claimed = this.claimedFlags();
    const pos = nextUnclaimed(this.positionsByKey.get(key), claimed);
    if (pos >= 0) claimed[pos] = 1;
    return true;
  }

  consumeElectionSubset(electionlessKey: string, incoming: CapitalLot): string | undefined {
    return this.consumeMatching(
      this.byElectionlessKey.get(electionlessKey),
      (entry) => entry.lot !== undefined && isLotElectionSubset(incoming, entry.lot),
    );
  }

  consumeBare(bareKey: string, accountId: string | undefined, incoming?: CapitalLot, electionlessBareKey?: string): string | undefined {
    const index = this.byBareKey.get(bareKey);
    if (index) {
      const claimed = this.claimedFlags();
      const pos = index.firstUnclaimed(normalizeAccount(accountId), claimed);
      if (pos >= 0) {
        claimed[pos] = 1;
        const matchedKey = this.entries[pos]?.key;
        if (matchedKey !== undefined) this.available.set(matchedKey, (this.available.get(matchedKey) ?? 1) - 1);
        return matchedKey;
      }
    }
    if (incoming === undefined || electionlessBareKey === undefined) return undefined;
    return this.consumeMatching(
      this.byElectionlessBareKey.get(electionlessBareKey),
      (entry) => entry.lot !== undefined && !accountsConflict(accountId, entry.accountId) && isLotElectionSubset(incoming, entry.lot),
    );
  }
}

export class AmbiguousCandidateIndex {
  private readonly lots: CapitalLot[] = [];
  private readonly byExactKey = new Map<string, PositionList>();
  private readonly bySaleKey = new Map<string, SalePartition>();
  private claimed: Uint8Array | undefined;

  add(lot: CapitalLot, exactKey: string): void {
    const position = this.lots.length;
    this.lots.push(lot);
    getOrInit(this.byExactKey, exactKey, () => ({ positions: [], head: 0 })).positions.push(position);
    const saleKey = fallbackLotKey(lot);
    const corrected = isCorrectedDraftRecord(lot);
    const partitionKey = `${corrected ? "1" : "0"}|${lot.source}|${saleKey}`;
    const partition = getOrInit(this.bySaleKey, partitionKey, () => ({ all: new Map(), byBroker: new Map() }));
    const accountRaw = nonEmptyTrimmed(lot.accountId) ?? nonEmptyTrimmed(lot.accountLast4) ?? "";
    const account = normalizeAccount(accountRaw);
    const verified = hasVerifiedLotIdentity(lot);
    const accountIsNumber = isAccountNumber(accountRaw);
    const accountIsName = isAccountName(accountRaw, accountIsNumber);
    const brokerKey = canonicalBrokerKey(lot.broker);
    const addToOwnerMap = (owners: OwnerBucketMap) => {
      const bucket = getOrInit(owners, lot.owner, () => ({
        allAccounts: new AccountIndex(),
        unverifiedAccounts: new AccountIndex(),
        accountNumbers: { positions: [], head: 0 },
        accountNames: { positions: [], head: 0 },
      }));
      bucket.allAccounts.add(account, position);
      if (!verified) bucket.unverifiedAccounts.add(account, position);
      if (accountIsNumber) bucket.accountNumbers.positions.push(position);
      else if (accountIsName) bucket.accountNames.positions.push(position);
    };
    addToOwnerMap(partition.all);
    addToOwnerMap(getOrInit(partition.byBroker, brokerKey, () => new Map()));
  }

  private claimedFlags(): Uint8Array {
    if (!this.claimed) this.claimed = new Uint8Array(this.lots.length);
    return this.claimed;
  }

  claimExact(exactKey: string): boolean {
    const claimed = this.claimedFlags();
    const pos = nextUnclaimed(this.byExactKey.get(exactKey), claimed);
    if (pos < 0) return false;
    claimed[pos] = 1;
    return true;
  }

  claimAmbiguous(parsed: CapitalLot): { lot: CapitalLot; renamed: boolean } | undefined {
    const saleKey = fallbackLotKey(parsed);
    const corrected = isCorrectedDraftRecord(parsed);
    const partition = this.bySaleKey.get(`${corrected ? "1" : "0"}|${parsed.source}|${saleKey}`);
    if (!partition) return undefined;
    const claimed = this.claimedFlags();
    const incomingAccountRaw = nonEmptyTrimmed(parsed.accountId) ?? nonEmptyTrimmed(parsed.accountLast4) ?? "";
    const incomingAccount = normalizeAccount(incomingAccountRaw);
    const incomingBrokerKey = canonicalBrokerKey(parsed.broker);
    const incomingVerified = hasVerifiedLotIdentity(parsed);

    const bestInOwners = (owners: OwnerBucketMap | undefined, pick: (bucket: OwnerAccountBucket) => number): number => {
      if (!owners) return -1;
      if (parsed.owner === undefined) {
        let best = -1;
        for (const bucket of owners.values()) best = minPos(best, pick(bucket));
        return best;
      }
      const undefBucket = owners.get(undefined);
      const exactBucket = owners.get(parsed.owner);
      return minPos(undefBucket ? pick(undefBucket) : -1, exactBucket ? pick(exactBucket) : -1);
    };

    const bestInPartition = (pick: (bucket: OwnerAccountBucket) => number): number => {
      if (incomingBrokerKey === "") return bestInOwners(partition.all, pick);
      return minPos(bestInOwners(partition.byBroker.get(incomingBrokerKey), pick), bestInOwners(partition.byBroker.get(""), pick));
    };

    const candidatePos = bestInPartition((bucket) =>
      (incomingVerified ? bucket.unverifiedAccounts : bucket.allAccounts).firstUnclaimed(incomingAccount, claimed),
    );
    if (candidatePos >= 0) {
      claimed[candidatePos] = 1;
      const lot = this.lots[candidatePos];
      return lot ? { lot, renamed: false } : undefined;
    }

    const incomingIsNumber = isAccountNumber(incomingAccountRaw);
    const incomingIsName = isAccountName(incomingAccountRaw, incomingIsNumber);
    if (!incomingIsNumber && !incomingIsName) return undefined;

    const renamedPos = bestInPartition((bucket) => nextUnclaimed(incomingIsName ? bucket.accountNumbers : bucket.accountNames, claimed));
    if (renamedPos < 0) return undefined;
    claimed[renamedPos] = 1;
    const lot = this.lots[renamedPos];
    return lot ? { lot, renamed: true } : undefined;
  }
}
