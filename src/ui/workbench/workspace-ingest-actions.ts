import { flushSync } from "react-dom";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { type FiledPacketDraft, type PriorYearReturnSummary, priorSummaryFromFiledPacket } from "../../tax/index.js";
import { type IngestBatch, mergeIngestBatch, mergeSummary } from "../draft/return-merge.js";
import { optionsFromInput, returnDocumentView, workspaceDocumentReadiness } from "../draft/return-state.js";
import { fallbackPriorOptions } from "../draft/setup-wizard.js";
import { classifiedPriorYearPdf, isPriorYearReturnPdf } from "../hub/prior-year-rollover.js";
import { isAbortError } from "../shared/async-guard.js";
import { calculateReturnAsync } from "../shared/cold-load.js";
import { engineNotices } from "../shared/filing-notices.js";
import { newAppendFiles } from "../upload/append-files.js";
import { partitionUploadFiles } from "../upload/carryforward-files.js";
import { applyCarryforwardJsonBatch, applyPrior1040TextBatch, isPrior1040CandidateFile } from "../upload/prior-return-ui.js";
import { applyIngestFailure, pruneFileStatuses } from "../upload/upload-recovery.js";
import { type CarryforwardUploadStatus, isDeterministicOnlyBatch } from "../upload/upload-types.js";
import { executeIngestBatch } from "../upload/use-local-batch.js";
import type { WorkspaceActionDeps } from "./workspace-actions.js";

export function createWorkspaceIngestActions(deps: WorkspaceActionDeps) {
  const {
    setPriorSummary,
    localBatch,
    calcGuard,
    ingestGuard,
    dispatchIngest,
    pdfExport,
    carryforwardGuard,
    returnFiles,
    setError,
    setErrorKind,
    setCarryforwardStatus,
    setIngestNotice,
    prefs,
    setup,
    dispatchDoc,
    setFiles,
    setFileStatuses,
    taxInputRef,
    calculateIntoDoc,
    options,
    confirmedOptions,
    docRef,
    setTab,
    names,
    privacyConsent,
    ingestMode,
    setIngestMode,
    files,
  } = deps;
  function latestPriorTarget() {
    const currentInput = taxInputRef.current ?? returnDocumentView(docRef.current).taxInput;
    const fallback = confirmedOptions ?? fallbackPriorOptions(setup.profile);
    const latestOptions = currentInput ? optionsFromInput(currentInput, fallback) : fallback;
    if (docRef.current.kind === "loaded" && docRef.current.isSample) return { taxInput: null, options: latestOptions };
    return { taxInput: currentInput, options: latestOptions };
  }
  function commitPriorInput(
    { reviewedWarnings: _reviewed, ...nextInput }: TaxReturnInputDraft,
    status: CarryforwardUploadStatus | null,
    summary: PriorYearReturnSummary | null,
  ) {
    const latestDoc = returnDocumentView(docRef.current);
    setError(null);
    setCarryforwardStatus(status);
    if (summary) setPriorSummary(summary);
    setup.confirmWith(optionsFromInput(nextInput, setup.confirmedOptions ?? fallbackPriorOptions(setup.profile)));
    taxInputRef.current = nextInput;
    dispatchDoc({
      type: "replace",
      taxInput: nextInput,
      result: null,
      audit: latestDoc.audit,
      ...(latestDoc.importSources ? { importSources: latestDoc.importSources } : {}),
      confirmations: latestDoc.confirmations,
      importWarnings: latestDoc.importWarnings,
      totalCostUsd: latestDoc.totalCostUsd ?? 0,
    });
    calculateIntoDoc(nextInput, false);
  }
  function appendQueuedFiles(added: File[]) {
    setFiles((current) => [...current, ...added]);
    if (docRef.current.kind === "loaded") setTab("documents");
  }
  function handleAddFiles(added: File[]) {
    const { jsonFiles, ingestFiles, snapshotFiles } = partitionUploadFiles(added);
    if (snapshotFiles[0]) returnFiles.loadSnapshot(snapshotFiles[0]);
    const textFiles = ingestFiles.filter(isPrior1040CandidateFile);
    const targetYear = latestPriorTarget().options.taxYear;
    const priorPdf = deps.setPriorYearPdf ? ingestFiles.find((file) => isPriorYearReturnPdf(file, targetYear)) : undefined;
    if (priorPdf) deps.setPriorYearPdf?.(priorPdf);
    const directFiles = ingestFiles.filter((file) => !isPrior1040CandidateFile(file) && file !== priorPdf);
    if (directFiles.length > 0) appendQueuedFiles(directFiles);
    if (jsonFiles.length === 0 && textFiles.length === 0) return;
    const { gen } = carryforwardGuard.start();
    void (async () => {
      try {
        if (jsonFiles.length > 0) {
          const res = await applyCarryforwardJsonBatch(jsonFiles, latestPriorTarget);
          if (!carryforwardGuard.isCurrent(gen)) return;
          if (!res.ok) setCarryforwardStatus(res.status);
          else commitPriorInput(res.nextInput, res.status, res.summary);
        }
        if (textFiles.length > 0) {
          const res = await applyPrior1040TextBatch(textFiles, latestPriorTarget);
          if (!carryforwardGuard.isCurrent(gen)) return;
          if (res.nextInput) commitPriorInput(res.nextInput, res.status, res.matched);
          else if (res.status) setCarryforwardStatus(res.status);
          if (res.remaining.length > 0) appendQueuedFiles(res.remaining);
        }
      } finally {
        carryforwardGuard.finish(gen);
      }
    })();
  }
  function applyPriorYearRollover(nextInput: TaxReturnInputDraft, draft: FiledPacketDraft) {
    carryforwardGuard.cancel();
    deps.setPriorYearPdf?.(null);
    const message = `Added reviewed carryovers from your filed ${draft.taxYear ?? "prior-year"} return.`;
    commitPriorInput(nextInput, { kind: "success", message }, priorSummaryFromFiledPacket(draft));
  }
  function queuePriorYearPdf(file: File) {
    deps.setPriorYearPdf?.(null);
    appendQueuedFiles([file]);
  }
  const handleAddMissingFiles = (added: File[]) => {
    setIngestMode("append");
    handleAddFiles(added);
  };
  function filterQueuedFiles(keep: (file: File, index: number) => boolean) {
    setFiles((current) => {
      const next = current.filter(keep);
      setFileStatuses((statuses) => pruneFileStatuses(statuses, next));
      return next;
    });
  }
  async function runIngest(targetFiles?: readonly File[]) {
    const submittedFiles = targetFiles ? [...targetFiles] : [...files];
    const targetLocalOnly = targetFiles ? isDeterministicOnlyBatch(submittedFiles) : localBatch.batchLocalOnly;
    if (submittedFiles.length === 0 || (!privacyConsent && !targetLocalOnly) || ingestGuard.inFlight()) return;
    const { gen, signal } = ingestGuard.start();
    const appendMode = ingestMode === "append";
    dispatchIngest({ type: "start", gen });
    setError(null);
    let uploads = submittedFiles;
    try {
      const current = docRef.current;
      const previous =
        appendMode && current.kind === "loaded" && !current.isSample
          ? current.importSources?.files.filter((_, index) => !current.taxInput.unreadPages?.some((page) => page.document === index + 1))
          : undefined;
      uploads = previous?.length ? await newAppendFiles(previous, submittedFiles) : submittedFiles;
      if (!ingestGuard.isCurrent(gen)) return;
      if (!uploads.length) {
        filterQueuedFiles((file) => !submittedFiles.includes(file));
        setIngestNotice("These files are already on your return.");
        return;
      }
      const outcome = await executeIngestBatch({
        files: uploads,
        options,
        names,
        privacyConsent,
        signal,
        onProgress: (progress) => {
          if (ingestGuard.isCurrent(gen)) flushSync(() => dispatchIngest({ type: "progress", gen, progress }));
        },
      });
      if (!ingestGuard.isCurrent(gen)) return;
      if (outcome.kind === "needs_consent") {
        setErrorKind("ingest");
        setError("Confirm the privacy notice above to upload PDFs or unstructured files.");
        return;
      }
      const { data } = outcome;
      const importedInput = { ...data.taxInput, roundingMode: options.roundingMode };
      const classifiedPrior = deps.setPriorYearPdf
        ? classifiedPriorYearPdf(data.audit ?? [], uploads, data.priorReturnSummary?.priorTaxYear, Number(options.taxYear))
        : undefined;
      const append = appendMode && docRef.current.kind === "loaded" && !docRef.current.isSample;
      const calculated =
        append || data.result.federal.roundingMode === importedInput.roundingMode ? data.result : await calculateReturnAsync(importedInput);
      if (!ingestGuard.isCurrent(gen)) return;
      pdfExport.cancel();
      carryforwardGuard.cancel();
      returnFiles.cancelSnapshotLoad();
      setIngestNotice(null);
      if (classifiedPrior) deps.setPriorYearPdf?.(classifiedPrior);
      if (append) {
        if (data.priorReturnSummary) setPriorSummary(data.priorReturnSummary);
        return appendBatch(
          {
            taxInput: importedInput,
            audit: data.audit,
            fileIntake: data.fileIntake,
            files: outcome.unlockedFiles ?? uploads,
            records: data.recordSources,
            importWarnings: data.importWarnings,
            totalCostUsd: data.totalCostUsd ?? 0,
          },
          submittedFiles,
        );
      }
      deps.onReplaceReturn?.();
      calcGuard.cancel();
      prefs.resetPrefs(false, true);
      setPriorSummary(data.priorReturnSummary ?? null);
      setup.confirmWith(optionsFromInput(importedInput, options));
      dispatchDoc({
        type: "replace",
        taxInput: importedInput,
        result: calculated,
        audit: data.audit,
        importSources: { fileIntake: data.fileIntake, files: outcome.unlockedFiles ?? uploads, records: data.recordSources },
        importWarnings: data.importWarnings,
        totalCostUsd: data.totalCostUsd ?? 0,
      });
      filterQueuedFiles((file) => !submittedFiles.includes(file));
      const readinessAfter = workspaceDocumentReadiness(importedInput, calculated, options.state).readiness;
      setTab(engineNotices(calculated).blocking.length > 0 || readinessAfter?.status === "draft" ? "review" : "results");
    } catch (err) {
      if (isAbortError(err) || !ingestGuard.isCurrent(gen)) return;
      setErrorKind("ingest");
      setFileStatuses((current) => applyIngestFailure(current, uploads, err));
      setError(err instanceof Error ? err.message : "Import failed");
    } finally {
      ingestGuard.finish(gen);
      dispatchIngest({ type: "finish", gen });
    }
  }
  function appendBatch(batch: IngestBatch, submittedFiles: readonly File[]) {
    if (docRef.current.kind !== "loaded") return;
    const merged = mergeIngestBatch(docRef.current, batch);
    dispatchDoc({ type: "merge", batch });
    filterQueuedFiles((file) => !submittedFiles.includes(file));
    setIngestNotice(mergeSummary(merged.stats));
    if (!merged.stats.changed && docRef.current.result !== null) return;
    calcGuard.cancel();
    calculateIntoDoc(merged.taxInput, false);
  }
  return { handleAddFiles, handleAddMissingFiles, filterQueuedFiles, runIngest, applyPriorYearRollover, queuePriorYearPdf };
}
export type WorkspaceIngestActions = ReturnType<typeof createWorkspaceIngestActions>;
