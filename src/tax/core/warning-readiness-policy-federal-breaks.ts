import type { WarningReadinessPolicy } from "./warning-readiness-policy-state.js";

export const FEDERAL_BREAKS_WARNING_READINESS_POLICY = {
  SE_MULTIPLE_BUSINESSES_REVIEW: {
    disposition: "blocking",
    manualStep: "Recalculate applicable Form 7206 and retirement deductions separately by sponsoring business before filing.",
  },
  SE_RETIREMENT_BUSINESS_NOT_FOUND: {
    disposition: "blocking",
    manualStep: "Select an existing Schedule C business for the self-employed retirement plan or clear scheduleCBusinessId before filing.",
  },
  CHARITABLE_GIFT_ANNUITY_FORM_1099R_REVIEW: {
    disposition: "confirmable",
    manualStep:
      "Confirm whether IRC section 1011(b) bargain-sale gain is reported ratably on Form 1099-R (code F) or as a lump sum on Schedule D, and verify annual annuity payouts under IRC section 72.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Charitable gift annuity Form 1099-R and Schedule D reporting confirmed",
  },
  RESIDENCE_REMAINDER_APPRAISAL_REQUIRED: {
    disposition: "blocking",
    manualStep:
      "Obtain a qualified appraisal and complete IRS Form 8283 Section B (Parts IV and V) under IRC section 170(f)(11)(C) before claiming a residence remainder charitable deduction over $5,000, or remove the unappraised gift.",
  },
  OIL_GAS_ROYALTY_SCHEDULE_E: {
    disposition: "confirmable",
    manualStep:
      "Confirm that standalone oil and gas royalty income and allowed depletion routed to Schedule E are not duplicated on Form 1099-MISC Box 2 or another Schedule E royalty property.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Oil and gas Schedule E royalty reconciliation confirmed",
  },
  QOF_DECEMBER_31_2026_INCLUSION: {
    disposition: "confirmable",
    manualStep:
      "Confirm the mandatory December 31, 2026 IRC section 1400Z-2(b)(1)(B) QOF gain inclusion, any 5-year or 7-year basis step-up, and Form 8949 / Form 8997 Part III reconciliation.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "December 31, 2026 QOF mandatory inclusion confirmed",
  },
  QOF_INCLUSION_REPORT_ON_8949: {
    disposition: "confirmable",
    manualStep:
      "Confirm that Form 8997 Part III QOF inclusion gains flowed to Schedule D match Form 8949 and are not double-counted with an existing capital lot.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "QOF Part III inclusion and Form 8949 reconciliation confirmed",
  },
  STATUTORY_EXCLUSION_REPORTED_AS_TAXABLE: {
    disposition: "confirmable",
    manualStep:
      "Confirm that the statutory tax-free receipts subtracted on Schedule 1 were actually included in gross income (such as W-2 or Form 1099-MISC) before filing.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Statutory tax-free receipt inclusion in gross income confirmed",
  },
  FORM_1098_MORTGAGE_LIMIT_REVIEW: { disposition: "advisory" },
  FORM_1098_SCHEDULE_A_MISMATCH: {
    disposition: "confirmable",
    manualStep: "Reconcile scheduleA or itemizedDeductionsCents with Form 1098 totals, or confirm the preserved deduction.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Form 1098 and Schedule A override confirmed",
  },
  RENTAL_DEPRECIATION_NOT_ENTERED: { disposition: "advisory" },
  SCHEDULE_A_STATE_WITHHOLDING_NOT_ENTERED: { disposition: "advisory" },
  ISO_EXERCISES_BARGAIN_ELEMENT_MISMATCH: {
    disposition: "confirmable",
    manualStep:
      "Reconcile explicit isoBargainElementCents with your Form 3921 isoExercises totals for Form 6251 AMT, or confirm that your entered bargain element is accurate.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Form 3921 ISO bargain element override confirmed",
  },
  ISO_EXERCISES_INCOMPLETE_PRICES: {
    disposition: "confirmable",
    manualStep:
      "Enter the missing Form 3921 exercise price and exercise-date FMV on flagged ISO exercise records, or confirm that the Form 6251 AMT bargain element is accurate.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Form 3921 ISO exercise prices and AMT bargain element confirmed",
  },
  FORM_1099C_MIXED_BANKRUPTCY_CODES: {
    disposition: "blocking",
    manualStep:
      "Separate Title 11 bankruptcy (Box 6 code A) and non-bankruptcy Form 1099-C discharges, or prepare Form 982 outside TaxHarness.",
  },
  FORM_1099C_NONRECOURSE_PROPERTY_DISPOSITION: {
    disposition: "blocking",
    manualStep:
      "Report the nonrecourse property disposition (Form 1099-C Box 5 unchecked with Box 7 FMV) on Form 8949, Schedule D, or Form 4797 using your adjusted basis under Treas. Reg. section 1.1001-2.",
  },
  FORM_1099C_RECOURSE_PROPERTY_DISPOSITION: {
    disposition: "blocking",
    manualStep:
      "Bifurcate the recourse property disposition (Form 1099-C Box 5 checked with Box 7 FMV) into deemed sale gain or loss on Form 8949, Schedule D, or Form 4797 using adjusted basis and ordinary canceled-debt income under Treas. Reg. section 1.1001-2.",
  },
  FORM_1099C_BOX3_INTEREST_REVIEW: {
    disposition: "confirmable",
    manualStep:
      "Confirm whether Form 1099-C Box 3 interest was nondeductible personal interest, or exclude deductible interest under IRC section 108(e)(2) by entering the reduced amount in form982.canceledDebtCents.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Form 1099-C Box 3 interest treatment confirmed",
  },
  FORM_1099C_INSOLVENCY_REVIEW: { disposition: "advisory" },
  FORM_1099C_FORM_982_MISMATCH: {
    disposition: "confirmable",
    manualStep: "Reconcile form982.canceledDebtCents with Form 1099-C totals, or confirm the preserved Form 982 amount.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Form 1099-C and Form 982 override confirmed",
  },
  FORM_1099_LTC_NONQUALIFIED_CONTRACT: {
    disposition: "blocking",
    manualStep:
      "Resolve nonqualified Form 1099-LTC payments (Box 4 unchecked), enter complete Form 8853 acceleratedDeathBenefits amounts, or prepare Form 8853 outside TaxHarness.",
  },
  FORM_1099_LTC_MIXED_ILLNESS_STATUS: {
    disposition: "blocking",
    manualStep: "Resolve mixed terminal/chronic Form 1099-LTC Box 5 illness statuses or prepare Form 8853 outside TaxHarness.",
  },
  FORM_1099_LTC_MIXED_PAYMENT_TYPE: {
    disposition: "blocking",
    manualStep: "Separate mixed per-diem and reimbursed Form 1099-LTC Box 3 payment types or prepare Form 8853 outside TaxHarness.",
  },
  FORM_1099_LTC_ADB_MISMATCH: {
    disposition: "confirmable",
    manualStep: "Reconcile acceleratedDeathBenefits with Form 1099-LTC totals, or confirm the preserved Form 8853 amounts.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Form 1099-LTC and Form 8853 override confirmed",
  },
  SCHEDULE_C_NEC_LINK_UNMATCHED: {
    disposition: "confirmable",
    manualStep:
      "Correct or clear the Schedule C business link on the Form 1099-NEC record, or confirm that its income is a separate income stream.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Unmatched 1099-NEC business link confirmed as separate income",
  },
  FORM_1099_MISC_BOX6_SE_TAX_REVIEW: {
    disposition: "confirmable",
    manualStep:
      "Confirm whether Form 1099-MISC Box 6 medical and health care payments are self-employment income (set box6SubjectToSeTax true for Schedule C/SE or false for Schedule 1 line 8z).",
    confirmLabel: "Confirm as self-employment income",
    confirmedSummary: "Form 1099-MISC Box 6 self-employment treatment confirmed",
  },
  SCHEDULE_C_MISC_AND_NET_PROFIT_COMBINED: {
    disposition: "confirmable",
    manualStep:
      "Remove any duplicated Form 1099-MISC self-employment income from Schedule C business receipts or net profit, or confirm that they represent separate business income streams.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Separate 1099-MISC and Schedule C streams confirmed",
  },
  FORM_4562_COST_SEG_STUDY_INCOMPLETE: {
    disposition: "confirmable",
    manualStep:
      "Complete an engineering-based cost segregation study and set studyCompleted to true to claim accelerated depreciation, or confirm that depreciating the full building over its parent recovery period is intended.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Incomplete cost segregation study deferral confirmed",
  },
  FORM_5695_EXTERIOR_DOORS_UNITEMIZED: {
    disposition: "confirmable",
    manualStep:
      "Enter itemized per-door costs in exteriorDoorCostsCents for Form 5695 Part II, or confirm that the aggregate exterior door credit estimate is accurate.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Unitemized Form 5695 exterior door estimate confirmed",
  },
  AUGUSTA_RULE_DOCUMENTATION_MISSING: {
    disposition: "confirmable",
    manualStep:
      "Document comparable fair-market rental rates and bona fide business meeting records for the Augusta rule entry, or confirm you have reviewed the risk to the paying business's IRC section 162(a) rent deduction. Confirming does not change the Schedule E treatment of the rent.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Augusta rule documentation status confirmed",
  },
  SECTION_83I_ELECTION_WINDOW_EXCEEDED: {
    disposition: "confirmable",
    manualStep:
      "Verify the IRC section 83(i) election date is within 30 days of the share acquisition date under IRC section 83(i)(4)(A), or confirm that deferral does not apply.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Section 83(i) election timing reviewed",
  },
  FORM_4952_ROYALTY_EXPENSES_COMBINED: {
    disposition: "confirmable",
    manualStep:
      "Remove any duplicated Schedule E portfolio royalty expenses or depletion from investmentExpensesCents for Form 4952 Line 5, or confirm that the combined expenses are distinct.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Form 4952 manual and Schedule E royalty expenses confirmed as distinct",
  },
  FORM_8824_PROPERTY_TYPE_UNSPECIFIED: {
    disposition: "confirmable",
    manualStep:
      "Set form8824.propertyType to 'capital' if the exchanged property was held for investment (included on Form 4952) or 'section1231' if held for trade or business use (excluded from Form 4952), or confirm the current investment-income treatment.",
    confirmLabel: "Confirm as investment property",
    confirmedSummary: "Form 8824 property type confirmed as investment property for Form 4952",
  },
  NIIT_FORM_4797_BUSINESS_ATTRIBUTION_REVIEW: {
    disposition: "confirmable",
    manualStep:
      "Review non-K-1 Form 4797 ordinary gains or losses included on Form 8960 line 5a. TaxHarness only applies Form 8960 line 5b active-business exclusions automatically for K-1 Section 1231 entries (niitAdditionalModificationsCents is nonnegative only and cannot exclude a direct loss); confirm you have reviewed this treatment before exporting, or adjust Form 8960 line 5b outside TaxHarness.",
    confirmLabel: "Confirm as reviewed",
    confirmedSummary: "Form 4797 NIIT line 5a/5b attribution reviewed",
  },
  QSBS_LEGACY_PRIOR_EXCLUDED_USED: {
    disposition: "confirmable",
    manualStep:
      "Confirm that prior excluded gain equals prior eligible gain for each affected issuer. Otherwise, enter the full prior eligible gain and recalculate.",
    confirmLabel: "Confirm prior eligible gain",
    confirmedSummary: "QSBS prior eligible gain confirmed",
  },
  FORM_2210_BOX_E_ALLOCATION_ESTIMATE: {
    disposition: "confirmable",
    manualStep:
      "Enter form2210.priorYearJointTaxAllocationRatio to allocate prior-year joint tax for Form 2210 Box E, or confirm that using 100% of prior-year joint tax is accurate.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Form 2210 Box E prior-year joint tax allocation confirmed",
  },
  SSA_1099_NEGATIVE_NET_BENEFITS_REVIEW: {
    disposition: "confirmable",
    manualStep:
      "Review IRS Pub. 915 and IRC section 1341 repayment rules for negative SSA-1099 Box 5 net benefits (taxable Social Security is $0), or confirm that no additional repayment relief applies.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Negative SSA-1099 net benefits and IRC section 1341 rules reviewed",
  },
  FORM_1099R_EXCESS_RETURN_MISSING_BOX2A: {
    disposition: "confirmable",
    manualStep:
      "For code 8, enter the taxable net income in Box 2a (0 if no earnings). For code P (taxable in the year before the year printed on the Form 1099-R), enter earnings in Box 2a only on that prior-year return; on a same-year return, do not enter prior-year earnings in Box 2a—confirm $0 here and report any earnings on the prior-year return or Form 1040-X.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Form 1099-R excess-contribution $0 taxable earnings confirmed",
  },
  FORM_2441_OVERLAPPING_DEEMED_MONTHS: {
    disposition: "confirmable",
    manualStep:
      "Adjust primary and spouse student or disabled months on Form 2441 so overlapping months are not double-counted, or confirm the 12-month clamped deemed-income estimate.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Form 2441 clamped deemed earned-income months confirmed",
  },
  FORM_8396_SCHEDULE_A_MORTGAGE_INTEREST_MISSING: {
    disposition: "confirmable",
    manualStep:
      "Enter your Form 1098 mortgage interest in scheduleA.mortgageInterestCents so Schedule A reflects the deductible balance after the Form 8396 reduction, or confirm that $0 Schedule A mortgage interest is accurate.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Schedule A $0 mortgage interest with Form 8396 confirmed",
  },
} satisfies Record<string, WarningReadinessPolicy>;
