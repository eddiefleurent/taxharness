import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { structuralEqual } from "../../workspace/return-edits.js";
import { cancelPendingCommits, flushPendingCommits } from "../draft/use-debounced-commit.js";
import { moveExternalSummariesToHub } from "../review/filing-runner-store.js";
import { parseTaxReturnInput } from "../shared/return-parse-cache.js";
import { forgetHubReturn, rememberHubReturn } from "./active-hub-return.js";
import { type HubActiveReturn, hubSyncApi, readHubReturn, subscribeHubRevisions } from "./hub-client.js";
import { bindHubRunner } from "./hub-runner.js";
import { createHubSync, type HubSyncStatus } from "./hub-sync.js";

const AUTOSAVE_DEBOUNCE_MS = 600;
const RETRY_MS = 2_000;
const LEAVE_WARNING = "Your latest edits are not saved to the Returns Hub yet. Open another return and lose them?";

interface HubSyncHookOptions {
  taxInput: TaxReturnInputDraft | null;
  taxInputRef: RefObject<TaxReturnInputDraft | null>;
  hasInvalidField: () => boolean;
  applyRemote: (input: TaxReturnInputDraft) => void;
}

interface HubAttachOptions {
  adoptDeviceCheckoffs?: boolean;
  conflicted?: boolean;
}

export interface HubActiveStore {
  active: HubActiveReturn | null;
  attach: (next: HubActiveReturn, input: TaxReturnInputDraft, options?: HubAttachOptions) => void;
  update: (next: HubActiveReturn) => void;
  detach: () => void;
  flush: (explicit?: boolean) => Promise<boolean>;
  confirmLeave: () => Promise<boolean>;
}

export interface HubSyncView extends HubActiveStore {
  status: HubSyncStatus;
  hasUnsaved: () => boolean;
  leavingLosesEdits: () => boolean;
  reloadLatest: () => void;
  keepMine: () => void;
}

export function useHubSync(options: HubSyncHookOptions): HubSyncView {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const [active, setActive] = useState<HubActiveReturn | null>(null);
  const [status, setStatus] = useState<HubSyncStatus>("saved");
  const reviewReads = useRef(0);
  const refreshReviews = useCallback(async (workspaceId: string) => {
    reviewReads.current += 1;
    const latest = reviewReads.current;
    const outcome = await readHubReturn(workspaceId);
    if (outcome.kind !== "read" || latest !== reviewReads.current) return;
    const { extractionReviews } = outcome.active;
    setActive((current) =>
      current?.workspaceId === workspaceId && !structuralEqual(current.extractionReviews, extractionReviews)
        ? { ...current, extractionReviews }
        : current,
    );
  }, []);
  const [sync] = useState(() =>
    createHubSync({
      api: hubSyncApi,
      readLocal: () => optionsRef.current.taxInputRef.current,
      commitPending: flushPendingCommits,
      hasUncommitted: () => optionsRef.current.hasInvalidField(),
      canSave: (input) => parseTaxReturnInput(input).success,
      applyRemote: (input) => optionsRef.current.applyRemote(input),
      onStatus: setStatus,
      debounceMs: AUTOSAVE_DEBOUNCE_MS,
      retryMs: RETRY_MS,
    }),
  );
  const activeId = active?.workspaceId;
  const activeYear = active?.taxYear;
  const adoptRef = useRef<string | null>(null);
  const { taxInput } = options;

  useEffect(() => {
    if (activeId && taxInput) sync.noteLocal();
  }, [activeId, taxInput, sync]);

  useEffect(() => {
    if (!activeId || activeYear === undefined) return;
    const runner = bindHubRunner({ workspaceId: activeId, taxYear: activeYear, adoptDevice: adoptRef.current === activeId });
    adoptRef.current = null;
    const unsubscribe = subscribeHubRevisions(activeId, sync.noteRemote, () => {
      runner.refresh();
      void refreshReviews(activeId);
    });
    const onHidden = () => {
      if (document.visibilityState === "hidden") void sync.flush();
    };
    const onPageHide = () => rememberHubReturn(activeId, sync.checkpoint());
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      unsubscribe();
      runner.dispose();
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [activeId, activeYear, sync, refreshReviews]);

  useEffect(() => () => sync.detach(), [sync]);

  const attach = useCallback(
    (next: HubActiveReturn, input: TaxReturnInputDraft, { adoptDeviceCheckoffs = false, conflicted = false }: HubAttachOptions = {}) => {
      adoptRef.current = adoptDeviceCheckoffs ? next.workspaceId : null;
      if (adoptDeviceCheckoffs) moveExternalSummariesToHub(next.taxYear, next.workspaceId);
      sync.attach(next, input, conflicted);
      rememberHubReturn(next.workspaceId);
      setActive(next);
    },
    [sync],
  );
  const update = useCallback((next: HubActiveReturn) => {
    setActive((current) => (current?.workspaceId === next.workspaceId ? { ...next, extractionReviews: current.extractionReviews } : next));
  }, []);
  const detach = useCallback(() => {
    sync.detach();
    forgetHubReturn();
    setActive(null);
  }, [sync]);
  const confirmLeave = useCallback(async () => (await sync.flush()) || window.confirm(LEAVE_WARNING), [sync]);

  return {
    active,
    status,
    attach,
    update,
    detach,
    flush: sync.flush,
    confirmLeave,
    hasUnsaved: sync.hasUnsaved,
    leavingLosesEdits: sync.leavingLosesEdits,
    reloadLatest: () => void sync.reloadLatest(cancelPendingCommits),
    keepMine: () => void sync.keepMine(),
  };
}
