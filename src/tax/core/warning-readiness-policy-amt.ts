import type { WarningReadinessPolicy } from "./warning-readiness-policy-state.js";

export const AMT_CREDIT_WARNING_READINESS_POLICY = {
  FORM_8801_ISO_DISPOSITION_ADJUSTMENT: {
    disposition: "confirmable",
    manualStep:
      "For ISO shares exercised in an earlier year and sold this year, enter the Form 6251 line 2k adjustment (regular tax basis minus AMT basis, usually negative) under other AMT adjustments, then confirm.",
    confirmLabel: "Confirm entered",
    confirmedSummary: "ISO disposition AMT basis adjustment entered",
  },
} satisfies Record<string, WarningReadinessPolicy>;
