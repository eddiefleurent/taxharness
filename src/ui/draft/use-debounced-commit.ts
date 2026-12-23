import { type KeyboardEvent, useCallback, useLayoutEffect, useRef, useState } from "react";
import { subscribeDraftInvalidation } from "./draft-keys.js";

export const REVIEW_INPUT_DEBOUNCE_MS = 400;

type PendingCommit<T> = { hasValue: false } | { hasValue: true; value: T };

interface CommitHandle {
  flush: () => boolean;
  cancel: () => void;
}

const commitHandles = new Set<CommitHandle>();
let boundWindow: Window | null = null;
let boundDocument: Document | null = null;
let unsubscribeInvalidation: (() => void) | null = null;

function onPageHide() {
  flushPendingCommits();
}

function onVisibilityChange() {
  if (boundDocument?.visibilityState === "hidden") flushPendingCommits();
}

function attachRegistryListeners() {
  if (typeof window !== "undefined") {
    boundWindow = window;
    boundWindow.addEventListener("pagehide", onPageHide);
  }
  if (typeof document !== "undefined") {
    boundDocument = document;
    boundDocument.addEventListener("visibilitychange", onVisibilityChange);
  }
  unsubscribeInvalidation = subscribeDraftInvalidation(cancelPendingCommits);
}

function detachRegistryListeners() {
  boundWindow?.removeEventListener("pagehide", onPageHide);
  boundWindow = null;
  boundDocument?.removeEventListener("visibilitychange", onVisibilityChange);
  boundDocument = null;
  unsubscribeInvalidation?.();
  unsubscribeInvalidation = null;
}

function registerCommitHandle(handle: CommitHandle): () => void {
  const wasEmpty = commitHandles.size === 0;
  commitHandles.add(handle);
  if (wasEmpty) attachRegistryListeners();
  return () => {
    commitHandles.delete(handle);
    if (commitHandles.size === 0) detachRegistryListeners();
  };
}

export function flushPendingCommits(): boolean {
  let flushed = false;
  for (const handle of [...commitHandles]) {
    if (handle.flush()) flushed = true;
  }
  return flushed;
}

export function cancelPendingCommits(): void {
  for (const handle of [...commitHandles]) handle.cancel();
}

export function useDebouncedCommit<T>(onChange: (value: T) => void, delayMs = REVIEW_INPUT_DEBOUNCE_MS) {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<PendingCommit<T>>({ hasValue: false });
  const [pending, setPending] = useState(false);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const cancel = useCallback(() => {
    clearTimer();
    if (!pendingRef.current.hasValue) return;
    pendingRef.current = { hasValue: false };
    setPending(false);
  }, [clearTimer]);

  const flushPending = useCallback(
    (updateState: boolean): boolean => {
      clearTimer();
      if (!pendingRef.current.hasValue) return false;
      const next = pendingRef.current.value;
      pendingRef.current = { hasValue: false };
      if (updateState) setPending(false);
      onChangeRef.current(next);
      return true;
    },
    [clearTimer],
  );

  const flush = useCallback(() => {
    flushPending(true);
  }, [flushPending]);

  const schedule = useCallback(
    (next: T) => {
      clearTimer();
      pendingRef.current = { hasValue: true, value: next };
      setPending(true);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        flushPending(true);
      }, delayMs);
    },
    [clearTimer, delayMs, flushPending],
  );

  useLayoutEffect(() => {
    const unregister = registerCommitHandle({ flush: () => flushPending(true), cancel });
    return () => {
      unregister();
      flushPending(false);
    };
  }, [cancel, flushPending]);

  const inputProps = {
    "data-review-input": "true" as const,
    "data-pending-commit": pending ? ("true" as const) : undefined,
    onBlur: flush,
    onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
      if (event.key === "Enter") flush();
    },
  };

  return { schedule, flush, cancel, inputProps };
}
