import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { FilingReadiness, PriorYearReturnSummary } from "../../tax/index.js";
import type { ReturnOptions } from "../../workspace/return-options.js";
import { FiledOwner } from "../amend/FiledPicker.js";
import { DEVICE_OWNER } from "../draft/draft-keys.js";
import { loadDraftResult } from "../draft/draft-store.js";
import { exportModeFor } from "../draft/return-options.js";
import {
  optionsFromInput,
  reduceReturnDocument,
  returnDocumentView,
  workspaceDocumentReadiness,
  workspaceOpenFindings,
} from "../draft/return-state.js";
import { fallbackPriorOptions, SAMPLE_DEFAULT_OPTIONS, useSetupProfile } from "../draft/setup-wizard.js";
import { flushPendingCommits } from "../draft/use-debounced-commit.js";
import { useJsonDraft } from "../draft/use-json-draft.js";
import { useReturnEditing } from "../draft/use-return-editing.js";
import { HubDrawer } from "../hub/HubDrawer.js";
import type { HubActiveReturn } from "../hub/hub-client.js";
import { PriorYearRolloverModal } from "../hub/PriorYearRolloverModal.js";
import { useHubReload } from "../hub/use-hub-reload.js";
import { useHubSync } from "../hub/use-hub-sync.js";
import { WorkpaperModal } from "../hub/WorkpaperModal.js";
import { usePdfExport, useReturnFiles } from "../review/ReturnFileActions.js";
import { useRequestGuard } from "../shared/async-guard.js";
import { useHubExportScope } from "../shared/export-scope.js";
import { usePdfSources } from "../shared/PdfSourceLink.js";
import { INVALID_FIELD_ANCHOR, useRecordJump } from "../shared/review-targets.js";
import { INITIAL_INGEST_PHASE, reduceIngestPhase } from "../shared/state-machines.js";
import type { WorkspaceProps } from "../shared/workspace-types.js";
import { summarizeImportedDocs } from "../upload/imported-docs.js";
import { partitionRecoveryFiles, type QueuedFileStatus } from "../upload/upload-recovery.js";
import type { CarryforwardUploadStatus, IngestMode } from "../upload/upload-types.js";
import { useLocalBatchState } from "../upload/use-local-batch.js";
import { bridgeDraftPolicy, useLocalBridge } from "./use-local-bridge.js";
import { useWorkspaceDialogs } from "./use-workspace-dialogs.js";
import { useWorkspaceDraft } from "./use-workspace-draft.js";
import { useWorkspaceFocus } from "./use-workspace-focus.js";
import { useWorkspaceGuards } from "./use-workspace-guards.js";
import { useWorkspacePrefs } from "./use-workspace-prefs.js";
import { createSeedReturnDocument, useWorkspaceSeeds } from "./use-workspace-seeds.js";
import { CORRUPT_DRAFT_RECOVERY_NOTICE } from "./use-year-switch.js";
import { WorkspaceView } from "./WorkspaceView.js";
import { createWorkspaceActions, type WorkspaceActions } from "./workspace-actions.js";
import { type ReturnDocumentValue, WorkbenchProviders, type WorkbenchUiValue, type WorkspaceTab } from "./workspace-context.js";
import { createWorkspaceIngestActions, type WorkspaceIngestActions } from "./workspace-ingest-actions.js";
import "./workspace.css";
import "./workspace-mobile.css";

export type { WorkspaceProps };
export function Workspace(props: WorkspaceProps) {
  const { visible = true, startWithSample = false, focusUpload = false, draftSaveDelayMs } = props;
  const { focusKey = 0, seedKey = 0, ownerId = DEVICE_OWNER, canAutoRestore = false } = props;
  const { resumeRequested = false, onHome } = props;
  const workspaceMainRef = useRef<HTMLElement | null>(null);
  const workspaceActionsRef = useRef<(WorkspaceActions & WorkspaceIngestActions) | null>(null);
  const canRestoreAutomatically = canAutoRestore;
  const [initialLoad] = useState(() =>
    canRestoreAutomatically || resumeRequested ? loadDraftResult(undefined, undefined, { ownerId }) : { draft: null, corrupt: false },
  );
  const restored = initialLoad.draft;
  const [draftRecoveryNotice, setDraftRecoveryNotice] = useState<string | null>(() =>
    initialLoad.corrupt ? CORRUPT_DRAFT_RECOVERY_NOTICE : null,
  );
  const setup = useSetupProfile(restored, startWithSample);
  const [names, setNames] = useState({ primary: "", spouse: "" });
  const [files, setFiles] = useState<File[]>([]);
  const [ingestPhase, dispatchIngest] = useReducer(reduceIngestPhase, INITIAL_INGEST_PHASE);
  const ingestGuard = useRequestGuard();
  const carryforwardGuard = useRequestGuard();
  const [error, setError] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<"ingest" | "calc" | "other">("other");
  const [fileStatuses, setFileStatuses] = useState<ReadonlyMap<File, QueuedFileStatus>>(() => new Map());
  const [carryforwardStatus, setCarryforwardStatus] = useState<CarryforwardUploadStatus | null>(null);
  const [priorSummary, setPriorSummary] = useState<PriorYearReturnSummary | null>(() => restored?.priorSummary ?? null);
  const [tab, setTab] = useState<WorkspaceTab>(() => (focusUpload ? "documents" : "results"));
  const [ingestMode, setIngestMode] = useState<IngestMode>("append");
  const [ingestNotice, setIngestNotice] = useState<string | null>(null);
  const [priorYearPdf, setPriorYearPdf] = useState<File | null>(null);
  useEffect(() => {
    if (focusUpload) setTab("documents");
  }, [focusUpload]);
  const prefs = useWorkspacePrefs(restored);
  const [doc, dispatchDoc] = useReducer(reduceReturnDocument, undefined, () => createSeedReturnDocument(restored, startWithSample));
  const {
    reviewVersion,
    taxInput,
    result,
    previousResult,
    previousInput,
    canUndo,
    canRedo,
    audit,
    importSources,
    confirmations,
    importWarnings,
    totalCostUsd,
    isSample,
    serverReadiness,
    serverReadinessEpoch,
  } = returnDocumentView(doc);
  const serverReadinessEpochRef = useRef(serverReadinessEpoch);
  serverReadinessEpochRef.current = serverReadinessEpoch;
  const importedDocs = useMemo(() => summarizeImportedDocs(audit, importSources?.files, importSources?.fileIntake), [audit, importSources]);
  const confirmedOptions: ReturnOptions | null =
    doc.kind === "loaded" ? optionsFromInput(doc.taxInput, setup.confirmedOptions ?? SAMPLE_DEFAULT_OPTIONS) : setup.confirmedOptions;
  const options: ReturnOptions = confirmedOptions ?? fallbackPriorOptions(setup.profile);
  const { taxYear, state } = options;
  const onServerReadiness = useCallback(
    (next: FilingReadiness, submittedInput?: TaxReturnInputDraft, epoch?: number) =>
      dispatchDoc({
        type: "set_server_readiness",
        readiness: next,
        ...(submittedInput ? { submittedInput } : {}),
        ...(epoch !== undefined ? { epoch } : {}),
      }),
    [],
  );
  const hasTaxInput = taxInput !== null;
  const w2s = taxInput?.w2s;
  const openFindings = useMemo(
    () => workspaceOpenFindings(hasTaxInput, w2s, audit, confirmations, importSources?.records),
    [hasTaxInput, w2s, audit, confirmations, importSources?.records],
  );
  const returnFiles = useReturnFiles({
    options: confirmedOptions,
    taxInput,
    priorSummary,
    result,
    confirmations,
    importWarnings,
    deferredCategories: prefs.deferredCategories,
    checkedTransferLines: prefs.checkedTransferLines,
    expectedIncomeTypes: prefs.expectedIncomeTypes,
    filingProgress: prefs.filingProgress,
    inventory: prefs.inventory,
    answers: prefs.answers,
    importSources,
    audit,
    onRestore: (snapshot) => workspaceActionsRef.current?.restoreSnapshot(snapshot),
  });
  const pdfs = usePdfSources(importSources?.files);
  const { confirmSampleReplace, setConfirmSampleReplace } = useWorkspaceDialogs({
    visible,
    initialSampleReplace: Boolean(startWithSample && restored),
  });
  const exportMode = exportModeFor(taxYear);
  const jumpToRecord = useRecordJump(taxInput !== null && tab === "review");
  const pdfExport = usePdfExport({
    taxInput,
    result,
    onInvalidAmounts: () => openRecord(INVALID_FIELD_ANCHOR),
    onError: setError,
    onServerReadiness,
    getServerReadinessEpoch: () => serverReadinessEpochRef.current,
    getExportScope: () => exportScope,
  });
  const { calcGuard, docRef, taxInputRef, calculateIntoDoc, applyCalculation, stepHistory } = useReturnEditing({
    doc,
    taxInput,
    dispatchDoc,
    setError,
    onCalcError: (message) => {
      setErrorKind("calc");
      setError(message);
    },
    canUndo,
    canRedo,
    visible,
    onBeforeHistoryStep: () => pdfExport.cancel(),
  });
  const hasInvalidField = () => Boolean(workspaceMainRef.current?.querySelector('.review-field [aria-invalid="true"]'));
  const applyRemote = (input: TaxReturnInputDraft) => {
    pdfExport.cancel();
    taxInputRef.current = input;
    dispatchDoc({ type: "apply_calculation", taxInput: input, result: null, exact: true });
    calculateIntoDoc(input, false);
  };
  const hubSync = useHubSync({ taxInput, taxInputRef, hasInvalidField, applyRemote });
  const { workspaceId: hubWorkspaceId, extractionReviews, sidecarError } = hubSync.active ?? {};
  const exportScope = useHubExportScope(hubWorkspaceId, hubSync.flush);
  const { stateCalculated, headerState, readiness } = useMemo(
    () => workspaceDocumentReadiness(taxInput, result, state, serverReadiness, extractionReviews, sidecarError),
    [taxInput, result, state, serverReadiness, extractionReviews, sidecarError],
  );
  const liveBridge = useLocalBridge({
    ...{ taxInput, taxInputRef, dispatchDoc, applyCalculation, calculateIntoDoc, setError },
    hasResult: result !== null,
    beforeFlush: flushPendingCommits,
    resetForWorkspaceReturn: () => {
      hubSync.detach();
      workspaceActionsRef.current?.cancelAsyncWork();
      prefs.resetPrefs();
    },
  });
  const openHubReturn = (input: TaxReturnInputDraft, active: HubActiveReturn) => {
    draftSave.flush();
    if (optedIn || savedYears.includes(active.taxYear)) dontKeepDraft();
    hubSync.detach();
    liveBridge?.unlink();
    workspaceActionsRef.current?.cancelAsyncWork();
    prefs.resetPrefs();
    taxInputRef.current = input;
    dispatchDoc({ type: "replace", taxInput: input, result: null, totalCostUsd: 0, isSample: false });
    hubSync.attach(active, input);
    calculateIntoDoc(input, false);
  };
  useHubReload({
    ...{ enabled: liveBridge === null && !startWithSample, hub: hubSync, taxInputRef, applyRemote, onFailed: setError },
    openReturn: openHubReturn,
  });
  const bridgePolicy = bridgeDraftPolicy(liveBridge, { canAutoRestore: canRestoreAutomatically });

  const loading = ingestPhase.kind === "running";
  const ingestProgress = ingestPhase.kind === "running" ? ingestPhase.progress : null;
  const busy = pdfExport.busy;
  const openRecord = (anchor: string) => {
    if (!taxInputRef.current) workspaceActionsRef.current?.startBlankReturn();
    setTab("review");
    jumpToRecord(anchor);
  };
  function acknowledgeAudit() {
    pdfExport.cancel();
    dispatchDoc({ type: "clear_server_readiness" });
  }
  const {
    optedIn,
    optInDismissed,
    resumeAvailable,
    retainedConflict,
    savedYears,
    refreshSavedYears,
    adoptYearOptIn,
    hasPlanningWork,
    keep: keepDraftOnDevice,
    dismiss: dontKeepDraft,
    reset: resetDraftPersistence,
    resume: resumeSavedDraft,
    draftSave,
  } = useWorkspaceDraft({
    taxInput,
    taxInputRef,
    isSample,
    options,
    confirmations,
    importWarnings,
    importSources,
    audit,
    priorSummary,
    prefs,
    restored,
    ownerId,
    canAutoRestore: bridgePolicy.canAutoRestore,
    resumeRequested,
    onRevoked: () => {
      if (bridgePolicy.discardOnRevoke) workspaceActionsRef.current?.discardWorkspace();
    },
    onResumed: (loaded) => workspaceActionsRef.current?.adoptSavedDraft(loaded),
    persist: bridgePolicy.persist,
    ...(draftSaveDelayMs === undefined ? {} : { draftSaveDelayMs }),
  });
  useWorkspaceSeeds({
    seedKey,
    sample: startWithSample,
    resume: resumeRequested,
    loadSample: () => workspaceActionsRef.current?.loadSample(false),
    flushDraft: draftSave.flush,
    resumeDraft: () => {
      const live = docRef.current;
      if (live.kind === "loaded" && !live.isSample && (live.past.length > 0 || live.future.length > 0)) return;
      resumeSavedDraft();
    },
  });
  const localBatch = useLocalBatchState(files);
  const workspaceActionDeps = {
    ...{ setPriorSummary, localBatch, calcGuard, ingestGuard, dispatchIngest, pdfExport, carryforwardGuard, returnFiles },
    ...{ setError, setErrorKind, setCarryforwardStatus, setIngestNotice, setConfirmSampleReplace, draftSave, prefs, setup, dispatchDoc },
    ...{ workspaceMainRef, setFiles, setNames, setFileStatuses, taxInputRef, calculateIntoDoc },
    ...{ options, confirmedOptions, docRef, applyCalculation, resetDraftPersistence, ownerId, taxInput, isSample, setTab },
    ...{ names, ingestMode, setIngestMode, files, hubWorkspaceId },
    onReplaceReturn: () => {
      hubSync.detach();
      liveBridge?.unlink();
    },
    setPriorYearPdf,
  };
  const workspaceActions = createWorkspaceActions(workspaceActionDeps);
  const workspaceIngestActions = createWorkspaceIngestActions(workspaceActionDeps);
  workspaceActionsRef.current = { ...workspaceActions, ...workspaceIngestActions };
  const { clearReturn, loadSample, startBlankReturn, updateOptions } = workspaceActions;
  const { handleAddFiles, handleAddMissingFiles, runIngest, filterQueuedFiles, applyPriorYearRollover } = workspaceIngestActions;
  const jsonDraft = useJsonDraft(taxInput, reviewVersion, applyCalculation);
  const { handleOptionsChange, guardDialogs } = useWorkspaceGuards({
    ...{ visible, ownerId, taxYear, isSample, optedIn, hasPlanningWork, adoptYearOptIn },
    storageUnavailable: prefs.storageUnavailable,
    bridgeBacked: hubSync.active !== null || (liveBridge?.backed ?? false),
    bridgeLinkLost: liveBridge?.linkLost ?? false,
    bridgeNeedsUnloadWarning: () => hubSync.leavingLosesEdits() || liveBridge?.needsUnloadWarning() === true,
    flushBridge: () => {
      const sent = liveBridge?.flushPending() ?? false;
      return flushPendingCommits() || sent;
    },
    hasInvalidReviewField: hasInvalidField,
    hasReturn: taxInput !== null,
    hasQueuedFiles: files.length > 0,
    hasUnappliedJsonDraft: jsonDraft.dirty,
    hasPendingSave: () => draftSave.hasPendingSave() || hubSync.hasUnsaved(),
    flushDraft: draftSave.flush,
    cancelDraftSave: draftSave.cancel,
    onAdoptSavedYear: (loaded) => workspaceActionsRef.current?.adoptSavedDraft(loaded),
    onSwitchToEmptyYear: (targetYear) => workspaceActionsRef.current?.switchToEmptyYear(targetYear),
    onUpdateOptions: updateOptions,
    onCorruptDraft: setDraftRecoveryNotice,
    onRefreshSavedYears: refreshSavedYears,
  });
  useWorkspaceFocus({ visible, focusKey, focusUpload, focusPlan: props.focusPlan, workspaceMainRef });
  const { failedFiles, readyFiles } = useMemo(() => partitionRecoveryFiles(files, fileStatuses), [files, fileStatuses]);
  const canProcessQueue = files.length > 0 && !loading;
  const canRetryUpload = error !== null && errorKind === "ingest" && !loading && (failedFiles.length > 0 || canProcessQueue);
  const returnDocument: ReturnDocumentValue = {
    ...{ taxInput, result, previousResult, previousInput, readiness, reviewVersion, openFindings, audit, importWarnings, pdfs },
    ...{ totalCostUsd, priorSummary, onServerReadiness, serverReadinessEpoch, jsonDraft },
    records: importSources?.records,
    onChange: applyCalculation,
    onOptionsChange: handleOptionsChange,
    onConfirmFinding: (key, context) => dispatchDoc({ type: "confirm_finding", key, context }),
    onAudit: acknowledgeAudit,
  };
  const workbenchUi: WorkbenchUiValue = {
    ...{
      active: visible,
      hubWorkspaceId,
      exportScope,
      tab,
      onTabChange: setTab,
      onJump: openRecord,
      onAddMissingFiles: handleAddMissingFiles,
    },
    deferredCategories: prefs.deferredCategories,
    expectedIncomeTypes: prefs.expectedIncomeTypes,
    onToggleDeferredCategory: prefs.toggleDeferredCategory,
    checkedTransferLines: prefs.checkedTransferLines,
    onToggleCheckedTransferLine: prefs.toggleCheckedTransferLine,
    onClearCheckedTransferLines: prefs.clearCheckedTransferLines,
    queuedFileCount: files.length,
    canProcessNow: canProcessQueue,
    onProcessNow: () => void runIngest(),
    onOpenDocuments: () => setTab("documents"),
  };
  return (
    <FiledOwner.Provider value={ownerId}>
      <WorkbenchProviders document={returnDocument} ui={workbenchUi}>
        <WorkspaceView
          chrome={{
            ...{ headerState, stateCalculated, isSample, options, exportMode, busy, optedIn, prefs, workspaceMainRef, pdfExport },
            ...{ returnFiles, onHome, loadSample, startBlankReturn, clearReturn, canUndo, canRedo, stepHistory, calculateIntoDoc },
          }}
          session={{
            ...{ error, setError, ingestNotice, confirmSampleReplace, setConfirmSampleReplace, optInDismissed },
            ...{ resumeAvailable, retainedConflict, keepDraftOnDevice, dontKeepDraft, resumeSavedDraft },
            bridgeNotice: liveBridge?.notice ?? null,
            holdsWorkspaceReturn: liveBridge?.holdsWorkspaceReturn ?? false,
          }}
          upload={{
            ...{ files, loading, ingestProgress, names, focusUpload, localBatch, carryforwardStatus, ingestMode },
            ...{ importedDocs, fileStatuses, readyFiles, failedFiles, canRetryUpload, setIngestMode, setNames },
            ...{ handleAddFiles, filterQueuedFiles, runIngest },
          }}
          hubSync={hubSync}
          workpaperControl={<WorkpaperModal activeReturn={hubSync.active} syncStatus={hubSync.status} onFlush={hubSync.flush} />}
          hubControl={<HubDrawer taxInput={taxInput && !isSample ? taxInput : null} store={hubSync} onOpenReturn={openHubReturn} />}
          draftGuards={{
            savedYears,
            hasPlanningWork,
            recoveryNotice: draftRecoveryNotice,
            onDismissRecoveryNotice: () => setDraftRecoveryNotice(null),
            dialogs: guardDialogs,
          }}
        />
      </WorkbenchProviders>
      <PriorYearRolloverModal
        file={priorYearPdf}
        targetTaxYear={options.taxYear}
        taxInput={
          taxInput && !isSample
            ? taxInput
            : { taxYear: options.taxYear, filingStatus: options.filingStatus, state: options.state, roundingMode: options.roundingMode }
        }
        onApply={applyPriorYearRollover}
        onClose={() => setPriorYearPdf(null)}
      />
    </FiledOwner.Provider>
  );
}
