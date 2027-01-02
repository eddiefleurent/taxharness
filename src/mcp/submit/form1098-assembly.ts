import { isCorrectedDraftRecord, reconcileCrossBatchKind } from "../../pipeline/draft-lifecycle-merge.js";
import { form1098ImportWarning } from "../../pipeline/ingest-records.js";
import { assembleScheduleAWithSeeding } from "../../pipeline/post-extract-assembly.js";
import { mergeRecordKind } from "../../pipeline/return-merge.js";
import { excludeForm1098Contributions, mergeScheduleAWithSeeding, scheduleAWithholdingCents } from "../../pipeline/schedule-a-merge.js";
import type { RecordLifecycles } from "../../pipeline/statement-lifecycle.js";
import type { IngestPipelineResult } from "../../pipeline/types.js";
import type { FilingStatus, TaxReturnInput, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { incomingLifecycleSources } from "./lifecycle-warnings.js";
import type { DocState, Finding } from "./records.js";

interface Form1098AssemblyResult {
  scheduleA: TaxReturnInputDraft["scheduleA"];
  form1098s: TaxReturnInput["form1098s"];
  scheduleAApplied: boolean;
  form1098Applied: boolean;
  seededSkippedForm1098s: ReadonlySet<object>;
  deduplicatedCount: number;
  lifecycleWarnings: IngestPipelineResult["importWarnings"];
}

export function applyForm1098ScheduleAAssembly(args: {
  draft: TaxReturnInputDraft;
  filingStatus: FilingStatus;
  scheduleCOwner: "primary" | "spouse";
  mergedRecords: Parameters<typeof assembleScheduleAWithSeeding>[0]["sources"] & Parameters<typeof scheduleAWithholdingCents>[0];
  activeForm1098s: NonNullable<TaxReturnInput["form1098s"]>;
  lifecycles?: RecordLifecycles;
  scheduleAPopulated: boolean;
  hasWorkspace: boolean;
  docStates: DocState[];
  form1098StatusByDoc: Array<"new" | "replay" | "conflict" | null>;
  excluded: Set<object>;
  warningsList: Array<{ code: string; message: string }>;
  pushDocFinding: (docIndex: number, finding: Finding) => void;
}): Form1098AssemblyResult {
  const {
    draft,
    filingStatus,
    scheduleCOwner,
    mergedRecords,
    activeForm1098s,
    lifecycles,
    scheduleAPopulated,
    hasWorkspace,
    docStates,
    form1098StatusByDoc,
    excluded,
    warningsList,
    pushDocFinding,
  } = args;
  const draftWithheldCents = scheduleAWithholdingCents(draft, filingStatus, scheduleCOwner);
  const mergedWithheldCents = scheduleAWithholdingCents(mergedRecords, filingStatus, scheduleCOwner);
  const needsSaltRefresh =
    draft.scheduleA !== undefined &&
    (draft.scheduleA.stateAndLocalTaxesCents ?? 0) === draftWithheldCents &&
    draftWithheldCents !== mergedWithheldCents;
  const hasPersistedForm1098s = scheduleAPopulated && (draft.form1098s?.length ?? 0) > 0;
  const incomingHasCorrected1098 = activeForm1098s.some((record) => isCorrectedDraftRecord(record));
  const hasUnattributedForm1098 =
    !hasWorkspace || docStates.some((state) => (state.counts.form1098s ?? 0) > 0 && state.pathDigest === null);
  const scheduleABlocked =
    activeForm1098s.length > 0 && scheduleAPopulated && hasUnattributedForm1098 && !(hasPersistedForm1098s && incomingHasCorrected1098);
  if (scheduleABlocked) {
    for (const record of activeForm1098s) excluded.add(record);
    docStates.forEach((state, index) => {
      if ((state.counts.form1098s ?? 0) > 0 && form1098StatusByDoc[index] === "new")
        pushDocFinding(index, {
          code: "schedule_a_already_populated",
          message:
            "The draft Schedule A already has mortgage interest or property tax, so the submitted Form 1098 amounts were not added on top of it. Submit all Form 1098s together against a clean Schedule A instead.",
          pathDigest: state.pathDigest,
        });
    });
    const refreshedScheduleA =
      needsSaltRefresh && draft.scheduleA !== undefined ? { ...draft.scheduleA, stateAndLocalTaxesCents: mergedWithheldCents } : undefined;
    return {
      scheduleA: refreshedScheduleA,
      form1098s: undefined,
      scheduleAApplied: refreshedScheduleA !== undefined,
      form1098Applied: false,
      seededSkippedForm1098s: new Set<object>(),
      deduplicatedCount: 0,
      lifecycleWarnings: [],
    };
  }
  const baseForm1098s = draft.form1098s ?? [];
  const incomingSources = incomingLifecycleSources(activeForm1098s, lifecycles);
  const form1098Merged =
    activeForm1098s.length > 0
      ? mergeRecordKind("form1098s", baseForm1098s, activeForm1098s, incomingSources ? { incomingSources } : undefined)
      : undefined;
  const form1098Life = form1098Merged
    ? reconcileCrossBatchKind({
        kind: "form1098s",
        existingCount: baseForm1098s.length,
        merged: form1098Merged.records,
        sources: form1098Merged.sources,
        keptIncoming: form1098Merged.keptIncoming,
      })
    : undefined;
  let deduplicatedCount = 0;
  const lifecycleWarnings: IngestPipelineResult["importWarnings"] = [];
  if (form1098Merged && form1098Life) {
    deduplicatedCount = form1098Merged.skipped;
    lifecycleWarnings.push(...form1098Life.warnings);
    for (const skipped of [...form1098Merged.skippedRecords, ...form1098Life.supersededIncoming]) excluded.add(skipped);
  }
  const keptNewForm1098s = form1098Life?.keptIncoming ?? [];
  const supersededBaseForm1098s = form1098Life?.supersededExisting ?? [];
  const hasForm1098Changes = keptNewForm1098s.length > 0 || supersededBaseForm1098s.length > 0;
  const needsInitialScheduleASeed = !scheduleAPopulated && activeForm1098s.length > 0 && (form1098Life?.records.length ?? 0) > 0;
  const shouldSeedScheduleA = hasForm1098Changes || needsInitialScheduleASeed;
  const seededSkippedForm1098s = new Set<object>(needsInitialScheduleASeed ? (form1098Merged?.skippedRecords ?? []) : []);
  let scheduleA: TaxReturnInputDraft["scheduleA"];
  let form1098s: TaxReturnInput["form1098s"];
  let scheduleAApplied = false;
  if (shouldSeedScheduleA || needsSaltRefresh) {
    const baseScheduleA = excludeForm1098Contributions(draft.scheduleA, supersededBaseForm1098s);
    const seedForm1098s = shouldSeedScheduleA ? (scheduleAPopulated ? keptNewForm1098s : (form1098Life?.records ?? keptNewForm1098s)) : [];
    const incomingScheduleA =
      seedForm1098s.length > 0
        ? assembleScheduleAWithSeeding({
            baseScheduleA: undefined,
            form1098s: seedForm1098s,
            sources: mergedRecords,
            filingStatus,
            scheduleCOwner,
          }).scheduleA
        : undefined;
    const mergedScheduleA = mergeScheduleAWithSeeding({
      base: baseScheduleA,
      incoming: incomingScheduleA,
      baseWithheldCents: draftWithheldCents,
      incomingWithheldCents: mergedWithheldCents,
      mergedWithheldCents,
      skippedWithheldCents: 0,
      lumpSumItemizedCents: draft.itemizedDeductionsCents,
    });
    scheduleAApplied = mergedScheduleA !== undefined && mergedScheduleA !== draft.scheduleA;
    if (scheduleAApplied) scheduleA = mergedScheduleA;
    if (form1098Life && hasForm1098Changes) {
      form1098s = form1098Life.records;
      const f1098Warning = form1098ImportWarning(keptNewForm1098s, filingStatus);
      if (f1098Warning) warningsList.push({ code: "form_1098", message: f1098Warning.message });
    } else if (needsInitialScheduleASeed && scheduleAApplied && form1098Life) {
      const f1098Warning = form1098ImportWarning(form1098Life.records, filingStatus);
      if (f1098Warning) warningsList.push({ code: "form_1098", message: f1098Warning.message });
    }
  }
  return {
    scheduleA,
    form1098s,
    scheduleAApplied,
    form1098Applied: scheduleAApplied && shouldSeedScheduleA,
    seededSkippedForm1098s: scheduleAApplied ? seededSkippedForm1098s : new Set<object>(),
    deduplicatedCount,
    lifecycleWarnings,
  };
}
