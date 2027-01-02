import { crossFormatDuplicateWarnings } from "../../pipeline/cross-format-warnings.js";
import { form1099MiscDedupKey } from "../../pipeline/dedupe.js";
import { hasRetainedForm1095As } from "../../pipeline/dedupe-form1095a.js";
import { isCorrectedDraftRecord, reconcileCrossBatchKind, withCorrectedDedupKey } from "../../pipeline/draft-lifecycle-merge.js";
import type { assembleEducationHealth } from "../../pipeline/native-pdf/native-education-health.js";
import type { PostExtractionAssemblyResult } from "../../pipeline/post-extract-assembly.js";
import { mergePriorReturnSummaries, priorReturnConflictWarnings } from "../../pipeline/prior-return.js";
import { mergeForm8863, mergeRecordKind, type RecordKind } from "../../pipeline/return-merge.js";
import type { RecordLifecycles } from "../../pipeline/statement-lifecycle.js";
import type { IngestPipelineResult, Native1095A, RecordMergeLineage } from "../../pipeline/types.js";
import { resolveW2FallbackCopies } from "../../pipeline/w2-fallback-merge.js";
import type { FilingStatus, TaxReturnInput, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { applyPriorReturnSummaryToInput, type PriorYearReturnSummary } from "../../tax/prior-return-summary.js";
import type { RevisionRecord } from "../../workspace/revisions.js";
import type { WorkspaceRef } from "../../workspace/store.js";
import {
  classifySubmissionProvenance,
  collectAppliedProvenance,
  FORM_1095A_CONFLICT_FINDING,
  FORM_1098_CONFLICT_FINDING,
  isForm8962Populated,
  isScheduleAPopulated,
  MAX_SUBMITTED_PROVENANCE_ENTRIES,
  type PriorSubmissionProvenance,
} from "../../workspace/submitted-provenance.js";
import { readWorkspaceSidecar, type WorkspaceSidecar } from "../workspace/sidecar.js";
import type { mergeSubmittedLots } from "./capital.js";
import { applyForm1095AAssembly } from "./form1095a-assembly.js";
import { applyForm1098ScheduleAAssembly } from "./form1098-assembly.js";
import type { DocState, Finding } from "./records.js";
import { applySpecialFormAssemblies, type EngineSpecialForms, type SpecialContrib } from "./special.js";
import { buildMergedTargetMap, resolveAppliedRecords } from "./summary.js";

export type EduContribution = { form1098T: boolean; form1095A: boolean; hasCorrected1095A?: boolean; documentNumber?: number };
export function loadPriorProvenance(
  ref: WorkspaceRef,
  record: RevisionRecord,
): { ok: true; provenance: PriorSubmissionProvenance } | { ok: false; error: string } {
  const sidecar = readWorkspaceSidecar(ref);
  if (!sidecar.ok) return sidecar;
  return {
    ok: true,
    provenance: {
      priorYearsByDigest: sidecar.value.priorYearsByDigest,
      entries: record.submittedProvenance ?? [],
      legacyPathDigests: new Set(sidecar.value.submittedPathDigests ?? []),
    },
  };
}
export function mergeSubmittedPathDigests(current: WorkspaceSidecar, digests: readonly string[]): WorkspaceSidecar {
  if (digests.length === 0) return current;
  const merged = [...(current.submittedPathDigests ?? [])];
  const seen = new Set(merged);
  for (const digest of digests) {
    if (seen.has(digest) || merged.length >= MAX_SUBMITTED_PROVENANCE_ENTRIES) continue;
    seen.add(digest);
    merged.push(digest);
  }
  return { ...current, submittedPathDigests: merged };
}
export function applyMergedPriors(
  draft: TaxReturnInputDraft,
  priors: readonly PriorYearReturnSummary[],
  taxYear: number,
  allFindings: Finding[],
  warningsList: Finding[],
): { draft: TaxReturnInputDraft; priorReturnSummary?: PriorYearReturnSummary } {
  const matchingPriors: PriorYearReturnSummary[] = [];
  for (const prior of priors) {
    if (prior.priorTaxYear === taxYear - 1) matchingPriors.push(prior);
    else
      allFindings.push({
        code: "prior_year_mismatch",
        message: "A prior-year Form 1040 does not match the filing tax year and was not applied.",
        pathDigest: null,
      });
  }
  const mergedPrior = mergePriorReturnSummaries(matchingPriors);
  const next = mergedPrior ? applyPriorReturnSummaryToInput(draft, mergedPrior.summary) : draft;
  for (const warning of priorReturnConflictWarnings(mergedPrior))
    warningsList.push({ code: "prior_return_conflict", message: warning.message });
  return mergedPrior ? { draft: next, priorReturnSummary: mergedPrior.summary } : { draft: next };
}
export function mergeReconciledWithDraft(
  draft: TaxReturnInput,
  reconciled: PostExtractionAssemblyResult["reconciled"],
  scheduleCOwner: "primary" | "spouse",
) {
  const lifecycleWarnings: IngestPipelineResult["importWarnings"] = [];
  const mergeWithLifecycle = <K extends RecordKind, T>(
    kind: K,
    existing: readonly T[],
    incoming: readonly T[],
    keyOf?: (record: T) => string,
  ) => {
    const merged = mergeRecordKind(kind, existing, incoming, keyOf ? { keyOf } : undefined);
    const life = reconcileCrossBatchKind({
      kind,
      existingCount: existing.length,
      merged: merged.records,
      keptIncoming: merged.keptIncoming,
    });
    lifecycleWarnings.push(...life.warnings);
    return { records: life.records, keptIncoming: life.keptIncoming };
  };
  const w2Copies = resolveW2FallbackCopies(draft.w2s, reconciled.w2s);
  const w2s = mergeWithLifecycle("w2s", w2Copies.existing, w2Copies.incoming);
  w2s.keptIncoming = w2s.keptIncoming.map((row) => w2Copies.original.get(row) ?? row);
  const form1099Ints = mergeWithLifecycle("form1099Ints", draft.form1099Ints, reconciled.form1099Ints);
  const form1099Divs = mergeWithLifecycle("form1099Divs", draft.form1099Divs, reconciled.form1099Divs);
  const form1099Rs = mergeWithLifecycle("form1099Rs", draft.form1099Rs, reconciled.form1099Rs);
  const form1099Necs = mergeWithLifecycle("form1099Necs", draft.form1099Necs, reconciled.form1099Necs);
  const form1099Miscs = mergeWithLifecycle(
    "form1099Miscs",
    draft.form1099Miscs,
    reconciled.form1099Miscs,
    withCorrectedDedupKey((record) => form1099MiscDedupKey(record, scheduleCOwner)),
  );
  const form1099Gs = mergeWithLifecycle("form1099Gs", draft.form1099Gs, reconciled.form1099Gs);
  const form1099Ks = mergeWithLifecycle("form1099Ks", draft.form1099Ks, reconciled.form1099Ks);
  const formW2Gs = mergeWithLifecycle("formW2Gs", draft.formW2Gs, reconciled.formW2Gs);
  const form1098Es = mergeWithLifecycle("form1098Es", draft.form1098Es, reconciled.form1098Es);
  const form1099Qs = mergeWithLifecycle("form1099Qs", draft.form1099Qs, reconciled.form1099Qs);
  const form1099SAs = mergeWithLifecycle("form1099SAs", draft.form1099SAs, reconciled.form1099SAs);
  const ssa1099s = mergeWithLifecycle("ssa1099s", draft.ssa1099s, reconciled.ssa1099s);
  const form1098s = mergeWithLifecycle("form1098s", draft.form1098s ?? [], reconciled.form1098s);
  const keptByKind = {
    w2s: w2s.keptIncoming,
    form1099Ints: form1099Ints.keptIncoming,
    form1099Divs: form1099Divs.keptIncoming,
    form1099Rs: form1099Rs.keptIncoming,
    form1099Necs: form1099Necs.keptIncoming,
    form1099Miscs: form1099Miscs.keptIncoming,
    form1099Gs: form1099Gs.keptIncoming,
    form1099Ks: form1099Ks.keptIncoming,
    formW2Gs: formW2Gs.keptIncoming,
  };
  return {
    records: {
      w2s: w2s.records,
      form1099Ints: form1099Ints.records,
      form1099Divs: form1099Divs.records,
      form1099Rs: form1099Rs.records,
      form1099Necs: form1099Necs.records,
      form1099Miscs: form1099Miscs.records,
      form1099Gs: form1099Gs.records,
      form1099Ks: form1099Ks.records,
      formW2Gs: formW2Gs.records,
      form1098Es: form1098Es.records,
      form1099Qs: form1099Qs.records,
      form1099SAs: form1099SAs.records,
      ssa1099s: ssa1099s.records,
      form1098s: form1098s.records,
    },
    keptByKind,
    keptIncoming: [
      ...Object.values(keptByKind).flat(),
      ...form1098Es.keptIncoming,
      ...form1099Qs.keptIncoming,
      ...form1099SAs.keptIncoming,
      ...ssa1099s.keptIncoming,
    ],
    lifecycleWarnings,
  };
}

type AssemblyArgs = {
  draft: TaxReturnInput;
  filingStatus: FilingStatus;
  scheduleCOwner: "primary" | "spouse";
  assembled: PostExtractionAssemblyResult;
  mergedRecords: ReturnType<typeof mergeReconciledWithDraft>;
  lotMerge: ReturnType<typeof mergeSubmittedLots>;
  activeForm1095As: readonly Native1095A[];
  lifecycles: RecordLifecycles;
  education: ReturnType<typeof assembleEducationHealth>;
  docStates: DocState[];
  eduContrib: readonly EduContribution[];
  specialContrib: readonly SpecialContrib[];
  engineSpecial: EngineSpecialForms;
  keptObjects: ReadonlySet<object>;
  mergeLineage?: RecordMergeLineage;
  allFindings: Finding[];
  warningsList: Finding[];
  hasWorkspace: boolean;
  priorProvenance: PriorSubmissionProvenance;
};

function pushDocFinding(args: AssemblyArgs, index: number, finding: Finding): void {
  args.docStates[index]?.findings.push(finding);
  args.allFindings.push(finding);
}

export function applyGlobalAssemblies(args: AssemblyArgs) {
  const { draft, filingStatus, scheduleCOwner, assembled, mergedRecords, lotMerge, education, docStates, eduContrib } = args;
  const { keptObjects, mergeLineage, warningsList, hasWorkspace, priorProvenance } = args;
  const { reconciled } = assembled;
  for (const warning of assembled.duplicateWarnings) warningsList.push({ code: "native_duplicate", message: warning.message });
  const replacedForms = new Set<string>();
  for (const warning of mergedRecords.lifecycleWarnings) {
    const replaced = /^Superseded original (.+?) on .+ was replaced by a corrected statement\./.exec(warning.message);
    if (replaced?.[1]) replacedForms.add(replaced[1]);
    if (!/Form 1098(?!-)/.test(warning.message)) warningsList.push({ code: "statement_lifecycle", message: warning.message });
  }
  for (const warning of assembled.lifecycleWarnings) {
    const unmatched = /^Corrected (.+?) on .+ does not match any original statement/.exec(warning.message);
    if (unmatched?.[1] && replacedForms.has(unmatched[1])) continue;
    warningsList.push({ code: "statement_lifecycle", message: warning.message });
  }
  for (const warning of assembled.incompleteEquityWarnings) warningsList.push({ code: "incomplete_equity", message: warning.message });
  const excluded = new Set<object>();
  const keptNew = <T extends object>(records: readonly T[]) => records.filter((record) => keptObjects.has(record));
  for (const warning of crossFormatDuplicateWarnings({
    pdfInts: mergedRecords.keptByKind.form1099Ints,
    pdfDivs: mergedRecords.keptByKind.form1099Divs,
    pdfLots: keptNew(reconciled.capitalLots).filter((lot) => !lotMerge.warnedExisting.has(lot)),
    structuredInts: draft.form1099Ints,
    structuredDivs: draft.form1099Divs,
    structuredLots: draft.capitalLots.filter((lot) => !lotMerge.supersededExisting.has(lot)),
    pdfLabel: () => "the submitted extraction",
    structuredLabel: () => "the existing draft",
  })) {
    warningsList.push({ code: "cross_format_duplicate", message: warning.message });
  }
  const form1098ReconciledSet = new Set<object>(reconciled.form1098s);
  const scheduleAPopulated = isScheduleAPopulated(draft);
  const form8962Populated = isForm8962Populated(draft);
  const skippedForm1098s = new Set<object>();
  const form1098StatusByDoc = docStates.map((state, index) => {
    if ((state.counts.form1098s ?? 0) === 0) return null;
    const docForm1098s = state.extracted.filter((record) => form1098ReconciledSet.has(record));
    const hasCorrected1098 = docForm1098s.some((record) => isCorrectedDraftRecord(record));
    const status = classifySubmissionProvenance(
      priorProvenance,
      state.pathDigest,
      "form1098",
      state.contentHashes?.form1098,
      scheduleAPopulated,
    );
    if (status === "new" || (status === "conflict" && hasCorrected1098 && (draft.form1098s?.length ?? 0) > 0)) return "new";
    for (const record of docForm1098s) {
      skippedForm1098s.add(record);
      excluded.add(record);
    }
    if (status === "conflict") pushDocFinding(args, index, { ...FORM_1098_CONFLICT_FINDING, pathDigest: state.pathDigest });
    return status;
  });
  const activeForm1098s = reconciled.form1098s.filter((record) => !skippedForm1098s.has(record));
  const form1098 = applyForm1098ScheduleAAssembly({
    draft,
    filingStatus,
    scheduleCOwner,
    mergedRecords: { ...mergedRecords.records, capitalLots: lotMerge.lots },
    activeForm1098s,
    scheduleAPopulated,
    hasWorkspace,
    docStates,
    form1098StatusByDoc,
    excluded,
    warningsList,
    pushDocFinding: (docIndex, finding) => pushDocFinding(args, docIndex, finding),
  });
  const { scheduleA, form1098s, scheduleAApplied } = form1098;
  if (reconciled.form3922s.length > 0) {
    for (const record of reconciled.form3922s) excluded.add(record);
    docStates.forEach((state, index) => {
      if ((state.counts.form3922s ?? 0) > 0)
        pushDocFinding(args, index, {
          code: "unsupported_form",
          message: "Form 3922 ESPP transfers have no draft field in this tool and were not imported.",
          pathDigest: state.pathDigest,
        });
    });
  }
  for (const warning of education.warnings) warningsList.push({ code: "education_health", message: warning.message });
  const docIndicesByDocumentNumber = new Map<number, number[]>();
  docStates.forEach((_, index) => {
    if (!eduContrib[index]?.form1098T) return;
    const documentNumber = eduContrib[index]?.documentNumber;
    if (documentNumber === undefined) return;
    docIndicesByDocumentNumber.set(documentNumber, [...(docIndicesByDocumentNumber.get(documentNumber) ?? []), index]);
  });
  const form8863StudentDocIndices = new Map<string, readonly number[]>();
  education.form8863?.students.forEach((student, index) => {
    const documentNumber = assembled.reconciled.form1098Ts[index]?.documentIndex;
    const docs = documentNumber === undefined ? undefined : docIndicesByDocumentNumber.get(documentNumber);
    if (docs) form8863StudentDocIndices.set(student.id, docs);
  });
  const mergedForm8863 = mergeForm8863(
    draft.form8863,
    education.form8863,
    (message) => {
      docStates.forEach((state, index) => {
        if (eduContrib[index]?.form1098T) pushDocFinding(args, index, { code: "student_limit", message, pathDigest: state.pathDigest });
      });
    },
    (message, incoming) => {
      const targetDocs = form8863StudentDocIndices.get(incoming.id);
      if (targetDocs && targetDocs.length > 0) {
        for (const index of targetDocs) {
          const state = docStates[index];
          if (state) pushDocFinding(args, index, { code: "form_1098t_student_conflict", message, pathDigest: state.pathDigest });
        }
        return;
      }
      docStates.forEach((state, index) => {
        if (eduContrib[index]?.form1098T)
          pushDocFinding(args, index, { code: "form_1098t_student_conflict", message, pathDigest: state.pathDigest });
      });
    },
  );
  const apply8863 = mergedForm8863 !== undefined && mergedForm8863 !== draft.form8863;
  const form1095AStatusByDoc = docStates.map((state, index) => {
    if (!eduContrib[index]?.form1095A) return null;
    const status = classifySubmissionProvenance(
      priorProvenance,
      state.pathDigest,
      "form1095A",
      state.contentHashes?.form1095A,
      form8962Populated,
    );
    if (status === "conflict" && eduContrib[index]?.hasCorrected1095A && hasRetainedForm1095As(draft.form8962, draft.form1095As))
      return "new";
    if (status === "conflict") pushDocFinding(args, index, { ...FORM_1095A_CONFLICT_FINDING, pathDigest: state.pathDigest });
    return status;
  });
  const form1095A = applyForm1095AAssembly({
    draft,
    activeForm1095As: args.activeForm1095As,
    lifecycles: args.lifecycles,
    educationForm8962: education.form8962,
    form8962Populated,
    hasWorkspace,
    docStates,
    eduContrib,
    form1095AStatusByDoc,
    warningsList,
    pushDocFinding: (docIndex, finding) => pushDocFinding(args, docIndex, finding),
  });
  const { form8962, form1095As, apply8962 } = form1095A;
  const effective1095AStatusByDoc = form1095AStatusByDoc.map((status, index) => (form1095A.docDuplicate[index] ? "replay" : status));
  const targetOf = buildMergedTargetMap(keptObjects, mergeLineage);
  const docForm1098Applied = docStates.map(
    (state, index) =>
      form1098.form1098Applied &&
      form1098StatusByDoc[index] === "new" &&
      state.extracted.some((record) => {
        const resolved = targetOf.get(record) ?? record;
        return (
          form1098ReconciledSet.has(resolved) &&
          (form1098.seededSkippedForm1098s.has(resolved) || (!excluded.has(resolved) && !excluded.has(record)))
        );
      }),
  );
  const provenanceOutcome = collectAppliedProvenance(
    docStates,
    form1098StatusByDoc,
    effective1095AStatusByDoc,
    docForm1098Applied,
    apply8962,
    apply8863,
    eduContrib,
  );
  const special = applySpecialFormAssemblies({
    draft,
    native: reconciled,
    engineSpecial: args.engineSpecial,
    docStates,
    specialContrib: args.specialContrib,
    allFindings: args.allFindings,
    warningsList,
  });
  const countedSet = new Set<object>();
  for (const state of docStates) {
    for (const target of resolveAppliedRecords(state.extracted, keptObjects, excluded, targetOf)) countedSet.add(target);
  }
  const scheduleAAssemblyCount = scheduleAApplied && countedSet.size === 0 ? 1 : 0;
  const assemblyAppliedCount = (apply8863 ? 1 : 0) + (apply8962 ? 1 : 0) + scheduleAAssemblyCount + special.appliedCount;
  const assemblyAppliedByDoc = provenanceOutcome.assemblyAppliedByDoc.map((applied, i) => applied || Boolean(special.docApplied[i]));
  const replayedDocByIndex = provenanceOutcome.replayedDocByIndex.map(
    (replayed, i) => replayed || Boolean(special.docDuplicate[i]) || Boolean(form1095A.docDuplicate[i]),
  );
  return {
    scheduleA,
    form1098s,
    form8863: apply8863 ? mergedForm8863 : undefined,
    apply8863,
    form8962,
    form1095As,
    specialFields: special.specialFields,
    specialDeduplicatedCount: special.deduplicatedCount + form1098.deduplicatedCount + form1095A.deduplicatedCount,
    excluded,
    assemblyAppliedCount,
    ...provenanceOutcome,
    replayedDocByIndex,
    assemblyAppliedByDoc,
  };
}
