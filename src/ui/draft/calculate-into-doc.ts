import type { Dispatch } from "react";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { RequestGuard } from "../shared/async-guard.js";
import { calculateReturnAsync, initialResultFor } from "../shared/cold-load.js";
import type { ReturnDocumentAction } from "./return-state.js";

export function createCalculateIntoDoc(
  calcGuard: RequestGuard,
  dispatchDoc: Dispatch<ReturnDocumentAction>,
  setError: (message: string | null) => void,
  onCalcError?: (message: string) => void,
) {
  const reportError = (err: unknown) => {
    const message = err instanceof Error ? err.message : "Calculation failed";
    if (onCalcError) onCalcError(message);
    else setError(message);
  };
  return function calculateIntoDoc(next: TaxReturnInputDraft, commitInput: boolean) {
    const { gen } = calcGuard.start();
    try {
      const immediate = initialResultFor(next);
      if (immediate) {
        calcGuard.finish(gen);
        dispatchDoc(
          commitInput ? { type: "apply_calculation", taxInput: next, result: immediate } : { type: "set_result", result: immediate },
        );
        setError(null);
        return;
      }
    } catch (err) {
      calcGuard.finish(gen);
      if (commitInput) dispatchDoc({ type: "apply_calculation", taxInput: next, result: null });
      reportError(err);
      return;
    }
    if (commitInput) dispatchDoc({ type: "apply_calculation", taxInput: next, result: null });
    setError(null);
    void calculateReturnAsync(next)
      .then((calculated) => {
        if (!calcGuard.isCurrent(gen)) return;
        dispatchDoc({ type: "set_result", result: calculated });
        setError(null);
      })
      .catch((err) => {
        if (calcGuard.isCurrent(gen)) reportError(err);
      })
      .finally(() => {
        calcGuard.finish(gen);
      });
  };
}
