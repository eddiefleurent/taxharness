import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FilingLine } from "../../export/transfer-sheet.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { LineProvenance } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { buildTraceIndex, mirrorTrace, type TraceIndex, traceForFormLine, traceForRow } from "./form-preview-model.js";
import { parseTaxReturnInput } from "./return-parse-cache.js";

function findRowTrace(row: FilingLine, index: TraceIndex): LineProvenance | undefined {
  return traceForRow(row, index) ?? traceForFormLine(row.form, row.line || row.label, index);
}

function restoreInspectionFocus(trigger: HTMLElement | null): void {
  if (trigger && trigger !== document.body && trigger.isConnected) {
    trigger.focus();
    if (document.activeElement === trigger) return;
  }
  document.querySelector<HTMLElement>('main[tabindex="-1"]')?.focus();
}

interface GlassboxSelection {
  form: string;
  line: string;
  fallbackEditor?: string | undefined;
}

export function useGlassboxInspection({
  taxInput,
  result,
  onJump,
}: {
  taxInput: TaxReturnInputDraft;
  result: TaxCalculationResult | null;
  onJump: (anchor: string) => void;
}) {
  const [selection, setSelection] = useState<GlassboxSelection | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const pendingRestoreFocusRef = useRef(false);
  const traceIndexCacheRef = useRef<{ taxInput: TaxReturnInputDraft; result: TaxCalculationResult | null; index: TraceIndex } | null>(null);

  const resolveTraces = useCallback((): readonly LineProvenance[] => {
    if (!result) return [];
    const parsed = parseTaxReturnInput(taxInput);
    return parsed.success ? mirrorTrace(parsed.data, result) : [];
  }, [taxInput, result]);

  const resolveTraceIndex = useCallback((): TraceIndex => {
    const cached = traceIndexCacheRef.current;
    if (cached && cached.taxInput === taxInput && cached.result === result) return cached.index;
    const index = buildTraceIndex(resolveTraces());
    traceIndexCacheRef.current = { taxInput, result, index };
    return index;
  }, [taxInput, result, resolveTraces]);

  const allTraces = useMemo(() => (selection ? resolveTraces() : []), [selection, resolveTraces]);
  const activeTrace = useMemo(
    () => (selection ? (traceForFormLine(selection.form, selection.line, resolveTraceIndex()) ?? null) : null),
    [selection, resolveTraceIndex],
  );

  useEffect(() => {
    if (activeTrace || !pendingRestoreFocusRef.current) return;
    pendingRestoreFocusRef.current = false;
    const trigger = triggerRef.current;
    triggerRef.current = null;
    restoreInspectionFocus(trigger);
  }, [activeTrace]);

  const canInspectRow = useCallback((row: FilingLine): boolean => Boolean(findRowTrace(row, resolveTraceIndex())), [resolveTraceIndex]);

  const inspectFormLine = useCallback(
    (form: string, line: string, trigger: HTMLElement, fallbackEditor?: string): boolean => {
      const found = traceForFormLine(form, line, resolveTraceIndex());
      if (!found) return false;
      pendingRestoreFocusRef.current = false;
      triggerRef.current = trigger;
      setSelection({ form: found.form, line: found.line, fallbackEditor });
      return true;
    },
    [resolveTraceIndex],
  );

  const inspectRow = useCallback(
    (row: FilingLine, trigger: HTMLElement): boolean => {
      const found = findRowTrace(row, resolveTraceIndex());
      if (!found) return false;
      pendingRestoreFocusRef.current = false;
      triggerRef.current = trigger;
      setSelection({ form: found.form, line: found.line });
      return true;
    },
    [resolveTraceIndex],
  );

  const inspectTrace = useCallback((trace: LineProvenance, trigger: HTMLElement): boolean => {
    pendingRestoreFocusRef.current = false;
    triggerRef.current = trigger;
    setSelection({ form: trace.form, line: trace.line });
    return true;
  }, []);

  const navigateToTrace = useCallback((trace: LineProvenance) => {
    setSelection({ form: trace.form, line: trace.line });
  }, []);

  const closeInspection = useCallback(() => {
    pendingRestoreFocusRef.current = true;
    setSelection(null);
  }, []);

  const editFromInspection = useCallback(
    (anchor: string) => {
      pendingRestoreFocusRef.current = false;
      setSelection(null);
      triggerRef.current = null;
      onJump(anchor);
    },
    [onJump],
  );

  return {
    activeTrace,
    activeFallbackEditor: selection?.fallbackEditor,
    allTraces,
    canInspectRow,
    inspectFormLine,
    inspectRow,
    inspectTrace,
    navigateToTrace,
    closeInspection,
    editFromInspection,
  };
}
