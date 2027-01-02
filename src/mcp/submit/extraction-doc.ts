import { FORM_1099_Q_UNCONFIRMED_REVIEW_WARNING, form1099QNeedsReview } from "../../ai/index.js";
import { hasRetainedForm1095As } from "../../pipeline/dedupe-form1095a.js";
import type { NativeRecordSinks } from "../../pipeline/ingest-records.js";
import type { NativeEducationHealth } from "../../pipeline/native-pdf/native-education-health.js";
import { isNativePriorYear1040Candidate } from "../../pipeline/native-pdf/native-prior-return.js";
import type { NativeSpecialForms } from "../../pipeline/native-pdf/native-special-forms.js";
import type { createNativeAssemblyMeta } from "../../pipeline/post-extract-assembly.js";
import type { FilingStatus, TaxReturnInput, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { type emptyPriorProvenance, trackDocProvenanceHashes } from "../../workspace/submitted-provenance.js";
import type { EduContribution } from "./assembly.js";
import { checkEngineBoxes } from "./crossfoot.js";
import { documentIdDigestFor, pathDigestFor } from "./digests.js";
import { appendValidatedNativeRow, processNativeArrays } from "./native.js";
import { attributeEngineRow, type parseSubmitOwnerHints, reportOwnerConflict, reportUncertainOwners } from "./owner.js";
import type { createSubmittedPageRegistry } from "./pages.js";
import { validatePaginatedPage } from "./pages.js";
import { type DocState, engineRecord, type Finding, isNativeRow, isRecord, NATIVE_ONLY_KEYS, rowsForDocument } from "./records.js";
import type { EngineSpecialForms, SpecialContrib } from "./special.js";
import { checkDocumentTaxYearMismatch, maybeAddEmptyReadFinding } from "./summary.js";

type OwnerHints = Extract<ReturnType<typeof parseSubmitOwnerHints>, { ok: true }>["ownerHints"];

export interface SubmittedDocumentContext {
  taxYear: number;
  filingStatus: FilingStatus;
  scheduleCOwner: "primary" | "spouse";
  ownerHints: OwnerHints;
  draft: TaxReturnInputDraft;
  newSinks: NativeRecordSinks;
  assemblyMeta: ReturnType<typeof createNativeAssemblyMeta>;
  docNumbers: Map<string, number>;
  newLots: TaxReturnInput["capitalLots"];
  eduPages: NativeEducationHealth[];
  specialPages: NativeSpecialForms[];
  engineSpecial: EngineSpecialForms;
  docStates: DocState[];
  eduContrib: EduContribution[];
  specialContrib: SpecialContrib[];
  skippedForm1095As: Set<object>;
  form8962Populated: boolean;
  priorProvenance: ReturnType<typeof emptyPriorProvenance>;
  warningsList: Finding[];
  reservePage: ReturnType<typeof createSubmittedPageRegistry>;
  totalRows: number;
}

export function processSubmittedDocument(
  rawDoc: unknown,
  docIndex: number,
  ctx: SubmittedDocumentContext,
): { ok: true } | { ok: false; payload: Record<string, unknown> } {
  const state: DocState = { pathDigest: null, extracted: [], counts: {}, findings: [] };
  ctx.docStates.push(state);
  const f1098Before = ctx.newSinks.form1098s.length;
  const addFinding = (f: Finding) => state.findings.push(f);
  if (!isRecord(rawDoc)) {
    addFinding({ code: "invalid_document", message: "Document entry must be an object and was skipped." });
    return { ok: true };
  }
  const explicitPage =
    typeof rawDoc.pageNumber === "number" && Number.isSafeInteger(rawDoc.pageNumber) && rawDoc.pageNumber > 0
      ? rawDoc.pageNumber
      : undefined;
  state.pageNumber = explicitPage ?? docIndex + 1;
  state.explicitPageNumber = explicitPage;
  state.pathDigest = pathDigestFor(rawDoc.sourcePath) ?? documentIdDigestFor(rawDoc.documentId);
  const docId = state.pathDigest ?? `single:${docIndex}`;
  const documentNumber = ctx.docNumbers.get(docId) ?? ctx.docNumbers.size + 1;
  ctx.docNumbers.set(docId, documentNumber);
  if (!ctx.reservePage(state, rawDoc, explicitPage)) return { ok: true };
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
    ctx.taxYear,
    Object.values(arrays).some((rows) => rows?.length),
  );
  if (pageError) return { ok: false, payload: { error: pageError, pageNumber: state.pageNumber } };
  if (checkDocumentTaxYearMismatch(rawDoc, arrays, state, ctx.taxYear, addFinding)) return { ok: true };
  const engineMeta = { assembly: ctx.assemblyMeta, documentNumber, docId, scheduleCOwner: ctx.scheduleCOwner };
  const nativeArrays: Record<string, unknown[]> = {};
  for (const [key, rows] of Object.entries(arrays)) {
    if (!rows) continue;
    ctx.totalRows += rows.length;
    if (ctx.totalRows > 10_000) return { ok: false, payload: { error: "Invalid documents: too many records." } };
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
        checkEngineBoxes(key, rawRow, rowIndex, state, ctx.taxYear);
        const form1099QCount = ctx.newSinks.form1099Qs.length;
        const { row, notice, conflict, ownerFallback } = attributeEngineRow(key, rawRow, rowIndex, ctx.ownerHints, ctx.filingStatus);
        const stored = engineRecord(
          key,
          row,
          docIndex,
          rowIndex,
          state,
          ctx.newSinks,
          ctx.newLots,
          undefined,
          engineMeta,
          ctx.engineSpecial,
        );
        if (stored && ownerFallback && key === "w2s") {
          const record = ctx.newSinks.w2s.at(-1);
          if (record) {
            ctx.assemblyMeta.recordOwners.delete(record);
            const lifecycle = ctx.assemblyMeta.lifecycles.get(record);
            if (lifecycle) ctx.assemblyMeta.lifecycles.set(record, { ...lifecycle, ownerFallback: true });
          }
        }
        if (stored && notice) reportUncertainOwners(state, [notice], ctx.warningsList);
        if (stored && conflict) reportOwnerConflict(state, conflict, ctx.warningsList);
        for (const record of ctx.newSinks.form1099Qs.slice(form1099QCount))
          if (form1099QNeedsReview(record)) ctx.warningsList.push({ code: "form_1099_q", message: FORM_1099_Q_UNCONFIRMED_REVIEW_WARNING });
      }
    });
  }
  const eduBefore = ctx.eduPages.length;
  const specialBefore = ctx.specialPages.length;
  if (Object.keys(nativeArrays).length > 0 || isRecord(rawDoc.priorYearForm1040)) {
    processNativeArrays({
      nativeArrays,
      rawDoc,
      taxYear: ctx.taxYear,
      filingStatus: ctx.filingStatus,
      ownerHints: ctx.ownerHints,
      scheduleCOwner: ctx.scheduleCOwner,
      docIndex,
      documentNumber,
      docId,
      state,
      sinks: ctx.newSinks,
      meta: ctx.assemblyMeta,
      eduPages: ctx.eduPages,
      specialPages: ctx.specialPages,
      warnings: ctx.warningsList,
    });
  }
  const eduPage = ctx.eduPages.length > eduBefore ? ctx.eduPages[ctx.eduPages.length - 1] : undefined;
  const specialPage = ctx.specialPages.length > specialBefore ? ctx.specialPages[ctx.specialPages.length - 1] : undefined;
  const hasPersisted1095A = hasRetainedForm1095As(ctx.draft.form8962, ctx.draft.form1095As);
  trackDocProvenanceHashes(
    state,
    ctx.newSinks.form1098s.slice(f1098Before),
    eduPage?.form1095As,
    ctx.priorProvenance,
    ctx.form8962Populated,
    ctx.skippedForm1095As,
    hasPersisted1095A,
  );
  ctx.eduContrib[docIndex] = {
    form1098T: Boolean(eduPage?.form1098Ts.length),
    form1095A: Boolean(eduPage?.form1095As.length),
    hasCorrected1095A: Boolean(eduPage?.form1095As.some((row) => row.corrected === true)),
    documentNumber,
  };
  ctx.specialContrib[docIndex] = {
    form1099Ltc: (state.counts.form1099Ltcs ?? 0) > 0,
    form1099C: (state.counts.form1099Cs ?? 0) > 0,
    scheduleK1: (state.counts.scheduleK1s ?? 0) > 0,
    ...(specialPage?.scheduleK1s?.length ? { scheduleK1Records: specialPage.scheduleK1s } : {}),
  };
  const hasSpecialContrib = Boolean(
    ctx.specialContrib[docIndex]?.form1099Ltc || ctx.specialContrib[docIndex]?.form1099C || ctx.specialContrib[docIndex]?.scheduleK1,
  );
  maybeAddEmptyReadFinding(
    rawDoc,
    state,
    arrays,
    eduPage !== undefined || specialPage !== undefined || hasSpecialContrib || isNativePriorYear1040Candidate(state.page, ctx.taxYear),
    addFinding,
  );
  return { ok: true };
}
