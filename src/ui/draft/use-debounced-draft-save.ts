import { useCallback, useLayoutEffect, useRef } from "react";
import { draftClearToken, subscribeDraftInvalidation } from "./draft-keys.js";
import { type DraftReturn, saveDraft } from "./draft-store.js";

export const DRAFT_SAVE_DEBOUNCE_MS = 400;

export type DraftPayload = Omit<DraftReturn, "summary">;

interface DebouncedDraftSaveOptions {
  delayMs?: number;
  enabled?: boolean;
  save?: (draft: DraftPayload) => string | null;
  onSaveError?: () => void;
  beforeFlush?: () => void;
  getLatestPayload?: () => DraftPayload | null;
}

export function useDebouncedDraftSave(
  payload: DraftPayload | null,
  onSaved: (savedAt: string | null) => void,
  {
    delayMs = DRAFT_SAVE_DEBOUNCE_MS,
    enabled = true,
    save = saveDraft,
    onSaveError,
    beforeFlush,
    getLatestPayload,
  }: DebouncedDraftSaveOptions = {},
) {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<DraftPayload | null>(null);
  const pendingClearTokenRef = useRef(0);
  const lastSavedTaxInputRef = useRef<DraftPayload["taxInput"] | undefined>(payload?.taxInput);
  const enabledRef = useRef(enabled);
  const onSavedRef = useRef(onSaved);
  const onSaveErrorRef = useRef(onSaveError);
  const saveRef = useRef(save);
  const beforeFlushRef = useRef(beforeFlush);
  const getLatestPayloadRef = useRef(getLatestPayload);
  enabledRef.current = enabled;
  onSavedRef.current = onSaved;
  onSaveErrorRef.current = onSaveError;
  saveRef.current = save;
  beforeFlushRef.current = beforeFlush;
  getLatestPayloadRef.current = getLatestPayload;

  const hasPendingSave = useCallback(() => pendingRef.current !== null, []);

  const cancel = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    pendingRef.current = null;
    if (getLatestPayloadRef.current) {
      lastSavedTaxInputRef.current = getLatestPayloadRef.current()?.taxInput;
    }
  }, []);

  const flush = useCallback((notify = true) => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (!enabledRef.current) {
      pendingRef.current = null;
      return;
    }
    const clearTokenBefore = draftClearToken();
    const hadPendingDraft = pendingRef.current !== null;
    if (hadPendingDraft && pendingClearTokenRef.current !== clearTokenBefore) {
      pendingRef.current = null;
      return;
    }
    beforeFlushRef.current?.();
    if (draftClearToken() !== clearTokenBefore) {
      pendingRef.current = null;
      return;
    }
    const latest = getLatestPayloadRef.current ? getLatestPayloadRef.current() : pendingRef.current;
    if (!latest) {
      pendingRef.current = null;
      return;
    }
    const hasUnrenderedInput = getLatestPayloadRef.current !== undefined && latest.taxInput !== lastSavedTaxInputRef.current;
    if (!hadPendingDraft && !hasUnrenderedInput) return;
    const savedAt = saveRef.current(latest);
    if (savedAt === null) {
      pendingRef.current = latest;
      pendingClearTokenRef.current = draftClearToken();
      if (notify) onSaveErrorRef.current?.();
      return;
    }
    pendingRef.current = null;
    lastSavedTaxInputRef.current = latest.taxInput;
    if (notify) onSavedRef.current(savedAt);
  }, []);

  useLayoutEffect(() => {
    if (!enabled) {
      cancel();
      return;
    }
    if (!payload) {
      cancel();
      return;
    }
    pendingRef.current = payload;
    pendingClearTokenRef.current = draftClearToken();
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      flush(true);
    }, delayMs);
  }, [payload, delayMs, enabled, cancel, flush]);

  useLayoutEffect(() => subscribeDraftInvalidation(cancel), [cancel]);

  useLayoutEffect(() => {
    const onPageHide = () => flush(true);
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") flush(true);
    };
    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      flush(false);
    };
  }, [flush]);

  return { cancel, flush, hasPendingSave };
}
