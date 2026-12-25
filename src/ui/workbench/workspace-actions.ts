import type { Dispatch, RefObject, SetStateAction } from "react";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { PriorYearReturnSummary } from "../../tax/index.js";
import type { ReturnOptions } from "../../workspace/return-options.js";
import type { ReturnSnapshot } from "../../workspace/return-snapshot.js";
import { clearDraft, hasDraftEnvelope, type LoadedDraft, summarizeDraft } from "../draft/draft-store.js";
import type { reduceReturnDocument } from "../draft/return-state.js";
import { createBlankReturnInput, isPristineSample } from "../draft/return-state.js";
import { sampleFor } from "../draft/sample-return.js";
import { sampleOptionsFrom, type useSetupProfile } from "../draft/setup-wizard.js";
import { cancelPendingCommits } from "../draft/use-debounced-commit.js";
import type { useReturnEditing } from "../draft/use-return-editing.js";
import { setAdoptionMfsException } from "../review/break-edits.js";
import { clearDeviceRunnerState } from "../review/filing-runner-store.js";
import type { usePdfExport, useReturnFiles } from "../review/ReturnFileActions.js";
import type { useRequestGuard } from "../shared/async-guard.js";
import type { reduceIngestPhase } from "../shared/state-machines.js";
import type { QueuedFileStatus } from "../upload/upload-recovery.js";
import type { CarryforwardUploadStatus, IngestMode } from "../upload/upload-types.js";
import type { useLocalBatchState } from "../upload/use-local-batch.js";
import type { useWorkspaceDraft } from "./use-workspace-draft.js";
import type { useWorkspacePrefs } from "./use-workspace-prefs.js";
import type { WorkspaceTab } from "./workspace-context.js";

type Editing = ReturnType<typeof useReturnEditing>;
export interface WorkspaceActionDeps {
  setPriorSummary: Dispatch<SetStateAction<PriorYearReturnSummary | null>>;
  localBatch: ReturnType<typeof useLocalBatchState>;
  calcGuard: Editing["calcGuard"];
  ingestGuard: ReturnType<typeof useRequestGuard>;
  dispatchIngest: Dispatch<Parameters<typeof reduceIngestPhase>[1]>;
  pdfExport: ReturnType<typeof usePdfExport>;
  carryforwardGuard: ReturnType<typeof useRequestGuard>;
  returnFiles: ReturnType<typeof useReturnFiles>;
  setError: Dispatch<SetStateAction<string | null>>;
  setErrorKind: Dispatch<SetStateAction<"ingest" | "calc" | "other">>;
  setCarryforwardStatus: Dispatch<SetStateAction<CarryforwardUploadStatus | null>>;
  setIngestNotice: Dispatch<SetStateAction<string | null>>;
  setConfirmSampleReplace: Dispatch<SetStateAction<boolean>>;
  draftSave: ReturnType<typeof useWorkspaceDraft>["draftSave"];
  prefs: ReturnType<typeof useWorkspacePrefs>;
  setup: ReturnType<typeof useSetupProfile>;
  dispatchDoc: Dispatch<Parameters<typeof reduceReturnDocument>[1]>;
  workspaceMainRef: RefObject<HTMLElement | null>;
  setFiles: Dispatch<SetStateAction<File[]>>;
  setNames: Dispatch<SetStateAction<{ primary: string; spouse: string }>>;
  setPrivacyConsent: Dispatch<SetStateAction<boolean>>;
  setFileStatuses: Dispatch<SetStateAction<ReadonlyMap<File, QueuedFileStatus>>>;
  taxInputRef: Editing["taxInputRef"];
  calculateIntoDoc: Editing["calculateIntoDoc"];
  options: ReturnOptions;
  confirmedOptions: ReturnOptions | null;
  docRef: Editing["docRef"];
  applyCalculation: Editing["applyCalculation"];
  resetDraftPersistence: ReturnType<typeof useWorkspaceDraft>["reset"];
  ownerId: string;
  taxInput: TaxReturnInputDraft | null;
  isSample: boolean;
  setTab: Dispatch<SetStateAction<WorkspaceTab>>;
  names: { primary: string; spouse: string };
  privacyConsent: boolean;
  ingestMode: IngestMode;
  setIngestMode: Dispatch<SetStateAction<IngestMode>>;
  files: File[];
  hubWorkspaceId?: string | undefined;
  onReplaceReturn?: () => void;
  setPriorYearPdf?: Dispatch<SetStateAction<File | null>>;
}

export function createWorkspaceActions(deps: WorkspaceActionDeps) {
  const {
    setPriorSummary,
    calcGuard,
    ingestGuard,
    dispatchIngest,
    pdfExport,
    carryforwardGuard,
    returnFiles,
    setError,
    setCarryforwardStatus,
    setIngestNotice,
    setConfirmSampleReplace,
    draftSave,
    prefs,
    setup,
    dispatchDoc,
    workspaceMainRef,
    setFiles,
    setNames,
    setPrivacyConsent,
    setFileStatuses,
    taxInputRef,
    calculateIntoDoc,
    options,
    docRef,
    applyCalculation,
    resetDraftPersistence,
    ownerId,
    taxInput,
    isSample,
    setTab,
  } = deps;
  function cancelAsyncWork() {
    setPriorSummary(null);
    calcGuard.cancel();
    ingestGuard.cancel();
    dispatchIngest({ type: "cancel" });
    pdfExport.cancel();
    carryforwardGuard.cancel();
    returnFiles.cancelSnapshotLoad();
    setError(null);
    setCarryforwardStatus(null);
    setIngestNotice(null);
  }

  function beginReplace() {
    cancelPendingCommits();
    deps.onReplaceReturn?.();
    cancelAsyncWork();
  }
  function clearReturn(keepWorkspace = false) {
    cancelPendingCommits();
    resetDraftPersistence();
    clearDraft(ownerId, undefined, undefined, options.taxYear);
    if (keepWorkspace !== true) {
      clearDeviceRunnerState(options.taxYear, deps.hubWorkspaceId);
      discardWorkspace();
    }
  }
  function discardWorkspace() {
    setConfirmSampleReplace(false);
    draftSave.cancel();
    beginReplace();
    prefs.resetPrefs(true);
    discardUploads();
    setup.reset();
    returnFiles.clearStatus();
    dispatchDoc({ type: "clear" });
    workspaceMainRef.current?.focus();
  }
  function discardUploads() {
    setFiles([]);
    setNames({ primary: "", spouse: "" });
    setPrivacyConsent(false);
    setFileStatuses(new Map());
  }
  function adoptSavedDraft(loaded: LoadedDraft) {
    beginReplace();
    setPriorSummary(loaded.priorSummary ?? null);
    discardUploads();
    setup.confirmWith(loaded.options);
    prefs.adoptSaved(loaded);
    if (!loaded.taxInput) {
      taxInputRef.current = null;
      dispatchDoc({ type: "clear" });
      return;
    }
    taxInputRef.current = loaded.taxInput;
    dispatchDoc({
      type: "replace",
      taxInput: loaded.taxInput,
      result: null,
      ...(loaded.audit && loaded.audit.length > 0 ? { audit: loaded.audit } : {}),
      ...(loaded.importSources ? { importSources: { files: [], ...loaded.importSources } } : {}),
      confirmations: loaded.confirmations,
      importWarnings: loaded.importWarnings,
      totalCostUsd: 0,
      isSample: loaded.isSample,
    });
    calculateIntoDoc(loaded.taxInput, false);
  }
  function switchToEmptyYear(targetYear: ReturnOptions["taxYear"]) {
    beginReplace();
    discardUploads();
    prefs.resetPrefs(true);
    taxInputRef.current = null;
    dispatchDoc({ type: "clear" });
    const next: ReturnOptions =
      options.filingStatus === "mfj" && options.qualifyingSurvivingSpouse === true
        ? { ...options, taxYear: targetYear, qualifyingSurvivingSpouse: true }
        : { taxYear: targetYear, filingStatus: options.filingStatus, state: options.state, roundingMode: options.roundingMode };
    setup.confirmWith(next);
  }
  function updateOptions(change: Partial<ReturnOptions>) {
    pdfExport.cancel();
    if (change.taxYear !== undefined && change.taxYear !== options.taxYear) {
      prefs.resetHints();
      prefs.setAnswers({});
      prefs.setFilingProgress({});
      setPriorSummary(null);
    }
    if (change.filingStatus !== undefined && change.filingStatus !== options.filingStatus)
      prefs.setAnswers((current) => ({ ...current, spouseJobs: undefined }));
    const merged: ReturnOptions = { ...options, ...change };
    const next: ReturnOptions =
      merged.filingStatus === "mfj" && merged.qualifyingSurvivingSpouse === true
        ? { ...merged, qualifyingSurvivingSpouse: true }
        : { taxYear: merged.taxYear, filingStatus: merged.filingStatus, state: merged.state, roundingMode: merged.roundingMode };
    setup.confirmWith(next);
    const targetInput = docRef.current.kind === "loaded" ? docRef.current.taxInput : null;
    if (targetInput) {
      let updated: TaxReturnInputDraft = { ...targetInput, ...next };
      if (!next.qualifyingSurvivingSpouse) delete updated.qualifyingSurvivingSpouse;
      if (next.filingStatus !== "mfs" && updated.adoptionCredit?.mfsLivedApartException) {
        updated = setAdoptionMfsException(updated, false);
      }
      applyCalculation(updated);
    }
  }
  function replaceWithReturn(next: TaxReturnInputDraft, nextTab: WorkspaceTab, isSampleReturn = false, keepExpected = false) {
    beginReplace();
    prefs.resetPrefs(false, keepExpected);
    taxInputRef.current = next;
    dispatchDoc({ type: "replace", taxInput: next, result: null, totalCostUsd: 0, ...(isSampleReturn ? { isSample: true } : {}) });
    setTab(nextTab);
    calculateIntoDoc(next, false);
  }
  function loadSample(confirmed: boolean) {
    if (
      !confirmed &&
      ((taxInput !== null && (!isSample || !isPristineSample(taxInput))) || hasDraftEnvelope(ownerId, undefined, options.taxYear))
    ) {
      setConfirmSampleReplace(true);
      return;
    }
    setConfirmSampleReplace(false);
    resetDraftPersistence();
    draftSave.cancel();
    clearDraft(ownerId, undefined, undefined, options.taxYear);
    const sampleOpts = sampleOptionsFrom(setup.profile);
    setup.confirmWith(sampleOpts);
    replaceWithReturn(sampleFor(sampleOpts), "results", true);
  }
  function startBlankReturn() {
    replaceWithReturn(createBlankReturnInput(options), "review", false, true);
  }
  function restoreSnapshot(snapshot: ReturnSnapshot) {
    beginReplace();
    setPriorSummary(snapshot.priorSummary ?? null);
    discardUploads();
    setup.confirmWith(snapshot.options);
    prefs.adoptSaved({
      taxInput: snapshot.taxInput,
      options: snapshot.options,
      confirmations: snapshot.confirmations,
      importWarnings: snapshot.importWarnings,
      summary: summarizeDraft(snapshot.taxInput, snapshot.options.taxYear, new Date(snapshot.savedAt)),
      deferredCategories: snapshot.deferredCategories,
      checkedTransferLines: snapshot.checkedTransferLines,
      expectedIncomeTypes: snapshot.expectedIncomeTypes,
      filingProgress: snapshot.filingProgress,
      inventory: snapshot.inventory,
      answers: snapshot.answers,
      ...(snapshot.importSources ? { importSources: snapshot.importSources } : {}),
      ...(snapshot.audit && snapshot.audit.length > 0 ? { audit: snapshot.audit } : {}),
    });
    prefs.clearSavedMark();
    taxInputRef.current = snapshot.taxInput;
    dispatchDoc({
      type: "replace",
      taxInput: snapshot.taxInput,
      result: null,
      ...(snapshot.audit && snapshot.audit.length > 0 ? { audit: snapshot.audit } : {}),
      ...(snapshot.importSources ? { importSources: { files: [], ...snapshot.importSources } } : {}),
      confirmations: snapshot.confirmations,
      importWarnings: snapshot.importWarnings,
      totalCostUsd: 0,
    });
    setTab("review");
    calculateIntoDoc(snapshot.taxInput, false);
  }
  return {
    cancelAsyncWork,
    clearReturn,
    discardWorkspace,
    adoptSavedDraft,
    switchToEmptyYear,
    updateOptions,
    loadSample,
    startBlankReturn,
    restoreSnapshot,
  };
}
export type WorkspaceActions = ReturnType<typeof createWorkspaceActions>;
