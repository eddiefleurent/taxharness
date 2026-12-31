import { sumSafeCents } from "../../tax/core/money.js";
import { crossfootSales, partialAmountsOverlap, partitionsConserve } from "./native-pdf-crossfoot.js";
import type { NormalizedPage } from "./native-pdf-money.js";

export type Detail = NonNullable<NormalizedPage["capitalLots"]>[number];
export type Summary = NonNullable<NormalizedPage["form1099BSummaries"]>[number];

export interface SaleAmounts {
  proceedsCents?: number;
  basisCents?: number;
  washSaleCents?: number;
}

export interface SaleRow extends SaleAmounts {
  payer: string;
  account: string;
  term: "short" | "long" | "unknown";
  covered?: boolean;
  reportedOn1099B?: boolean;
  pageIndex: number;
  form8949Box?: string;
  source?: Detail["source"];
  corrected?: boolean;
  ownerHint?: string;
  recipientName?: string;
}

export interface DetailRow extends SaleRow {
  detail: Detail;
  source: Detail["source"];
}

export interface SummaryRow extends SaleRow {
  summary: Summary;
}

export const amountKeys = ["proceedsCents", "basisCents", "washSaleCents"] as const;
export const hasAmounts = (row: SaleAmounts) => amountKeys.some((key) => row[key] !== undefined);

export function comparableAmounts(summary: SummaryRow, rows: readonly SaleAmounts[], independentlyRounded = true) {
  if (!rows.length || summary.proceedsCents === undefined || summary.basisCents === undefined) return undefined;
  const match = crossfootSales({ ...summary.summary, rowCount: undefined }, rows, independentlyRounded);
  return match.issues.length ? undefined : match;
}

export type BrokerScope = Pick<SaleRow, "form8949Box" | "account" | "term" | "covered" | "source" | "reportedOn1099B">;

export function pushBucket<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

export const exactScopeKey = (s: BrokerScope): string =>
  `${s.source ?? ""}|${s.form8949Box ?? ""}|${s.term}|${s.covered === undefined ? "" : s.covered ? "1" : "0"}|${s.reportedOn1099B === undefined ? "" : s.reportedOn1099B ? "1" : "0"}|${s.account}`;

export function matchesScope(a: BrokerScope, b: BrokerScope): boolean {
  return (
    (!a.source || !b.source || a.source === b.source) &&
    (!a.form8949Box || !b.form8949Box || a.form8949Box === b.form8949Box) &&
    (!a.account || !b.account || a.account === b.account) &&
    (a.term === "unknown" || b.term === "unknown" || a.term === b.term) &&
    (a.covered === undefined || b.covered === undefined || a.covered === b.covered) &&
    (a.reportedOn1099B === undefined || b.reportedOn1099B === undefined || a.reportedOn1099B === b.reportedOn1099B)
  );
}

function specificity(row: SaleRow): number {
  return (
    Number(Boolean(row.account)) +
    Number(row.term !== "unknown") +
    Number(row.covered !== undefined) +
    Number(Boolean(row.form8949Box)) +
    Number(Boolean(row.source)) +
    Number(row.reportedOn1099B !== undefined)
  );
}

function isNarrower(total: SaleRow, part: SaleRow): boolean {
  return (
    matchesScope(total, part) &&
    specificity(part) > specificity(total) &&
    (!total.form8949Box || total.form8949Box === part.form8949Box) &&
    (!total.source || total.source === part.source) &&
    (!total.account || total.account === part.account) &&
    (total.term === "unknown" || total.term === part.term) &&
    (total.covered === undefined || total.covered === part.covered) &&
    (total.reportedOn1099B === undefined || total.reportedOn1099B === part.reportedOn1099B)
  );
}

const identicalScope = (a: SummaryRow, b: SummaryRow) => exactScopeKey(a) === exactScopeKey(b);

export function dedupeSummaryRows(rows: readonly SummaryRow[]) {
  const ordered = [...rows].sort(
    (a, b) =>
      specificity(b) - specificity(a) ||
      Number(hasAmounts(b)) - Number(hasAmounts(a)) ||
      Number(a.summary.wholeDollar === true) - Number(b.summary.wholeDollar === true) ||
      amountKeys.filter((key) => b[key] !== undefined).length - amountKeys.filter((key) => a[key] !== undefined).length,
  );
  const kept = new Set<SummaryRow>(),
    keptList: SummaryRow[] = [],
    keptByKey = new Map<string, SummaryRow[]>(),
    keptByAccount = new Map<string, SummaryRow[]>(),
    rowsByKey = new Map<string, SummaryRow[]>(),
    childrenByKey = new Map<string, SummaryRow[]>(),
    conflictingKeys = new Set<string>(),
    roundedDuplicates = new Set<number>(),
    duplicatePages = new Set<number>(),
    preciseCopies = new Map<SummaryRow, SummaryRow>(),
    conflictingPages = new Set<number>(),
    rollups = new Map<SummaryRow, SummaryRow[]>();
  for (const row of rows) pushBucket(rowsByKey, exactScopeKey(row), row);
  let maxSpec = -1;
  for (const row of ordered) {
    const key = exactScopeKey(row);
    let children = childrenByKey.get(key);
    if (!children) {
      children =
        specificity(row) < maxSpec
          ? (row.account ? (keptByAccount.get(row.account) ?? []) : keptList).filter((candidate) => isNarrower(row, candidate))
          : [];
      childrenByKey.set(key, children);
    }
    if (children.length) {
      const child = children.length === 1 ? children[0] : undefined;
      if (
        child?.form8949Box &&
        child.form8949Box === row.form8949Box &&
        child.summary.wholeDollar === true &&
        row.summary.wholeDollar !== true &&
        comparableAmounts(child, [row], false)?.rounding.length &&
        !preciseCopies.has(child)
      ) {
        preciseCopies.set(child, row);
        roundedDuplicates.add(child.pageIndex);
      }
      rollups.set(row, children);
      continue;
    }
    const duplicates = keptByKey.get(key) ?? [];
    const exact = duplicates.some(
      (candidate) =>
        row.proceedsCents === candidate.proceedsCents &&
        row.basisCents === candidate.basisCents &&
        (row.washSaleCents ?? 0) === (candidate.washSaleCents ?? 0),
    );
    const rounded =
      row.summary.wholeDollar === true &&
      duplicates.some((candidate) => comparableAmounts(row, [candidate], candidate.summary.wholeDollar === true)?.rounding.length);
    if (rounded) roundedDuplicates.add(row.pageIndex);
    if (exact || rounded) duplicatePages.add(row.pageIndex);
    if (!exact && !rounded && hasAmounts(row) && duplicates.some(hasAmounts)) {
      conflictingPages.add(row.pageIndex);
      if (!conflictingKeys.has(key)) {
        conflictingKeys.add(key);
        for (const candidate of rowsByKey.get(key) ?? []) if (hasAmounts(candidate)) conflictingPages.add(candidate.pageIndex);
      }
    } else if (!exact && !rounded && (!duplicates.length || hasAmounts(row))) {
      kept.add(row);
      keptList.push(row);
      maxSpec = Math.max(maxSpec, specificity(row));
      pushBucket(keptByKey, key, row);
      pushBucket(keptByAccount, row.account, row);
    }
  }
  return { kept, rollups, roundedDuplicates, duplicatePages, conflictingPages, preciseCopies };
}

export function preferPrecise(row: SummaryRow, copies: ReadonlyMap<SummaryRow, SummaryRow>): SummaryRow {
  const precise = copies.get(row);
  return precise
    ? {
        ...row,
        proceedsCents: precise.proceedsCents,
        basisCents: precise.basisCents,
        washSaleCents: precise.washSaleCents ?? row.washSaleCents,
        summary: { ...row.summary, wholeDollar: false },
      }
    : row;
}

export const printedEvidence = (row: SummaryRow) => ({ ...row, wholeDollar: row.summary.wholeDollar });

export function differingAmounts(parent: SummaryRow, rows: readonly SaleAmounts[]) {
  return amountKeys
    .filter(
      (key) =>
        (parent[key] !== undefined || key === "washSaleCents") && (parent[key] ?? 0) !== sumSafeCents(rows.map((row) => row[key] ?? 0)),
    )
    .map((key) => key.replace("Cents", ""));
}

const independentlyDisjoint = (rows: SummaryRow[]) =>
  !rows.some((row, index) => rows.slice(index + 1).some((other) => matchesScope(row, other)));

function* scopeComponents(edges: ReadonlyMap<SummaryRow, Set<SummaryRow>>) {
  const seen = new Set<SummaryRow>();
  for (const initial of edges.keys()) {
    if (seen.has(initial)) continue;
    const rows = new Set([initial]);
    for (const row of rows) {
      seen.add(row);
      for (const other of edges.get(row) ?? []) rows.add(other);
    }
    yield [...rows];
  }
}

function mergeSummaryFacets(a: SummaryRow, b: SummaryRow, measured: SummaryRow, pageIndex: number): SummaryRow {
  return {
    ...measured,
    pageIndex,
    account: a.account || b.account,
    form8949Box: a.form8949Box ?? b.form8949Box,
    source: a.source ?? b.source,
    term: a.term === "unknown" ? b.term : a.term,
    covered: a.covered ?? b.covered,
    reportedOn1099B: a.reportedOn1099B ?? b.reportedOn1099B,
    ...(a.corrected || b.corrected ? { corrected: true } : {}),
    ...(a.ownerHint || b.ownerHint ? { ownerHint: a.ownerHint ?? b.ownerHint } : {}),
    ...(a.recipientName || b.recipientName ? { recipientName: a.recipientName ?? b.recipientName } : {}),
  };
}

export function reconcileComplementarySummaries(
  kept: Set<SummaryRow>,
  details: readonly DetailRow[],
  copies: ReadonlyMap<SummaryRow, SummaryRow>,
  hasDetailMatch: (row: SummaryRow) => boolean = (row) => details.some((detail) => matchesScope(row, detail)),
) {
  const pairs = new Map<SummaryRow, Set<SummaryRow>>(),
    compatibleScopes = new Map<SummaryRow, Set<SummaryRow>>(),
    mergedScopes = new Map<SummaryRow, SummaryRow>(),
    conflicts = new Set<number>(),
    rounded = new Set<number>(),
    corroborated = new Set<number>(),
    partitionConflicts = new Set<number>();
  const complete = (row: SummaryRow) => row.proceedsCents !== undefined && row.basisCents !== undefined;
  const summaryOnly = [...kept].filter((row) => hasAmounts(row) && !hasDetailMatch(row));
  const eligible = summaryOnly.filter(
    (row) => complete(row) && (row.account ? !row.form8949Box : !!row.form8949Box || row.covered !== undefined || row.term !== "unknown"),
  );
  const withAccount = eligible.filter((row) => row.account);
  const withClassification = eligible.filter((row) => !row.account);
  const connect = (edges: Map<SummaryRow, Set<SummaryRow>>, a: SummaryRow, b: SummaryRow) => {
    for (const [row, neighbor] of [
      [a, b],
      [b, a],
    ] as const) {
      const neighbors = edges.get(row) ?? new Set<SummaryRow>();
      neighbors.add(neighbor);
      edges.set(row, neighbors);
    }
  };
  for (const account of withAccount) {
    for (const classified of withClassification) {
      if (!matchesScope(account, classified)) continue;
      connect(compatibleScopes, account, classified);
      const a = preferPrecise(account, copies),
        b = preferPrecise(classified, copies);
      const compatible =
        comparableAmounts(a, [b], b.summary.wholeDollar === true) ?? comparableAmounts(b, [a], a.summary.wholeDollar === true);
      if (!compatible) continue;
      connect(pairs, account, classified);
    }
  }
  const aggregates = new Map<SummaryRow, SummaryRow[]>();
  const needsAllocation = new Set<SummaryRow>();
  const allocationPages = new Set<number>();
  const partitioned = new Set<SummaryRow>();
  const collectAggregate = (parent: SummaryRow, opposite: SummaryRow[]) => {
    const children = opposite.filter((row) => matchesScope(parent, row));
    if (children.length < 2 || !independentlyDisjoint(children)) return;
    const values = children.map((row) => preferPrecise(row, copies));
    const total = preferPrecise(parent, copies);
    if (!partitionsConserve([printedEvidence(total)], values.map(printedEvidence))) return;
    aggregates.set(parent, children);
    if (differingAmounts(total, values).length) {
      if (total.summary.wholeDollar) rounded.add(parent.pageIndex);
      else needsAllocation.add(parent);
    }
    for (const child of children) {
      connect(pairs, parent, child);
    }
  };
  for (const account of withAccount) collectAggregate(account, withClassification);
  for (const boxed of withClassification) collectAggregate(boxed, withAccount);
  for (const scope of scopeComponents(compatibleScopes)) {
    const accounts = scope.filter((row) => row.account);
    const classifications = scope.filter((row) => !row.account);
    if (accounts.length < 2 || classifications.length < 2 || !independentlyDisjoint(accounts) || !independentlyDisjoint(classifications))
      continue;
    const printed = (row: SummaryRow) => printedEvidence(preferPrecise(row, copies));
    const conserves = partitionsConserve(accounts.map(printed), classifications.map(printed));
    if (!conserves && scope.some((row) => aggregates.has(row))) continue;
    for (const row of scope) {
      (conserves ? conflicts : partitionConflicts).add(row.pageIndex);
      partitioned.add(row);
      rounded.delete(row.pageIndex);
      pairs.delete(row);
    }
    for (const row of accounts) kept.delete(row);
  }
  for (const scope of scopeComponents(compatibleScopes)) {
    if (scope.some((row) => pairs.has(row) || partitioned.has(row))) continue;
    const accounts = scope.filter((row) => row.account);
    const classifications = scope.filter((row) => !row.account);
    if (accounts.length !== 1 && classifications.length !== 1) continue;
    if (!independentlyDisjoint(accounts) || !independentlyDisjoint(classifications)) continue;
    for (const row of scope) conflicts.add(row.pageIndex);
    for (const row of accounts.length > classifications.length ? classifications : accounts) kept.delete(row);
  }
  for (const component of scopeComponents(pairs)) {
    const accounts = [...component].filter((row) => row.account);
    const classifications = [...component].filter((row) => !row.account);
    const account = accounts[0],
      classified = classifications[0];
    const possibleParents = [...component].filter((row) => aggregates.has(row));
    const aggregate = possibleParents.length === 1 ? possibleParents[0] : undefined;
    const children = aggregate ? aggregates.get(aggregate) : undefined;
    if (aggregate && children?.length === component.length - 1) {
      if (needsAllocation.has(aggregate)) for (const row of component) allocationPages.add(row.pageIndex);
      for (const child of children) {
        const classification = child.account ? aggregate : child;
        mergedScopes.set(child, {
          ...preferPrecise(child, copies),
          account: child.account || aggregate.account,
          form8949Box: classification.form8949Box,
          source: classification.source ?? child.source,
          term: classification.term === "unknown" ? child.term : classification.term,
          covered: classification.covered ?? child.covered,
        });
      }
      kept.delete(aggregate);
      corroborated.add(aggregate.pageIndex);
    } else if (component.length === 2 && account && classified) {
      const a = preferPrecise(account, copies),
        b = preferPrecise(classified, copies);
      const values = a.summary.wholeDollar === true && b.summary.wholeDollar !== true ? b : a;
      const coarse = values === a ? b : a;
      if (comparableAmounts(coarse, [values], values.summary.wholeDollar === true)?.rounding.length) rounded.add(coarse.pageIndex);
      mergedScopes.set(account, mergeSummaryFacets(a, b, values, account.pageIndex));
      kept.delete(classified);
      corroborated.add(classified.pageIndex);
    } else {
      for (const row of component) conflicts.add(row.pageIndex);
      for (const row of accounts.length >= classifications.length ? classifications : accounts) kept.delete(row);
    }
  }
  const additional = new Map<SummaryRow, Set<SummaryRow>>();
  const remaining = summaryOnly.filter((row) => kept.has(row) && !conflicts.has(row.pageIndex) && !partitionConflicts.has(row.pageIndex));
  const scopeFor = (row: SummaryRow) => mergedScopes.get(row) ?? preferPrecise(row, copies);
  for (const [index, left] of remaining.entries()) {
    const a = scopeFor(left);
    for (const right of remaining.slice(index + 1)) {
      const b = scopeFor(right);
      if (
        matchesScope(a, b) &&
        !identicalScope(a, b) &&
        !isNarrower(a, b) &&
        !isNarrower(b, a) &&
        ((complete(a) && complete(b)) || partialAmountsOverlap(printedEvidence(a), printedEvidence(b)))
      )
        connect(additional, left, right);
    }
  }
  for (const component of scopeComponents(additional)) {
    const ranked = component.sort(
      (a, b) =>
        Number(complete(scopeFor(b))) - Number(complete(scopeFor(a))) ||
        (additional.get(a)?.size ?? 0) - (additional.get(b)?.size ?? 0) ||
        Number(scopeFor(a).summary.wholeDollar === true) - Number(scopeFor(b).summary.wholeDollar === true) ||
        Number(Boolean(scopeFor(b).form8949Box)) - Number(Boolean(scopeFor(a).form8949Box)),
    );
    const [primary, other] = ranked;
    if (
      ranked.length === 2 &&
      primary &&
      other &&
      partitionsConserve([printedEvidence(scopeFor(primary))], [printedEvidence(scopeFor(other))])
    ) {
      const a = scopeFor(primary),
        b = scopeFor(other);
      mergedScopes.set(primary, mergeSummaryFacets(a, b, a, primary.pageIndex));
      kept.delete(other);
      corroborated.add(other.pageIndex);
      if (differingAmounts(a, [b]).length) rounded.add(other.pageIndex);
      continue;
    }
    for (const row of ranked) conflicts.add(row.pageIndex);
    const independent: SummaryRow[] = [];
    for (const row of ranked) {
      if (independent.some((prior) => matchesScope(scopeFor(prior), scopeFor(row)))) kept.delete(row);
      else independent.push(row);
    }
  }
  return { mergedScopes, conflicts, partitionConflicts, rounded, corroborated, allocationPages };
}
