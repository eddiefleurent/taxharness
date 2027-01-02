import type { CarryKind, CarryRow } from "./core/index.js";
import { sumSafeCents } from "./core/money.js";
import type { TaxReturnInputDraft } from "./core/schemas.js";

export type CarryoverMergeConflictPolicy = "keep_existing" | "overwrite_incoming";

type ForeignTaxCreditVintage = NonNullable<TaxReturnInputDraft["foreignTaxCreditVintages"]>[number];

type ForeignTaxCreditScalarFields = Partial<
  Pick<
    TaxReturnInputDraft,
    | "priorForeignTaxCreditCarryforwardCents"
    | "priorForeignGeneralTaxCreditCarryforwardCents"
    | "priorForeignBranchTaxCreditCarryforwardCents"
  >
>;

interface MergeVintagesOptions {
  policy: CarryoverMergeConflictPolicy;
  taxYear?: number;
  existingScalars?: ForeignTaxCreditScalarFields;
}

interface MergeVintagesResult {
  vintages: ForeignTaxCreditVintage[] | undefined;
  changed: boolean;
  warnings: string[];
  conflicts: number;
}

const MAX_FTC_VINTAGES = 32;
const FTC_VINTAGE_EXPIRY_YEARS = 10;

const FTC_VINTAGE_CONFLICT_WARNING =
  "Conflicting foreign tax credit carryover vintages were kept from the existing return. Verify Form 1116 carryover amounts before filing.";
export const FTC_SCALAR_CONFLICT_WARNING =
  "Incoming foreign tax credit carryover vintages were skipped for a basket that already has a scalar carryforward balance. Verify Form 1116 carryovers before filing.";
export const FTC_VINTAGE_LIMIT_WARNING =
  "Foreign tax credit carryover vintage list reached the 32-entry limit; some incoming vintages were not added. Consolidate or remove expired vintages and verify Form 1116 carryovers before filing.";

interface VintageGroup {
  key: string;
  basket: ForeignTaxCreditVintage["basket"];
  taxYear: number;
  rows: ForeignTaxCreditVintage[];
}

function vintageKey(vintage: Pick<ForeignTaxCreditVintage, "basket" | "taxYear">): string {
  return `${vintage.basket}:${vintage.taxYear}`;
}

function basketScalarCents(scalars: ForeignTaxCreditScalarFields | undefined, basket: ForeignTaxCreditVintage["basket"]): number {
  if (!scalars) return 0;
  if (basket === "passive") return scalars.priorForeignTaxCreditCarryforwardCents ?? 0;
  if (basket === "general") return scalars.priorForeignGeneralTaxCreditCarryforwardCents ?? 0;
  return scalars.priorForeignBranchTaxCreditCarryforwardCents ?? 0;
}

function vintagesEqual(a: readonly ForeignTaxCreditVintage[], b: readonly ForeignTaxCreditVintage[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i];
    const right = b[i];
    if (!left || !right || left.basket !== right.basket || left.taxYear !== right.taxYear || left.amountCents !== right.amountCents) {
      return false;
    }
  }
  return true;
}

function groupVintages(list: readonly ForeignTaxCreditVintage[]): Map<string, VintageGroup> {
  const groups = new Map<string, VintageGroup>();
  for (const vintage of list) {
    const key = vintageKey(vintage);
    const existing = groups.get(key);
    if (existing) existing.rows.push({ ...vintage });
    else groups.set(key, { key, basket: vintage.basket, taxYear: vintage.taxYear, rows: [{ ...vintage }] });
  }
  return groups;
}

function consolidateGroup(group: VintageGroup): VintageGroup {
  if (group.rows.length <= 1) return group;
  return {
    ...group,
    rows: [{ basket: group.basket, taxYear: group.taxYear, amountCents: sumSafeCents(group.rows.map((r) => r.amountCents)) }],
  };
}

function countGroupRows(groups: readonly VintageGroup[]): number {
  let count = 0;
  for (const group of groups) count += group.rows.length;
  return count;
}

function isExpiredGroup(group: VintageGroup, taxYear: number | undefined): boolean {
  return taxYear !== undefined && taxYear - group.taxYear > FTC_VINTAGE_EXPIRY_YEARS;
}

function pruneExpiredExistingGroups(existingGroups: VintageGroup[], neededSlots: number, taxYear: number): VintageGroup[] {
  const expired = existingGroups
    .map((group, index) => ({ group, index }))
    .filter(({ group }) => isExpiredGroup(group, taxYear))
    .sort((a, b) => a.group.taxYear - b.group.taxYear || a.index - b.index);
  const dropped = new Set<number>();
  let freed = 0;
  for (const item of expired) {
    if (freed >= neededSlots) break;
    dropped.add(item.index);
    freed += item.group.rows.length;
  }
  return existingGroups.filter((_, index) => !dropped.has(index));
}

export function mergeForeignTaxCreditVintages(
  existing: readonly ForeignTaxCreditVintage[] | undefined,
  incoming: readonly ForeignTaxCreditVintage[] | undefined,
  options: MergeVintagesOptions,
): MergeVintagesResult {
  if (!incoming || incoming.length === 0) {
    return { vintages: existing ? existing.map((v) => ({ ...v })) : undefined, changed: false, warnings: [], conflicts: 0 };
  }
  const base = existing ?? [];
  const scalarBlockedBaskets = new Set<ForeignTaxCreditVintage["basket"]>();
  const eligibleIncoming: ForeignTaxCreditVintage[] = [];
  for (const vintage of incoming) {
    if (options.policy === "keep_existing" && basketScalarCents(options.existingScalars, vintage.basket) > 0) {
      scalarBlockedBaskets.add(vintage.basket);
      continue;
    }
    eligibleIncoming.push(vintage);
  }

  const existingMap = groupVintages(base);
  const incomingMap = groupVintages(eligibleIncoming);
  const newGroups: VintageGroup[] = [];
  let sameKeyConflicts = 0;

  for (const [key, inGroup] of incomingMap) {
    const exGroup = existingMap.get(key);
    if (!exGroup) {
      newGroups.push(inGroup);
      continue;
    }
    if (options.policy === "overwrite_incoming") {
      exGroup.rows = inGroup.rows.map((v) => ({ ...v }));
    } else {
      const exTotal = sumSafeCents(exGroup.rows.map((r) => r.amountCents));
      const inTotal = sumSafeCents(inGroup.rows.map((r) => r.amountCents));
      if (exTotal !== inTotal) sameKeyConflicts += 1;
    }
  }

  let keptExistingGroups = [...existingMap.values()];
  let pendingNewGroups = newGroups;
  let overflowCount = 0;
  let finalRows: ForeignTaxCreditVintage[];

  if (countGroupRows(keptExistingGroups) + countGroupRows(pendingNewGroups) <= MAX_FTC_VINTAGES) {
    finalRows = [];
    const emittedOverwritten = new Set<string>();
    for (const row of base) {
      const key = vintageKey(row);
      const inGroup = incomingMap.get(key);
      if (inGroup && options.policy === "overwrite_incoming") {
        if (!emittedOverwritten.has(key)) {
          emittedOverwritten.add(key);
          finalRows.push(...inGroup.rows.map((v) => ({ ...v })));
        }
      } else {
        finalRows.push({ ...row });
      }
    }
    for (const row of eligibleIncoming) {
      if (!existingMap.has(vintageKey(row))) finalRows.push({ ...row });
    }
  } else {
    keptExistingGroups = keptExistingGroups.map(consolidateGroup);
    pendingNewGroups = pendingNewGroups.map(consolidateGroup);
    if (options.taxYear !== undefined) {
      const activeNew = pendingNewGroups.filter((group) => !isExpiredGroup(group, options.taxYear));
      const expiredNew = pendingNewGroups.filter((group) => isExpiredGroup(group, options.taxYear));
      const overflowForActive = countGroupRows(keptExistingGroups) + countGroupRows(activeNew) - MAX_FTC_VINTAGES;
      if (overflowForActive > 0 && activeNew.length > 0) {
        keptExistingGroups = pruneExpiredExistingGroups(keptExistingGroups, overflowForActive, options.taxYear);
      }
      pendingNewGroups = [...activeNew, ...expiredNew];
    }
    finalRows = [];
    for (const group of keptExistingGroups) {
      for (const row of group.rows) {
        if (finalRows.length < MAX_FTC_VINTAGES) finalRows.push(row);
      }
    }
    for (const group of pendingNewGroups) {
      if (finalRows.length + group.rows.length <= MAX_FTC_VINTAGES) {
        finalRows.push(...group.rows);
      } else {
        overflowCount += group.rows.length;
      }
    }
  }

  const warnings: string[] = [];
  if (sameKeyConflicts > 0) warnings.push(FTC_VINTAGE_CONFLICT_WARNING);
  if (scalarBlockedBaskets.size > 0) warnings.push(FTC_SCALAR_CONFLICT_WARNING);
  if (overflowCount > 0) warnings.push(FTC_VINTAGE_LIMIT_WARNING);
  const conflicts = sameKeyConflicts + scalarBlockedBaskets.size + overflowCount;
  const changed = !vintagesEqual(base, finalRows);
  return { vintages: finalRows.length > 0 ? finalRows : undefined, changed, warnings, conflicts };
}

export function isFtcCarryKind(kind: CarryKind): boolean {
  return kind === "ftcPassive" || kind === "ftcGeneral" || kind === "ftcForeignBranch";
}

export function mergeDatedFtcLedgerRows(
  merged: CarryRow[],
  filteredIncoming: readonly CarryRow[],
  policy: CarryoverMergeConflictPolicy,
  appendRows: (target: CarryRow[], rows: readonly CarryRow[]) => number,
  replaceRows: (
    target: CarryRow[],
    predicate: (row: CarryRow) => boolean,
    replacement: readonly CarryRow[],
  ) => { next: CarryRow[]; overflow: number },
): { next: CarryRow[]; keyConflicts: number; overflow: number } {
  let next = merged;
  let keyConflicts = 0;
  let overflow = 0;
  const incomingDatedFtc = new Map<string, CarryRow[]>();
  for (const row of filteredIncoming) {
    if (!isFtcCarryKind(row.kind) || row.originYear === undefined) continue;
    const key = `${row.kind}:${row.originYear}`;
    const bucket = incomingDatedFtc.get(key);
    if (bucket) bucket.push(row);
    else incomingDatedFtc.set(key, [row]);
  }
  for (const inGroupRows of incomingDatedFtc.values()) {
    const sample = inGroupRows[0];
    if (!sample || sample.originYear === undefined) continue;
    const matchGroup = (row: CarryRow) => row.kind === sample.kind && row.originYear === sample.originYear;
    const exGroupRows = next.filter(matchGroup);
    if (exGroupRows.length === 0) {
      overflow += appendRows(next, inGroupRows);
    } else if (policy === "overwrite_incoming") {
      const replaced = replaceRows(next, matchGroup, inGroupRows);
      next = replaced.next;
      overflow += replaced.overflow;
    } else if (sumSafeCents(exGroupRows.map((r) => r.amountCents)) !== sumSafeCents(inGroupRows.map((r) => r.amountCents))) {
      keyConflicts += 1;
    }
  }
  return { next, keyConflicts, overflow };
}
