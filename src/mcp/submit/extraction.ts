import { sanitizeSchemaIssues } from "../../ai/index.js";
import type { CopySupersessionWork } from "../../pipeline/copy-supersession.js";
import { createNativeRecordSinks } from "../../pipeline/ingest-records.js";
import { assembleEducationHealth, type NativeEducationHealth } from "../../pipeline/native-pdf/native-education-health.js";
import type { NativeSpecialForms } from "../../pipeline/native-pdf/native-special-forms.js";
import { assemblePostExtractionRecords, createNativeAssemblyMeta } from "../../pipeline/post-extract-assembly.js";
import { mergeDraftIso } from "../../pipeline/return-merge.js";
import { type TaxReturnInput, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../tax/core/schemas.js";
import type { PriorYearReturnSummary } from "../../tax/prior-return-summary.js";
import {
  carryForwardProvenance,
  computeContentHash,
  emptyPriorProvenance,
  isForm8962Populated,
  mergeSubmittedProvenance,
} from "../../workspace/submitted-provenance.js";
import { same } from "../../workspace/three-way-merge.js";
import { resolveInlineDraft } from "../core/inline-draft.js";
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
import { reconcileSubmittedPages } from "./crossfoot.js";
import { LOCAL_SUBMIT_EXTRACTION_TOOL } from "./definition.js";
import { processSubmittedDocument, type SubmittedDocumentContext } from "./extraction-doc.js";
import { resolveSubmittedPriors } from "./native.js";
import { parseSubmitOwnerHints } from "./owner.js";
import { createSubmittedPageRegistry, paginatedStatementError, unknownDocumentKeysError } from "./pages.js";
import { type DocState, type Finding, isRecord } from "./records.js";
import type { EngineSpecialForms, SpecialContrib } from "./special.js";
import {
  computeDeduplicatedCount,
  parseSubmittedDraftBaseline,
  persistedSubmitReviewFindings,
  pushIsoMergeWarnings,
  resolutionDocuments,
  sanitizeSubmittedDiagnostics,
  summarizeSubmittedDocs,
} from "./summary.js";

export { documentIdDigestFor, pathDigestFor } from "./digests.js";
export { LOCAL_SUBMIT_EXTRACTION_TOOL };

function localResult(payload: Record<string, unknown>, isError = false): McpToolCallResult {
  const text = JSON.stringify(payload);
  return isError ? { content: [{ type: "text", text }], isError: true } : { content: [{ type: "text", text }], structuredContent: payload };
}

export const contentHashFor = computeContentHash;

export async function dispatchLocalSubmitExtraction(
  rawArgs: unknown,
  options: { root?: string; now?: () => string; maxResultBytes?: number; work?: CopySupersessionWork; paginatedResult?: boolean } = {},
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
  const docCtx: SubmittedDocumentContext = {
    taxYear,
    filingStatus,
    scheduleCOwner,
    ownerHints: ownerHintsResult.ownerHints,
    draft,
    newSinks,
    assemblyMeta,
    docNumbers,
    newLots,
    eduPages,
    specialPages,
    engineSpecial,
    docStates,
    eduContrib,
    specialContrib,
    skippedForm1095As,
    form8962Populated,
    priorProvenance,
    warningsList,
    reservePage,
    totalRows: 0,
  };

  for (const [docIndex, rawDoc] of pages.entries()) {
    const docOutcome = processSubmittedDocument(rawDoc, docIndex, docCtx);
    if (!docOutcome.ok) return localResult(docOutcome.payload, true);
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
  const inputUnchanged = ws.loaded !== null && same(draft, finalParse.data);
  const nextProvenance = ws.loaded
    ? mergeSubmittedProvenance(carryForwardProvenance(ws.loaded.record.submittedProvenance, finalParse.data), assembly.appliedProvenance)
    : undefined;
  const newReviews = ws.loaded
    ? unrecordedExtractionReviews(ws.loaded, persistedSubmitReviewFindings(needsReview, warnings, docStates))
    : [];
  const baseCommitInput = ws.loaded && inputUnchanged ? ws.loaded.record.input : finalParse.data;
  const commitInput = newReviews.length > 0 ? stripReviewedWarning(baseCommitInput, EXTRACTION_REVIEW_CODE) : baseCommitInput;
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
            resolutionDocuments(pages, docStates, documentsOut),
            ws.loaded ?? undefined,
          );
        }
      : undefined;
  const inlineDraft = resolveInlineDraft("draft", commitInput, {
    includeInput: args.includeInput,
    destination: ws.loaded !== null ? "workspace" : undefined,
    uncapped: options.paginatedResult === true && ws.loaded === null,
  });
  const basePayload = {
    ...inlineDraft,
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
