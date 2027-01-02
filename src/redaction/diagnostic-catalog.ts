type CallerLabelPolicy = { readonly kind: "alias"; readonly label: string } | { readonly kind: "redact" };

const CALLER_LABEL_POLICIES: Readonly<Record<string, CallerLabelPolicy>> = {
  id: { kind: "alias", label: "Record" },
  accountId: { kind: "alias", label: "Account" },
  employer: { kind: "alias", label: "Employer" },
  payer: { kind: "alias", label: "Payer" },
  broker: { kind: "alias", label: "Broker" },
  description: { kind: "alias", label: "Security" },
  symbol: { kind: "alias", label: "Security" },
  cusip: { kind: "alias", label: "Security" },
  name: { kind: "alias", label: "Name" },
  entityName: { kind: "alias", label: "Entity" },
  businessName: { kind: "alias", label: "Business" },
  propertyName: { kind: "alias", label: "Property" },
  activityName: { kind: "alias", label: "Activity" },
  recipientName: { kind: "redact" },
  payerName: { kind: "redact" },
  lenderName: { kind: "redact" },
  debtorName: { kind: "redact" },
  employerName: { kind: "redact" },
  firstName: { kind: "redact" },
  lastName: { kind: "redact" },
  dateAcquired: { kind: "redact" },
  dateSold: { kind: "redact" },
  institution: { kind: "redact" },
  ein: { kind: "redact" },
  ssn: { kind: "redact" },
  qualifyingVehicleVin: { kind: "redact" },
  accountNumber: { kind: "redact" },
  address: { kind: "redact" },
  businessAddress: { kind: "redact" },
  box20LocalityName: { kind: "redact" },
};

export function isCallerLabelKey(key: string): boolean {
  return Object.hasOwn(CALLER_LABEL_POLICIES, key) || key.endsWith("Id");
}

export const STATIC_DIAGNOSTIC_MESSAGES: Readonly<Record<string, string>> = {
  FORM_6198_RECAPTURE:
    "An activity's amount at risk fell below zero, so losses deducted in earlier years are recaptured as income from the activity (IRC 465(e)).",
  FORM_7203_GUARANTEED_DEBT_EXCLUDED: "An S corporation loan you guaranteed gives no debt basis (IRC 1366(d)(1)(B)); it was left out.",
  FORM_7203_OPEN_ACCOUNT_AS_NOTE:
    "An open-account shareholder loan is over $25,000 at year end and is treated as a written note (Reg. 1.1367-2(a)(2)(iii)).",
  CAPITAL_LOT_INVALID_DATE: "Capital lot has an invalid acquisition or sale date; correct before filing.",
  CAPITAL_LOT_DATE_ORDER: "Capital lot sale date precedes acquisition date; correct before filing.",
  CAPITAL_LOT_CONSISTENCY_REVIEW:
    "Capital lot dates, holding-period term, or cost basis have a consistency issue; verify against Form 1099-B or confirm before filing.",
  CROSS_ACCOUNT_WASH_SALE_POSSIBLE:
    "Possible cross-account wash sale detected within the 61-day window; review Schedule D and Form 8949 before filing.",
  EQUITY_COMP_BASIS_MISMATCH:
    "Equity-compensation basis mismatch: the broker basis differs from cost plus W-2 ordinary income; apply the Form 8949 Code B adjustment before filing.",
  EQUITY_COMP_W2_INCOME_UNCONFIRMED:
    "Equity-compensation ordinary income for sold shares is not matched by W-2 Box 12 Code V or a Box 14 memo; confirm it is in wages.",
  WASH_SALE_CHAIN_APPLIED:
    "Cross-account wash sale applied: the disallowed loss moved to the replacement basis and holding period; review Form 8949 before filing.",
  WASH_SALE_CHAIN_COMPLEXITY_LIMIT:
    "Automatic cross-account wash-sale chaining reached its safety complexity limit; review Schedule D and Form 8949 manually before filing.",
  WASH_SALE_ROLLOVER_APPLIED:
    "Prior-year deferred wash-sale basis was added to a sold replacement lot (Form 8949 code B) with a tacked holding period; review before filing.",
  WASH_SALE_ROLLOVER_REVIEW:
    "Prior-year deferred wash-sale basis could not be applied automatically; confirm the broker basis or replacement date before filing.",
  FORM_1099_DA_DUPLICATE_DISPOSAL:
    "Possible duplicate digital-asset disposal across Form 1099-DA and CSV/wallet lots; reconcile before filing.",
  FORM_1099_DA_PROCEEDS_MISMATCH: "Form 1099-DA proceeds mismatch against CSV/wallet lots; reconcile gross proceeds before filing.",
  FORM_1099_DA_MISSING_BASIS:
    "Noncovered Form 1099-DA lot reports gross proceeds with zero cost basis; supply verified cost basis before filing.",
  FORM_1099DIV_NONDIVIDEND_DISTRIBUTION:
    "Form 1099-DIV Box 3 nondividend distributions reduce share cost basis; report any excess over basis as capital gain on Form 8949 and Schedule D.",
  DIV_QUALIFIED_EXCEEDS_ORDINARY: "Form 1099-DIV qualified dividends exceed ordinary dividends; correct before filing.",
  DIV_TREASURY_EXCEEDS_ORDINARY: "Form 1099-DIV U.S. Treasury dividends exceed ordinary dividends; correct before filing.",
  DIV_SECTION_199A_EXCEEDS_ORDINARY: "Form 1099-DIV Section 199A dividends exceed ordinary dividends; correct before filing.",
  DIV_TERRITORY_EXEMPT_EXCEEDS_EXEMPT:
    "Form 1099-DIV U.S. territory exempt-interest dividends exceed Box 12 exempt-interest dividends; correct before filing.",
  DIV_EXEMPT_BREAKDOWN_EXCEEDS_EXEMPT:
    "Form 1099-DIV combined U.S. territory and home-state exempt-interest dividends exceed Box 12 exempt-interest dividends; correct before filing.",
  W2_FED_WITHHOLDING_EXCEEDS_WAGES: "Form W-2 federal income tax withheld exceeds Box 1 wages; verify before filing.",
  W2_BOX_CONSISTENCY_REVIEW:
    "Form W-2 Social Security, Medicare, or tip boxes have a consistency issue; verify against the W-2 before filing.",
  W2_DEFERRAL_WITHOUT_RETIREMENT_PLAN_BOX:
    "Form W-2 reports retirement plan elective deferrals while Box 13 Retirement plan is unchecked; confirm coverage before filing.",
  STATE_W2_STATE_MISMATCH: "A W-2 state differs from the residence state. Review residency and state withholding.",
  WASH_SALE_EXCEEDS_LOSS: "Capital lot wash-sale disallowed amount exceeds the realized loss; correct before filing.",
  QBI_AGGREGATION_IGNORED: "QBI aggregation group was ignored because it has fewer than two eligible trades.",
  QBI_AGGREGATION_SSTB_REJECTED: "QBI aggregation group was rejected because it includes a specified service trade or business (SSTB).",
  QBI_AGGREGATION_DUPLICATE_TRADE: "QBI aggregation group was rejected because a trade appears in multiple aggregations.",
  QBI_AGGREGATION_DUPLICATE_ID: "QBI aggregation group was rejected because of a duplicate aggregation identifier.",
  FORM_8863_AOTC_STUDENT_INELIGIBLE:
    "A student does not meet the American opportunity credit eligibility requirements. No American opportunity credit is claimed for this student.",
  FORM_5329_DISASTER_THREE_YEAR_SPREAD:
    "Form 1099-R qualified disaster recovery distribution spreads taxable income across three tax years on Form 8915-F.",
  FORM_5329_DISASTER_FORM_8915F:
    "Form 1099-R qualified disaster recovery distribution is reported on Form 8915-F rather than Form 5329 line 2.",
  FORM_5329_CODE_01_EMPLOYER_PLAN_ONLY: "Form 1099-R exception code 01 applies only to employer retirement plans, not IRAs.",
  FORM_5329_CODE_01_PUBLIC_SAFETY_DATE_INELIGIBLE:
    "Form 1099-R public safety 25-year exception (code 01) applies only to 2022 distributions made after December 29, 2022; supply distributionDate to claim this exclusion on a 2022 return.",
  FORM_5329_CODE_01_PUBLIC_SAFETY_INELIGIBLE: "Form 1099-R public safety exception (code 01) requires age 50+ or 25+ years of service.",
  FORM_5329_CODE_01_AGE_INELIGIBLE: "Form 1099-R Rule of 55 exception (code 01) requires separation from service at age 55 or older.",
  FORM_5329_CODE_06_EMPLOYER_PLAN_ONLY: "Form 1099-R QDRO exception (code 06) applies only to qualified employer plans, not IRAs.",
  FORM_5329_CODE_09_IRA_ONLY: "Form 1099-R first-time homebuyer exception (code 09) applies only to IRAs.",
  FORM_5329_CODE_20_DATE_INELIGIBLE:
    "Form 1099-R terminal illness exception (code 20) applies only to 2022 distributions made after December 29, 2022; supply distributionDate to claim this exclusion on a 2022 return.",
  FORM_5329_CODE_22_YEAR_INELIGIBLE:
    "Form 1099-R domestic abuse victim exception (code 22) applies to distributions made in 2024 or later.",
  FORM_5329_CODE_23_YEAR_INELIGIBLE:
    "Form 1099-R emergency personal expense exception (code 23) applies to distributions made in 2024 or later.",
  SCHEDULE_H_FUTA_ANNUAL_TOTALS_ONLY:
    "Schedule H FUTA tax was assumed from annual wages between $1,000 and $3,999.99 without quarterly wage maxima. Enter maxQuarterlyFutaWagesCents or futaApplies: false if total household cash wages stayed below $1,000 in every calendar quarter of the current and prior year.",
  FORM_5329_CODE_23_ONE_PER_YEAR: "Form 1099-R allows only one emergency personal expense distribution exception per calendar year.",
  FORM_5329_CODE_24_YEAR_INELIGIBLE:
    "Form 1099-R qualified long-term care exception (code 24) applies to distributions made after December 29, 2025; supply distributionDate to claim this exclusion on a 2025 return.",
  FORM_5329_CODE_24_EMPLOYER_PLAN_ONLY:
    "Form 1099-R qualified long-term care exception (code 24) applies only to employer retirement plans, not IRAs.",
  FORM_1099R_EXCESS_RETURN_MISSING_BOX2A:
    "Form 1099-R excess contribution return (code 8 or P) is missing Box 2a taxable earnings; defaulted to $0. Code P earnings belong on the prior-year return, not a same-year return.",
  FORM_8606_PART_III_ROTH_BASIS_REQUIRED:
    "Form 1099-R nonqualified Roth IRA distribution (code J or T) is missing Box 2a taxable earnings; compute Form 8606 Part III basis ordering and enter the taxable earnings in Box 2a (0 if covered by Roth basis).",
  ELECTIVE_DEFERRAL_AGE_UNCONFIRMED:
    "W-2 Box 12 elective deferrals exceed the IRC section 402(g) limit but could be within the age catch-up ceiling; confirm the filer age to determine whether the excess is added back on Form 1040 line 1h.",
  EXCESS_402G_OWNER_UNCONFIRMED:
    "W-2 ownership is unconfirmed; potential excess IRC section 402(g) elective deferral add-back is not included on Form 1040 line 1h.",
  EXCESS_402G_ROTH_ONLY:
    "Designated Roth elective deferrals exceed the IRC section 402(g) limit; no amount is added to Form 1040 line 1h because Roth deferrals are already included in W-2 Box 1 wages. Request a corrective distribution under IRC section 402(g)(2).",
  EXCESS_402G_CROSS_EMPLOYER:
    "Combined W-2 Box 12 elective deferrals across employers exceed the IRC section 402(g) limit; the pre-tax excess is added to Form 1040 line 1h. Request a corrective distribution under IRC section 402(g)(2).",
  EXCESS_402G_SINGLE_EMPLOYER:
    "W-2 Box 12 elective deferrals from one employer exceed the IRC section 402(g) limit; the pre-tax excess is added to Form 1040 line 1h. Contact the employer plan administrator for a corrective distribution under IRC section 402(g)(2).",
  EXCESS_SIMPLE_IRA_OWNER_UNCONFIRMED:
    "W-2 ownership is unconfirmed; potential excess IRC section 408(p)(2)(E) SIMPLE IRA deferral add-back is not included on Form 1040 line 1h.",
  MANDATORY_ROTH_CATCHUP_414V7_REVIEW:
    "Pre-tax deferrals exceed the base IRC section 402(g) limit; confirm whether any age-based catch-up contributions were designated Roth under IRC section 414(v)(7).",
  FORM_4562_COST_SEGREGATION_STUDY:
    "Cost segregation study reallocates depreciable building basis into shorter MACRS recovery periods; retain the engineering study for IRS substantiation.",
  FORM_4562_COST_SEG_STUDY_INCOMPLETE:
    "Cost segregation study is not marked completed; depreciable building basis remains in its original MACRS recovery period until the engineering study is complete.",
  SECTION_83I_ELECTION_WINDOW_EXCEEDED:
    "IRC section 83(i) deferral election date is invalid or outside the statutory 30-day window after stock acquisition under IRC section 83(i)(4)(A); deferral is not applied.",
  SCHEDULE_E_SMALL_LANDLORD_INELIGIBLE:
    "Rental property does not qualify for the Reg. section 1.263(a)-3(h) safe harbor for small taxpayers because building unadjusted basis or average annual gross receipts exceeds the statutory threshold.",
  SCHEDULE_E_SMALL_LANDLORD_CAP_EXCEEDED:
    "Rental repair and improvement expenses exceed the Reg. section 1.263(a)-3(h) annual safe harbor limit; capitalize the excess as a depreciable improvement on Form 4562.",
  SCHEDULE_E_SMALL_LANDLORD_ELECTION_STATEMENT:
    "Small taxpayer safe harbor election under Reg. section 1.263(a)-3(h) applied; attach the required annual election statement to the timely filed return.",
  SCHEDULE_E_STR_MATERIAL_PARTICIPATION_REQUIRED:
    "Short-term rental has an average guest stay of 7 days or less under Reg. section 1.469-1T(e)(3), but material participation is not confirmed so losses remain subject to passive activity limits.",
};
