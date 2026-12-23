import type { Dispatch, ReactNode, RefObject, SetStateAction } from "react";
import { useMemo } from "react";
import type { IngestProgress } from "../../pipeline/types.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { FilingStateCode } from "../../tax/index.js";
import { planInterview } from "../../tax/interview/plan.js";
import { Alert } from "../components/primitives.js";
import { SkipLink } from "../components/SkipLink.js";
import { HubConflictBanner, HubSyncBadge } from "../hub/HubSyncStatus.js";
import type { HubSyncView } from "../hub/use-hub-sync.js";
import { ManualEntryCard } from "../review/ManualEntryCard.js";
import { type ExportMode, ReturnBar, type ReturnOptions } from "../review/ReturnBar.js";
import { INVALID_AMOUNTS_ERROR, ReturnFileActions, type usePdfExport, type useReturnFiles } from "../review/ReturnFileActions.js";
import { INVALID_FIELD_ANCHOR } from "../shared/review-targets.js";
import type { ExportTarget } from "../shared/state-machines.js";
import type { summarizeImportedDocs } from "../upload/imported-docs.js";
import { ingestProgressText } from "../upload/ingest-request.js";
import { UploadPanel } from "../upload/UploadPanel.js";
import type { QueuedFileStatus } from "../upload/upload-recovery.js";
import type { CarryforwardUploadStatus, IngestMode } from "../upload/upload-types.js";
import type { useLocalBatchState } from "../upload/use-local-batch.js";
import { ReturnResultsSection } from "./ReturnResultsSection.js";
import type { BridgeNotice } from "./use-local-bridge.js";
import type { useWorkspacePrefs } from "./use-workspace-prefs.js";
import { WorkspaceBanners, WorkspaceFooter, WorkspaceHeader } from "./WorkspaceChrome.js";
import { DraftRecoveryBanner, type WorkspaceDraftGuards, WorkspaceGuardDialogs } from "./WorkspaceGuards.js";
import { useReturnDocument, useWorkbenchUi } from "./workspace-context.js";
import { extractBrowserPdfTextLazy, LazyCrossCheckPanel, LazyFilingTracker } from "./workspace-lazy.js";

interface WorkspaceChromeControls {
  headerState: "none" | FilingStateCode | null;
  stateCalculated: boolean;
  isSample: boolean;
  options: ReturnOptions;
  exportMode: ExportMode;
  busy: ExportTarget | null;
  optedIn: boolean;
  prefs: ReturnType<typeof useWorkspacePrefs>;
  workspaceMainRef: RefObject<HTMLElement | null>;
  pdfExport: ReturnType<typeof usePdfExport>;
  returnFiles: ReturnType<typeof useReturnFiles>;
  onHome: () => void;
  loadSample: (confirmed: boolean) => void;
  startBlankReturn: () => void;
  clearReturn: (keepWorkspace?: boolean) => void;
  canUndo: boolean;
  canRedo: boolean;
  stepHistory: (direction: "undo" | "redo") => void;
  calculateIntoDoc: (next: TaxReturnInputDraft, commitInput: boolean) => void;
}

interface WorkspaceSessionNotices {
  error: string | null;
  setError: Dispatch<SetStateAction<string | null>>;
  ingestNotice: string | null;
  bridgeNotice: BridgeNotice | null;
  holdsWorkspaceReturn: boolean;
  confirmSampleReplace: boolean;
  setConfirmSampleReplace: Dispatch<SetStateAction<boolean>>;
  optInDismissed: boolean;
  resumeAvailable: boolean;
  retainedConflict: boolean;
  keepDraftOnDevice: () => void;
  dontKeepDraft: () => void;
  resumeSavedDraft: () => void;
}

interface WorkspaceUploadControls {
  files: File[];
  loading: boolean;
  ingestProgress: IngestProgress | null;
  names: { primary: string; spouse: string };
  focusUpload: boolean;
  privacyConsent: boolean;
  localBatch: ReturnType<typeof useLocalBatchState>;
  carryforwardStatus: CarryforwardUploadStatus | null;
  ingestMode: IngestMode;
  importedDocs: ReturnType<typeof summarizeImportedDocs>;
  fileStatuses: ReadonlyMap<File, QueuedFileStatus>;
  readyFiles: File[];
  failedFiles: File[];
  canRetryUpload: boolean;
  setIngestMode: Dispatch<SetStateAction<IngestMode>>;
  setPrivacyConsent: Dispatch<SetStateAction<boolean>>;
  setNames: Dispatch<SetStateAction<{ primary: string; spouse: string }>>;
  handleAddFiles: (added: File[]) => void;
  filterQueuedFiles: (keep: (file: File, index: number) => boolean) => void;
  runIngest: (targetFiles?: readonly File[]) => Promise<void>;
}

interface WorkspaceViewProps {
  chrome: WorkspaceChromeControls;
  session: WorkspaceSessionNotices;
  upload: WorkspaceUploadControls;
  draftGuards: WorkspaceDraftGuards;
  hubControl?: ReactNode;
  workpaperControl?: ReactNode;
  hubSync?: HubSyncView;
}

export function WorkspaceView({ chrome, session, upload, draftGuards, hubControl, workpaperControl, hubSync }: WorkspaceViewProps) {
  const { taxInput, priorSummary, result, readiness, openFindings, pdfs, onOptionsChange } = useReturnDocument();
  const { active = true, tab, onTabChange, onJump } = useWorkbenchUi();
  const { isSample, options, exportMode, prefs, pdfExport, startBlankReturn, clearReturn, loadSample } = chrome;
  const { error, setError, confirmSampleReplace, retainedConflict, bridgeNotice, holdsWorkspaceReturn } = session;
  const { files, loading, failedFiles, readyFiles, runIngest } = upload;
  const { answers, inventory, expectedIncomeTypes } = prefs;
  const missing = useMemo(
    () =>
      taxInput && (inventory.length || Object.keys(answers).length)
        ? planInterview(taxInput, answers, priorSummary, expectedIncomeTypes, inventory).missing
        : [],
    [taxInput, answers, priorSummary, expectedIncomeTypes, inventory],
  );
  const calculating = taxInput !== null && result === null && !error;

  const documentsPanel = (
    <div className={taxInput ? "docs-step-grid" : "docs-inline"}>
      <ReturnFileActions {...chrome.returnFiles.props} workpaperControl={workpaperControl} />
      {!taxInput && <ManualEntryCard onStartBlank={startBlankReturn} />}
      <UploadPanel
        photoEpoch={prefs.planEpoch}
        files={files}
        loading={loading}
        names={upload.names}
        focusUpload={upload.focusUpload}
        compact={false}
        active={active}
        privacyConsent={upload.privacyConsent}
        localOnly={upload.localBatch.batchLocalOnly}
        carryforwardStatus={upload.carryforwardStatus}
        hasReturn={taxInput !== null}
        isSample={isSample}
        ingestMode={upload.ingestMode}
        importedDocs={upload.importedDocs}
        fileStatuses={upload.fileStatuses}
        onIngestModeChange={upload.setIngestMode}
        onPrivacyConsentChange={upload.setPrivacyConsent}
        onNamesChange={(field: "primary" | "spouse", value: string) => upload.setNames((current) => ({ ...current, [field]: value }))}
        onAddFiles={upload.handleAddFiles}
        onRemoveFile={(index: number) => upload.filterQueuedFiles((_, position) => position !== index)}
        onProcess={() => void runIngest()}
        onRetryFile={(index: number) => files[index] && void runIngest([files[index]])}
        onRetryFailed={() => failedFiles.length > 0 && void runIngest(failedFiles)}
        onImportReady={() => readyFiles.length > 0 && void runIngest(readyFiles)}
        onManualEntry={taxInput ? () => onTabChange("review") : startBlankReturn}
      />
    </div>
  );

  return (
    <div className={`shell workspace${taxInput ? " workspace-loaded" : ""}`}>
      <SkipLink />
      <WorkspaceHeader
        visible={active}
        state={chrome.headerState}
        stateCalculated={chrome.stateCalculated}
        hasReturn={taxInput !== null}
        hasPlanningWork={draftGuards.hasPlanningWork}
        isSample={isSample}
        onHome={chrome.onHome}
        onLoadSample={() => loadSample(false)}
        onStartBlank={startBlankReturn}
        onClear={clearReturn}
        canUndo={chrome.canUndo}
        canRedo={chrome.canRedo}
        onUndo={() => chrome.stepHistory("undo")}
        onRedo={() => chrome.stepHistory("redo")}
        lastSavedAt={prefs.lastSavedAt}
        holdsWorkspaceReturn={holdsWorkspaceReturn}
        persisted={chrome.optedIn && prefs.lastSavedAt !== null}
        onClearSaved={clearReturn}
        storageBadge={hubSync?.active ? <HubSyncBadge hub={hubSync} /> : null}
      />

      <main id={active ? "main-content" : undefined} tabIndex={-1} className="workspace-main" ref={chrome.workspaceMainRef}>
        <h1 className="visually-hidden">Tax Return Workspace</h1>
        {missing.length > 0 && (
          <Alert tone="warning" title="Missing documents">
            <ul>
              {missing.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </Alert>
        )}
        <DraftRecoveryBanner notice={draftGuards.recoveryNotice} onDismiss={draftGuards.onDismissRecoveryNotice} />
        {hubSync && <HubConflictBanner hub={hubSync} />}
        <WorkspaceBanners
          bridgeNotice={bridgeNotice}
          holdsWorkspaceReturn={holdsWorkspaceReturn}
          calculating={calculating}
          isSample={isSample}
          onStartBlank={startBlankReturn}
          readiness={readiness}
          exportMode={exportMode}
          showFindings={result !== null && tab !== "review"}
          openFindings={openFindings}
          pdfs={pdfs}
          error={error}
          canRetry={taxInput !== null && result === null}
          canRetryUpload={upload.canRetryUpload}
          retryUploadLabel={failedFiles.length > 0 ? "Retry failed" : "Retry upload"}
          ingestNotice={session.ingestNotice}
          exportNotice={pdfExport.exportNotice}
          storageUnavailable={prefs.storageUnavailable}
          confirmSampleReplace={confirmSampleReplace}
          draftOptIn={(taxInput !== null || draftGuards.hasPlanningWork) && !isSample && !chrome.optedIn && !hubSync?.active}
          draftOptInDismissed={session.optInDismissed}
          resumeAvailable={session.resumeAvailable && (taxInput === null || retainedConflict)}
          retainedConflict={retainedConflict}
          onConfirmSampleReplace={() => loadSample(true)}
          onCancelSampleReplace={() => session.setConfirmSampleReplace(false)}
          onKeepDraftOnDevice={session.keepDraftOnDevice}
          onDontKeepDraft={session.dontKeepDraft}
          onResumeSavedDraft={session.resumeSavedDraft}
          onClearSavedDraft={retainedConflict ? () => clearReturn(true) : clearReturn}
          onReview={() => onTabChange("review")}
          onJump={onJump}
          onRetry={() => void (taxInput && chrome.calculateIntoDoc(taxInput, false))}
          onJumpToInvalid={error === INVALID_AMOUNTS_ERROR ? () => onJump(INVALID_FIELD_ANCHOR) : undefined}
          onRetryUpload={() => void runIngest(failedFiles.length > 0 ? failedFiles : undefined)}
          onDismissError={() => setError(null)}
        />
        <ReturnBar
          {...options}
          loading={loading}
          hasReturn={taxInput !== null}
          hasResult={result !== null}
          calculating={calculating}
          exportMode={exportMode}
          busy={chrome.busy}
          draft={readiness?.status === "draft"}
          savedYears={draftGuards.savedYears}
          hubControl={hubControl}
          onOptionsChange={onOptionsChange}
          showTransferSheetFallback={pdfExport.transferSheetFallback && readiness?.status !== "draft"}
          onExport={() => void (exportMode === "unsupported" ? pdfExport.downloadTransferSheet() : pdfExport.downloadPdf(false))}
          onExport8949={() => void pdfExport.downloadPdf(true)}
          onExportTransferSheet={() => (readiness?.status !== "draft" ? void pdfExport.downloadTransferSheet() : undefined)}
        />
        {!taxInput && documentsPanel}
        {loading && <p role="status">{ingestProgressText(upload.ingestProgress, upload.localBatch.batchLocalOnly)}</p>}
        {taxInput && (
          <ReturnResultsSection
            documentsPanel={documentsPanel}
            crossCheckPanel={result ? <LazyCrossCheckPanel result={result} extractPdfText={extractBrowserPdfTextLazy} /> : null}
            filingTrackerPanel={
              !isSample ? (
                <LazyFilingTracker result={result} input={taxInput} progress={prefs.filingProgress} onChange={prefs.setFilingProgress} />
              ) : null
            }
          />
        )}
      </main>
      <WorkspaceGuardDialogs {...draftGuards.dialogs} />
      <WorkspaceFooter />
    </div>
  );
}
