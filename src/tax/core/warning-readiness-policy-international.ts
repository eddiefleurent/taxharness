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
  FTC_FORM_1116_AMT_NON_PASSIVE_REVIEW: {
    disposition: "confirmable",
    manualStep:
      "Review non-passive AMT Form 1116 income, AMT preferences, and separate AMT foreign tax credit carryforwards for Form 6251 Line 8, or confirm that using regular foreign-source income and carryforward balances is accurate.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Non-passive AMT Form 1116 income and carryforwards verified",
  },
  FTC_FORM_1116_BRANCH_CARRYFORWARD: ADVISORY,
  FTC_FORM_1116_CARRYFORWARD: ADVISORY,
  FTC_FORM_1116_CATEGORY_LOSS: {
    disposition: "blocking",
    manualStep:
      "Allocate the separate limitation category loss across other positive Form 1116 categories on Form 1116 line 16 under IRC section 904(f)(5) and track any future recapture before filing.",
  },
  FTC_FORM_1116_EXPIRED: ADVISORY,
  FTC_FORM_1116_GENERAL_CARRYFORWARD: ADVISORY,
  FTC_FORM_1116_GROSS_INCOME_REVIEW: {
    disposition: "confirmable",
    manualStep:
      "Enter gross income before expenses (such as Schedule C business receipts or Schedule K-3 gross income) for Form 1116 line 3e, or confirm that using the net-only amount is accurate.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Form 1116 line 3e gross income verified",
  },
  FTC_FORM_1116_LINE_2_REVIEW: {
    disposition: "confirmable",
    manualStep:
      "Enter any business expenses definitely related to general or foreign branch income on Form 1116 line 2 (enter $0 if none apply), or confirm that no business expenses reduce your foreign-source income.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Form 1116 line 2 business expenses verified",
  },
  FTC_FORM_1116_LINE_3A_LUMP_SUM_REVIEW: {
    disposition: "confirmable",
    manualStep:
      "Enter Schedule A deduction components so U.S. charitable contributions, state income taxes, and interest are excluded from Form 1116 line 3a, or confirm that apportioning lump-sum itemized deductions is accurate.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Form 1116 line 3a itemized deduction apportionment verified",
  },
  FTC_FORM_1116_LINE_4_INTEREST_REVIEW: {
    disposition: "confirmable",
    manualStep:
      "Apportion home mortgage and investment interest expense on Form 1116 lines 4a and 4b under the Treas. Reg. 1.861-9T asset method, or confirm that no further interest reduction applies to your foreign-source income.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Form 1116 lines 4a and 4b interest apportionment verified",
  },
  FTC_FORM_1116_QDCG_ADJUSTMENT: {
    disposition: "blocking",
    reason:
      "Form 1116 is used with qualified dividends or net capital gains outside the $20,000 adjustment exception; set foreignQualifiedDividendsAndLtcgCents to compute the Form 1116 Line 18 rate-differential adjustment.",
  },
  FTC_FORM_1116_REGULAR_TAX_CAP: ADVISORY,
  FTC_FORM_1116_REQUIRED: {
    disposition: "blocking",
    reason: "Reported foreign tax exceeds the supported direct-credit handling; review Form 1116 requirements.",
  },
  FTC_FORM_1116_SECTION_951A_NO_CARRYOVER: ADVISORY,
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
  TERRITORY_EXCLUSION_MAGI_CONFLICT: {
    disposition: "blocking",
    reason:
      "Conflicting IRC sections 931/933 territory income exclusion amounts appear across schedules. Reconcile territory exclusion amounts before filing so federal MAGI worksheets are accurate.",
  },
  TERRITORY_EXCLUSION_SOURCE_UNCONFIRMED: {
    disposition: "confirmable",
    manualStep:
      "Write excluded Puerto Rico income on line 2a, or the Form 4563 exclusion on Schedule 8812, line 2c, and Schedule 1-A, line 2d.",
    confirmLabel: "Confirm territory exclusion line",
    confirmedSummary: "Territory exclusion line confirmed",
  },
} satisfies Record<string, WarningReadinessPolicy>;
