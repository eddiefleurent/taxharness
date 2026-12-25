import type { WarningReadinessPolicy } from "./warning-readiness-policy-state.js";

const ADVISORY: WarningReadinessPolicy = { disposition: "advisory" };
const blockStep = (manualStep: string): WarningReadinessPolicy => ({ disposition: "blocking", manualStep });

export const CONSISTENCY_WARNING_READINESS_POLICY = {
  AGE_FLAG_CONTRADICTS_RETURN_AGE: blockStep(
    "Correct primaryAge/spouseAge or the conflicting HSA, IRA, QCD, or OBBB age flag so they agree.",
  ),
  DEPENDENT_AGE_CONTRADICTS_UNDER_17: blockStep(
    "Set qualifyingChildUnder17 to false for any dependent age 17 or older at year-end, or correct the dependent's age or birthYear.",
  ),
  FORM_8962_CLAIMABLE_DEPENDENT: ADVISORY,
  HOH_NO_QUALIFYING_PERSON: {
    disposition: "confirmable",
    manualStep:
      "Add your dependent, switch filingStatus to single, or confirm that a non-dependent qualifying child (such as under Form 8332) supports Head of Household.",
    confirmLabel: "Confirm non-dependent qualifying person",
    confirmedSummary: "Head of household qualifying person confirmed",
  },
  HSA_MEDICARE_ENROLLMENT_UNCONFIRMED: {
    disposition: "confirmable",
    manualStep:
      "Enter hsa.medicareStartMonth (or set eligibleMonths to 0) for an age 65+ Social Security recipient contributing to an HSA, or confirm that Medicare Part A did not apply.",
    confirmLabel: "Confirm Medicare did not apply",
    confirmedSummary: "HSA Medicare enrollment status confirmed",
  },
  MFS_LIVED_APART_CONFLICT: blockStep(
    "Reconcile mfsLivedApartAllYear and scheduleEMfsLivedApartAllYear so both agree on whether you lived apart from your spouse all year.",
  ),
} satisfies Record<string, WarningReadinessPolicy>;
