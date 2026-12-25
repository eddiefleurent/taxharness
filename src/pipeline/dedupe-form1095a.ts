import type { Form8962Month } from "../tax/core/form-8962.js";
import { sumSafeCents } from "../tax/core/money.js";
import type { Form1095A, TaxReturnInputDraft } from "../tax/core/schemas.js";
import { type Form8962DraftInput, mergeForm8962 } from "../tax/index.js";
import { mergeRecordsWithUniqueIds } from "./dedupe-record-merge.js";
import { isCorrectedDraftRecord, normalizePersistedAccountLast4, reconcileCrossBatchKind } from "./draft-lifecycle-merge.js";
import type { RecordLifecycles } from "./statement-lifecycle.js";
import type { IngestPipelineResult, Native1095A, PdfSource } from "./types.js";

type Form1095ADraft = NonNullable<TaxReturnInputDraft["form1095As"]>[number];

type Form1095ACoverageSource = { months?: ReadonlyArray<{ month: number } & Form8962Month>; annual?: Form8962Month };

type Form8962Coverage = { months: Form8962Month[] } | { annual: Form8962Month };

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

function ownerHintFromLifecycle(raw: string | null | undefined): Form1095A["ownerHint"] {
  return raw === "primary" || raw === "spouse" || raw === "joint" ? raw : undefined;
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
    const ownerHint = ownerHintFromLifecycle(meta?.ownerHint);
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

function form1095ARecordKey(record: Form1095ADraft): string {
  const months = [...(record.months ?? [])]
    .sort((a, b) => a.month - b.month)
    .map((m) => [m.month, m.enrollmentPremiumsCents, m.slcspCents, m.aptcCents]);
  const annual = record.annual ? [record.annual.enrollmentPremiumsCents, record.annual.slcspCents, record.annual.aptcCents] : null;
  return JSON.stringify([
    norm1095A(record.marketplaceIdentifier),
    norm1095A(record.policyNumber),
    norm1095A(record.recipientName),
    record.accountLast4?.trim() ?? null,
    record.corrected === true,
    months,
    annual,
  ]);
}

export function deriveForm8962Coverage(
  forms: readonly Form1095ACoverageSource[],
  warn: (message: string) => void,
  options?: { crossBatch?: boolean },
): Form8962Coverage | undefined {
  if (forms.length === 0) return undefined;
  const monthly = forms.filter((form) => (form.months?.length ?? 0) > 0);
  const annualOnly = forms.filter((form) => (form.months?.length ?? 0) === 0 && form.annual);
  for (const form of monthly) {
    const annual = form.annual;
    if (!annual) continue;
    const rows = form.months ?? [];
    const sums = {
      enrollmentPremiumsCents: sumSafeCents(rows.map((m) => m.enrollmentPremiumsCents)),
      slcspCents: sumSafeCents(rows.map((m) => m.slcspCents)),
      aptcCents: sumSafeCents(rows.map((m) => m.aptcCents)),
    };
    if (
      sums.enrollmentPremiumsCents !== annual.enrollmentPremiumsCents ||
      sums.slcspCents !== annual.slcspCents ||
      sums.aptcCents !== annual.aptcCents
    ) {
      warn(
        "A Form 1095-A monthly rows do not add up to its printed Annual Totals row. The monthly rows were used; verify each month against the form before filing.",
      );
    }
  }
  if (monthly.length > 0) {
    const months = new Map<number, Form8962Month[]>();
    for (const form of monthly) {
      for (const { month, ...amounts } of form.months ?? []) months.set(month, [...(months.get(month) ?? []), amounts]);
    }
    if (annualOnly.length > 0) {
      warn(
        "Some Form 1095-A records printed only annual totals and were not added because other records have monthly rows. Enter those amounts by month.",
      );
    }
    const overlappingMonths: number[] = [];
    const calendarMonths: Form8962Month[] = [];
    for (let month = 1; month <= 12; month += 1) {
      const rows = months.get(month) ?? [];
      if (rows.length > 1) overlappingMonths.push(month);
      calendarMonths.push({
        enrollmentPremiumsCents: sumSafeCents(rows.map((r) => r.enrollmentPremiumsCents)),
        slcspCents: rows.find((r) => r.slcspCents > 0)?.slcspCents ?? 0,
        aptcCents: sumSafeCents(rows.map((r) => r.aptcCents)),
      });
    }
    if (overlappingMonths.length > 0) {
      warn(
        options?.crossBatch
          ? `Form 1095-A policies overlap in month(s) ${overlappingMonths.join(", ")}. Added columns A and C and used one column B benchmark. Verify the SLCSP, especially for different states or marriage, and check for corrected or shared policies before filing.`
          : "Multiple Form 1095-A policies overlapped in at least one month. One Column B (SLCSP) amount was used per month. Verify the benchmark for different states or marriage per IRS Form 8962 instructions before filing.",
      );
    }
    return { months: calendarMonths };
  }
  const annuals = annualOnly.flatMap((form) => (form.annual ? [form.annual] : []));
  if (annuals.length === 0) return undefined;
  if (annuals.length > 1) {
    warn("Used one annual Column B (SLCSP) amount. Verify coverage months and the applicable benchmark before filing.");
  }
  return {
    annual: {
      enrollmentPremiumsCents: sumSafeCents(annuals.map((a) => a.enrollmentPremiumsCents)),
      slcspCents: annuals.find((a) => a.slcspCents > 0)?.slcspCents ?? 0,
      aptcCents: sumSafeCents(annuals.map((a) => a.aptcCents)),
    },
  };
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
  const existing = baseForm1095As ?? [];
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
  const reconciled = reconcileCrossBatchKind({
    kind: "form1095As",
    existingCount: existing.length,
    merged: merged.records,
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
  const coverage = deriveForm8962Coverage(reconciled.records, warn, { crossBatch: true });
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
