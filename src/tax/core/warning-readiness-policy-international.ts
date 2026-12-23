import type { WarningReadinessPolicy } from "./warning-readiness-policy-state.js";

const ADVISORY: WarningReadinessPolicy = { disposition: "advisory" };

export const INTERNATIONAL_WARNING_READINESS_POLICY = {
  ACTC_FORM_2555: ADVISORY,
  EIC_FORM_2555: ADVISORY,
  FORM_2555_FOREIGN_TAX_SCALED_DOWN: ADVISORY,
  FORM_2555_HOUSING_DEDUCTION_CARRYFORWARD: ADVISORY,
  FORM_2555_MAGI_REVIEW: {
    disposition: "confirmable",
    manualStep:
      "Confirm that any manual IRA compensation override, lump-sum itemized deduction, or manual Form 2555 schedule override reflects your Form 2555 foreign earned income and housing amounts.",
    confirmLabel: "Confirm Form 2555 MAGI adjustments",
    confirmedSummary: "Form 2555 MAGI adjustments reviewed and confirmed",
  },
  FORM_2555_TEST_NOT_MET: ADVISORY,
  FTC_904J_CARRYOVER_FORFEITED: ADVISORY,
  FTC_904J_ELECTION_AVAILABLE: ADVISORY,
  FOREIGN_FBAR_REQUIRED: ADVISORY,
  FOREIGN_TRUST_FORM_3520_REVIEW: ADVISORY,
  FOREIGN_FORM_8938_REQUIRED: {
    disposition: "confirmable",
    manualStep: "Complete Form 8938 for the specified foreign financial assets and attach it to the return.",
    confirmLabel: "Confirm Form 8938 is attached",
    confirmedSummary: "Form 8938 prepared and attached",
  },
  FOREIGN_ACCOUNT_COUNTRY_MISSING: {
    disposition: "confirmable",
    manualStep: "Enter the country of each foreign account so Schedule B, line 7b lists it.",
    confirmLabel: "Confirm countries are listed",
    confirmedSummary: "Foreign account countries listed on Schedule B, line 7b",
  },
  FOREIGN_ACCOUNT_INCOME_NOT_ON_RETURN: {
    disposition: "confirmable",
    manualStep: "Report the interest, dividends and gains from foreign accounts and assets on Schedule B or Schedule D.",
    confirmLabel: "Confirm foreign income is reported",
    confirmedSummary: "Foreign account income reconciled to the return",
  },
} satisfies Record<string, WarningReadinessPolicy>;
