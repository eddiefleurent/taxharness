import type { WarningReadinessPolicy } from "./warning-readiness-policy-state.js";

export const PASS_THROUGH_WARNING_READINESS_POLICY = {
  FORM_7203_GUARANTEED_DEBT_EXCLUDED: {
    disposition: "confirmable",
    manualStep:
      "Confirm that each excluded loan is the S corporation's debt that you guaranteed, not money you lent to the corporation directly (IRC 1366(d)(1)(B); Reg. 1.1366-2(a)(2)).",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Guaranteed S corporation debt excluded from debt basis",
  },
  FORM_7203_OPEN_ACCOUNT_AS_NOTE: {
    disposition: "confirmable",
    manualStep:
      "Confirm the year-end open-account balance over $25,000; it is treated as a written note, so repayments in excess of basis are capital gain (Reg. 1.1367-2(a)(2)(iii)).",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Open-account shareholder debt treated as a note",
  },
  PASS_THROUGH_SECTION_751_REVIEW: {
    disposition: "confirmable",
    manualStep:
      "Confirm that the partnership holds no unrealized receivables or substantially appreciated inventory; if it does, part of the gain from the distribution in excess of basis is ordinary income (IRC 751(b)).",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Excess partnership distribution confirmed as capital gain",
  },
  PASS_THROUGH_BASIS_LOSS_SUSPENDED: {
    disposition: "confirmable",
    manualStep:
      "Enter only the basis-allowed part of each K-1 loss elsewhere on this return; the suspended part carries forward by entity and category (IRC 1366(d)(2), 704(d)).",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Basis-suspended K-1 losses excluded from this year's return",
  },
  FORM_6198_RECAPTURE: {
    disposition: "confirmable",
    manualStep:
      "Report the IRC 465(e) recapture as income from the activity on the schedule or form where its losses were deducted; it carries forward as a deduction for the activity next year.",
    confirmLabel: "Confirm reported",
    confirmedSummary: "Form 6198 at-risk recapture reported",
  },
  AT_RISK_LOSS_LIMITED: {
    disposition: "confirmable",
    manualStep:
      "Enter only the Form 6198 line 21 deductible loss for each activity elsewhere on this return; the disallowed part carries forward to next year (IRC 465(a)(2)).",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "At-risk disallowed losses excluded from this year's return",
  },
  PASS_THROUGH_K1_BASIS_UNTRACKED: {
    disposition: "confirmable",
    manualStep:
      "Add a Form 7203 (S corporation) or partnership basis record linked to each K-1 that reports a loss, or confirm that your basis covers every K-1 loss you deduct (IRC 1366(d), 704(d)).",
    confirmLabel: "Confirm basis covers the loss",
    confirmedSummary: "K-1 losses confirmed within basis",
  },
  K1_CHARITY_ADDED_TO_ITEMIZED_SUBTOTAL: { disposition: "advisory" },
  PASS_THROUGH_K1_PTP_LOSS_CARRYFORWARD: { disposition: "advisory" },
  PASS_THROUGH_K1_QBI_EXCESS_BUSINESS_LOSS: { disposition: "advisory" },
  PASS_THROUGH_K1_SE_NOT_PARTNERSHIP: {
    disposition: "blocking",
    manualStep:
      "Change the Schedule K-1 form type to 1065 if it is a partnership K-1, or remove selfEmploymentEarningsCents from the S corporation or trust K-1 before filing.",
  },
  PASS_THROUGH_K1_SE_LIMITED_PARTNER: { disposition: "advisory" },
  PASS_THROUGH_K1_SE_DERIVED: {
    disposition: "confirmable",
    manualStep:
      "Ask the partnership for box 14 code A, or confirm that the box 4c guaranteed payments are your only net earnings from self-employment from it (IRC 1402(a)).",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "K-1 self-employment earnings figured from box 4c",
  },
  PASS_THROUGH_K1_SE_GP_SPLIT_MISSING: {
    disposition: "confirmable",
    manualStep:
      "Enter the limited partner's guaranteed payments for services (box 4a) so they go on Schedule SE, or confirm that none of the guaranteed payments are for services (IRC 1402(a)(13)).",
    confirmLabel: "Confirm none are for services",
    confirmedSummary: "Limited partner guaranteed payments confirmed as not for services",
  },
  PASS_THROUGH_K1_SE_LOSS_REVIEW: {
    disposition: "confirmable",
    manualStep:
      "Confirm that the K-1 self-employment loss on Schedule SE excludes any loss suspended by basis or at-risk limits, or correct box 14 code A.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "K-1 self-employment loss confirmed",
  },
  PASS_THROUGH_K1_ITEMS_NOT_ROUTED: {
    disposition: "confirmable",
    manualStep:
      "Enter K-1 royalties, other deductions and qualified business income amounts on the schedules where they belong (Schedule E, Schedule A, Form 8995 or 8995-A), then confirm.",
    confirmLabel: "Confirm reported",
    confirmedSummary: "Remaining K-1 items reported on their schedules",
  },
  PASS_THROUGH_K1_PASSIVE_1231_NETTING: {
    disposition: "confirmable",
    manualStep:
      "A passive K-1 section 1231 loss allowed by Form 8582 is reported as ordinary loss. If you also have section 1231 gains, confirm the net section 1231 result on Form 4797 Part I.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Passive K-1 section 1231 loss netting confirmed",
  },
  PASS_THROUGH_K1_CAPITAL_CARRYOVER_TERM_DEFAULTED: {
    disposition: "confirmable",
    manualStep:
      "Confirm the short-term versus long-term character of your prior-year K-1 capital loss carryover (IRC 1366(d)(2), 704(d)); the unsplit carryover was routed as long-term capital loss on Schedule D.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Prior-year K-1 capital loss carryover character confirmed",
  },
  PASS_THROUGH_K1_MIXED_AT_RISK_CARRYOVER_SPLIT: {
    disposition: "confirmable",
    manualStep:
      "Confirm how your released prior-year Form 6198 at-risk loss carryover belongs between trade and rental activity (IRC 465, 469(c)(2)); TaxHarness split it proportionally because the K-1 reports both activities with different passive status.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Mixed K-1 prior-year at-risk carryover allocation confirmed",
  },
} satisfies Record<string, WarningReadinessPolicy>;
