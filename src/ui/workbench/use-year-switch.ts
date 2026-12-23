import { useCallback, useState } from "react";
import type { TaxYear } from "../../tax/core/schemas.js";
import type { ReturnOptions } from "../../workspace/return-options.js";
import { type LoadedDraft, loadDraftResult } from "../draft/draft-store.js";

export const CORRUPT_DRAFT_RECOVERY_NOTICE =
  "A saved draft for this tax year could not be read because its format is unsupported or corrupted. Starting fresh without overwriting the stored entry.";

interface UseYearSwitchOptions {
  ownerId: string;
  currentYear: TaxYear;
  isSample: boolean;
  optedIn: boolean;
  bridgeBacked?: boolean;
  hasUnsavedWork: boolean;
  bridgeNeedsUnloadWarning?: () => boolean;
  flushBridge?: () => boolean;
  hasInvalidReviewField?: () => boolean;
  flushDraft: (notify?: boolean) => void;
  cancelDraftSave: () => void;
  onAdoptSavedYear: (loaded: LoadedDraft) => void;
  onSwitchToEmptyYear: (targetYear: TaxYear) => void;
  onUpdateSampleYear: (change: Partial<ReturnOptions>) => void;
  onCorruptDraft: (notice: string | null) => void;
  onRefreshSavedYears: () => void;
}

export function useYearSwitch({
  ownerId,
  currentYear,
  isSample,
  optedIn,
  bridgeBacked = false,
  hasUnsavedWork,
  bridgeNeedsUnloadWarning,
  flushBridge,
  hasInvalidReviewField,
  flushDraft,
  cancelDraftSave,
  onAdoptSavedYear,
  onSwitchToEmptyYear,
  onUpdateSampleYear,
  onCorruptDraft,
  onRefreshSavedYears,
}: UseYearSwitchOptions) {
  const [pendingYear, setPendingYear] = useState<TaxYear | null>(null);

  const performSwitch = useCallback(
    (targetYear: TaxYear) => {
      setPendingYear(null);
      if (optedIn && !isSample && !hasUnsavedWork) {
        flushDraft(false);
      } else {
        cancelDraftSave();
      }
      if (bridgeBacked && !isSample) {
        flushBridge?.();
      }
      const loaded = loadDraftResult(undefined, undefined, { ownerId, taxYear: targetYear });
      onRefreshSavedYears();
      if (loaded.draft) {
        onCorruptDraft(null);
        onAdoptSavedYear(loaded.draft);
        return;
      }
      onCorruptDraft(loaded.corrupt ? CORRUPT_DRAFT_RECOVERY_NOTICE : null);
      onSwitchToEmptyYear(targetYear);
    },
    [
      optedIn,
      isSample,
      bridgeBacked,
      hasUnsavedWork,
      flushBridge,
      flushDraft,
      cancelDraftSave,
      ownerId,
      onRefreshSavedYears,
      onCorruptDraft,
      onAdoptSavedYear,
      onSwitchToEmptyYear,
    ],
  );

  const requestYearSwitch = useCallback(
    (targetYear: TaxYear) => {
      if (targetYear === currentYear) return;
      if (isSample) {
        onUpdateSampleYear({ taxYear: targetYear });
        return;
      }
      if (hasUnsavedWork || bridgeNeedsUnloadWarning?.() === true || hasInvalidReviewField?.() === true) {
        setPendingYear(targetYear);
        return;
      }
      performSwitch(targetYear);
    },
    [currentYear, isSample, hasUnsavedWork, bridgeNeedsUnloadWarning, hasInvalidReviewField, onUpdateSampleYear, performSwitch],
  );

  const confirmYearSwitch = useCallback(() => {
    if (pendingYear === null) return;
    performSwitch(pendingYear);
  }, [pendingYear, performSwitch]);

  const cancelYearSwitch = useCallback(() => {
    setPendingYear(null);
  }, []);

  return { pendingYear, requestYearSwitch, confirmYearSwitch, cancelYearSwitch };
}
