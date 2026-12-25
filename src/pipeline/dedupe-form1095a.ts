import type { Form8962Month } from "../tax/core/form-8962.js";
import type { Form1095A, TaxReturnInputDraft } from "../tax/core/schemas.js";
import { type Form8962DraftInput, mergeForm8962 } from "../tax/index.js";
import { deriveForm8962Coverage, type Form8962Coverage } from "./dedupe-form1095a-coverage.js";
import { mergeRecordsWithUniqueIds } from "./dedupe-record-merge.js";
import { isCorrectedDraftRecord, normalizePersistedAccountLast4, reconcileCrossBatchKind } from "./draft-lifecycle-merge.js";
import type { RecordLifecycles } from "./statement-lifecycle.js";
import { normalizeLifecycleParty, type ScopeKey, scopesStronglyMatch } from "./statement-scope.js";
import type { IngestPipelineResult, Native1095A, PdfSource } from "./types.js";

type Form1095ADraft = NonNullable<TaxReturnInputDraft["form1095As"]>[number];

export const LEGACY_CORRECTED_1095A_WARNING =
  "Corrected Form 1095-A could not be reconciled because the existing draft has Form 8962 amounts without stored Form 1095-A policy records. Existing Form 8962 totals were kept to avoid doubling premiums or APTC; clear Form 8962 or re-import all Form 1095-A statements together before filing.";

const norm1095A = (value: string | undefined): string => (value ?? "").trim().toUpperCase().replace(/\s+/g, " ");

function isNonZeroRow(row: Form8962Month | undefined): boolean {
  return Boolean(row && (row.enrollmentPremiumsCents > 0 || row.slcspCents > 0 || row.aptcCents > 0));
}

function isForm8962CoveragePopulated(form8962: Form8962DraftInput | undefined): boolean {
  if (!form8962) return false;
  if (isNonZeroRow(form8962.annual)) return true;
  return Boolean(form8962.months?.some((month) => isNonZeroRow(month)));
}

function hasExplicitForm8962Coverage(form8962: Form8962DraftInput | undefined): boolean {
  if (!form8962) return false;
  return form8962.annual !== undefined || (form8962.months !== undefined && form8962.months.length > 0);
}

function isZeroForm1095A(record: Form1095ADraft): boolean {
  const hasNonZeroMonth = record.months?.some((month) => isNonZeroRow(month)) ?? false;
  return !hasNonZeroMonth && !isNonZeroRow(record.annual);
}

export function hasRetainedForm1095As(
  form8962: Form8962DraftInput | undefined,
  form1095As: readonly Form1095ADraft[] | undefined,
): boolean {
  if (!form1095As || form1095As.length === 0) return false;
  if (isForm8962CoveragePopulated(form8962)) return true;
  return (
    hasExplicitForm8962Coverage(form8962) &&
    form1095As.some((record) => isCorrectedDraftRecord(record)) &&
    form1095As.every((record) => isZeroForm1095A(record))
  );
}

function ownerHintFromLifecycle(raw: string | null | undefined): Form1095A["ownerHint"] {
  return raw === "primary" || raw === "spouse" || raw === "joint" ? raw : undefined;
}

function scopeOf1095A(record: Form1095ADraft): ScopeKey {
  return {
    party: normalizeLifecycleParty(record.marketplaceIdentifier?.trim() || "Marketplace"),
    ...(record.ownerHint ? { ownerHint: record.ownerHint } : {}),
    account: record.policyNumber?.trim() || record.accountLast4?.trim() || null,
    recipient: record.recipientName?.trim().replace(/\s+/g, " ").toLowerCase() || null,
  };
}

export function toPersistedForm1095As(records: readonly Native1095A[], lifecycles?: RecordLifecycles): Form1095A[] {
  return records.map((record, index) => {
    const meta = lifecycles?.get(record);
    const marketplaceIdentifier = record.marketplaceIdentifier?.trim() || undefined;
    const policyNumber = record.policyNumber?.trim() || undefined;
    const rawRecipient = record.recipientName?.trim() || meta?.recipient?.trim() || undefined;
    const recipientName =
      rawRecipient && !/\d{3}-?\d{2}-?\d{4}/.test(rawRecipient) && !/\d{2}-\d{7}/.test(rawRecipient) ? rawRecipient : undefined;
    const accountLast4 = record.accountLast4?.trim() || normalizePersistedAccountLast4(meta?.account);
    const ownerHint = record.ownerHint ?? ownerHintFromLifecycle(meta?.ownerHint);
    const corrected = record.corrected === true || meta?.lifecycle === "corrected" ? true : undefined;
    const months = [...record.months]
      .sort((a, b) => a.month - b.month)
      .map((m) => ({
        month: m.month,
        enrollmentPremiumsCents: m.enrollmentPremiumsCents,
        slcspCents: m.slcspCents,
        aptcCents: m.aptcCents,
      }));
    return {
      id: `1095a-${index + 1}`,
      ...(marketplaceIdentifier ? { marketplaceIdentifier } : {}),
      ...(policyNumber ? { policyNumber } : {}),
      ...(recipientName ? { recipientName } : {}),
      ...(accountLast4 ? { accountLast4 } : {}),
      ...(ownerHint ? { ownerHint } : {}),
      ...(corrected ? { corrected } : {}),
      months,
      ...(record.annual ? { annual: { ...record.annual } } : {}),
    };
  });
}

export function form1095ARecordKey(record: Form1095ADraft): string {
  const months = [...(record.months ?? [])]
    .sort((a, b) => a.month - b.month)
    .map((m) => [m.month, m.enrollmentPremiumsCents, m.slcspCents, m.aptcCents]);
  const annual = record.annual ? [record.annual.enrollmentPremiumsCents, record.annual.slcspCents, record.annual.aptcCents] : null;
  return JSON.stringify([
    norm1095A(record.marketplaceIdentifier),
    norm1095A(record.policyNumber),
    norm1095A(record.recipientName),
    record.accountLast4?.trim().toUpperCase() ?? null,
    record.ownerHint ?? null,
    record.corrected === true,
    months,
    annual,
  ]);
}

function prepareCorrectedSupersession(records: readonly Form1095ADraft[], existingCount: number): Form1095ADraft[] {
  const incomingCorrectedScopes = records
    .slice(existingCount)
    .filter((record) => isCorrectedDraftRecord(record))
    .map(scopeOf1095A);
  if (incomingCorrectedScopes.length === 0) return [...records];
  return records.map((record, index) => {
    if (index >= existingCount || !isCorrectedDraftRecord(record)) return record;
    const priorScope = scopeOf1095A(record);
    if (!incomingCorrectedScopes.some((incomingScope) => scopesStronglyMatch(priorScope, incomingScope))) return record;
    const { corrected: _priorCorrected, ...supersedeable } = record;
    return supersedeable;
  });
}

export function reconcilePatchedForm1095As(base: readonly Form1095A[], patched: readonly Form1095A[]): Form1095A[] {
  if (patched.length <= 1 || !patched.some((record) => isCorrectedDraftRecord(record))) return [...patched];
  const baseById = new Map(base.map((record) => [record.id, form1095ARecordKey(record)] as const));
  const unchanged: Form1095A[] = [];
  const touched: Form1095A[] = [];
  for (const record of patched) {
    if (baseById.get(record.id) === form1095ARecordKey(record)) unchanged.push(record);
    else touched.push(record);
  }
  const ordered = touched.length > 0 ? [...unchanged, ...touched] : [...patched];
  const existingCount = touched.length > 0 ? unchanged.length : 0;
  const prepared = prepareCorrectedSupersession(ordered, existingCount);
  const reconciled = reconcileCrossBatchKind({ kind: "form1095As", existingCount, merged: prepared });
  const keptIds = new Set(reconciled.records.map((record) => record.id));
  return patched.filter((record) => keptIds.has(record.id));
}

function applyDerivedCoverageToForm8962(
  base: Form8962DraftInput | undefined,
  incoming: Form8962DraftInput | undefined,
  coverage: Form8962Coverage,
): Form8962DraftInput {
  const template = base ?? incoming;
  const {
    months: _months,
    annual: _annual,
    ...preserved
  } = template ?? {
    familySize: 1,
    region: "contiguous" as const,
    dependentModifiedAgiCents: 0,
    mfsDomesticAbuseOrAbandonmentException: false,
  };
  return { ...preserved, ...coverage };
}

interface Form1095ADraftMergeResult {
  form1095As: TaxReturnInputDraft["form1095As"];
  form8962: Form8962DraftInput | undefined;
  sources: Partial<Record<number, PdfSource>> | undefined;
  added: number;
  skipped: number;
  changed: boolean;
  warnings: IngestPipelineResult["importWarnings"];
}

export function mergeDraftForm1095AsAndForm8962(args: {
  baseForm1095As: readonly Form1095ADraft[] | undefined;
  incomingForm1095As: readonly Form1095ADraft[] | undefined;
  baseForm8962: Form8962DraftInput | undefined;
  incomingForm8962: Form8962DraftInput | undefined;
  distinctFiles: boolean;
  existingSources?: Partial<Record<number, PdfSource>>;
  incomingSources?: Partial<Record<number, PdfSource>>;
  remap?: (source: PdfSource) => PdfSource;
}): Form1095ADraftMergeResult {
  const { baseForm1095As, incomingForm1095As, baseForm8962, incomingForm8962, distinctFiles, existingSources, incomingSources, remap } =
    args;
  const warnings: IngestPipelineResult["importWarnings"] = [];
  const warn = (message: string) => warnings.push({ filename: "Form 1095-A", message });
  const incomingList = incomingForm1095As ?? [];

  if (incomingList.length === 0) {
    const form8962 = mergeForm8962(baseForm8962, incomingForm8962, warn, distinctFiles);
    return {
      form1095As: baseForm1095As !== undefined ? [...baseForm1095As] : undefined,
      form8962,
      sources: existingSources,
      added: 0,
      skipped: 0,
      changed: form8962 !== baseForm8962,
      warnings,
    };
  }

  const basePopulated = isForm8962CoveragePopulated(baseForm8962);
  const retained = hasRetainedForm1095As(baseForm8962, baseForm1095As);
  const existing = retained ? (baseForm1095As ?? []) : [];
  if (basePopulated && existing.length === 0) {
    if (incomingList.some((record) => isCorrectedDraftRecord(record))) {
      warn(LEGACY_CORRECTED_1095A_WARNING);
      return { form1095As: undefined, form8962: baseForm8962, sources: existingSources, added: 0, skipped: 0, changed: false, warnings };
    }
    const fallbackIncoming =
      incomingForm8962 ??
      (() => {
        const cov = deriveForm8962Coverage(incomingList, warn);
        return cov ? applyDerivedCoverageToForm8962(undefined, undefined, cov) : undefined;
      })();
    const form8962 = mergeForm8962(baseForm8962, fallbackIncoming, warn, distinctFiles);
    return {
      form1095As: undefined,
      form8962,
      sources: existingSources,
      added: 0,
      skipped: 0,
      changed: form8962 !== baseForm8962,
      warnings,
    };
  }

  const merged = mergeRecordsWithUniqueIds(existing, incomingList, form1095ARecordKey, {
    fallbackPrefix: "1095a",
    existingSources,
    incomingSources,
    remap,
  });
  const preparedRecords = prepareCorrectedSupersession(merged.records, existing.length);
  const reconciled = reconcileCrossBatchKind({
    kind: "form1095As",
    existingCount: existing.length,
    merged: preparedRecords,
    sources: merged.sources,
    keptIncoming: merged.keptIncoming,
  });
  warnings.push(...reconciled.warnings);
  const recordsChanged = reconciled.added > 0 || reconciled.supersededExisting.length > 0;
  if (!recordsChanged) {
    return {
      form1095As: baseForm1095As !== undefined ? [...baseForm1095As] : undefined,
      form8962: baseForm8962,
      sources: reconciled.sources,
      added: 0,
      skipped: merged.skipped,
      changed: false,
      warnings,
    };
  }
  const emitCoverageWarnings = existing.length > 0 || reconciled.supersededIncoming.length > 0 || incomingForm8962 === undefined;
  const coverage = deriveForm8962Coverage(reconciled.records, emitCoverageWarnings ? warn : () => undefined, {
    crossBatch: existing.length > 0,
  });
  const form8962 = coverage ? applyDerivedCoverageToForm8962(baseForm8962, incomingForm8962, coverage) : baseForm8962;
  return {
    form1095As: reconciled.records,
    form8962,
    sources: reconciled.sources,
    added: reconciled.added,
    skipped: merged.skipped,
    changed: true,
    warnings,
  };
}
