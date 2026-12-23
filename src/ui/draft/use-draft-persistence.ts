import { useCallback, useEffect, useRef, useState } from "react";
import {
  DEVICE_OWNER,
  DRAFT_CLEAR_MARKER,
  DRAFT_KEY,
  type DraftStorage,
  defaultStorage,
  draftKeyForOwner,
  invalidateDraftWrites,
  isDraftStorageKey,
} from "./draft-keys.js";
import { listSavedDraftYears, parseDraftEnvelope, parseDraftOwner, readDraftEnvelope, removeDraftKey } from "./draft-resume.js";
import { draftClearTargetForKey, LEGACY_V2_CLEAR_MARKER, LEGACY_V2_DRAFT_KEY } from "./draft-slot-keys.js";
import { clearDraft, type LoadedDraft, loadDraft, saveDraft } from "./draft-store.js";
import type { DraftPayload } from "./use-debounced-draft-save.js";

interface DraftPersistenceOptions {
  restored: LoadedDraft | null;
  ownerId: string;
  taxYear: number;
  canAutoRestore: boolean;
  resumeRequested: boolean;
  isSample: boolean;
  retainedDraft?: DraftPayload | null;
  onSaveError: () => void;
  onRevoked: () => void;
  onResumed: (draft: LoadedDraft) => void;
}

export function useDraftPersistence({
  restored,
  ownerId,
  taxYear,
  canAutoRestore,
  resumeRequested,
  isSample,
  retainedDraft,
  onSaveError,
  onRevoked,
  onResumed,
}: DraftPersistenceOptions) {
  const [resumeAvailable, setResumeAvailable] = useState(() => {
    if (canAutoRestore || resumeRequested || restored) return false;
    const envelope = readDraftEnvelope(ownerId);
    return envelope !== null && !envelope.isSample;
  });
  const [optedIn, setOptedIn] = useState(() => restored !== null);
  const [optInDismissed, setOptInDismissed] = useState(false);
  const [retainedConflict, setRetainedConflict] = useState(false);
  const [savedYears, setSavedYears] = useState<number[]>(() => listSavedDraftYears(ownerId));
  useEffect(() => {
    setSavedYears(listSavedDraftYears(ownerId));
  }, [ownerId]);
  const ownerRef = useRef(ownerId);
  const hadEnvelopeRef = useRef(restored !== null);
  const conflictRef = useRef(false);
  const revokedRef = useRef(onRevoked);
  const resumedRef = useRef(onResumed);
  revokedRef.current = onRevoked;
  resumedRef.current = onResumed;

  const refreshSavedYears = useCallback(() => {
    setSavedYears(listSavedDraftYears(ownerId));
  }, [ownerId]);

  const reset = useCallback(() => {
    invalidateDraftWrites();
    hadEnvelopeRef.current = false;
    conflictRef.current = false;
    setOptedIn(false);
    setOptInDismissed(false);
    setResumeAvailable(false);
    setRetainedConflict(false);
    setSavedYears(listSavedDraftYears(ownerId));
  }, [ownerId]);

  const adoptYearOptIn = useCallback(
    (hasSavedForYear: boolean) => {
      hadEnvelopeRef.current = hasSavedForYear;
      conflictRef.current = false;
      setRetainedConflict(false);
      setResumeAvailable(false);
      setOptInDismissed(false);
      setOptedIn(hasSavedForYear);
      setSavedYears(listSavedDraftYears(ownerId));
    },
    [ownerId],
  );

  useEffect(() => {
    const ownKey = draftKeyForOwner(ownerId, taxYear);
    const onStorage = (event: StorageEvent) => {
      if (event.storageArea && event.storageArea !== window.localStorage) return;
      if (isDraftStorageKey(event.key)) setSavedYears(listSavedDraftYears(ownerId));
      const cleared = event.key === null ? null : draftClearTargetForKey(event.key);
      if (event.key !== null && event.key !== ownKey && event.key !== DRAFT_KEY && event.key !== LEGACY_V2_DRAFT_KEY && cleared === null) {
        return;
      }
      if (cleared !== null) {
        if (cleared.ownerId !== ownerId) return;
        if (cleared.taxYear !== null && cleared.taxYear !== taxYear) return;
        removeDraftKey(ownerId, undefined, cleared.taxYear ?? undefined);
        reset();
        revokedRef.current();
        return;
      }
      if (event.key === DRAFT_KEY || event.key === LEGACY_V2_DRAFT_KEY) {
        if (event.newValue === DRAFT_CLEAR_MARKER || event.newValue === LEGACY_V2_CLEAR_MARKER) {
          reset();
          revokedRef.current();
          return;
        }
        if (event.newValue === null) {
          if (hadEnvelopeRef.current && readDraftEnvelope(ownerId, undefined, undefined, taxYear) === null) {
            reset();
            revokedRef.current();
          }
          return;
        }
        if (parseDraftOwner(event.newValue) !== ownerId) return;
        if (readDraftEnvelope(ownerId, undefined, undefined, taxYear) !== null) hadEnvelopeRef.current = true;
        return;
      }
      const envelope = parseDraftEnvelope(event.newValue);
      if (envelope && envelope.ownerId === ownerId) {
        hadEnvelopeRef.current = true;
        return;
      }
      reset();
      revokedRef.current();
      if (event.key === ownKey && (event.newValue === null || envelope !== null)) removeDraftKey(ownerId, undefined, taxYear);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [ownerId, taxYear, reset]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") return;
      setSavedYears(listSavedDraftYears(ownerId));
      if (!hadEnvelopeRef.current) return;
      if (readDraftEnvelope(ownerId, undefined, undefined, taxYear) !== null) return;
      reset();
      revokedRef.current();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [ownerId, taxYear, reset]);

  const clearConflictingDeviceDraft = useCallback(() => {
    if (!conflictRef.current || ownerId === DEVICE_OWNER) return;
    try {
      clearDraft(DEVICE_OWNER, undefined, undefined, taxYear);
    } catch {
      void 0;
    }
  }, [ownerId, taxYear]);

  const keep = useCallback(() => {
    clearConflictingDeviceDraft();
    conflictRef.current = false;
    setRetainedConflict(false);
    setOptedIn(true);
    setOptInDismissed(false);
  }, [clearConflictingDeviceDraft]);

  const dismiss = useCallback(() => {
    clearConflictingDeviceDraft();
    conflictRef.current = false;
    setRetainedConflict(false);
    setOptedIn(false);
    setOptInDismissed(true);
    invalidateDraftWrites();
  }, [clearConflictingDeviceDraft]);

  const resume = useCallback(() => {
    const loaded = loadDraft(undefined, undefined, conflictRef.current ? { ownerId, taxYear } : { ownerId });
    clearConflictingDeviceDraft();
    if (!loaded) {
      conflictRef.current = false;
      setRetainedConflict(false);
      setResumeAvailable(false);
      return;
    }
    conflictRef.current = false;
    hadEnvelopeRef.current = true;
    setResumeAvailable(false);
    setOptInDismissed(false);
    setRetainedConflict(false);
    setOptedIn(true);
    setSavedYears(listSavedDraftYears(ownerId));
    resumedRef.current(loaded);
  }, [ownerId, taxYear, clearConflictingDeviceDraft]);

  const save = useCallback(
    (payload: DraftPayload) => {
      if (conflictRef.current) return null;
      const savedAt = saveDraft(payload, undefined, { ownerId, isSample });
      if (savedAt !== null) {
        hadEnvelopeRef.current = true;
        setSavedYears(listSavedDraftYears(ownerId));
      }
      return savedAt;
    },
    [ownerId, isSample],
  );

  useEffect(() => {
    if (ownerRef.current === ownerId) return;
    const previous = ownerRef.current;
    ownerRef.current = ownerId;
    if (previous === DEVICE_OWNER && retainedDraft !== undefined) {
      const existing = readDraftEnvelope(ownerId, undefined, undefined, taxYear);
      const conflict = existing !== null && !existing.isSample;
      hadEnvelopeRef.current = existing !== null;
      conflictRef.current = conflict;
      setRetainedConflict(conflict);
      setResumeAvailable(conflict);
      setOptInDismissed(false);
      if (conflict) setOptedIn(false);
      const active = optedIn && !conflict ? retainedDraft : null;
      const success = migrateDeviceDrafts(ownerId, active);
      if (active && !success) onSaveError();
      if (active && success) hadEnvelopeRef.current = true;
      setSavedYears(listSavedDraftYears(ownerId));
      return;
    }
    reset();
    revokedRef.current();
  }, [ownerId, taxYear, retainedDraft, optedIn, onSaveError, reset]);

  return {
    optedIn,
    optInDismissed,
    isSample,
    resumeAvailable,
    retainedConflict,
    savedYears,
    refreshSavedYears,
    adoptYearOptIn,
    keep,
    dismiss,
    reset,
    resume,
    save,
  };
}

export function migrateDeviceDrafts(ownerId: string, active: DraftPayload | null, storage: DraftStorage | null = defaultStorage()) {
  const migrated: number[] = [];
  const years = new Set(listSavedDraftYears(DEVICE_OWNER, storage));
  if (active) {
    years.delete(active.options.taxYear);
    years.add(active.options.taxYear);
  }
  for (const year of years) {
    const target = readDraftEnvelope(ownerId, storage, null, year);
    if (target && !target.isSample) continue;
    const draft = active?.options.taxYear === year ? active : loadDraft(storage, null, { ownerId: DEVICE_OWNER, taxYear: year });
    if (!draft || draft.options.taxYear !== year) continue;
    if (saveDraft(draft, storage, { ownerId, isSample: false }) !== null) migrated.push(year);
  }
  for (const year of migrated) clearDraft(DEVICE_OWNER, storage, null, year);
  return !active || migrated.includes(active.options.taxYear);
}
