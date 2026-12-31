import { sumSafeCents } from "../../tax/core/money.js";
import { printedInterval } from "./native-pdf-crossfoot.js";
import {
  amountKeys,
  type BrokerScope,
  type DetailRow,
  exactScopeKey,
  matchesScope,
  pushBucket,
  type SaleAmounts,
  type SummaryRow,
} from "./native-pdf-statement-scopes.js";

interface ScopeGroup<T extends BrokerScope> {
  key: string;
  scope: BrokerScope;
  rows: T[];
}

interface KeyAggregate {
  sum: bigint;
  hasUndefined: boolean;
  allWholeDollar: boolean;
  roundedLow: bigint;
  roundedHigh: bigint;
}

interface BucketAggregate {
  count: number;
  keys: Record<(typeof amountKeys)[number], KeyAggregate>;
}

interface EvidenceBucket {
  rows: DetailRow[];
  hasShared: boolean;
  aggregate: BucketAggregate;
}

interface OverlappingBucket {
  rows: DetailRow[];
  aggregate: BucketAggregate;
  hasShared: boolean;
  hasSourceConflict: boolean;
  hasMissingProceeds: boolean;
  pageIndices: number[];
}

function emptyKeyAggregate(): KeyAggregate {
  return { sum: 0n, hasUndefined: false, allWholeDollar: true, roundedLow: 0n, roundedHigh: 0n };
}

export function emptyAmountsAggregate(count: number): BucketAggregate {
  return { count, keys: { proceedsCents: emptyKeyAggregate(), basisCents: emptyKeyAggregate(), washSaleCents: emptyKeyAggregate() } };
}

function computeKeyAggregate(rows: readonly SaleAmounts[], key: (typeof amountKeys)[number]): KeyAggregate {
  const nonnegative = key === "washSaleCents";
  let sum = 0n;
  let hasUndefined = false;
  let allWholeDollar = true;
  for (const row of rows) {
    const value = row[key];
    if (value === undefined) {
      hasUndefined = true;
    } else {
      sum += BigInt(value);
      if (value % 100 !== 0) allWholeDollar = false;
    }
  }
  let roundedLow = sum;
  let roundedHigh = sum;
  if (allWholeDollar && rows.length > 0) {
    roundedLow = 0n;
    roundedHigh = 0n;
    for (const row of rows) {
      const [low, high] = printedInterval(row[key], true, nonnegative);
      roundedLow += BigInt(low);
      roundedHigh += BigInt(high);
    }
  }
  return { sum, hasUndefined, allWholeDollar, roundedLow, roundedHigh };
}

function safeAggregateCents(value: bigint): number {
  return sumSafeCents([Number(value)]);
}

function computeBucketAggregate(rows: readonly SaleAmounts[]): BucketAggregate {
  return {
    count: rows.length,
    keys: {
      proceedsCents: computeKeyAggregate(rows, "proceedsCents"),
      basisCents: computeKeyAggregate(rows, "basisCents"),
      washSaleCents: computeKeyAggregate(rows, "washSaleCents"),
    },
  };
}

export function crossfootBucketAggregate(summary: SaleAmounts & { rowCount?: number; wholeDollar?: boolean }, aggregate: BucketAggregate) {
  const issues: string[] = [];
  const rounding: string[] = [];
  if (summary.rowCount !== undefined && summary.rowCount !== aggregate.count) issues.push("row count");
  for (const key of amountKeys) {
    const total = summary[key];
    const label = key.replace("Cents", "");
    if (total === undefined) {
      if (key !== "washSaleCents") continue;
      if (aggregate.keys[key].sum !== 0n) issues.push(label);
      continue;
    }
    const stats = aggregate.keys[key];
    const sum = safeAggregateCents(stats.sum);
    const diff = Math.abs(sumSafeCents([total, -sum]));
    if (key !== "washSaleCents" && stats.hasUndefined) issues.push(label);
    else if (diff !== 0) {
      const rounded = summary.wholeDollar === true && total % 100 === 0;
      const nonnegative = key === "washSaleCents";
      const [low, high] = printedInterval(total, rounded, nonnegative);
      const detailLow = stats.allWholeDollar ? safeAggregateCents(stats.roundedLow) : sum;
      const detailHigh = stats.allWholeDollar ? safeAggregateCents(stats.roundedHigh) : sum;
      const feasible = low <= detailHigh && high >= detailLow;
      (rounded && aggregate.count && feasible ? rounding : issues).push(label);
    }
  }
  return { issues, rounding };
}

export function findSharedDetailRows(summaries: readonly SummaryRow[], details: readonly DetailRow[]): Set<DetailRow> {
  const byAccount = new Map<string, BrokerScope[]>();
  const allScopes: BrokerScope[] = [];
  const seenScopes = new Set<string>();
  for (const summary of summaries) {
    const key = exactScopeKey(summary);
    if (seenScopes.has(key)) continue;
    seenScopes.add(key);
    const scope: BrokerScope = {
      account: summary.account,
      source: summary.source,
      form8949Box: summary.form8949Box,
      term: summary.term,
      covered: summary.covered,
      reportedOn1099B: summary.reportedOn1099B,
    };
    allScopes.push(scope);
    pushBucket(byAccount, scope.account, scope);
  }
  const sharedByKey = new Map<string, boolean>();
  const sharedRows = new Set<DetailRow>();
  const fields = ["account", "term", "covered", "form8949Box", "reportedOn1099B"] as const;
  for (const row of details) {
    const key = exactScopeKey(row);
    let isShared = sharedByKey.get(key);
    if (isShared === undefined) {
      const candidates: BrokerScope[] = row.account ? [...(byAccount.get(row.account) ?? []), ...(byAccount.get("") ?? [])] : allScopes;
      const owners = candidates.filter((owner) => (!owner.source || row.source === owner.source) && matchesScope(owner, row));
      isShared = fields.some(
        (field) =>
          new Set(owners.map((owner) => owner[field]).filter((value) => value !== "" && value !== "unknown" && value !== undefined)).size >
          1,
      );
      sharedByKey.set(key, isShared);
    }
    if (isShared) sharedRows.add(row);
  }
  return sharedRows;
}

interface DetailScopeIndex {
  reindex(row: DetailRow): void;
  hasMatch(summary: SummaryRow): boolean;
  evidenceFor(summary: SummaryRow, allowAccountInheritance: boolean, sharedRows: ReadonlySet<DetailRow>): EvidenceBucket;
  overlappingFor(summary: SummaryRow, sharedRows: ReadonlySet<DetailRow>): OverlappingBucket;
  conflictRowsFor(summary: SummaryRow, supportedBuckets: ReadonlySet<DetailRow>): DetailRow[];
}

export function createDetailScopeIndex(details: readonly DetailRow[]): DetailScopeIndex {
  const byAccount = new Map<string, ScopeGroup<DetailRow>[]>();
  const groupsByKey = new Map<string, ScopeGroup<DetailRow>>();
  const rowGroup = new Map<DetailRow, ScopeGroup<DetailRow>>();
  const rowPos = new Map<DetailRow, number>();
  const hasMatchCache = new Map<string, boolean>();
  const evidenceCache = new Map<string, EvidenceBucket>();
  const overlappingCache = new Map<string, OverlappingBucket>();
  const conflictBucketsCache = new Map<string, { rows: DetailRow[]; aggregate: BucketAggregate }[]>();

  const insert = (row: DetailRow) => {
    const key = exactScopeKey(row);
    let group = groupsByKey.get(key);
    if (!group) {
      group = {
        key,
        scope: {
          account: row.account,
          source: row.source,
          form8949Box: row.form8949Box,
          term: row.term,
          covered: row.covered,
          reportedOn1099B: row.reportedOn1099B,
        },
        rows: [],
      };
      groupsByKey.set(key, group);
      pushBucket(byAccount, row.account, group);
    }
    rowPos.set(row, group.rows.length);
    group.rows.push(row);
    rowGroup.set(row, group);
  };

  for (const row of details) insert(row);

  const candidateGroups = (account: string, includeAccountless: boolean): Iterable<ScopeGroup<DetailRow>> => {
    if (!account) return groupsByKey.values();
    const exact = byAccount.get(account);
    const blank = includeAccountless ? byAccount.get("") : undefined;
    if (exact && blank) return [...exact, ...blank];
    return exact ?? blank ?? [];
  };

  const reindex = (row: DetailRow) => {
    const nextKey = exactScopeKey(row);
    const previous = rowGroup.get(row);
    if (previous && previous.key === nextKey) return;
    if (previous) {
      const pos = rowPos.get(row);
      if (pos !== undefined) {
        const last = previous.rows.pop();
        if (last && last !== row) {
          previous.rows[pos] = last;
          rowPos.set(last, pos);
        }
        rowPos.delete(row);
      }
      if (previous.rows.length === 0) {
        groupsByKey.delete(previous.key);
        const list = byAccount.get(previous.scope.account);
        if (list) {
          const idx = list.indexOf(previous);
          if (idx >= 0) list.splice(idx, 1);
          if (list.length === 0) byAccount.delete(previous.scope.account);
        }
      }
    }
    insert(row);
    hasMatchCache.clear();
    evidenceCache.clear();
    overlappingCache.clear();
    conflictBucketsCache.clear();
  };

  const hasMatch = (summary: SummaryRow): boolean => {
    const key = exactScopeKey(summary);
    const cached = hasMatchCache.get(key);
    if (cached !== undefined) return cached;
    let found = false;
    for (const group of candidateGroups(summary.account, true)) {
      if (matchesScope(summary, group.scope)) {
        found = true;
        break;
      }
    }
    hasMatchCache.set(key, found);
    return found;
  };

  const evidenceFor = (summary: SummaryRow, allowAccountInheritance: boolean, sharedRows: ReadonlySet<DetailRow>): EvidenceBucket => {
    const key = exactScopeKey(summary);
    const cached = evidenceCache.get(key);
    if (cached) return cached;
    const rows: DetailRow[] = [];
    for (const group of candidateGroups(summary.account, allowAccountInheritance)) {
      const scope = group.scope;
      if (
        (!summary.form8949Box || !scope.form8949Box || scope.form8949Box === summary.form8949Box) &&
        (!summary.source || scope.source === summary.source) &&
        (!summary.account || scope.account === summary.account || (allowAccountInheritance && !scope.account)) &&
        matchesScope(summary, scope)
      ) {
        for (const row of group.rows) rows.push(row);
      }
    }
    const bucket: EvidenceBucket = { rows, hasShared: rows.some((row) => sharedRows.has(row)), aggregate: computeBucketAggregate(rows) };
    evidenceCache.set(key, bucket);
    return bucket;
  };

  const overlappingFor = (summary: SummaryRow, sharedRows: ReadonlySet<DetailRow>): OverlappingBucket => {
    const key = exactScopeKey(summary);
    const cached = overlappingCache.get(key);
    if (cached) return cached;
    const rows: DetailRow[] = [];
    let hasShared = false;
    let hasSourceConflict = false;
    let hasMissingProceeds = false;
    const pageSet = new Set<number>();
    for (const group of candidateGroups(summary.account, true)) {
      const scope = group.scope;
      if ((!summary.source || scope.source === summary.source) && matchesScope(summary, scope)) {
        for (const row of group.rows) {
          rows.push(row);
          if (sharedRows.has(row)) hasShared = true;
          if (row.source !== row.detail.source) hasSourceConflict = true;
          if (row.proceedsCents === undefined) hasMissingProceeds = true;
          pageSet.add(row.pageIndex);
        }
      }
    }
    const bucket: OverlappingBucket = {
      rows,
      aggregate: computeBucketAggregate(rows),
      hasShared,
      hasSourceConflict,
      hasMissingProceeds,
      pageIndices: [...pageSet],
    };
    overlappingCache.set(key, bucket);
    return bucket;
  };

  const conflictRowsFor = (summary: SummaryRow, supportedBuckets: ReadonlySet<DetailRow>): DetailRow[] => {
    if (summary.proceedsCents === undefined || summary.basisCents === undefined) return [];
    const key = `${summary.source ?? ""}|${summary.account}`;
    let buckets = conflictBucketsCache.get(key);
    if (!buckets) {
      const grouped = new Map<string, DetailRow[]>();
      for (const group of candidateGroups(summary.account, true)) {
        if (summary.source && group.scope.source !== summary.source) continue;
        for (const row of group.rows) {
          if (supportedBuckets.has(row)) continue;
          const bucketKey = JSON.stringify([row.account, row.form8949Box, row.term, row.covered]);
          pushBucket(grouped, bucketKey, row);
        }
      }
      buckets = [...grouped.values()].map((rows) => ({ rows, aggregate: computeBucketAggregate(rows) }));
      conflictBucketsCache.set(key, buckets);
    }
    const probe = { ...summary.summary, rowCount: undefined };
    const matched: DetailRow[] = [];
    for (const bucket of buckets) {
      if (crossfootBucketAggregate(probe, bucket.aggregate).issues.length === 0) {
        for (const row of bucket.rows) matched.push(row);
      }
    }
    return matched;
  };

  return { reindex, hasMatch, evidenceFor, overlappingFor, conflictRowsFor };
}
