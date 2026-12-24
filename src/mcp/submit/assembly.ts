import { crossFormatDuplicateWarnings } from "../../pipeline/cross-format-warnings.js";
import { form1099MiscDedupKey } from "../../pipeline/dedupe.js";
import { form1098ImportWarning } from "../../pipeline/ingest-records.js";
import type { assembleEducationHealth } from "../../pipeline/native-pdf/native-education-health.js";
import { assembleScheduleAWithSeeding, type PostExtractionAssemblyResult } from "../../pipeline/post-extract-assembly.js";
import { mergePriorReturnSummaries, priorReturnConflictWarnings } from "../../pipeline/prior-return.js";
import { mergeForm8863, mergeForm8962, mergeRecordKind } from "../../pipeline/return-merge.js";
import { mergeScheduleAWithSeeding, scheduleAWithholdingCents } from "../../pipeline/schedule-a-merge.js";
import type { RecordMergeLineage } from "../../pipeline/types.js";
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
import type { DocState, Finding } from "./records.js";
import { applySpecialFormAssemblies, type EngineSpecialForms, type SpecialContrib } from "./special.js";
import { buildMergedTargetMap, resolveAppliedRecords } from "./summary.js";

export type EduContribution = { form1098T: boolean; form1095A: boolean; documentNumber?: number };

export function loadPriorProvenance(
  ref: WorkspaceRef,
  record: RevisionRecord,
): { ok: true; provenance: PriorSubmissionProvenance } | { ok: false; error: string } {
  const sidecar = readWorkspaceSidecar(ref);
  if (!sidecar.ok) return sidecar;
  return {
    ok: true,
    provenance: { entries: record.submittedProvenance ?? [], legacyPathDigests: new Set(sidecar.value.submittedPathDigests ?? []) },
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
  for (const warning of priorReturnConflictWarnings(mergedPrior)) {
    warningsList.push({ code: "prior_return_conflict", message: warning.message });
  }
  return mergedPrior ? { draft: next, priorReturnSummary: mergedPrior.summary } : { draft: next };
}

export function mergeReconciledWithDraft(
  draft: TaxReturnInput,
  reconciled: PostExtractionAssemblyResult["reconciled"],
  scheduleCOwner: "primary" | "spouse",
) {
  const w2s = mergeRecordKind("w2s", draft.w2s, reconciled.w2s);
  const form1099Ints = mergeRecordKind("form1099Ints", draft.form1099Ints, reconciled.form1099Ints);
  const form1099Divs = mergeRecordKind("form1099Divs", draft.form1099Divs, reconciled.form1099Divs);
  const form1099Rs = mergeRecordKind("form1099Rs", draft.form1099Rs, reconciled.form1099Rs);
  const form1099Necs = mergeRecordKind("form1099Necs", draft.form1099Necs, reconciled.form1099Necs);
  const form1099Miscs = mergeRecordKind("form1099Miscs", draft.form1099Miscs, reconciled.form1099Miscs, {
    keyOf: (record) => form1099MiscDedupKey(record, scheduleCOwner),
  });
  const form1099Gs = mergeRecordKind("form1099Gs", draft.form1099Gs, reconciled.form1099Gs);
  const form1099Ks = mergeRecordKind("form1099Ks", draft.form1099Ks, reconciled.form1099Ks);
  const formW2Gs = mergeRecordKind("formW2Gs", draft.formW2Gs, reconciled.formW2Gs);
  const form1098Es = mergeRecordKind("form1098Es", draft.form1098Es, reconciled.form1098Es);
  const form1099Qs = mergeRecordKind("form1099Qs", draft.form1099Qs, reconciled.form1099Qs);
  const form1099SAs = mergeRecordKind("form1099SAs", draft.form1099SAs, reconciled.form1099SAs);
  const ssa1099s = mergeRecordKind("ssa1099s", draft.ssa1099s, reconciled.ssa1099s);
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
    },
    keptByKind: {
      w2s: w2s.keptIncoming,
      form1099Ints: form1099Ints.keptIncoming,
      form1099Divs: form1099Divs.keptIncoming,
      form1099Rs: form1099Rs.keptIncoming,
      form1099Necs: form1099Necs.keptIncoming,
      form1099Miscs: form1099Miscs.keptIncoming,
      form1099Gs: form1099Gs.keptIncoming,
      form1099Ks: form1099Ks.keptIncoming,
      formW2Gs: formW2Gs.keptIncoming,
    },
    keptIncoming: [
      ...w2s.keptIncoming,
      ...form1099Ints.keptIncoming,
      ...form1099Divs.keptIncoming,
      ...form1099Rs.keptIncoming,
      ...form1099Necs.keptIncoming,
      ...form1099Miscs.keptIncoming,
      ...form1099Gs.keptIncoming,
      ...form1099Ks.keptIncoming,
      ...formW2Gs.keptIncoming,
      ...form1098Es.keptIncoming,
      ...form1099Qs.keptIncoming,
      ...form1099SAs.keptIncoming,
      ...ssa1099s.keptIncoming,
    ],
  };
}

type AssemblyArgs = {
  draft: TaxReturnInput;
  filingStatus: FilingStatus;
  scheduleCOwner: "primary" | "spouse";
  assembled: PostExtractionAssemblyResult;
  mergedRecords: ReturnType<typeof mergeReconciledWithDraft>;
  newLots: TaxReturnInput["capitalLots"];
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
  const { draft, filingStatus, scheduleCOwner, assembled, mergedRecords, newLots, education, docStates, eduContrib } = args;
  const { keptObjects, mergeLineage, warningsList, hasWorkspace, priorProvenance } = args;
  const { reconciled } = assembled;
  for (const warning of assembled.duplicateWarnings) warningsList.push({ code: "native_duplicate", message: warning.message });
  for (const warning of assembled.lifecycleWarnings) warningsList.push({ code: "statement_lifecycle", message: warning.message });
  for (const warning of assembled.incompleteEquityWarnings) warningsList.push({ code: "incomplete_equity", message: warning.message });
  const excluded = new Set<object>();
  const keptNew = <T extends object>(records: readonly T[]) => records.filter((record) => keptObjects.has(record));
  for (const warning of crossFormatDuplicateWarnings({
    pdfInts: mergedRecords.keptByKind.form1099Ints,
    pdfDivs: mergedRecords.keptByKind.form1099Divs,
    pdfLots: keptNew(newLots),
    structuredInts: draft.form1099Ints,
    structuredDivs: draft.form1099Divs,
    structuredLots: draft.capitalLots,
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
    const status = classifySubmissionProvenance(
      priorProvenance,
      state.pathDigest,
      "form1098",
      state.contentHashes?.form1098,
      scheduleAPopulated,
    );
    if (status === "new") return status;
    for (const record of state.extracted) {
      if (form1098ReconciledSet.has(record)) {
        skippedForm1098s.add(record);
        excluded.add(record);
      }
    }
    if (status === "conflict") pushDocFinding(args, index, { ...FORM_1098_CONFLICT_FINDING, pathDigest: state.pathDigest });
    return status;
  });
  const activeForm1098s = reconciled.form1098s.filter((record) => !skippedForm1098s.has(record));
  const hasUnattributedForm1098 =
    !hasWorkspace || docStates.some((state) => (state.counts.form1098s ?? 0) > 0 && state.pathDigest === null);
  const scheduleABlocked = activeForm1098s.length > 0 && scheduleAPopulated && hasUnattributedForm1098;
  let scheduleA: TaxReturnInputDraft["scheduleA"];
  let form1098s: TaxReturnInput["form1098s"];
  let scheduleAApplied = false;
  if (scheduleABlocked) {
    for (const record of activeForm1098s) excluded.add(record);
    docStates.forEach((state, index) => {
      if ((state.counts.form1098s ?? 0) > 0 && form1098StatusByDoc[index] === "new")
        pushDocFinding(args, index, {
          code: "schedule_a_already_populated",
          message:
            "The draft Schedule A already has mortgage interest or property tax, so the submitted Form 1098 amounts were not added on top of it. Submit all Form 1098s together against a clean Schedule A instead.",
          pathDigest: state.pathDigest,
        });
    });
  } else {
    const draftWithheldCents = scheduleAWithholdingCents(draft, filingStatus, scheduleCOwner);
    const mergedWithheldCents = scheduleAWithholdingCents(mergedRecords.records, filingStatus, scheduleCOwner);
    const needsSaltRefresh =
      draft.scheduleA !== undefined &&
      draft.scheduleA.stateAndLocalTaxesCents === draftWithheldCents &&
      draftWithheldCents !== mergedWithheldCents;
    if (activeForm1098s.length > 0 || needsSaltRefresh) {
      const incomingScheduleA =
        activeForm1098s.length > 0
          ? assembleScheduleAWithSeeding({
              baseScheduleA: undefined,
              form1098s: activeForm1098s,
              sources: mergedRecords.records,
              filingStatus,
              scheduleCOwner,
            }).scheduleA
          : undefined;
      const mergedScheduleA = mergeScheduleAWithSeeding({
        base: draft.scheduleA,
        incoming: incomingScheduleA,
        baseWithheldCents: draftWithheldCents,
        incomingWithheldCents: mergedWithheldCents,
        mergedWithheldCents,
        skippedWithheldCents: 0,
        lumpSumItemizedCents: draft.itemizedDeductionsCents,
      });
      scheduleAApplied = mergedScheduleA !== undefined && mergedScheduleA !== draft.scheduleA;
      if (scheduleAApplied) scheduleA = mergedScheduleA;
      if (activeForm1098s.length > 0) {
        form1098s = mergeRecordKind("form1098s", draft.form1098s ?? [], activeForm1098s).records;
        const f1098Warning = form1098ImportWarning(activeForm1098s, filingStatus);
        if (f1098Warning) warningsList.push({ code: "form_1098", message: f1098Warning.message });
      }
    }
  }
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
    if (status === "conflict") pushDocFinding(args, index, { ...FORM_1095A_CONFLICT_FINDING, pathDigest: state.pathDigest });
    return status;
  });
  const distinctForm1095AFiles =
    hasWorkspace && docStates.some((state, index) => state.pathDigest !== null && form1095AStatusByDoc[index] === "new");
  const form8962Messages: string[] = [];
  const form8962 = mergeForm8962(draft.form8962, education.form8962, (message) => form8962Messages.push(message), distinctForm1095AFiles);
  const apply8962 = form8962 !== undefined && form8962 !== draft.form8962;
  for (const message of form8962Messages) {
    if (apply8962) warningsList.push({ code: "education_health", message });
    else
      docStates.forEach((state, index) => {
        if (eduContrib[index]?.form1095A && form1095AStatusByDoc[index] === "new")
          pushDocFinding(args, index, { code: "education_health_already_populated", message, pathDigest: state.pathDigest });
      });
  }
  const provenanceOutcome = collectAppliedProvenance(
    docStates,
    form1098StatusByDoc,
    form1095AStatusByDoc,
    scheduleAApplied,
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
  const targetOf = buildMergedTargetMap(keptObjects, mergeLineage);
  const countedSet = new Set<object>();
  for (const state of docStates) {
    for (const target of resolveAppliedRecords(state.extracted, keptObjects, excluded, targetOf)) countedSet.add(target);
  }
  const scheduleAAssemblyCount = scheduleAApplied && countedSet.size === 0 ? 1 : 0;
  const assemblyAppliedCount = (apply8863 ? 1 : 0) + (apply8962 ? 1 : 0) + scheduleAAssemblyCount + special.appliedCount;
  const assemblyAppliedByDoc = provenanceOutcome.assemblyAppliedByDoc.map((applied, i) => applied || Boolean(special.docApplied[i]));
  const replayedDocByIndex = provenanceOutcome.replayedDocByIndex.map((replayed, i) => replayed || Boolean(special.docDuplicate[i]));
  return {
    scheduleA,
    form1098s,
    form8863: apply8863 ? mergedForm8863 : undefined,
    apply8863,
    form8962: apply8962 ? form8962 : undefined,
    specialFields: special.specialFields,
    specialDeduplicatedCount: special.deduplicatedCount,
    excluded,
    assemblyAppliedCount,
    ...provenanceOutcome,
    replayedDocByIndex,
    assemblyAppliedByDoc,
  };
}
