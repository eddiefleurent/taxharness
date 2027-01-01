import type { WarningReadinessPolicy } from "./warning-readiness-policy-state.js";

const ADVISORY: WarningReadinessPolicy = { disposition: "advisory" };
const blockStep = (manualStep: string): WarningReadinessPolicy => ({ disposition: "blocking", manualStep });

export const CONSISTENCY_WARNING_READINESS_POLICY = {
  ADOPTION_CARRYFORWARD_INVALID_ORIGIN_YEAR: blockStep(
    "Correct or remove any adoptionCredit.carryforwards entry whose originYear is on or after the return taxYear so Form 8839 only includes prior-year carryforwards.",
  ),
  AGE_FLAG_CONTRADICTS_RETURN_AGE: blockStep(
    "Correct primaryAge/spouseAge or the conflicting HSA, IRA, QCD, or OBBB age flag so they agree.",
  ),
  BUSINESS_LOSS_LIMITATION_REQUIRED: blockStep(
    "Compute Form 8582 passive loss and/or Form 6198 at-risk limitations outside TaxHarness for each Schedule C or Schedule F loss where materialParticipation or allInvestmentAtRisk is false.",
  ),
  CAPITAL_LOT_CONSISTENCY_REVIEW: {
    disposition: "confirmable",
    manualStep:
      "Review flagged capital lot sale year, holding-period term vs dates, or negative cost basis against Form 1099-B, or confirm that the lot entry is accurate.",
    confirmLabel: "Confirm capital lot as accurate",
    confirmedSummary: "Capital lot dates, term, and basis confirmed",
  },
  DEPENDENT_AGE_CONTRADICTS_UNDER_17: blockStep(
    "Set qualifyingChildUnder17 to false for any dependent age 17 or older at year-end, or correct the dependent's age or birthYear.",
  ),
  FORM_1099K_CLASSIFICATION_REVIEW: {
    disposition: "confirmable",
    manualStep:
      "Mark non-business Form 1099-K receipts as isPersonalOrNonBusiness: true or remove duplicated Schedule C profit, or confirm that the Form 1099-K represents separate business income.",
    confirmLabel: "Confirm as separate business income",
    confirmedSummary: "Form 1099-K business classification confirmed",
  },
  FORM_1099Q_BOX_SUM_MISMATCH: {
    disposition: "confirmable",
    manualStep:
      "Verify Form 1099-Q Box 1 (gross), Box 2 (earnings), and Box 3 (basis) so Box 2 + Box 3 equals Box 1, or confirm that the entered figures match your document.",
    confirmLabel: "Confirm Form 1099-Q amounts",
    confirmedSummary: "Form 1099-Q box amounts confirmed",
  },
  FORM_2210_ESTIMATED_PAYMENTS_MISMATCH: {
    disposition: "confirmable",
    manualStep:
      "Reconcile fedEstimatedPaymentsCents with Form 2210 quarterly/dated estimated payments (TaxHarness uses the Form 2210 sum), or confirm the Form 2210 payments.",
    confirmLabel: "Confirm Form 2210 payments",
    confirmedSummary: "Form 2210 estimated payments confirmed",
  },
  FORM_2210_WITHHOLDING_MISMATCH: blockStep(
    "Reconcile form2210.quarterlyWithholdingCents so the four quarterly amounts sum to total federal withholding on the return, or remove quarterlyWithholdingCents to use equal quarterly shares.",
  ),
  FORM_4562_COST_SEG_BASIS_EXCEEDED: blockStep(
    "Correct the Form 4562 cost segregation component amounts so their sum does not exceed the parent building cost basis before filing.",
  ),
  FORM_5329_DISASTER_MIXED_ELECT_OUT: blockStep(
    "Set electOutOfThreeYearDisasterSpread consistently (all true or all false) across all qualified disaster Form 1099-R distributions for the same owner on Form 8915-F.",
  ),
  FORM_8606_LINE1_EXCEEDS_IRA_LIMIT: {
    disposition: "confirmable",
    manualStep:
      "Verify Form 8606 Line 1 nondeductibleBasisCents against the annual IRA contribution limit (move prior-year basis to priorBasisCents), or confirm the amount.",
    confirmLabel: "Confirm as accurate",
    confirmedSummary: "Form 8606 Line 1 basis amount confirmed",
  },
  FORM_8606_POTENTIAL_CONVERSION_DOUBLE_COUNT: {
    disposition: "confirmable",
    manualStep:
      "Mark any Roth-converted Form 1099-R with isRothConversion: true or split partial conversions into separate records, or confirm that the Form 1099-R distributions and Form 8606 Roth conversion are separate amounts.",
    confirmLabel: "Confirm amounts are separate",
    confirmedSummary: "Form 8606 IRA distribution and Roth conversion amounts confirmed as separate",
  },
  FORM_8829_BUSINESS_SQFT_EXCEEDS_HOME: blockStep(
    "Correct homeOffice.squareFeet / totalHomeSquareFeet (or Schedule C homeBusinessSquareFeet / homeTotalSquareFeet) so business area does not exceed total home area.",
  ),
  FORM_1095_A_COVERAGE_REVIEW: blockStep("Verify Form 1095-A coverage and enter monthly Form 8962 amounts before filing."),
  FORM_8962_ANNUAL_MONTHS_MISMATCH: {
    disposition: "confirmable",
    manualStep:
      "Reconcile form8962.annual with the sum of form8962.months (TaxHarness uses months when provided), or confirm that form8962.months is accurate.",
    confirmLabel: "Confirm Form 8962 months",
    confirmedSummary: "Form 8962 monthly amounts confirmed",
  },
  FORM_8962_CLAIMABLE_DEPENDENT: ADVISORY,
  FORM_8962_MFJ_FAMILY_SIZE_INVALID: blockStep(
    "Set form8962.familySize to at least 2 on a Married Filing Jointly return (or set spouseClaimable: true if another taxpayer can claim your spouse as a dependent).",
  ),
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
  IRA_SPOUSE_IGNORED_NON_JOINT: blockStep(
    "Remove spouse IRA contribution inputs from this non-joint return or switch filingStatus to mfj.",
  ),
  IRA_WORKPLACE_PLAN_CONFLICT: {
    disposition: "confirmable",
    manualStep:
      "Verify whether Box 13 (Retirement plan) on the flagged W-2 is accurate or remove coveredByWorkplacePlan: false on the IRA input, or confirm that the W-2 workplace plan coverage is accurate.",
    confirmLabel: "Confirm W-2 Box 13 coverage",
    confirmedSummary: "IRA workplace plan coverage conflict reviewed",
  },
  MFS_LIVED_APART_CONFLICT: blockStep(
    "Reconcile mfsLivedApartAllYear and scheduleEMfsLivedApartAllYear so both agree on whether you lived apart from your spouse all year.",
  ),
  OBBB_OVERTIME_CONFLICT: blockStep(
    "Reconcile obbbDeductions.qualifiedOvertimeCents, per-spouse overtime fields, and W-2 qualifiedOvertimeCents so your federal Schedule 1-A overtime claim is unambiguous.",
  ),
  PARALLEL_INPUT_OVERLAP_REVIEW: {
    disposition: "confirmable",
    manualStep:
      "Remove duplicated dependent care benefits or Form 4137 tip entries across parallel input fields, or confirm that the amounts represent separate items.",
    confirmLabel: "Confirm separate amounts",
    confirmedSummary: "Parallel input entries confirmed as separate",
  },
  QCD_SPOUSE_IGNORED_NON_JOINT: blockStep(
    "Remove spouse qualified charitable distribution (QCD) inputs from this non-joint return or switch filingStatus to mfj.",
  ),
  QOF_COMBINED_ADJUSTMENT_CODE_REVIEW: blockStep(
    "Separate the Form 8949 code Z QOF deferral from any other adjustment code onto separate capital lot rows (or set qofDeferredGainCents explicitly) before filing.",
  ),
  QOF_INVALID_SPECIAL_GAIN_CODE: blockStep(
    "Set each Form 8997 opportunityZones holding code to a valid Special Gain Code (A through H) or leave it blank before filing.",
  ),
  SCHEDULE_C_CAR_AND_TRUCK_IGNORED_WITH_STANDARD_MILEAGE: blockStep(
    'Remove carAndTruckCents when vehicleMethod is "standard_mileage" (move parking fees and tolls to parkingAndTollsCents), or switch vehicleMethod to "actual".',
  ),
  SCHEDULE_C_PHONE_FIRST_LINE_REVIEW: {
    disposition: "confirmable",
    manualStep:
      "Confirm that the Schedule C phone deduction excludes the base rate of the first residential landline under IRC section 262(b) (or set isSecondDedicatedLine true if it is a second/dedicated line).",
    confirmLabel: "Confirm excludes first landline base rate",
    confirmedSummary: "Schedule C phone deduction confirmed",
  },
  SCHEDULE_C_SECOND_HALF_MILES_EXCEED_TOTAL: blockStep(
    "Correct businessMiles or businessMilesSecondHalf2022 on Schedule C so July-December business miles do not exceed total full-year business miles.",
  ),
  SCHEDULE_E_DAYS_EXCEED_YEAR: blockStep(
    "Correct fairRentalDays and personalUseDays on each Schedule E property so their sum does not exceed 365 (366 in a leap year).",
  ),
  SPOUSE_HSA_ON_NON_JOINT_RETURN: blockStep(
    "Remove spouse HSA contributions, prior-year excess carryovers, and Form 8889 Part III failure amounts from this non-joint return or switch filingStatus to mfj.",
  ),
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
  WASH_SALE_CHAIN_COMPLEXITY_LIMIT: blockStep(
    "Review and compute remaining cross-account IRC section 1091 wash-sale chains outside TaxHarness because automatic chaining reached its complexity limit.",
  ),
  WITHHOLDING_EXCEEDS_GROSS_PAYMENT: {
    disposition: "confirmable",
    manualStep:
      "Check whether tax withholding and gross income fields were swapped on the flagged W-2, Form 1099, W-2G, or capital lot, or confirm that the amounts match your document.",
    confirmLabel: "Confirm withholding as accurate",
    confirmedSummary: "Withholding amounts confirmed",
  },
} satisfies Record<string, WarningReadinessPolicy>;
