import type { TaxYear } from "../../tax/core/schemas.js";
import type { ReturnOptions } from "../../workspace/return-options.js";
import type { LoadedDraft } from "../draft/draft-store.js";
import { useBeforeUnloadGuard } from "../draft/use-before-unload-guard.js";
import { useYearSwitch } from "./use-year-switch.js";
import type { WorkspaceGuardDialogsProps } from "./WorkspaceGuards.js";

interface UseWorkspaceGuardsOptions {
  visible: boolean;
  ownerId: string;
  taxYear: TaxYear;
  isSample: boolean;
  optedIn: boolean;
  storageUnavailable: boolean;
  bridgeBacked?: boolean;
  bridgeLinkLost?: boolean;
  bridgeNeedsUnloadWarning?: () => boolean;
  flushBridge?: () => boolean;
  hasInvalidReviewField?: () => boolean;
  hasReturn: boolean;
  hasPlanningWork: boolean;
  hasQueuedFiles: boolean;
  hasUnappliedJsonDraft?: boolean;
  hasPendingSave: () => boolean;
  flushDraft: (notify?: boolean) => void;
  cancelDraftSave: () => void;
  adoptYearOptIn: (opted: boolean) => void;
  onAdoptSavedYear: (loaded: LoadedDraft) => void;
  onSwitchToEmptyYear: (targetYear: TaxYear) => void;
  onUpdateOptions: (change: Partial<ReturnOptions>) => void;
  onCorruptDraft: (notice: string | null) => void;
  onRefreshSavedYears: () => void;
}

export function useWorkspaceGuards({
  visible,
  ownerId,
  taxYear,
  isSample,
  optedIn,
  storageUnavailable,
  bridgeBacked = false,
  bridgeLinkLost = false,
  bridgeNeedsUnloadWarning,
  flushBridge,
  hasInvalidReviewField,
  hasReturn,
  hasPlanningWork,
  hasQueuedFiles,
  hasUnappliedJsonDraft = false,
  hasPendingSave,
  flushDraft,
  cancelDraftSave,
  adoptYearOptIn,
  onAdoptSavedYear,
  onSwitchToEmptyYear,
  onUpdateOptions,
  onCorruptDraft,
  onRefreshSavedYears,
}: UseWorkspaceGuardsOptions) {
  const hasUnsavedReturn = hasReturn && (bridgeLinkLost || (!bridgeBacked && (!optedIn || storageUnavailable)));
  const hasUnsavedLocalState = (hasPlanningWork || hasQueuedFiles) && (!optedIn || storageUnavailable);
  const hasUnsavedWork = !isSample && (hasUnsavedReturn || hasUnsavedLocalState || hasUnappliedJsonDraft);
  const hasUnflushableEdit = () => !isSample && (bridgeNeedsUnloadWarning?.() === true || hasInvalidReviewField?.() === true);
  useBeforeUnloadGuard(() => hasUnsavedWork || hasPendingSave() || hasUnflushableEdit(), visible);

  const yearSwitch = useYearSwitch({
    ownerId,
    currentYear: taxYear,
    isSample,
    optedIn,
    bridgeBacked,
    hasUnsavedWork,
    bridgeNeedsUnloadWarning,
    flushBridge,
    hasInvalidReviewField,
    flushDraft,
    cancelDraftSave,
    onAdoptSavedYear: (loaded) => {
      adoptYearOptIn(true);
      onAdoptSavedYear(loaded);
    },
    onSwitchToEmptyYear: (targetYear) => {
      adoptYearOptIn(false);
      onSwitchToEmptyYear(targetYear);
    },
    onUpdateSampleYear: onUpdateOptions,
    onCorruptDraft,
    onRefreshSavedYears,
  });

  const handleOptionsChange = (change: Partial<ReturnOptions>) => {
    if (change.taxYear !== undefined && change.taxYear !== taxYear) {
      yearSwitch.requestYearSwitch(change.taxYear);
      return;
    }
    onUpdateOptions(change);
  };

  const guardDialogs: WorkspaceGuardDialogsProps = {
    currentYear: taxYear,
    pendingYear: yearSwitch.pendingYear,
    onConfirmYearSwitch: yearSwitch.confirmYearSwitch,
    onCancelYearSwitch: yearSwitch.cancelYearSwitch,
    saveFailed: storageUnavailable,
  };

  return { handleOptionsChange, guardDialogs };
}
