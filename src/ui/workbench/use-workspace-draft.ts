import { type RefObject, useCallback, useRef } from "react";
import type { PageAuditRecord } from "../../pipeline/types.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { PriorYearReturnSummary } from "../../tax/index.js";
import type { ReturnOptions } from "../../workspace/return-options.js";
import type { LoadedDraft } from "../draft/draft-store.js";
import type { ReturnImportSources, ReturnImportWarnings } from "../draft/return-state.js";
import { flushPendingCommits } from "../draft/use-debounced-commit.js";
import { useDebouncedDraftSave } from "../draft/use-debounced-draft-save.js";
import { buildDraftPayload, hasPreReturnPlanningData, useDraftPayload } from "../draft/use-draft-payload.js";
import { useDraftPersistence } from "../draft/use-draft-persistence.js";
import type { useWorkspacePrefs } from "./use-workspace-prefs.js";

type WorkspacePrefs = ReturnType<typeof useWorkspacePrefs>;

interface WorkspaceDraftOptions {
  taxInput: TaxReturnInputDraft | null;
  taxInputRef?: RefObject<TaxReturnInputDraft | null>;
  isSample: boolean;
  options: ReturnOptions;
  confirmations: Readonly<Record<string, string>>;
  importWarnings: ReturnImportWarnings;
  importSources?: ReturnImportSources;
  audit?: readonly PageAuditRecord[];
  priorSummary?: PriorYearReturnSummary | null;
  prefs: WorkspacePrefs;
  restored: LoadedDraft | null;
  ownerId: string;
  canAutoRestore: boolean;
  resumeRequested: boolean;
  onRevoked: () => void;
  onResumed: (draft: LoadedDraft) => void;
  persist?: boolean;
  draftSaveDelayMs?: number;
}

export function useWorkspaceDraft({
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
  canAutoRestore,
  resumeRequested,
  onRevoked,
  onResumed,
  persist = true,
  draftSaveDelayMs,
}: WorkspaceDraftOptions) {
  const hasPlanningWork =
    !isSample &&
    hasPreReturnPlanningData({
      answers: prefs.answers,
      inventory: prefs.inventory,
      expectedIncomeTypes: prefs.expectedIncomeTypes,
      filingProgress: prefs.filingProgress,
    });
  const payloadOptions = {
    taxInput,
    isSample,
    options,
    confirmations,
    importWarnings,
    deferredCategories: prefs.deferredCategories,
    checkedTransferLines: prefs.checkedTransferLines,
    expectedIncomeTypes: prefs.expectedIncomeTypes,
    answers: prefs.answers,
    inventory: prefs.inventory,
    filingProgress: prefs.filingProgress,
    importSources,
    audit,
    priorSummary,
  };
  const draftPayload = useDraftPayload(payloadOptions);
  const latestPayloadOptionsRef = useRef(payloadOptions);
  latestPayloadOptionsRef.current = payloadOptions;
  const getLatestPayload = useCallback(
    () =>
      buildDraftPayload({
        ...latestPayloadOptionsRef.current,
        taxInput: taxInputRef ? taxInputRef.current : latestPayloadOptionsRef.current.taxInput,
      }),
    [taxInputRef],
  );
  const persistence = useDraftPersistence({
    restored,
    ownerId,
    taxYear: options.taxYear,
    canAutoRestore,
    resumeRequested,
    isSample,
    onSaveError: prefs.markSaveFailed,
    onRevoked,
    onResumed,
  });
  const draftSave = useDebouncedDraftSave(draftPayload, prefs.markSaved, {
    ...(draftSaveDelayMs === undefined ? {} : { delayMs: draftSaveDelayMs }),
    enabled: persist && persistence.optedIn && ownerId.length > 0,
    save: persistence.save,
    onSaveError: prefs.markSaveFailed,
    beforeFlush: flushPendingCommits,
    getLatestPayload,
  });
  const { dismiss: dismissPersistence, reset: resetPersistence } = persistence;
  const { clearSavedMark } = prefs;
  const dismiss = useCallback(() => {
    clearSavedMark();
    dismissPersistence();
  }, [clearSavedMark, dismissPersistence]);
  const reset = useCallback(() => {
    clearSavedMark();
    resetPersistence();
  }, [clearSavedMark, resetPersistence]);
  return { ...persistence, hasPlanningWork, draftPayload, dismiss, reset, draftSave };
}
