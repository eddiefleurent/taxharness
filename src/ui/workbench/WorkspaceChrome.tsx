import { type ComponentProps, type ReactNode, useEffect, useState } from "react";
import type { StateCode } from "../../tax/core/schemas.js";
import { ConfirmDialog } from "../components/ConfirmDialog.js";
import { BrandMark } from "../components/icons.js";
import { Alert, Badge, Button, useLiveAnnouncer } from "../components/primitives.js";
import { DraftConflictNotice, SavedDraftPrompt } from "../draft/DraftConflictNotice.js";
import type { ExportMode } from "../draft/return-options.js";
import type { PdfSourceLink } from "../shared/PdfSourceLink.js";
import type { ReviewFinding } from "../shared/review-findings.js";
import { TopbarMenu } from "./TopbarMenu.js";
import type { BridgeNotice } from "./use-local-bridge.js";
import { WorkspaceDraftBadge } from "./WorkspaceDraftBadge.js";

export interface WorkspaceHeaderProps {
  visible?: boolean;
  state: StateCode | null;
  stateCalculated: boolean;
  hasReturn: boolean;
  hasPlanningWork?: boolean;
  isSample?: boolean;
  onHome: () => void;
  onLoadSample: () => void;
  onClear: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  onStartBlank?: () => void;
  help?: ReactNode;
  storageBadge?: ReactNode;
  lastSavedAt?: string | null;
  persisted?: boolean;
  holdsWorkspaceReturn?: boolean;
  onClearSaved?: () => void;
}

export function WorkspaceHeader(props: WorkspaceHeaderProps) {
  const { visible = true, state, stateCalculated, hasReturn, hasPlanningWork = false, isSample = false } = props;
  const { onHome, onLoadSample, onClear, canUndo, canRedo, onUndo, onRedo, onStartBlank, help, lastSavedAt } = props;
  const { persisted = false, holdsWorkspaceReturn = false, onClearSaved, storageBadge } = props;
  const [confirmClear, setConfirmClear] = useState(false);
  const announce = useLiveAnnouncer();
  useEffect(() => {
    if (!hasReturn || !visible) setConfirmClear(false);
  }, [hasReturn, visible]);
  return (
    <>
      <header className="topbar">
        <div className="brand">
          <button type="button" className="brand-home" onClick={onHome} aria-label="TaxHarness Review & Export Workbench">
            <BrandMark />
            <span className="brand-name">TaxHarness</span>
          </button>
          <Badge tone={state === null || state === "none" ? "neutral" : "accent"}>
            {state === null || state === "none" ? "Federal" : stateCalculated ? `Federal + ${state}` : `Federal · ${state}`}
          </Badge>
        </div>
        <div className="topbar-actions">
          {hasReturn && isSample && (
            <Badge tone="warning" role="status" data-testid="sample-return-badge">
              Sample return
            </Badge>
          )}
          {storageBadge}
          {(hasReturn || hasPlanningWork) && !isSample && !storageBadge && (
            <WorkspaceDraftBadge local={holdsWorkspaceReturn} persisted={persisted} lastSavedAt={lastSavedAt ?? null} />
          )}
          {hasReturn && onUndo && (
            <Button
              variant="ghost"
              size="sm"
              disabled={!canUndo}
              title="Undo (⌘Z / Ctrl+Z)"
              aria-keyshortcuts="Meta+Z Control+Z"
              onClick={() => {
                onUndo();
                announce("Undid last change.");
              }}
            >
              Undo
            </Button>
          )}
          {hasReturn && onRedo && (
            <Button
              variant="ghost"
              size="sm"
              disabled={!canRedo}
              title="Redo (⇧⌘Z / Ctrl+Y)"
              aria-keyshortcuts="Meta+Shift+Z Control+Shift+Z Control+Y"
              onClick={() => {
                onRedo();
                announce("Redid change.");
              }}
            >
              Redo
            </Button>
          )}
          {help}
          <TopbarMenu
            hasReturn={hasReturn}
            persisted={persisted && !holdsWorkspaceReturn}
            onLoadSample={onLoadSample}
            onStartBlank={onStartBlank}
            onClearSaved={onClearSaved}
            onClearRequest={() => setConfirmClear(true)}
          />
        </div>
      </header>
      <ConfirmDialog
        open={confirmClear && hasReturn}
        title="Clear current return?"
        description="This removes your current tax return inputs, calculated results, queued files, checklist, and locally saved draft from this browser. This cannot be undone."
        confirmLabel="Clear return"
        onCancel={() => {
          setConfirmClear(false);
          announce("Clear return canceled.");
        }}
        onConfirm={() => {
          setConfirmClear(false);
          onClear();
          announce("Return cleared.");
        }}
      />
    </>
  );
}

export function WorkspaceBanners({
  calculating,
  isSample = false,
  onStartBlank,
  error,
  canRetry,
  canRetryUpload = false,
  retryUploadLabel = "Retry upload",
  ingestNotice,
  exportNotice = null,
  bridgeNotice = null,
  holdsWorkspaceReturn = false,
  storageUnavailable = false,
  confirmSampleReplace = false,
  draftOptIn = false,
  draftOptInDismissed = false,
  resumeAvailable = false,
  retainedConflict = false,
  onConfirmSampleReplace,
  onCancelSampleReplace,
  onKeepDraftOnDevice,
  onDontKeepDraft,
  onResumeSavedDraft,
  onClearSavedDraft,
  onRetry,
  onJumpToInvalid,
  onRetryUpload,
  onDismissError,
}: {
  calculating: boolean;
  isSample?: boolean;
  onStartBlank?: () => void;
  readiness?: unknown;
  exportMode: ExportMode;
  showFindings: boolean;
  openFindings: readonly ReviewFinding[];
  pdfs?: ComponentProps<typeof PdfSourceLink>["pdfs"];
  error: string | null;
  canRetry: boolean;
  canRetryUpload?: boolean;
  retryUploadLabel?: string;
  ingestNotice: string | null;
  exportNotice?: string | null;
  bridgeNotice?: BridgeNotice | null;
  holdsWorkspaceReturn?: boolean;
  storageUnavailable?: boolean;
  confirmSampleReplace?: boolean;
  draftOptIn?: boolean;
  draftOptInDismissed?: boolean;
  resumeAvailable?: boolean;
  retainedConflict?: boolean;
  onConfirmSampleReplace?: () => void;
  onCancelSampleReplace?: () => void;
  onKeepDraftOnDevice?: () => void;
  onDontKeepDraft?: () => void;
  onResumeSavedDraft?: () => void;
  onClearSavedDraft?: () => void;
  onReview?: () => void;
  onJump?: (anchor: string) => void;
  onRetry: () => void;
  onJumpToInvalid?: () => void;
  onRetryUpload?: () => void;
  onDismissError?: () => void;
}) {
  const canKeepConflictWorkspace = Boolean(draftOptIn && !draftOptInDismissed && onKeepDraftOnDevice && onDontKeepDraft);
  return (
    <>
      {confirmSampleReplace && onConfirmSampleReplace && onCancelSampleReplace && (
        <Alert tone="warning">
          <div className="sample-replace-confirm" data-testid="sample-replace-confirm">
            <span>Replace your saved draft with the sample return?</span>
            <div className="sample-replace-actions">
              <Button size="sm" variant="outline" onClick={onCancelSampleReplace}>
                Keep my draft
              </Button>
              <Button size="sm" variant="primary" onClick={onConfirmSampleReplace} data-testid="confirm-load-sample">
                Load sample
              </Button>
            </div>
          </div>
        </Alert>
      )}
      <DraftConflictNotice visible={retainedConflict && !holdsWorkspaceReturn} canKeep={canKeepConflictWorkspace} />
      {!holdsWorkspaceReturn && resumeAvailable && onResumeSavedDraft && onClearSavedDraft && (
        <SavedDraftPrompt onResume={onResumeSavedDraft} onClear={onClearSavedDraft} conflict={retainedConflict} />
      )}
      {!holdsWorkspaceReturn && draftOptIn && !draftOptInDismissed && onKeepDraftOnDevice && onDontKeepDraft && (
        <Alert tone="info">
          <div className="sample-replace-confirm" data-testid="draft-opt-in">
            <span>
              {retainedConflict
                ? "A saved return already exists in this browser. Keeping this workspace replaces that saved return."
                : "This return is in memory for this tab only. Keep it in this browser to resume after a reload? It is stored unencrypted in this device's browser storage."}
            </span>
            <div className="sample-replace-actions">
              <Button size="sm" variant="outline" onClick={onDontKeepDraft}>
                Don&apos;t keep
              </Button>
              <Button size="sm" variant="primary" onClick={onKeepDraftOnDevice}>
                {retainedConflict ? "Replace saved return with this workspace" : "Keep this return on this device"}
              </Button>
            </div>
          </div>
        </Alert>
      )}
      {storageUnavailable && (
        <Alert tone="warning">
          <span data-testid="storage-unavailable-notice">
            Browser storage is unavailable. Your changes stay in memory for this session and will not survive a reload.
          </span>
        </Alert>
      )}
      {calculating && <Alert tone="info">Calculating return… Draft status and PDF export will update when calculation finishes.</Alert>}
      {isSample && (
        <Alert tone="info">
          <div className="sample-return-banner" data-testid="sample-return-banner">
            <span>
              <strong>Sample return active.</strong>{" "}
              <span className="sample-return-detail">Uploading your own documents will replace this sample return automatically.</span>
            </span>
            {onStartBlank && (
              <Button size="sm" variant="secondary" onClick={onStartBlank}>
                Start blank return
              </Button>
            )}
          </div>
        </Alert>
      )}
      {error && (
        <Alert tone="danger">
          <div className="alert-inline-action">
            <span>{error}</span>
            {canRetry && (
              <Button size="sm" variant="outline" data-testid="retry-calculation" onClick={onRetry}>
                Retry calculation
              </Button>
            )}
            {onJumpToInvalid && (
              <Button size="sm" variant="outline" data-testid="jump-to-invalid-field" onClick={onJumpToInvalid}>
                Jump to invalid field
              </Button>
            )}
            {!canRetry && canRetryUpload && onRetryUpload && (
              <Button size="sm" variant="outline" className="alert-retry-upload" data-testid="retry-upload" onClick={onRetryUpload}>
                {retryUploadLabel}
              </Button>
            )}
            {onDismissError && (
              <Button size="sm" variant="ghost" data-testid="dismiss-error" onClick={onDismissError}>
                Dismiss
              </Button>
            )}
          </div>
        </Alert>
      )}
      {exportNotice && (
        <Alert tone="info">
          <span data-testid="pdf-export-state-fallback-notice">{exportNotice}</span>
        </Alert>
      )}
      {ingestNotice && <Alert tone="success">{ingestNotice}</Alert>}
      {bridgeNotice && <Alert tone={bridgeNotice.tone}>{bridgeNotice.text}</Alert>}
    </>
  );
}

export { WorkspaceFooter } from "./WorkspaceFooter.js";
