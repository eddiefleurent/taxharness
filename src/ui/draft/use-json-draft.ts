import { useCallback, useEffect, useMemo, useState } from "react";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { structuralEqual } from "../../workspace/return-edits.js";

const EMPTY_STRINGS: readonly string[] = [];

interface JsonDraftBuffer {
  reviewVersion: number;
  text: string;
  baseSnapshot: string;
  baseInput: TaxReturnInputDraft;
  errors: readonly string[];
}

export interface JsonDraftController {
  text: string;
  dirty: boolean;
  errors: readonly string[];
  hasConflict: boolean;
  changedFields: readonly string[];
  updateText: (nextText: string) => void;
  setErrors: (errors: readonly string[]) => void;
  reloadLatest: () => void;
  discard: () => void;
  commit: (parsed: TaxReturnInputDraft) => void;
}

export function diffTopLevelFields(base: TaxReturnInputDraft, live: TaxReturnInputDraft): string[] {
  const baseMap = new Map(Object.entries(base));
  const liveMap = new Map(Object.entries(live));
  const keys = new Set([...baseMap.keys(), ...liveMap.keys()]);
  const changed: string[] = [];
  for (const key of keys) {
    if (!structuralEqual(baseMap.get(key), liveMap.get(key))) changed.push(key);
  }
  return changed;
}

export function useJsonDraft(
  taxInput: TaxReturnInputDraft | null,
  reviewVersion: number,
  onChange: (next: TaxReturnInputDraft) => void,
): JsonDraftController {
  const liveFormatted = useMemo(() => (taxInput ? JSON.stringify(taxInput, null, 2) : ""), [taxInput]);
  const [draft, setDraft] = useState<JsonDraftBuffer | null>(null);

  useEffect(() => {
    setDraft((current) => (current && (taxInput === null || current.reviewVersion !== reviewVersion) ? null : current));
  }, [reviewVersion, taxInput]);

  const activeDraft = taxInput !== null && draft !== null && draft.reviewVersion === reviewVersion ? draft : null;
  const dirty = activeDraft !== null;
  const hasConflict = activeDraft !== null && liveFormatted !== activeDraft.baseSnapshot;
  const changedFields = useMemo(
    () => (hasConflict && activeDraft !== null && taxInput !== null ? diffTopLevelFields(activeDraft.baseInput, taxInput) : EMPTY_STRINGS),
    [hasConflict, activeDraft, taxInput],
  );

  const updateText = useCallback(
    (nextText: string) => {
      if (taxInput === null) return;
      setDraft((current) => {
        if (current !== null && current.reviewVersion === reviewVersion) {
          return { ...current, text: nextText };
        }
        return { reviewVersion, text: nextText, baseSnapshot: liveFormatted, baseInput: taxInput, errors: EMPTY_STRINGS };
      });
    },
    [taxInput, reviewVersion, liveFormatted],
  );

  const setErrors = useCallback(
    (nextErrors: readonly string[]) => {
      setDraft((current) => {
        if (current === null || current.reviewVersion !== reviewVersion) return current;
        return { ...current, errors: nextErrors };
      });
    },
    [reviewVersion],
  );

  const clearDraft = useCallback(() => {
    setDraft(null);
  }, []);

  const commit = useCallback(
    (parsed: TaxReturnInputDraft) => {
      setDraft(null);
      onChange(parsed);
    },
    [onChange],
  );

  return {
    text: activeDraft ? activeDraft.text : liveFormatted,
    dirty,
    errors: activeDraft ? activeDraft.errors : EMPTY_STRINGS,
    hasConflict,
    changedFields,
    updateText,
    setErrors,
    reloadLatest: clearDraft,
    discard: clearDraft,
    commit,
  };
}
