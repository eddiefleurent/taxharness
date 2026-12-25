import type { WarningReadinessPolicy } from "./warning-readiness-policy-state.js";

const ADVISORY: WarningReadinessPolicy = { disposition: "advisory" };
const blockStep = (manualStep: string): WarningReadinessPolicy => ({ disposition: "blocking", manualStep });

export const CONSISTENCY_WARNING_READINESS_POLICY = {
  AGE_FLAG_CONTRADICTS_RETURN_AGE: blockStep(
    "Correct primaryAge/spouseAge or the conflicting HSA, IRA, QCD, or OBBB age flag so they agree.",
  ),
  BUSINESS_LOSS_LIMITATION_REQUIRED: blockStep(
    "Compute Form 8582 passive loss and/or Form 6198 at-risk limitations outside TaxHarness for each Schedule C or Schedule F loss where materialParticipation or allInvestmentAtRisk is false.",
  ),
  DEPENDENT_AGE_CONTRADICTS_UNDER_17: blockStep(
    "Set qualifyingChildUnder17 to false for any dependent age 17 or older at year-end, or correct the dependent's age or birthYear.",
  ),
  FORM_8606_LINE1_EXCEEDS_IRA_LIMIT: {
    disposition: "confirmable",
    manualStep:
      "Verify Form 8606 Line 1 nondeductibleBasisCents against the annual IRA contribution limit (move prior-year basis to priorBasisCents), or confirm the amount.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Form 8606 Line 1 basis amount confirmed",
  },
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
  OBBB_OVERTIME_CONFLICT: blockStep(
    "Reconcile obbbDeductions.qualifiedOvertimeCents, per-spouse overtime fields, and W-2 qualifiedOvertimeCents so your federal Schedule 1-A overtime claim is unambiguous.",
  ),
  SCHEDULE_C_PHONE_FIRST_LINE_REVIEW: {
    disposition: "confirmable",
    manualStep:
      "Confirm that the Schedule C phone deduction excludes the base rate of the first residential landline under IRC section 262(b) (or set isSecondDedicatedLine true if it is a second/dedicated line).",
    confirmLabel: "Confirm excludes first landline base rate",
    confirmedSummary: "Schedule C phone deduction confirmed",
  },
  STATE_WITHHOLDING_ON_FEDERAL_ONLY_RETURN: ADVISORY,
  STATUTORY_EMPLOYEE_SCHEDULE_C_REQUIRED: blockStep(
    "Add a scheduleCBusinesses entry with statutoryEmployee: true and grossReceiptsCents covering the statutory-employee W-2 Box 1 wages for the same owner.",
  ),
  W2_BOX_CONSISTENCY_REVIEW: {
    disposition: "confirmable",
    manualStep:
      "Review flagged W-2 box amounts (Boxes 1-7 and integer-cent units) against your Form W-2, correct any entry errors, or confirm that they match your document.",
    confirmLabel: "Confirm W-2 boxes as accurate",
    confirmedSummary: "W-2 box amounts confirmed",
  },
  W2_DEFERRAL_WITHOUT_RETIREMENT_PLAN_BOX: {
    disposition: "confirmable",
    manualStep:
      "Verify whether Box 13 (Retirement plan) should be checked on each W-2 with workplace retirement deferrals before claiming a traditional IRA deduction, or confirm the W-2 as accurate.",
    confirmLabel: "Confirm Box 13 unchecked",
    confirmedSummary: "W-2 retirement plan coverage confirmed",
  },
  WITHHOLDING_EXCEEDS_GROSS_PAYMENT: {
    disposition: "confirmable",
    manualStep:
      "Check whether tax withholding and gross income fields were swapped on the flagged W-2, Form 1099, W-2G, or capital lot, or confirm that the amounts match your document.",
    confirmLabel: "Confirm withholding as accurate",
    confirmedSummary: "Withholding amounts confirmed",
  },
} satisfies Record<string, WarningReadinessPolicy>;
