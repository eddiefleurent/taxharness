import type { CarryKind, CarryoverLedger, CarryRow } from "./core/index.js";
import { sumSafeCents } from "./core/money.js";
import type { TaxReturnInputDraft } from "./core/schemas.js";

type CarryoverMergeConflictPolicy = "keep_existing" | "overwrite_incoming";

type ForeignTaxCreditVintage = NonNullable<TaxReturnInputDraft["foreignTaxCreditVintages"]>[number];
type ExpectedDocument = CarryoverLedger["expectedDocuments"][number];

const MAX_LEDGER_ENTRIES = 12_000;
const MAX_EXPECTED_DOCUMENTS = 1_400;
const MAX_LEDGER_WARNINGS = 32;
const MAX_FTC_VINTAGES = 32;

const LEDGER_REVIEW_WARNING = "Imported prior-year carryforward balances require review before filing.";
const CHARITY_AGGREGATE_CONFLICT_WARNING =
  "Imported charitable contribution carryover total differs from existing detailed ledger rows. Existing dated and categorized rows were kept for review.";
const PASSIVE_AGGREGATE_CONFLICT_WARNING =
  "Imported passive activity loss carryover total differs from existing detailed ledger rows. Existing activity-level rows were kept for review.";
const LEDGER_KEY_CONFLICT_WARNING =
  "Conflicting carryover ledger entries were kept from the existing return. Verify which prior-year carryover ledger is correct.";
const LEDGER_SOURCE_YEAR_CONFLICT_WARNING =
  "Incoming carryover ledger is for a different source year than the existing ledger. Existing carryover ledger was kept.";
const FTC_VINTAGE_CONFLICT_WARNING =
  "Conflicting foreign tax credit carryover vintages were kept from the existing return. Verify Form 1116 carryover amounts before filing.";

const SCALAR_LEDGER_KINDS: ReadonlyArray<readonly [CarryKind, (draft: Partial<TaxReturnInputDraft>) => number | undefined]> = [
  ["shortTerm", (d) => d.priorShortTermLossCarryforwardCents],
  ["longTerm", (d) => d.priorLongTermLossCarryforwardCents],
  ["qbi", (d) => d.priorQbiLossCarryforwardCents],
  ["sstb", (d) => d.priorQbiSstbLossCarryforwardCents],
  ["amt", (d) => d.priorYearAmtCreditCents],
  ["ira", (d) => d.form8606?.priorBasisCents],
  ["spouseIra", (d) => d.spouseForm8606?.priorBasisCents],
  ["passive", (d) => d.priorYearNonActivePassiveLossCents],
];

function isCharityKind(kind: CarryKind): boolean {
  return kind === "charityCash" || kind === "charityNonCash" || kind === "charityConservation";
}

function carryRowIdentity(row: CarryRow): string {
  return JSON.stringify([
    row.kind,
    row.originYear ?? null,
    row.source ?? null,
    row.lossCategory ?? null,
    row.kind === "wash" ? (row.wash?.acquisitionId ?? null) : null,
    row.kind === "wash" ? (row.wash?.lossLotId ?? null) : null,
  ]);
}

function carryRowsEqual(a: CarryRow, b: CarryRow): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function vintageIdentity(vintage: ForeignTaxCreditVintage): string {
  return `${vintage.basket}:${vintage.taxYear}`;
}

function dedupeExpectedDocuments(existing: readonly ExpectedDocument[], incoming: readonly ExpectedDocument[]): ExpectedDocument[] {
  const seen = new Set<string>();
  const out: ExpectedDocument[] = [];
  for (const doc of [...existing, ...incoming]) {
    if (out.length >= MAX_EXPECTED_DOCUMENTS) break;
    const key = `${doc.form}:${doc.issuer.trim()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ form: doc.form, issuer: doc.issuer });
  }
  return out;
}

function dedupeLedgerWarnings(lists: readonly (readonly string[])[], needsReviewWarning: boolean): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    for (const warning of list) {
      if (out.length >= MAX_LEDGER_WARNINGS) break;
      if (seen.has(warning)) continue;
      seen.add(warning);
      out.push(warning);
    }
  }
  if (needsReviewWarning && out.length === 0) out.push(LEDGER_REVIEW_WARNING);
  return out;
}

function hasLedgerContent(ledger: CarryoverLedger | undefined): boolean {
  return ledger !== undefined && (ledger.entries.length > 0 || ledger.expectedDocuments.length > 0 || ledger.warnings.length > 0);
}

function reconcileAggregateRow(
  merged: CarryRow[],
  row: CarryRow,
  matches: (entry: CarryRow) => boolean,
  conflictWarning: string,
  warnings: string[],
): boolean {
  const matched = merged.filter(matches);
  if (matched.length === 0) return false;
  const total = sumSafeCents(matched.map((entry) => entry.amountCents));
  if (total === row.amountCents) return true;
  if (!warnings.includes(conflictWarning)) warnings.push(conflictWarning);
  return true;
}

interface MergeLedgerEntriesOptions {
  policy: CarryoverMergeConflictPolicy;
  clearedKinds?: ReadonlySet<CarryKind>;
  reconcileAggregates?: boolean;
}

interface MergeLedgerEntriesResult {
  entries: CarryRow[];
  warnings: string[];
  changed: boolean;
  conflicts: number;
  clearedFromIncoming: boolean;
}

export function mergeCarryoverLedgerEntries(
  existing: readonly CarryRow[],
  incoming: readonly CarryRow[],
  options: MergeLedgerEntriesOptions,
): MergeLedgerEntriesResult {
  const clearedKinds = options.clearedKinds ?? new Set<CarryKind>();
  const merged: CarryRow[] = existing.filter((entry) => !clearedKinds.has(entry.kind)).map((entry) => structuredClone(entry));
  const filteredIncoming = clearedKinds.size > 0 ? incoming.filter((entry) => !clearedKinds.has(entry.kind)) : incoming;
  const clearedFromIncoming = filteredIncoming.length !== incoming.length;
  let changed = merged.length !== existing.length;
  let conflicts = 0;
  const warnings: string[] = [];
  const claimed = new Set<number>();
  const initialLength = merged.length;
  const existingKeys = merged.map(carryRowIdentity);

  for (const row of filteredIncoming) {
    const key = carryRowIdentity(row);
    let exactIndex = -1;
    for (let i = 0; i < initialLength; i++) {
      if (!claimed.has(i) && existingKeys[i] === key) {
        exactIndex = i;
        break;
      }
    }
    if (exactIndex >= 0) {
      claimed.add(exactIndex);
      const current = merged[exactIndex];
      if (options.policy === "overwrite_incoming") {
        if (!current || !carryRowsEqual(current, row)) {
          merged[exactIndex] = structuredClone(row);
          changed = true;
        }
      } else if (current && !carryRowsEqual(current, row)) {
        conflicts += 1;
      }
      continue;
    }
    if (
      options.reconcileAggregates &&
      row.kind === "charityCash" &&
      row.originYear === undefined &&
      row.source === undefined &&
      reconcileAggregateRow(merged, row, (entry) => isCharityKind(entry.kind), CHARITY_AGGREGATE_CONFLICT_WARNING, warnings)
    ) {
      continue;
    }
    if (
      options.reconcileAggregates &&
      row.kind === "passive" &&
      row.originYear === undefined &&
      row.source === undefined &&
      reconcileAggregateRow(merged, row, (entry) => entry.kind === "passive", PASSIVE_AGGREGATE_CONFLICT_WARNING, warnings)
    ) {
      continue;
    }
    if (merged.length < MAX_LEDGER_ENTRIES) {
      merged.push(structuredClone(row));
      changed = true;
    }
  }

  if (conflicts > 0) warnings.push(LEDGER_KEY_CONFLICT_WARNING);
  return { entries: merged, warnings, changed, conflicts, clearedFromIncoming };
}

interface MergeCarryoverLedgersOptions {
  policy: CarryoverMergeConflictPolicy;
  clearedKinds?: ReadonlySet<CarryKind>;
  reconcileAggregates?: boolean;
}

interface MergeCarryoverLedgersResult {
  ledger: CarryoverLedger | undefined;
  changed: boolean;
  warnings: string[];
  conflicts: number;
  clearedFromIncoming: boolean;
}

export function mergeCarryoverLedgers(
  existing: CarryoverLedger | undefined,
  incoming: CarryoverLedger | undefined,
  options: MergeCarryoverLedgersOptions,
): MergeCarryoverLedgersResult {
  if (!incoming) {
    return { ledger: existing, changed: false, warnings: [], conflicts: 0, clearedFromIncoming: false };
  }
  const clearedKinds = options.clearedKinds ?? new Set<CarryKind>();
  if (!existing || !hasLedgerContent(existing)) {
    const filteredEntries =
      clearedKinds.size > 0
        ? incoming.entries.filter((entry) => !clearedKinds.has(entry.kind)).slice(0, MAX_LEDGER_ENTRIES)
        : incoming.entries.slice(0, MAX_LEDGER_ENTRIES);
    const clearedFromIncoming = filteredEntries.length !== incoming.entries.length;
    const expectedDocuments = dedupeExpectedDocuments([], incoming.expectedDocuments);
    const needsReview = incoming.provenance === "user_attested" || filteredEntries.some((entry) => entry.provenance === "user_attested");
    const warnings = dedupeLedgerWarnings([incoming.warnings], needsReview);
    const adopted: CarryoverLedger = {
      ...incoming,
      entries: filteredEntries.map((entry) => structuredClone(entry)),
      expectedDocuments,
      warnings,
    };
    const adoptedHasContent = hasLedgerContent(adopted) || clearedFromIncoming;
    return { ledger: adoptedHasContent ? adopted : existing, changed: adoptedHasContent, warnings: [], conflicts: 0, clearedFromIncoming };
  }
  if (existing.sourceYear !== incoming.sourceYear) {
    if (options.policy === "keep_existing") {
      return {
        ledger: existing,
        changed: false,
        warnings: [LEDGER_SOURCE_YEAR_CONFLICT_WARNING],
        conflicts: 1,
        clearedFromIncoming: false,
      };
    }
    return mergeCarryoverLedgers(undefined, incoming, options);
  }

  const entryMerge = mergeCarryoverLedgerEntries(existing.entries, incoming.entries, options);
  const expectedDocuments = dedupeExpectedDocuments(existing.expectedDocuments, incoming.expectedDocuments);
  const docsChanged = JSON.stringify(expectedDocuments) !== JSON.stringify(existing.expectedDocuments);
  const provenance =
    existing.provenance === "user_attested" || incoming.provenance === "user_attested" ? "user_attested" : existing.provenance;
  const needsReview = provenance === "user_attested" || entryMerge.entries.some((entry) => entry.provenance === "user_attested");
  const ledgerWarnings = dedupeLedgerWarnings([existing.warnings, incoming.warnings], needsReview);
  const warningsChanged = JSON.stringify(ledgerWarnings) !== JSON.stringify(existing.warnings);
  const changed = entryMerge.changed || docsChanged || warningsChanged;
  if (!changed) {
    return {
      ledger: existing,
      changed: false,
      warnings: entryMerge.warnings,
      conflicts: entryMerge.conflicts,
      clearedFromIncoming: entryMerge.clearedFromIncoming,
    };
  }
  const reviewed =
    existing.reviewed === undefined && incoming.reviewed === undefined
      ? undefined
      : options.policy === "overwrite_incoming"
        ? Boolean(incoming.reviewed && existing.reviewed !== false && !entryMerge.clearedFromIncoming)
        : Boolean(existing.reviewed && incoming.reviewed);
  const merged: CarryoverLedger = {
    version: 1,
    ...(reviewed !== undefined ? { reviewed } : {}),
    sourceYear: existing.sourceYear,
    provenance,
    entries: entryMerge.entries,
    expectedDocuments,
    warnings: ledgerWarnings,
  };
  return {
    ledger: merged,
    changed: true,
    warnings: entryMerge.warnings,
    conflicts: entryMerge.conflicts,
    clearedFromIncoming: entryMerge.clearedFromIncoming,
  };
}

interface MergeVintagesResult {
  vintages: ForeignTaxCreditVintage[] | undefined;
  changed: boolean;
  warnings: string[];
  conflicts: number;
}

export function mergeForeignTaxCreditVintages(
  existing: readonly ForeignTaxCreditVintage[] | undefined,
  incoming: readonly ForeignTaxCreditVintage[] | undefined,
  options: { policy: CarryoverMergeConflictPolicy },
): MergeVintagesResult {
  if (!incoming || incoming.length === 0) {
    return { vintages: existing ? existing.map((v) => ({ ...v })) : undefined, changed: false, warnings: [], conflicts: 0 };
  }
  const base = existing ?? [];
  const merged = base.map((v) => ({ ...v }));
  const initialLength = merged.length;
  const baseKeys = merged.map(vintageIdentity);
  const claimed = new Set<number>();
  let changed = false;
  let conflicts = 0;

  for (const vintage of incoming) {
    const key = vintageIdentity(vintage);
    let exactIndex = -1;
    for (let i = 0; i < initialLength; i++) {
      if (!claimed.has(i) && baseKeys[i] === key) {
        exactIndex = i;
        break;
      }
    }
    if (exactIndex >= 0) {
      claimed.add(exactIndex);
      const current = merged[exactIndex];
      if (options.policy === "overwrite_incoming") {
        if (!current || current.amountCents !== vintage.amountCents) {
          merged[exactIndex] = { ...vintage };
          changed = true;
        }
      } else if (current && current.amountCents !== vintage.amountCents) {
        conflicts += 1;
      }
      continue;
    }
    if (merged.length < MAX_FTC_VINTAGES) {
      merged.push({ ...vintage });
      changed = true;
    }
  }

  const warnings = conflicts > 0 ? [FTC_VINTAGE_CONFLICT_WARNING] : [];
  return { vintages: merged.length > 0 ? merged : undefined, changed, warnings, conflicts };
}

interface ReconcileLedgerResult {
  ledger: CarryoverLedger;
  conflictingKinds: CarryKind[];
}

export function reconcileLedgerAgainstScalars(ledger: CarryoverLedger, retained: Partial<TaxReturnInputDraft>): ReconcileLedgerResult {
  const conflicting = new Set<CarryKind>();
  for (const [kind, readScalar] of SCALAR_LEDGER_KINDS) {
    const retainedAmount = readScalar(retained);
    if (retainedAmount === undefined || retainedAmount <= 0) continue;
    const rows = ledger.entries.filter((entry) => entry.kind === kind);
    if (rows.length === 0) continue;
    const ledgerTotal = sumSafeCents(rows.map((entry) => entry.amountCents));
    if (ledgerTotal !== retainedAmount) conflicting.add(kind);
  }
  if (conflicting.size === 0) {
    return { ledger, conflictingKinds: [] };
  }
  const entries = ledger.entries.filter((entry) => !conflicting.has(entry.kind));
  return { ledger: { ...ledger, entries }, conflictingKinds: [...conflicting] };
}
