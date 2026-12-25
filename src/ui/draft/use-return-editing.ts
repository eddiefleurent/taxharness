import { type Dispatch, useEffect, useRef } from "react";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { applyInteractiveReturnEdit } from "../../workspace/return-edits.js";
import { useRequestGuard } from "../shared/async-guard.js";
import { needsColdCalculation } from "../shared/cold-load.js";
import { createCalculateIntoDoc } from "./calculate-into-doc.js";
import type { ReturnDocumentAction, ReturnDocumentState } from "./return-state.js";
import { useHistoryShortcuts } from "./use-history-shortcuts.js";

interface ReturnEditingOptions {
  doc: ReturnDocumentState;
  taxInput: TaxReturnInputDraft | null;
  dispatchDoc: Dispatch<ReturnDocumentAction>;
  setError: (message: string | null) => void;
  onCalcError: (message: string) => void;
  canUndo: boolean;
  canRedo: boolean;
  visible: boolean;
  onBeforeHistoryStep: () => void;
}

export function useReturnEditing({
  doc,
  taxInput,
  dispatchDoc,
  setError,
  onCalcError,
  canUndo,
  canRedo,
  visible,
  onBeforeHistoryStep,
}: ReturnEditingOptions) {
  const calcGuard = useRequestGuard();
  const docRef = useRef(doc);
  docRef.current = doc;
  const taxInputRef = useRef(taxInput);
  taxInputRef.current = taxInput;
  const stashedForm1098sRef = useRef<TaxReturnInputDraft["form1098s"]>(undefined);
  stashedForm1098sRef.current = doc.kind === "loaded" ? doc.stashedForm1098s : undefined;
  const onBeforeHistoryStepRef = useRef(onBeforeHistoryStep);
  onBeforeHistoryStepRef.current = onBeforeHistoryStep;
  const calculateIntoDoc = createCalculateIntoDoc(calcGuard, dispatchDoc, setError, onCalcError);
  const calculateRef = useRef(calculateIntoDoc);
  calculateRef.current = calculateIntoDoc;

  useEffect(() => {
    const current = docRef.current;
    if (current.kind !== "loaded" || !needsColdCalculation(current.taxInput, current.result)) return;
    calculateRef.current(current.taxInput, false);
  }, []);

  function applyCalculation(next: TaxReturnInputDraft) {
    const { taxInput: edited, stashedForm1098s } = applyInteractiveReturnEdit(taxInputRef.current, next, stashedForm1098sRef.current);
    taxInputRef.current = edited;
    stashedForm1098sRef.current = stashedForm1098s;
    calculateIntoDoc(edited, true, stashedForm1098s);
  }

  function stepHistory(direction: "undo" | "redo") {
    const current = docRef.current;
    if (current.kind !== "loaded") return;
    const target = direction === "undo" ? current.past.at(-1) : current.future.at(-1);
    if (!target) return;
    onBeforeHistoryStepRef.current();
    taxInputRef.current = target;
    stashedForm1098sRef.current = undefined;
    dispatchDoc({ type: direction });
    calculateIntoDoc(target, false);
  }

  useHistoryShortcuts({
    enabled: visible && doc.kind === "loaded",
    canUndo,
    canRedo,
    onUndo: () => stepHistory("undo"),
    onRedo: () => stepHistory("redo"),
  });

  return { calcGuard, docRef, taxInputRef, calculateIntoDoc, applyCalculation, stepHistory };
}
