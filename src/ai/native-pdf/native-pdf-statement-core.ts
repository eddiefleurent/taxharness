import { sumSafeCents } from "../../tax/core/money.js";
import { crossfootSales } from "./native-pdf-crossfoot.js";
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
export const hasUnresolvedSummaryCategory = (row: SummaryRow) => !row.form8949Box && row.covered === undefined;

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

export function isNarrower(total: SaleRow, part: SaleRow): boolean {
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
