import { createHmac, randomBytes } from "node:crypto";
import { FORM_1099_Q_UNCONFIRMED_REVIEW_WARNING, form1099QNeedsReview, sanitizeSchemaIssues } from "../../ai/index.js";
import type { CopySupersessionWork } from "../../pipeline/copy-supersession.js";
import { hasRetainedForm1095As } from "../../pipeline/dedupe-form1095a.js";
import { createNativeRecordSinks } from "../../pipeline/ingest-records.js";
import { assembleEducationHealth, type NativeEducationHealth } from "../../pipeline/native-pdf/native-education-health.js";
import { isNativePriorYear1040Candidate } from "../../pipeline/native-pdf/native-prior-return.js";
import type { NativeSpecialForms } from "../../pipeline/native-pdf/native-special-forms.js";
import { assemblePostExtractionRecords, createNativeAssemblyMeta } from "../../pipeline/post-extract-assembly.js";
import { mergeDraftIso } from "../../pipeline/return-merge.js";
import { maskAccountIds } from "../../redaction/index.js";
import { type TaxReturnInput, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../tax/core/schemas.js";
import type { PriorYearReturnSummary } from "../../tax/prior-return-summary.js";
import {
  carryForwardProvenance,
  computeContentHash,
  emptyPriorProvenance,
  isForm8962Populated,
  mergeSubmittedProvenance,
  trackDocProvenanceHashes,
} from "../../workspace/submitted-provenance.js";
import type { McpToolCallResult } from "../core/protocol.js";
import { EXTRACTION_REVIEW_CODE } from "../core/review-queue.js";
import { validateStdioToolArgs } from "../io/stdio-envelope.js";
import { commitWorkspaceRevision, inputAfterEdit, loadWorkspaceBaseline, type SidecarUpdater } from "../workspace/binding.js";
import { stripReviewedWarning, unrecordedExtractionReviews, withExtractionReviewEntries } from "../workspace/extraction-review.js";
import { withPriorSummary } from "../workspace/sidecar.js";
import {
  applyGlobalAssemblies,
  applyMergedPriors,
  type EduContribution,
  loadPriorProvenance,
  mergeReconciledWithDraft,
  mergeSubmittedPathDigests,
} from "./assembly.js";
import { mergeSubmittedLots } from "./capital.js";
import { checkEngineBoxes, reconcileSubmittedPages } from "./crossfoot.js";
import { LOCAL_SUBMIT_EXTRACTION_TOOL } from "./definition.js";
import { appendValidatedNativeRow, processNativeArrays, resolveSubmittedPriors } from "./native.js";
import { attributeEngineRow, parseSubmitOwnerHints, reportOwnerConflict, reportUncertainOwners } from "./owner.js";
import { createSubmittedPageRegistry, paginatedStatementError, unknownDocumentKeysError, validatePaginatedPage } from "./pages.js";
import { type DocState, engineRecord, type Finding, isNativeRow, isRecord, NATIVE_ONLY_KEYS, rowsForDocument } from "./records.js";
import type { EngineSpecialForms, SpecialContrib } from "./special.js";
import {
  checkDocumentTaxYearMismatch,
  computeDeduplicatedCount,
  maybeAddEmptyReadFinding,
  parseSubmittedDraftBaseline,
  persistedSubmitReviewFindings,
  pushIsoMergeWarnings,
  sanitizeSubmittedDiagnostics,
  summarizeSubmittedDocs,
} from "./summary.js";

export { LOCAL_SUBMIT_EXTRACTION_TOOL };

function localResult(payload: Record<string, unknown>, isError = false): McpToolCallResult {
  const text = JSON.stringify(payload);
  return isError ? { content: [{ type: "text", text }], isError: true } : { content: [{ type: "text", text }], structuredContent: payload };
}
const EPHEMERAL_PATH_DIGEST_KEY = randomBytes(32);

export function pathDigestFor(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  const secret = process.env.TAXHARNESS_PATH_DIGEST_SECRET?.trim();
  const key: string | Buffer = secret && secret.length > 0 ? secret : EPHEMERAL_PATH_DIGEST_KEY;
  return createHmac("sha256", key).update(`taxharness-path\0${raw}`).digest("hex");
}

export const contentHashFor = computeContentHash;

export async function dispatchLocalSubmitExtraction(
  rawArgs: unknown,
  options: { root?: string; now?: () => string; maxResultBytes?: number; work?: CopySupersessionWork } = {},
): Promise<McpToolCallResult> {
  if (!isRecord(rawArgs)) return localResult({ error: "Invalid params: expected object." }, true);
  const envelope = validateStdioToolArgs(LOCAL_SUBMIT_EXTRACTION_TOOL, rawArgs);
  if (!envelope.ok) return envelope.result;
  const args = envelope.args;
  if (!Array.isArray(args.documents)) return localResult({ error: "Invalid documents: expected an array." }, true);
  if (args.documents.length > 200) return localResult({ error: "Invalid documents: too many documents." }, true);
  for (const [docIndex, rawDoc] of args.documents.entries()) {
    if (!isRecord(rawDoc)) continue;
    const keyError = unknownDocumentKeysError(rawDoc, docIndex);
    if (keyError) return localResult({ error: keyError }, true);
  }
  const pageError = paginatedStatementError(args.documents);
  if (pageError) return localResult({ error: pageError }, true);
  if (args.draft !== undefined && !isRecord(args.draft)) return localResult({ error: "Invalid draft: expected an object." }, true);
  if (args.includeInput !== undefined && typeof args.includeInput !== "boolean")
    return localResult({ error: "Invalid includeInput: expected a boolean." }, true);
  const ownerHintsResult = parseSubmitOwnerHints(args);
  if (!ownerHintsResult.ok) return localResult({ error: ownerHintsResult.error }, true);
  const ws = loadWorkspaceBaseline(args, "draft", options.root);
  if (!ws.ok) return localResult({ error: ws.error, ...(ws.extra ?? {}) }, true);
  const priorProvResult = ws.loaded
    ? loadPriorProvenance(ws.loaded.ref, ws.loaded.record)
    : { ok: true as const, provenance: emptyPriorProvenance() };
  if (!priorProvResult.ok) return localResult({ error: priorProvResult.error }, true);
  const priorProvenance = priorProvResult.provenance;
  const draftRaw: Record<string, unknown> = ws.loaded ? ws.loaded.record.input : isRecord(args.draft) ? args.draft : {};
  const pages: unknown[] = args.documents;
  const baseline = parseSubmittedDraftBaseline(args, draftRaw, pages);
  if (!baseline.ok) return localResult(baseline.payload, true);
  const { taxYear, draft, filingStatus, scheduleCOwner } = baseline;
  const newSinks = createNativeRecordSinks();
  const assemblyMeta = createNativeAssemblyMeta();
  const docNumbers = new Map<string, number>();
  const newLots: TaxReturnInput["capitalLots"] = [];
  const eduPages: NativeEducationHealth[] = [];
  const specialPages: NativeSpecialForms[] = [];
  const engineSpecial: EngineSpecialForms = { form1099Ltcs: [], form1099Cs: [], scheduleK1s: [] };
  const priors: PriorYearReturnSummary[] = [];
  const docStates: DocState[] = [];
  const eduContrib: EduContribution[] = [];
  const specialContrib: SpecialContrib[] = [];
  const skippedForm1095As = new Set<object>();
  const form8962Populated = isForm8962Populated(draft);
  const warningsList: Finding[] = [];
  const reservePage = createSubmittedPageRegistry();
  let totalRows = 0;

  for (const [docIndex, rawDoc] of pages.entries()) {
    const state: DocState = { pathDigest: null, extracted: [], counts: {}, findings: [] };
    docStates.push(state);
    const f1098Before = newSinks.form1098s.length;
    const addFinding = (f: Finding) => state.findings.push(f);
    if (!isRecord(rawDoc)) {
      addFinding({ code: "invalid_document", message: "Document entry must be an object and was skipped." });
      continue;
    }
    const explicitPage =
      typeof rawDoc.pageNumber === "number" && Number.isSafeInteger(rawDoc.pageNumber) && rawDoc.pageNumber > 0
        ? rawDoc.pageNumber
        : undefined;
    state.pageNumber = explicitPage ?? docIndex + 1;
    state.explicitPageNumber = explicitPage;
    state.pathDigest = pathDigestFor(rawDoc.sourcePath) ?? pathDigestFor(rawDoc.documentId);
    const docId = state.pathDigest ?? `single:${docIndex}`;
    const documentNumber = docNumbers.get(docId) ?? docNumbers.size + 1;
    docNumbers.set(docId, documentNumber);
    if (!reservePage(state, rawDoc, explicitPage)) continue;
    if (
      (rawDoc.legibility !== undefined && rawDoc.legibility !== "clear") ||
      (Array.isArray(rawDoc.uncertainFields) && rawDoc.uncertainFields.length > 0)
    ) {
      addFinding({
        code: "legibility",
        message: "Verify the extracted values against the source page because the page or individual fields were marked unclear.",
        pathDigest: state.pathDigest,
      });
    }
    const arrays = rowsForDocument(rawDoc, state, addFinding);
    const pageError = validatePaginatedPage(
      rawDoc,
      state,
      taxYear,
      Object.values(arrays).some((rows) => rows?.length),
    );
    if (pageError) return localResult({ error: pageError, pageNumber: state.pageNumber }, true);
    if (checkDocumentTaxYearMismatch(rawDoc, arrays, state, taxYear, addFinding)) continue;
    const engineMeta = { assembly: assemblyMeta, documentNumber, docId, scheduleCOwner };
    const nativeArrays: Record<string, unknown[]> = {};
    for (const [key, rows] of Object.entries(arrays)) {
      if (!rows) continue;
      totalRows += rows.length;
      if (totalRows > 10_000) return localResult({ error: "Invalid documents: too many records." }, true);
      rows.forEach((rawRow, rowIndex) => {
        if (!isRecord(rawRow)) {
          addFinding({
            code: "schema_validation",
            message: "Record must be an object and was not imported.",
            path: `${key}[${rowIndex}]`,
            pathDigest: state.pathDigest,
          });
          return;
        }
        if (NATIVE_ONLY_KEYS.has(key) || isNativeRow(rawRow)) {
          appendValidatedNativeRow(key, rawRow, rowIndex, state, nativeArrays, addFinding);
        } else {
          checkEngineBoxes(key, rawRow, rowIndex, state, taxYear);
          const form1099QCount = newSinks.form1099Qs.length;
          const { row, notice, conflict } = attributeEngineRow(key, rawRow, rowIndex, ownerHintsResult.ownerHints, filingStatus);
          const stored = engineRecord(key, row, docIndex, rowIndex, state, newSinks, newLots, undefined, engineMeta, engineSpecial);
          if (stored && notice) reportUncertainOwners(state, [notice], warningsList);
          if (stored && conflict) reportOwnerConflict(state, conflict, warningsList);
          for (const record of newSinks.form1099Qs.slice(form1099QCount))
            if (form1099QNeedsReview(record)) warningsList.push({ code: "form_1099_q", message: FORM_1099_Q_UNCONFIRMED_REVIEW_WARNING });
        }
      });
    }
    const eduBefore = eduPages.length;
    const specialBefore = specialPages.length;
    if (Object.keys(nativeArrays).length > 0 || isRecord(rawDoc.priorYearForm1040)) {
      processNativeArrays({
        nativeArrays,
        rawDoc,
        taxYear,
        filingStatus,
        ownerHints: ownerHintsResult.ownerHints,
        scheduleCOwner,
        docIndex,
        documentNumber,
        docId,
        state,
        sinks: newSinks,
        meta: assemblyMeta,
        eduPages,
        specialPages,
        warnings: warningsList,
      });
    }
    const eduPage = eduPages.length > eduBefore ? eduPages[eduPages.length - 1] : undefined;
    const specialPage = specialPages.length > specialBefore ? specialPages[specialPages.length - 1] : undefined;
    const hasPersisted1095A = hasRetainedForm1095As(draft.form8962, draft.form1095As);
    trackDocProvenanceHashes(
      state,
      newSinks.form1098s.slice(f1098Before),
      eduPage?.form1095As,
      priorProvenance,
      form8962Populated,
      skippedForm1095As,
      hasPersisted1095A,
    );
    eduContrib[docIndex] = {
      form1098T: Boolean(eduPage?.form1098Ts.length),
      form1095A: Boolean(eduPage?.form1095As.length),
      hasCorrected1095A: Boolean(eduPage?.form1095As.some((row) => row.corrected === true)),
      documentNumber,
    };
    specialContrib[docIndex] = {
      form1099Ltc: (state.counts.form1099Ltcs ?? 0) > 0,
      form1099C: (state.counts.form1099Cs ?? 0) > 0,
      scheduleK1: (state.counts.scheduleK1s ?? 0) > 0,
      ...(specialPage?.scheduleK1s?.length ? { scheduleK1Records: specialPage.scheduleK1s } : {}),
    };
    const hasSpecialContrib = Boolean(
      specialContrib[docIndex]?.form1099Ltc || specialContrib[docIndex]?.form1099C || specialContrib[docIndex]?.scheduleK1,
    );
    maybeAddEmptyReadFinding(
      rawDoc,
      state,
      arrays,
      eduPage !== undefined || specialPage !== undefined || hasSpecialContrib || isNativePriorYear1040Candidate(state.page, taxYear),
      addFinding,
    );
  }

  const yearsByDigest = { ...priorProvenance.priorYearsByDigest };
  const appliedPriorPages = new Set<number>();
  const priorError = resolveSubmittedPriors(pages, docStates, taxYear, priors, yearsByDigest, appliedPriorPages);
  if (priorError) return localResult(priorError, true);

  const allFindings = reconcileSubmittedPages(docStates, newLots, taxYear, warningsList, assemblyMeta.lifecycles);
  const assembled = assemblePostExtractionRecords({
    sinks: newSinks,
    capitalLots: newLots,
    educationHealth: eduPages,
    specialForms: specialPages,
    scheduleCOwner,
    meta: assemblyMeta,
    work: options.work,
  });
  const { reconciled } = assembled;
  const mergedRecords = mergeReconciledWithDraft(draft, reconciled, scheduleCOwner);
  const lotMerge = mergeSubmittedLots(draft.capitalLots, reconciled.capitalLots, docStates, warningsList);
  const iso = mergeDraftIso(draft, { isoBargainElementCents: assembled.isoBargainElementCents, isoExercises: reconciled.form3921s });
  const keptObjects = new Set<object>([
    ...mergedRecords.keptIncoming,
    ...iso.keptIncoming,
    ...reconciled.form3922s,
    ...reconciled.form1098s,
    ...lotMerge.keptOriginals,
  ]);
  const activeForm1095As = reconciled.form1095As.filter((row) => !skippedForm1095As.has(row));
  const education = assembleEducationHealth(
    [{ form1098Ts: reconciled.form1098Ts, form1095As: activeForm1095As }],
    filingStatus,
    draft.state,
  );
  const assembly = applyGlobalAssemblies({
    draft,
    filingStatus,
    scheduleCOwner,
    assembled,
    mergedRecords,
    lotMerge,
    activeForm1095As,
    lifecycles: assemblyMeta.lifecycles,
    education,
    docStates,
    eduContrib,
    specialContrib,
    engineSpecial,
    keptObjects,
    mergeLineage: assemblyMeta.mergeLineage,
    allFindings,
    warningsList,
    hasWorkspace: ws.loaded !== null,
    priorProvenance,
  });
  const deduplicatedCount = computeDeduplicatedCount({
    draft,
    newSinks,
    mergedRecords: mergedRecords.records,
    newLotsCount: newLots.length,
    afterLotsCount: lotMerge.lots.length,
    afterIsoCount: iso.isoExercises?.length ?? 0,
    specialDeduplicatedCount: assembly.specialDeduplicatedCount + assembled.specialFormsDuplicatesDropped,
  });
  const docSummary = summarizeSubmittedDocs({
    pages,
    docStates,
    keptObjects,
    excluded: assembly.excluded,
    assemblyAppliedByDoc: assembly.assemblyAppliedByDoc.map((applied, index) => applied || appliedPriorPages.has(index)),
    assemblyAppliedCount: assembly.assemblyAppliedCount + appliedPriorPages.size,
    replayedDocByIndex: assembly.replayedDocByIndex,
    provenanceTrackedDocs: assembly.provenanceTrackedDocs,
    priorLegacyDigests: priorProvenance.legacyPathDigests,
    mergeLineage: assemblyMeta.mergeLineage,
  });
  const { appliedCount, newlyAppliedDigests, documents: documentsOut } = docSummary;
  pushIsoMergeWarnings(iso, warningsList);
  const { form1098s: _mergedForm1098s, ...mergedCoreRecords } = mergedRecords.records;
  const merged: TaxReturnInputDraft = {
    ...draft,
    ...mergedCoreRecords,
    capitalLots: lotMerge.lots,
    ...(assembly.apply8863 && assembly.form8863 ? { form8863: assembly.form8863 } : {}),
    ...(assembly.form8962 ? { form8962: assembly.form8962 } : {}),
    ...(assembly.form1095As !== undefined ? { form1095As: assembly.form1095As.length > 0 ? assembly.form1095As : undefined } : {}),
    ...assembly.specialFields,
    ...(iso.isoBargainElementCents !== (draft.isoBargainElementCents ?? 0) ? { isoBargainElementCents: iso.isoBargainElementCents } : {}),
    ...(iso.isoExercises !== undefined && iso.isoExercises !== draft.isoExercises ? { isoExercises: iso.isoExercises } : {}),
    ...(assembly.form1098s?.length ? { form1098s: assembly.form1098s } : {}),
    ...(assembly.scheduleA ? { scheduleA: assembly.scheduleA } : {}),
  };
  const priorApplied = applyMergedPriors(merged, priors, taxYear, allFindings, warningsList);
  const mergedDraft = inputAfterEdit(draft, priorApplied.draft);
  const { needsReview, warnings } = sanitizeSubmittedDiagnostics(
    [draftRaw, pages, mergedDraft, ownerHintsResult.ownerHints],
    allFindings,
    warningsList,
    pages,
    docStates,
  );
  const finalParse = TaxReturnInputSchema.safeParse(mergedDraft);
  if (!finalParse.success) {
    const issues = sanitizeSchemaIssues(finalParse.error, 10);
    return localResult({ error: "Merged TaxReturnInput is invalid.", issues, needs_review: needsReview, warnings }, true);
  }
  const nextProvenance = ws.loaded
    ? mergeSubmittedProvenance(carryForwardProvenance(ws.loaded.record.submittedProvenance, finalParse.data), assembly.appliedProvenance)
    : undefined;
  const newReviews = ws.loaded ? unrecordedExtractionReviews(ws.loaded, persistedSubmitReviewFindings(needsReview, warnings)) : [];
  const commitInput = newReviews.length > 0 ? stripReviewedWarning(finalParse.data, EXTRACTION_REVIEW_CODE) : finalParse.data;
  const cleanAppliedDocs = documentsOut.some((doc) => doc.status === "applied" && doc.pathDigest);
  const updateSidecar: SidecarUpdater | undefined =
    newlyAppliedDigests.length > 0 || priors.length > 0 || newReviews.length > 0 || cleanAppliedDocs
      ? (current, nextRevision) => {
          const withPrior = { ...withPriorSummary(current, priorApplied.priorReturnSummary) };
          if (Object.keys(yearsByDigest).length) withPrior.priorYearsByDigest = yearsByDigest;
          return withExtractionReviewEntries(
            mergeSubmittedPathDigests(withPrior, newlyAppliedDigests),
            newReviews,
            nextRevision,
            documentsOut,
          );
        }
      : undefined;
  const includeDraft = !(args.includeInput === false && ws.loaded !== null);
  const maskedDraft = includeDraft ? maskAccountIds(commitInput) : undefined;
  const basePayload = {
    ...(maskedDraft !== undefined ? { draft: maskedDraft } : {}),
    ...(priorApplied.priorReturnSummary ? { priorReturnSummary: priorApplied.priorReturnSummary } : {}),
    appliedCount,
    deduplicatedCount,
    needs_review: needsReview,
    warnings,
    documents: documentsOut,
  };
  const preview = { ...basePayload, ...(ws.loaded ? { workspace: ws.loaded.ref.id, revision: Number.MAX_SAFE_INTEGER } : {}) };
  if (options.maxResultBytes !== undefined && Buffer.byteLength(JSON.stringify(preview)) > options.maxResultBytes) {
    return localResult({ error: "Final result exceeds the bounded batch budget." }, true);
  }
  const commit = ws.loaded
    ? commitWorkspaceRevision(
        ws.loaded,
        commitInput,
        [{ op: "submit_extraction", appliedCount, deduplicatedCount }],
        options.now,
        nextProvenance,
        updateSidecar,
      )
    : null;
  if (commit && !commit.ok) return localResult({ error: commit.error, ...(commit.extra ?? {}), needs_review: needsReview, warnings }, true);
  return localResult({ ...basePayload, ...(commit ? { workspace: commit.workspace, revision: commit.revision } : {}) });
}
