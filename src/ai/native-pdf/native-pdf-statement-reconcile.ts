import { partialAmountsOverlap, partitionsConserve } from "./native-pdf-crossfoot.js";
import {
  comparableAmounts,
  type DetailRow,
  differingAmounts,
  exactScopeKey,
  hasAmounts,
  isNarrower,
  matchesScope,
  preferPrecise,
  printedEvidence,
  type SummaryRow,
} from "./native-pdf-statement-core.js";

const identicalScope = (a: SummaryRow, b: SummaryRow) => exactScopeKey(a) === exactScopeKey(b);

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
