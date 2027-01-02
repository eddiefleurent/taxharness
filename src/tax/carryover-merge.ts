import {
  CHARITY_AGGREGATE_CONFLICT_WARNING,
  LEDGER_ENTRY_LIMIT_WARNING,
  LEDGER_SCALAR_CONFLICT_WARNING,
  MAX_LEDGER_ENTRIES,
  mergeCarryoverLedgerEntries,
  PASSIVE_AGGREGATE_CONFLICT_WARNING,
  pushUniqueWarning,
  reconcileLedgerAgainstScalars,
} from "./carryover-ledger-entries.js";
import {
  type CarryoverMergeConflictPolicy,
  FTC_SCALAR_CONFLICT_WARNING,
  FTC_VINTAGE_LIMIT_WARNING,
  mergeForeignTaxCreditVintages,
} from "./carryover-vintage-merge.js";
import type { CarryKind, CarryoverLedger } from "./core/index.js";
import type { TaxReturnInputDraft } from "./core/schemas.js";

export {
  CHARITY_AGGREGATE_CONFLICT_WARNING,
  FTC_SCALAR_CONFLICT_WARNING,
  FTC_VINTAGE_LIMIT_WARNING,
  LEDGER_ENTRY_LIMIT_WARNING,
  mergeCarryoverLedgerEntries,
  mergeForeignTaxCreditVintages,
  PASSIVE_AGGREGATE_CONFLICT_WARNING,
};

type ExpectedDocument = CarryoverLedger["expectedDocuments"][number];

const MAX_EXPECTED_DOCUMENTS = 1_400;
const MAX_LEDGER_WARNINGS = 32;

const LEDGER_REVIEW_WARNING = "Imported prior-year carryforward balances require review before filing.";
const LEDGER_SOURCE_YEAR_CONFLICT_WARNING =
  "Incoming carryover ledger is for a different source year than the existing ledger. Existing carryover ledger was kept.";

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

interface MergeCarryoverLedgersOptions {
  policy: CarryoverMergeConflictPolicy;
  clearedKinds?: ReadonlySet<CarryKind>;
  reconcileAggregates?: boolean;
  retainedScalars?: Partial<TaxReturnInputDraft>;
}

interface MergeCarryoverLedgersResult {
  ledger: CarryoverLedger | undefined;
  changed: boolean;
  warnings: string[];
  conflicts: number;
  clearedFromIncoming: boolean;
  overflowed: boolean;
}

export function mergeCarryoverLedgers(
  existing: CarryoverLedger | undefined,
  incoming: CarryoverLedger | undefined,
  options: MergeCarryoverLedgersOptions,
): MergeCarryoverLedgersResult {
  if (!incoming) {
    return { ledger: existing, changed: false, warnings: [], conflicts: 0, clearedFromIncoming: false, overflowed: false };
  }
  const clearedKinds = options.clearedKinds ?? new Set<CarryKind>();
  if (!existing || !hasLedgerContent(existing)) {
    const afterClear = clearedKinds.size > 0 ? incoming.entries.filter((entry) => !clearedKinds.has(entry.kind)) : incoming.entries;
    const clearedFromIncoming = afterClear.length !== incoming.entries.length;
    let candidateEntries = afterClear;
    let scalarConflicts = 0;
    const warnings: string[] = [];
    if (options.policy === "keep_existing" && options.retainedScalars) {
      const reconciled = reconcileLedgerAgainstScalars({ ...incoming, entries: candidateEntries }, options.retainedScalars);
      candidateEntries = reconciled.ledger.entries;
      scalarConflicts = reconciled.conflictingKinds.length;
      if (scalarConflicts > 0) pushUniqueWarning(warnings, LEDGER_SCALAR_CONFLICT_WARNING);
    }
    const overflowCount = candidateEntries.length > MAX_LEDGER_ENTRIES ? candidateEntries.length - MAX_LEDGER_ENTRIES : 0;
    if (overflowCount > 0) pushUniqueWarning(warnings, LEDGER_ENTRY_LIMIT_WARNING);
    const filteredEntries = candidateEntries.slice(0, MAX_LEDGER_ENTRIES);
    const expectedDocuments = dedupeExpectedDocuments([], incoming.expectedDocuments);
    const needsReview = incoming.provenance === "user_attested" || filteredEntries.some((entry) => entry.provenance === "user_attested");
    const ledgerWarnings = dedupeLedgerWarnings([incoming.warnings], needsReview);
    const adopted: CarryoverLedger = {
      ...incoming,
      entries: filteredEntries.map((entry) => structuredClone(entry)),
      expectedDocuments,
      warnings: ledgerWarnings,
    };
    const adoptedHasContent =
      filteredEntries.length > 0 ||
      expectedDocuments.length > 0 ||
      clearedFromIncoming ||
      (scalarConflicts === 0 && incoming.warnings.length > 0);
    return {
      ledger: adoptedHasContent ? adopted : existing,
      changed: adoptedHasContent,
      warnings,
      conflicts: scalarConflicts + overflowCount,
      clearedFromIncoming,
      overflowed: overflowCount > 0,
    };
  }
  if (existing.sourceYear !== incoming.sourceYear) {
    if (options.policy === "keep_existing") {
      return {
        ledger: existing,
        changed: false,
        warnings: [LEDGER_SOURCE_YEAR_CONFLICT_WARNING],
        conflicts: 1,
        clearedFromIncoming: false,
        overflowed: false,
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
      overflowed: entryMerge.overflowed,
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
    overflowed: entryMerge.overflowed,
  };
}
