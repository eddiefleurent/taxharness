import { useCallback, useRef, useState } from "react";
import type { FilingProgress } from "../../pipeline/filing-progress.js";
import type { Answers, Inventory, PriorHints } from "../../tax/index.js";
import type { DraftReturn } from "../draft/draft-store.js";

function toggleInList(list: readonly string[], item: string): string[] {
  return list.includes(item) ? list.filter((entry) => entry !== item) : [...list, item];
}

function sameSavedMinute(current: string, next: string): boolean {
  const left = Date.parse(current);
  const right = Date.parse(next);
  return !Number.isNaN(left) && !Number.isNaN(right) && Math.floor(left / 60_000) === Math.floor(right / 60_000);
}

export function useWorkspacePrefs(restored: DraftReturn | null) {
  const [filingProgress, setFilingProgress] = useState<FilingProgress>(() => restored?.filingProgress ?? {});
  const [hints, setHints] = useState<PriorHints | null>(null);
  const [planEpoch, setPlanEpoch] = useState(0);
  function resetHints() {
    setHints(null);
    setInventory([]);
    setPlanEpoch((value) => value + 1);
  }
  const [inventory, setInventory] = useState<Inventory>(() => restored?.inventory ?? []);
  const [answers, setAnswers] = useState<Answers>(() => restored?.answers ?? {});
  const [deferredCategories, setDeferredCategories] = useState<string[]>(() => restored?.deferredCategories ?? []);
  const [checkedTransferLines, setCheckedTransferLines] = useState<string[]>(() => restored?.checkedTransferLines ?? []);
  const [expectedIncomeTypes, setExpectedIncomeTypes] = useState<string[]>(() => restored?.expectedIncomeTypes ?? []);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(() => restored?.summary.savedAt ?? null);
  const [storageUnavailable, setStorageUnavailable] = useState(false);
  const failedRef = useRef(false);
  const lastSavedAtRef = useRef(lastSavedAt);

  function toggleDeferredCategory(categoryId: string) {
    setDeferredCategories((current) => toggleInList(current, categoryId));
  }

  function toggleCheckedTransferLine(key: string) {
    setCheckedTransferLines((current) => toggleInList(current, key));
  }

  function toggleExpectedIncomeType(categoryId: string) {
    setExpectedIncomeTypes((current) => toggleInList(current, categoryId));
  }

  function clearCheckedTransferLines() {
    setCheckedTransferLines([]);
  }

  function resetPrefs(clearSaved = false, keepExpected = false) {
    setFilingProgress({});
    setDeferredCategories([]);
    setCheckedTransferLines([]);
    if (!keepExpected) {
      setExpectedIncomeTypes([]);
      resetHints();
      setAnswers({});
    }
    if (clearSaved) {
      lastSavedAtRef.current = null;
      setLastSavedAt(null);
      if (failedRef.current) {
        failedRef.current = false;
        setStorageUnavailable(false);
      }
    }
  }

  function adoptSaved(saved: DraftReturn | null) {
    setFilingProgress(saved?.filingProgress ?? {});
    resetHints();
    setInventory(saved?.inventory ?? []);
    setAnswers(saved?.answers ?? {});
    setExpectedIncomeTypes(saved?.expectedIncomeTypes ?? []);
    setDeferredCategories(saved?.deferredCategories ?? []);
    setCheckedTransferLines(saved?.checkedTransferLines ?? []);
    failedRef.current = false;
    setStorageUnavailable(false);
    const savedAt = saved?.summary.savedAt ?? null;
    lastSavedAtRef.current = savedAt;
    setLastSavedAt(savedAt);
  }

  const markSaved = useCallback((savedAt: string | null) => {
    if (!savedAt) return;
    if (failedRef.current) {
      failedRef.current = false;
      setStorageUnavailable(false);
    }
    if (lastSavedAtRef.current !== null && sameSavedMinute(lastSavedAtRef.current, savedAt)) return;
    lastSavedAtRef.current = savedAt;
    setLastSavedAt(savedAt);
  }, []);

  const clearSavedMark = useCallback(() => {
    lastSavedAtRef.current = null;
    setLastSavedAt(null);
  }, []);

  const markSaveFailed = useCallback(() => {
    clearSavedMark();
    if (failedRef.current) return;
    failedRef.current = true;
    setStorageUnavailable(true);
  }, [clearSavedMark]);

  return {
    hints,
    setHints,
    resetHints,
    planEpoch,
    answers,
    setAnswers,
    inventory,
    setInventory,
    filingProgress,
    setFilingProgress,
    deferredCategories,
    checkedTransferLines,
    expectedIncomeTypes,
    lastSavedAt,
    storageUnavailable,
    toggleDeferredCategory,
    toggleCheckedTransferLine,
    toggleExpectedIncomeType,
    setExpectedIncomeTypes,
    clearCheckedTransferLines,
    resetPrefs,
    adoptSaved,
    markSaved,
    markSaveFailed,
    clearSavedMark,
  };
}
