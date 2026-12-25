import type { WarningReadinessPolicy } from "./warning-readiness-policy-state.js";

const ADVISORY: WarningReadinessPolicy = { disposition: "advisory" };
const blockStep = (manualStep: string): WarningReadinessPolicy => ({ disposition: "blocking", manualStep });

export const CONSISTENCY_WARNING_READINESS_POLICY = {
  FORM_8962_CLAIMABLE_DEPENDENT: ADVISORY,
  HOH_NO_QUALIFYING_PERSON: {
    disposition: "confirmable",
    manualStep:
      "Add your dependent, switch filingStatus to single, or confirm that a non-dependent qualifying child (such as under Form 8332) supports Head of Household.",
    confirmLabel: "Confirm non-dependent qualifying person",
    confirmedSummary: "Head of household qualifying person confirmed",
  },
  MFS_LIVED_APART_CONFLICT: blockStep(
    "Reconcile mfsLivedApartAllYear and scheduleEMfsLivedApartAllYear so both agree on whether you lived apart from your spouse all year.",
  ),
} satisfies Record<string, WarningReadinessPolicy>;
