import { sanitizeSchemaIssues, TAX_BEARING_PAGE_KINDS } from "../../ai/index.js";
import { mergeLineageAncestors } from "../../pipeline/copy-supersession.js";
import type { NativeRecordSinks } from "../../pipeline/ingest-records.js";
import type { RecordMergeLineage } from "../../pipeline/types.js";
import { FilingStatusSchema, StateCodeSchema, TAX_YEARS, type TaxReturnInput, TaxReturnInputSchema } from "../../tax/core/schemas.js";
import { collectCallerLabels, createDiagnosticSanitizer } from "../core/sanitize.js";
import { PERSISTED_SUBMIT_WARNING_CODES } from "../workspace/extraction-review.js";
import { COUNTED_SUBMIT_KEYS } from "./definition.js";
import { pathDigestFor } from "./digests.js";
import { isPaginatedPage, paginatedTaxYear } from "./pages.js";
import { type DocState, type Finding, isRecord } from "./records.js";

export function buildMergedTargetMap(keptObjects: ReadonlySet<object>, mergeLineage?: RecordMergeLineage): Map<object, object> {
  const targetOf = new Map<object, object>();
  if (!mergeLineage) return targetOf;
  for (const kept of keptObjects) {
    if (!mergeLineage.has(kept)) continue;
    for (const ancestor of mergeLineageAncestors(kept, mergeLineage)) targetOf.set(ancestor, kept);
  }
  return targetOf;
}

export function resolveAppliedRecords(
  records: readonly object[],
  keptObjects: ReadonlySet<object>,
  excluded: ReadonlySet<object>,
  targetOf: ReadonlyMap<object, object>,
): Set<object> {
  const applied = new Set<object>();
  for (const record of records) {
    const resolved = targetOf.get(record) ?? record;
    if (keptObjects.has(resolved) && !excluded.has(resolved) && !excluded.has(record)) applied.add(resolved);
  }
  return applied;
}

export function parseSubmittedDraftBaseline(
  args: Record<string, unknown>,
  draftRaw: Record<string, unknown>,
  pages: unknown[],
):
  | { ok: true; taxYear: number; draft: TaxReturnInput; filingStatus: TaxReturnInput["filingStatus"]; scheduleCOwner: "primary" | "spouse" }
  | { ok: false; payload: Record<string, unknown> } {
  const taxYearArg = TAX_YEARS.find((year) => year === args.taxYear);
  if (args.taxYear !== undefined && taxYearArg === undefined)
    return { ok: false, payload: { error: "Invalid taxYear: unsupported tax year." } };
  const filingParsed = args.filingStatus !== undefined ? FilingStatusSchema.safeParse(args.filingStatus) : undefined;
  if (filingParsed && !filingParsed.success) return { ok: false, payload: { error: "Invalid filingStatus." } };
  const stateParsed = args.state !== undefined ? StateCodeSchema.safeParse(args.state) : undefined;
  if (stateParsed && !stateParsed.success) return { ok: false, payload: { error: "Invalid state." } };
  if (args.workspace !== undefined) {
    if (taxYearArg !== undefined && typeof draftRaw.taxYear === "number" && taxYearArg !== draftRaw.taxYear) {
      return {
        ok: false,
        payload: {
          error: `taxYear (${taxYearArg}) does not match workspace taxYear (${draftRaw.taxYear}). Use taxharness_workspace_patch to change workspace return metadata.`,
        },
      };
    }
    if (filingParsed?.success && typeof draftRaw.filingStatus === "string" && filingParsed.data !== draftRaw.filingStatus) {
      return {
        ok: false,
        payload: {
          error: `filingStatus (${filingParsed.data}) does not match workspace filingStatus (${draftRaw.filingStatus}). Use taxharness_workspace_patch to change workspace return metadata.`,
        },
      };
    }
    if (stateParsed?.success && typeof draftRaw.state === "string" && stateParsed.data !== draftRaw.state) {
      return {
        ok: false,
        payload: {
          error: `state (${stateParsed.data}) does not match workspace state (${draftRaw.state}). Use taxharness_workspace_patch to change workspace return metadata.`,
        },
      };
    }
  }
  const taxYear = taxYearArg ?? (typeof draftRaw.taxYear === "number" ? draftRaw.taxYear : undefined) ?? paginatedTaxYear(pages) ?? 2025;
  const requestedStatus = filingParsed?.success
    ? filingParsed.data
    : typeof draftRaw.filingStatus === "string"
      ? draftRaw.filingStatus
      : "mfj";
  const homeState = stateParsed?.success ? stateParsed.data : typeof draftRaw.state === "string" ? draftRaw.state : "none";
  const draftParse = TaxReturnInputSchema.safeParse({ ...draftRaw, taxYear, filingStatus: requestedStatus, state: homeState });
  if (!draftParse.success) {
    return {
      ok: false,
      payload: { error: "Invalid draft: TaxReturnInput validation failed.", issues: sanitizeSchemaIssues(draftParse.error, 10) },
    };
  }
  const draft = draftParse.data;
  return { ok: true, taxYear, draft, filingStatus: draft.filingStatus, scheduleCOwner: draft.scheduleCOwner ?? "primary" };
}

export function maybeAddEmptyReadFinding(
  rawDoc: Record<string, unknown>,
  state: DocState,
  arrays: Partial<Record<string, unknown[]>>,
  hasEduOrPrior: boolean,
  addFinding: (f: Finding) => void,
): void {
  if (
    !state.page?.capitalLots?.length &&
    !state.page?.form1099BSummaries?.length &&
    state.extracted.length === 0 &&
    !hasEduOrPrior &&
    (TAX_BEARING_PAGE_KINDS.has(rawDoc.pageKind) || Object.values(arrays).some((rows) => (rows?.length ?? 0) > 0)) &&
    state.findings.length === 0
  ) {
    addFinding({
      code: "empty_read",
      message: "No records could be imported from this document; verify the extraction before filing.",
      pathDigest: state.pathDigest,
    });
  }
}

export function computeDeduplicatedCount(args: {
  draft: TaxReturnInput;
  newSinks: NativeRecordSinks;
  mergedRecords: Pick<TaxReturnInput, (typeof COUNTED_SUBMIT_KEYS)[number]>;
  newLotsCount: number;
  afterLotsCount: number;
  afterIsoCount: number;
  specialDeduplicatedCount?: number;
}): number {
  const isoBefore = (args.draft.isoExercises?.length ?? 0) + args.newSinks.form3921s.length;
  const extraBefore = args.draft.capitalLots.length + args.newLotsCount + isoBefore;
  const beforeCount = COUNTED_SUBMIT_KEYS.reduce((n, k) => n + args.draft[k].length + args.newSinks[k].length, 0) + extraBefore;
  const afterExtra = args.afterLotsCount + args.afterIsoCount;
  const afterCount = COUNTED_SUBMIT_KEYS.reduce((n, k) => n + args.mergedRecords[k].length, 0) + afterExtra;
  return Math.max(0, beforeCount - afterCount) + (args.specialDeduplicatedCount ?? 0);
}

export function summarizeSubmittedDocs(args: {
  pages: readonly unknown[];
  docStates: readonly DocState[];
  keptObjects: ReadonlySet<object>;
  excluded: ReadonlySet<object>;
  assemblyAppliedByDoc: readonly boolean[];
  assemblyAppliedCount: number;
  replayedDocByIndex: readonly boolean[];
  provenanceTrackedDocs: ReadonlySet<number>;
  priorLegacyDigests: ReadonlySet<string>;
  mergeLineage?: RecordMergeLineage;
}) {
  const targetOf = buildMergedTargetMap(args.keptObjects, args.mergeLineage);
  const globalApplied = new Set<object>();
  let appliedCount = args.assemblyAppliedCount;
  const newlyAppliedDigests: string[] = [];
  const seenNewDigests = new Set<string>();
  const documents = args.docStates.map((state, index) => {
    const docApplied = resolveAppliedRecords(state.extracted, args.keptObjects, args.excluded, targetOf);
    for (const target of docApplied) {
      if (!globalApplied.has(target)) {
        globalApplied.add(target);
        appliedCount += 1;
      }
    }
    const applied = docApplied.size;
    const assemblyApplied = args.assemblyAppliedByDoc[index] ? 1 : 0;
    const isReplayedDoc =
      Boolean(args.replayedDocByIndex[index]) ||
      (state.pathDigest !== null &&
        !args.provenanceTrackedDocs.has(index) &&
        args.priorLegacyDigests.has(state.pathDigest) &&
        Object.keys(state.counts).length > 0);
    if (
      applied + assemblyApplied > 0 &&
      state.pathDigest !== null &&
      !args.provenanceTrackedDocs.has(index) &&
      !args.priorLegacyDigests.has(state.pathDigest) &&
      !seenNewDigests.has(state.pathDigest)
    ) {
      seenNewDigests.add(state.pathDigest);
      newlyAppliedDigests.push(state.pathDigest);
    }
    const status =
      state.findings.length > 0
        ? "needs_review"
        : state.duplicatePage || (applied === 0 && assemblyApplied === 0 && (state.extracted.length > 0 || isReplayedDoc))
          ? "duplicate"
          : applied + assemblyApplied > 0
            ? "applied"
            : "empty";
    return {
      pathDigest: state.pathDigest,
      status,
      recordCounts: state.counts,
      ...(state.pageNumber !== undefined ? { pageNumber: state.pageNumber } : {}),
    };
  });
  return { appliedCount, newlyAppliedDigests, documents };
}

export function sanitizeSubmittedDiagnostics(
  sources: readonly unknown[],
  findings: readonly Finding[],
  warnings: readonly Finding[],
  pages: readonly unknown[] = [],
  docStates: readonly DocState[] = [],
): { needsReview: Finding[]; warnings: Finding[] } {
  const labelSet = new Set<string>();
  for (const source of sources) collectCallerLabels(source, labelSet);
  const sanitize = createDiagnosticSanitizer([...labelSet]);
  const withoutTins = createDiagnosticSanitizer([]);
  const documentIds = new Map<Finding, string>();
  for (const [index, state] of docStates.entries()) {
    const page = pages[index];
    if (!isRecord(page) || typeof page.documentId !== "string") continue;
    const documentId = isPaginatedPage(page) ? page.documentId : withoutTins(page.documentId);
    for (const finding of state.findings) documentIds.set(finding, documentId);
  }
  const redact = (items: readonly Finding[]) =>
    items.map((item) => {
      const documentId = documentIds.get(item);
      const issues = item.issues?.map((issue) => ({ ...issue, message: sanitize(issue.message) }));
      return { ...item, message: sanitize(item.message), ...(issues ? { issues } : {}), ...(documentId ? { documentId } : {}) };
    });
  return { needsReview: redact(findings), warnings: redact(warnings) };
}

export function pushIsoMergeWarnings(
  iso: { warnings: readonly { message: string }[]; lifecycleWarnings: readonly { message: string }[] },
  warningsList: Finding[],
): void {
  const lifecycle = new Set(iso.lifecycleWarnings);
  for (const w of iso.warnings) {
    warningsList.push({ code: lifecycle.has(w) ? "statement_lifecycle" : "iso_bargain_element_conflict", message: w.message });
  }
}

function legacyDocumentDigest(rawDoc: unknown): string | null {
  if (typeof rawDoc !== "object" || rawDoc === null || !("documentId" in rawDoc)) return null;
  const sourcePath = "sourcePath" in rawDoc ? rawDoc.sourcePath : undefined;
  if (typeof sourcePath === "string" && sourcePath.length > 0) return null;
  return pathDigestFor(rawDoc.documentId);
}

function digestCounts(items: readonly { pathDigest: string | null }[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    if (item.pathDigest) counts.set(item.pathDigest, (counts.get(item.pathDigest) ?? 0) + 1);
  }
  return counts;
}

export function resolutionDocuments(
  pages: readonly unknown[],
  states: readonly { pageNumber?: number; explicitPageNumber?: number }[],
  documents: readonly { status: string; pathDigest: string | null; pageNumber?: number }[],
) {
  const counts = digestCounts(documents);
  return documents.map((doc, index) => {
    const state = states[index];
    const legacy = doc.pathDigest ? legacyDocumentDigest(pages[index]) : null;
    const syntheticPage =
      state !== undefined &&
      state.explicitPageNumber === undefined &&
      doc.pageNumber !== undefined &&
      doc.pathDigest !== null &&
      counts.get(doc.pathDigest) === 1;
    return {
      ...doc,
      ...(syntheticPage ? { syntheticPage: true } : {}),
      ...(legacy && legacy !== doc.pathDigest ? { alternatePathDigests: [legacy] } : {}),
    };
  });
}

export function persistedSubmitReviewFindings(
  needsReview: readonly Finding[],
  warnings: readonly Finding[],
  docStates: readonly DocState[] = [],
) {
  const persistedWarnings = warnings.filter((warning) => PERSISTED_SUBMIT_WARNING_CODES.has(warning.code));
  const counts = digestCounts(docStates);
  const syntheticPages = new Set(
    docStates.flatMap((state) =>
      state.pathDigest && counts.get(state.pathDigest) === 1 && state.explicitPageNumber === undefined && state.pageNumber !== undefined
        ? [`${state.pathDigest}:${state.pageNumber}`]
        : [],
    ),
  );
  return [...needsReview, ...persistedWarnings].map(({ code, message, pathDigest, pageNumber }) => ({
    code,
    message,
    pathDigest: pathDigest ?? null,
    ...(pageNumber !== undefined ? { pageNumber } : {}),
    ...(pathDigest && pageNumber !== undefined && syntheticPages.has(`${pathDigest}:${pageNumber}`) ? { syntheticPage: true } : {}),
  }));
}

export function checkDocumentTaxYearMismatch(
  rawDoc: Record<string, unknown>,
  arrays: Partial<Record<string, unknown[]>>,
  state: DocState,
  taxYear: number,
  addFinding: (f: Finding) => void,
): boolean {
  if (typeof rawDoc.taxYear !== "number" || rawDoc.taxYear === taxYear) return false;
  if (!isRecord(rawDoc.priorYearForm1040)) {
    addFinding({
      code: "tax_year_mismatch",
      message: `Document tax year (${rawDoc.taxYear}) does not match return tax year (${taxYear}) and was not imported.`,
      pathDigest: state.pathDigest,
    });
    return true;
  }
  if (Object.values(arrays).some((rows) => (rows?.length ?? 0) > 0)) {
    addFinding({
      code: "tax_year_mismatch",
      message: `Document tax year (${rawDoc.taxYear}) does not match return tax year (${taxYear}); non-prior records were not imported.`,
      pathDigest: state.pathDigest,
    });
    for (const key of Object.keys(arrays)) delete arrays[key];
  }
  return false;
}
