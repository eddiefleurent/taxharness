import { CAROLINA_WARNING_READINESS_POLICY } from "./warning-readiness-policy-carolinas.js";

export type WarningReadinessDisposition = "advisory" | "blocking" | "confirmable";

export interface WarningReadinessPolicy {
  readonly disposition: WarningReadinessDisposition;
  readonly reason?: string;
  readonly manualStep?: string;
  readonly confirmLabel?: string;
  readonly confirmedSummary?: string;
  readonly requiresTaxableIncome?: boolean;
}

const ADVISORY: WarningReadinessPolicy = { disposition: "advisory" };
const blocking = (manualStep: string, reason?: string, requiresTaxableIncome?: boolean): WarningReadinessPolicy => ({
  disposition: "blocking",
  ...(reason ? { reason } : {}),
  manualStep,
  ...(requiresTaxableIncome ? { requiresTaxableIncome } : {}),
});

export const STATE_WARNING_READINESS_POLICY = {
  ...CAROLINA_WARNING_READINESS_POLICY,
  AL_LOCAL_INCOME_TAX: ADVISORY,
  AL_OTHER_TAXES_REVIEW: blocking(
    "Review Schedule A line 6 other taxes to separate Alabama-deductible taxes from foreign income taxes before completing Alabama Form 40 Schedule A line 8.",
    "Alabama Form 40 Schedule A line 8 allows only enumerated taxes (local occupational tax, non-Alabama SUI, federal gift tax, GST tax) and disallows foreign income tax, which cannot be distinguished from scheduleA.otherTaxesCents.",
  ),
  AL_OVERTIME_EXEMPTION_NOT_COMPUTED: blocking(
    "Compute your qualifying Alabama overtime wage exemption from payroll records and adjust Form 40 before filing.",
    "Alabama's 2024–2025 full overtime wage exemption uses a different statutory base than federal qualified overtime premium and is not computed.",
  ),
  AL_OVERTIME_MFJ_CAP_ESTIMATE: ADVISORY,
  AL_PART_YEAR_DUAL_RETURN_CHECK: ADVISORY,
  AL_PENSION_PLAN_TYPE_CHECK: ADVISORY,
  AL_SCHEDULE_A_PRIOR_YEAR_SE_TAX: ADVISORY,
  AR_ADDITIONAL_CREDIT_2026_ESTIMATE: blocking(
    "Verify the official 2026 Arkansas additional qualified personal tax credit phaseout thresholds on Form AR1000F before filing.",
  ),
  AR_LOW_INCOME_TABLE_2026_ESTIMATE: blocking(
    "Verify the official 2026 Arkansas Low-Income Tax Table amounts on Form AR1000F before filing.",
  ),
  AR_LOW_INCOME_TABLE_ALL_SOURCES_REVIEW: ADVISORY,
  AR_MORTGAGE_ORIGINATION_REVIEW: blocking(
    "Confirm loan origination dates and acquisition vs. home-equity balances under 2017 IRS Publication 936 before completing Arkansas Form AR3 line 8.",
    "Arkansas Form AR3 applies pre-2018 federal mortgage debt limits ($1,000,000 / $500,000 MFS under Ark. Code 26-51-415) with October 13, 1987 grandfathering, which cannot be verified without post-2017 loan origination data.",
  ),
  AR_TAX_TABLES_2026_ESTIMATE: blocking("Verify the official 2026 Arkansas Form AR1000F brackets and standard deduction before filing."),
  CA_540NR_EARLY_DISTRIBUTION_SOURCING: ADVISORY,
  CA_CALEITC_YCTC_2026_ESTIMATE: blocking(
    "Verify the official 2026 California FTB 3514 $50-band CalEITC table and Young Child Tax Credit phaseout rules before filing.",
  ),
  CA_FEDERAL_DIFFERENCE_REVIEW: ADVISORY,
  CA_MORTGAGE_ORIGINATION_REVIEW: blocking(
    "Confirm loan origination dates and acquisition vs. home-equity balances under California Schedule CA (540) Part II line 8 instructions before filing.",
    "California Schedule CA (540) Part II line 8 applies pre-2018 federal mortgage debt limits ($1,000,000 / $500,000 MFS) with October 13, 1987 grandfathering and home equity rules that cannot be verified without origination data.",
  ),
  CA_PRIOR_YEAR_AMT_CREDIT_NOT_MODELED: ADVISORY,
  CA_RENTERS_CREDIT_2026_AMOUNT_REVIEW: ADVISORY,
  CO_AMT_SOURCE_REQUIRED: blocking("Enter the Colorado column of DR 0104AMT worksheet line 9 to apportion tentative minimum tax."),
  CO_SENIOR_HOUSING_CREDIT_REVIEW: ADVISORY,
  CT_EITC_FULL_YEAR_ONLY: ADVISORY,
  CT_PART_YEAR_PROP_TAX_NOT_MODELED: ADVISORY,
  CT_PRIOR_YEAR_AMT_CREDIT_NOT_MODELED: ADVISORY,
  CT_PROP_TAX_PRINCIPAL_RESIDENCE_CHECK: ADVISORY,
  DC_NONRESIDENT_NOT_TAXABLE: ADVISORY,
  DC_STANDARD_DEDUCTION_2026_ESTIMATE: blocking(
    "Verify the official 2026 District of Columbia Form D-40 standard deduction amounts before filing.",
  ),
  DE_LOCAL_INCOME_TAX: ADVISORY,
  DE_PENSION_EXCLUSION_UNATTRIBUTED_OWNER: ADVISORY,
  GA_ITEMIZER_CREDIT_RESIDENCY_REVIEW: ADVISORY,
  GA_MFS_LOW_INCOME_CREDIT_COMBINED_AGI: ADVISORY,
  GA_MIXED_AGE_RETIREMENT_EXCLUSION_REVIEW: ADVISORY,
  HI_CDCC_QUALIFYING_PERSONS_REQUIRED: blocking(
    "Enter dependentCareQualifyingPersons (or dependent ages) so the Hawaii child and dependent care credit can be calculated.",
    "Hawaii child and dependent care credit requires the number of qualifying persons under age 13 or incapable of self-care, which has not been provided.",
  ),
  HI_FOOD_EXCISE_PRESENCE_REQUIRED: blocking(
    "Enter residentDays, residentMonths, or move dates for the Hawaii part-year entry to determine Form N-311 eligibility before filing.",
    "Hawaii refundable food/excise tax credit (Form N-311) requires residency presence details to verify more than 9 months of physical presence in Hawaii.",
  ),
  HI_MORTGAGE_ORIGINATION_REVIEW: blocking(
    "Confirm loan origination dates and acquisition vs. home-equity balances under 2017 IRS Publication 936 before completing Hawaii Form N-11 Worksheet A-3.",
    "Hawaii Form N-11 Worksheet A-3 applies pre-2018 federal mortgage debt limits ($1,000,000 / $500,000 MFS) with October 13, 1987 grandfathering, which cannot be verified without post-2017 loan origination data.",
  ),
  HI_PART_YEAR_CDCC_RESIDENCY_EXPENSES: ADVISORY,
  HI_PART_YEAR_LTCG_SOURCE_REVIEW: ADVISORY,
  HI_PENSION_CONTRIBUTORY_REVIEW: ADVISORY,
  IA_LOCAL_SURTAX_NOT_INCLUDED: blocking(
    "Set iaSchoolDistrictSurtaxRate (including 0 when no surtax applies) or iaEmsSurtaxRate, or compute the surtax on Form IA 1040 line 19 before filing.",
    "Iowa school district and EMS surtax (Form IA 1040 line 19) is not included. Set iaSchoolDistrictSurtaxRate (e.g. 0.05 for 5%, or 0 if no surtax applies) or iaEmsSurtaxRate to calculate it.",
    true,
  ),
  IA_MFS_ALTERNATE_TAX_COMBINED_INCOME: ADVISORY,
  ID_CTC_RESIDENCY_DAYS_REQUIRED: blocking(
    "Enter residentDays for the Idaho part-year entry so the Form 43 child tax credit can be prorated before filing.",
    "Idaho part-year child tax credit (Form 43) requires Idaho residency days to prorate the credit.",
  ),
  ID_GROCERY_RESIDENCY_MONTHS_REQUIRED: blocking(
    "Enter residentMonths, move dates, or residentDays for the Idaho part-year entry so the Form 43 grocery credit can be prorated before filing.",
    "Idaho part-year grocery credit (Form 43 Line 63) requires qualifying Idaho residency months to prorate the credit.",
  ),
  ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE: blocking(
    "Verify the official 2026 Idaho Form 40 rate schedule and zero-tax threshold before filing.",
  ),
  IL_CHILD_TAX_CREDIT_UNDER_12: ADVISORY,
  IL_CREDITS_YEAR_UNSUPPORTED: blocking(
    "Complete Schedule IL-E/EIC for this tax year before filing Form IL-1040.",
    "Illinois expanded EITC for childless workers entered for a pre-2023 return is not calculated; the Illinois return is incomplete.",
  ),
  IL_PROPERTY_TAX_PRINCIPAL_RESIDENCE_CHECK: ADVISORY,
  IL_USE_TAX_REQUIRES_ST44: ADVISORY,
  IN_ADDITIONAL_DEPENDENT_CHILD_EXEMPTION_NOT_INCLUDED: ADVISORY,
  IN_COUNTY_INCOME_TAX_NOT_INCLUDED: blocking(
    "Set inCounty or compute the county income tax on Schedule CT-40 and add it to Form IT-40 line 9 before filing.",
    'Indiana county income tax is required on Form IT-40 and is not included. Set inCounty (e.g. "Marion", "Hamilton") to calculate it.',
    true,
  ),
  IN_ELDERLY_CREDIT_REVIEW: ADVISORY,
  IN_PROP_TAX_PRINCIPAL_RESIDENCE_CHECK: ADVISORY,
  KY_LOCAL_INCOME_TAX: ADVISORY,
  KY_MFS_FAMILY_SIZE_COMBINED_MGI: ADVISORY,
  KY_MGI_MUNICIPAL_BOND_REVIEW: ADVISORY,
  KY_SCHEDULE_P_REVIEW: ADVISORY,
  LA_PUBLIC_PENSION_REVIEW: ADVISORY,
  MA_CFTC_DEPENDENT_AGE_UNKNOWN: ADVISORY,
  MA_PART_A_GAIN_PRORATED_ESTIMATE: ADVISORY,
  MA_RESIDENCY_DAYS_REQUIRED: blocking(
    "Enter residentDays or move dates for the Massachusetts part-year entry so Form 1-NR/PY exemptions and credits can be calculated before filing.",
    "Massachusetts Form 1-NR/PY part-year personal exemption, EITC, and Child and Family Tax Credit require Massachusetts residency days or dates.",
  ),
  MA_SENIOR_CIRCUIT_BREAKER_REVIEW: ADVISORY,
  MD_CAP_GAIN_SURTAX_PRORATED_ESTIMATE: ADVISORY,
  MD_CAPITAL_GAINS_SURTAX_REVIEW: ADVISORY,
  MD_CDCC_AGI_CAP_2026_ESTIMATE: blocking(
    "Verify the official 2026 Maryland Form 502CR child and dependent care credit AGI cap limits before filing.",
  ),
  MD_CTC_DISABILITY_ASSESSMENT_REVIEW: ADVISORY,
  MD_LOCAL_INCOME_TAX_NOT_INCLUDED: blocking(
    "Set mdCounty or compute the local income tax for your county or Baltimore City on Form 502 line 28 before filing.",
    'Maryland county or Baltimore City local income tax is required on Form 502 and is not included. Set mdCounty (e.g. "Montgomery", "Baltimore City") to calculate it.',
    true,
  ),
  MD_SPOUSE_INCOME_ALLOCATION_REVIEW: ADVISORY,
  ME_PROPERTY_TAX_FAIRNESS_CREDIT_REVIEW: ADVISORY,
  MI_LOCAL_INCOME_TAX: ADVISORY,
  MI_SENIOR_DEDUCTION_BIRTH_YEAR: ADVISORY,
  MN_NIIT_APPORTIONMENT_REVIEW: ADVISORY,
  MN_OLDER_CHILD_WFC_REVIEW: ADVISORY,
  MN_PRIOR_YEAR_AMT_CREDIT_NOT_MODELED: ADVISORY,
  MO_COMBINED_SPOUSE_ESTIMATE: ADVISORY,
  MO_LOCAL_EARNINGS_TAX: ADVISORY,
  MO_PENSION_SOURCE_CHECK: ADVISORY,
  MO_PROPERTY_TAX_CREDIT_REVIEW: ADVISORY,
  MO_SOCIAL_SECURITY_AGE_OR_DISABILITY_CHECK: ADVISORY,
  MS_GAMBLING_LOSSES_REVIEW: blocking(
    "Separate Mississippi casino gaming losses (disallowed) from non-Mississippi gambling losses on Mississippi Form 80-108 Schedule A line 7b before filing.",
    "Mississippi Form 80-108 line 7b disallows Mississippi casino gaming losses while allowing non-Mississippi gambling losses up to non-Mississippi winnings, which cannot be distinguished from scheduleA.gamblingLossesCents.",
  ),
  MS_PART_YEAR_ITEMIZED_ESTIMATE: ADVISORY,
  MS_SPOUSE_INCOME_ALLOCATION_REVIEW: ADVISORY,
  MS_UNDER60_RETIREMENT_REVIEW: ADVISORY,
  MT_ELDERLY_HOMEOWNER_RENTER_CREDIT_REVIEW: ADVISORY,
  MT_PART_YEAR_LTCG_RATIO_REVIEW: ADVISORY,
  MT_SCHEDULE_III_BREAKDOWN_REVIEW: ADVISORY,
  NH_INTEREST_DIVIDENDS_TAX: blocking(
    "File the New Hampshire DP-10 interest and dividends tax return and pay any tax due.",
    "New Hampshire interest and dividends tax likely applies and is not calculated.",
  ),
  NJ_MUNI_BOND_STATE_REVIEW: ADVISORY,
  NJ_PART_YEAR_MEDICAL_ESTIMATED: ADVISORY,
  NJ_PART_YEAR_MONTHS_ESTIMATED: ADVISORY,
  NJ_PROP_TAX_PRINCIPAL_RESIDENCE_CHECK: ADVISORY,
  NJ_RESIDENCY_MONTHS_REQUIRED: blocking(
    "Enter residentMonths for the New Jersey part-year entry before filing Form NJ-1040.",
    "New Jersey part-year personal exemption and prorated credits require New Jersey residency months.",
  ),
  NM_BUSINESS_CAPITAL_GAINS_REVIEW: ADVISORY,
  NM_CENTENARIAN_COMMUNITY_PROPERTY_REVIEW: ADVISORY,
  NM_CHILD_DAY_CARE_PIT_CG_REVIEW: ADVISORY,
  NM_LICTR_MGI_NONTAXABLE_INCOME_REVIEW: ADVISORY,
  NM_MILITARY_RETIREMENT_REVIEW: ADVISORY,
  NY_BOX14_GENERIC_125_REVIEW: ADVISORY,
  NY_DUPLICATE_FULL_YEAR_LOCAL_RESIDENCY: blocking(
    "Keep only the full-year city in nyLocalResidency, or set both nycPartYearResident and yonkersPartYearResident if you moved between cities. For joint filers with different city residency, compute each spouse's city tax separately under the Form IT-201 and Form IT-360.1 instructions.",
  ),
  NY_HOUSEHOLD_CREDIT_DEPENDENT_CHECK: ADVISORY,
  NY_IT214_PRE_2025_MANUAL: ADVISORY,
  NY_IT214_2026_ESTIMATE: blocking(
    "Verify the official 2026 New York Form IT-214 real property tax credit tables and thresholds before filing.",
  ),
  NY_LOCAL_INCOME_TAX_NOT_INCLUDED: ADVISORY,
  NY_LOCAL_WITHHOLDING_UNSUPPORTED: {
    disposition: "blocking",
    reason:
      "New York City or Yonkers local withholding is present without local residency enabled; for a full-year NY return set nyLocalResidency: { nycFullYearResident: true } (or yonkersFullYearResident: true), or for a part-year NY return set { nycPartYearResident: true } (or yonkersPartYearResident: true), to include NYC/Yonkers tax and withholding.",
  },
  NY_MCTMT_ALLOCATION_ESTIMATE: ADVISORY,
  NY_MCTMT_ZONE_REVIEW: blocking(
    "Complete Form MTA-305 and enter MCTMT on Form IT-201 lines 54a-54b before filing.",
    "New York MCTMT may apply to self-employment earnings over the threshold in the MCTD, but the MCTMT zone (nyLocalResidency.mctmtZone) has not been selected, so MCTMT is not calculated.",
  ),
  NY_MFS_HOUSEHOLD_COMBINED_AGI: ADVISORY,
  NY_MORTGAGE_ORIGINATION_REVIEW: blocking(
    "Confirm mortgage origination dates and acquisition vs. home-equity debt under 2017 IRS Publication 936 before completing New York Form IT-196 line 10.",
    "New York Form IT-196 applies 2017 federal mortgage debt limits ($1,000,000 / $500,000 MFS) with October 13, 1987 grandfathering and home-equity rules, which cannot be verified without loan origination dates.",
  ),
  NY_NYC_CDCC_UNDER4_EXPENSES_REQUIRED: blocking(
    "Enter nyLocalResidency.nycUnder4CareExpensesCents with the child care expenses attributable to children under age 4 before filing.",
    "New York City Child and Dependent Care Credit (Form IT-216) requires qualifying child care expenses specifically for children under age 4.",
  ),
  NY_PART_YEAR_LOCAL_INCOME_REQUIRED: blocking(
    "Enter nyLocalResidency.nycPartYearTaxableIncomeCents (Form IT-360.1 line 47, or 0 if none) for a 0-month New York City stay, nyLocalResidency.nycPartYearNyAgiCents (Form IT-360.1 line 20, column B, or 0 if none) when eligible for the NYC earned income credit, nyLocalResidency.nycPartYearFederalAgiCents (Form IT-360.1 line 18, column B, or 0 if none) when eligible for the refundable NYC child and dependent care credit, and yonkersIncomePercentageBps or yonkersPartYearNetStateTaxCents for a 0-month Yonkers stay.",
  ),
  NY_PART_YEAR_LOCAL_MONTHS_CONFLICT: blocking(
    "Adjust nyLocalResidency.nycMonthsResident and nyLocalResidency.yonkersMonthsResident so they do not exceed 12 months (or your New York State part-year residency period). For joint filers who changed city residency at different times, compute each spouse's Form IT-360.1 separately.",
  ),
  NY_PART_YEAR_LOCAL_MONTHS_REQUIRED: blocking(
    "Enter nyLocalResidency.nycMonthsResident (0–12) for part-year New York City residency and nyLocalResidency.yonkersMonthsResident (0–12, or explicit Form IT-360.1 Part 5 allocation) for part-year Yonkers residency.",
  ),
  NY_PENSION_EXCLUSION_AGE_CHECK: ADVISORY,
  NY_STAR_CREDIT_NOT_ON_RETURN: ADVISORY,
  NY_TUITION_BILLS_REQUIRED: ADVISORY,
  NY_W2_LOCAL_WITHHOLDING_CONFLICT: ADVISORY,
  OH_BUSINESS_SOURCE_REVIEW: ADVISORY,
  OH_HEALTH_PREMIUMS_REVIEW: ADVISORY,
  OH_LOCAL_INCOME_TAX: ADVISORY,
  OH_SCHEDULE_E_REVIEW: ADVISORY,
  OK_FORM_538S_HOUSEHOLD_INCOME_REVIEW: ADVISORY,
  OR_KIDS_CREDIT_2026_ESTIMATE: blocking(
    "Verify the official 2026 Oregon Kids Credit per-child amount and phaseout thresholds on Form OR-40 before filing.",
  ),
  OR_LOCAL_TAX_NOT_INCLUDED: blocking(
    "Set orLocalResidency: { metroShsResident, multnomahPfaResident } to true or false (or compute Metro SHS and Multnomah PFA separately) before filing.",
    "Portland Metro Supportive Housing Services and Multnomah County Preschool for All local income taxes may apply above the Oregon taxable-income threshold and are not included. Set orLocalResidency (true or false for each) to confirm.",
    true,
  ),
  OR_LOCAL_TAX_SEPARATE_RETURN: ADVISORY,
  OR_MULTNOMAH_PFA_2026_RATE_REVIEW: blocking("Verify the official 2026 Multnomah County Preschool for All local tax rates before filing."),
  OR_RETIREMENT_INCOME_CREDIT_REVIEW: ADVISORY,
  OR_TAX_TABLES_2026_ESTIMATE: blocking(
    "Verify the official 2026 Oregon Form OR-40 brackets, standard deduction, federal tax subtraction cap, and exemption credit before filing.",
  ),
  OR_WFHDC_2026_ESTIMATE: blocking("Verify the official 2026 Oregon Schedule OR-WFHDC income unit tables before filing."),
  PA_LOCAL_EIT_NOT_INCLUDED: ADVISORY,
  PA_MUNI_BOND_STATE_REVIEW: ADVISORY,
  PA_RECIPROCITY_REVIEW: ADVISORY,
  PA_SP_DEPENDENT_CLAIMANT_REVIEW: ADVISORY,
  PA_SP_MFS_SPOUSE_INCOME_REVIEW: ADVISORY,
  RI_PENSION_FRA_REVIEW: ADVISORY,
  RI_PROPERTY_TAX_RELIEF_REVIEW: ADVISORY,
  RI_SOCIAL_SECURITY_FRA_REVIEW: ADVISORY,
  RI_SOCIAL_SECURITY_RECIPIENT_REVIEW: ADVISORY,
  STATE_APPORTIONMENT_ESTIMATE: ADVISORY,
  STATE_APPORTIONMENT_INCOMPLETE: ADVISORY,
  STATE_APPORTIONMENT_INPUTS_DISAGREE: {
    disposition: "confirmable",
    reason: "A state's apportionment ratio and its source income point to different shares of total income.",
    manualStep: "Remove apportionmentRatio or the source income amount named in the warning, whichever is wrong.",
    confirmLabel: "Confirm the entered ratio is the right one",
  },
  STATE_APPORTIONMENT_RATIO_TOTAL: blocking(
    "Review and correct part-year state apportionment ratios or sourced income amounts so they reconcile before filing.",
    "Part-year state apportionment ratios do not sum to about 100%, leaving multi-state income allocation incomplete or inconsistent.",
  ),
  STATE_APPORTIONMENT_RATIO_UNVERIFIED: ADVISORY,
  STATE_COMMUNITY_PROPERTY_MFS_ATTACH: ADVISORY,
  STATE_COMMUNITY_PROPERTY_MFS_SPLITTING_UNMODELED: blocking(
    "Complete federal Form 8958 and enter balanced state withholding allocations (taxpayer plus spouse equal to total in exact cents) before filing your state return.",
    "State Married Filing Separately community-property income and state withholding splitting is incomplete or unbalanced for this state.",
  ),
  STATE_ESTIMATED_PAYMENTS_NOT_APPLIED: blocking(
    "Assign stateEstimatedPaymentsCents to an active state on this return or account for those estimated payments separately before filing.",
    "One or more state estimated tax payments were not applied to the calculated state return refund or balance due.",
  ),
  STATE_PAYMENT_ADJUSTMENT_NOT_APPLIED: blocking(
    "Remove the unapplied stateExtensionPaymentsCents, statePriorYearAppliedCents, or stateUseTaxCents entry and apply it through a supported state field or report it directly on your state return before filing.",
  ),
  STATE_MUNI_BOND_STATE_REVIEW: ADVISORY,
  STATE_MUNI_FUND_THRESHOLD_NOT_MET: ADVISORY,
  STATE_MUNI_FUND_THRESHOLD_UNVERIFIED: ADVISORY,
  STATE_MUNI_TERRITORY_FUND_DISALLOWED: ADVISORY,
  STATE_NOT_IN_PART_YEAR_STATES: ADVISORY,
  STATE_OSTC_PTET_ADDBACK_REVIEW: ADVISORY,
  STATE_OSTC_PTET_DISALLOWED: ADVISORY,
  STATE_OSTC_PTET_SIMILARITY_REVIEW: ADVISORY,
  STATE_OTHER_STATE_TAX_CREDIT_ESTIMATE: ADVISORY,
  STATE_PART_YEAR_CREDIT_PRORATION: ADVISORY,
  STATE_PART_YEAR_OUT_OF_STATE_LOSS_REVIEW: ADVISORY,
  STATE_PTET_CREDIT_CARRYFORWARD: ADVISORY,
  STATE_PTET_INACTIVE_YEAR: ADVISORY,
  STATE_PTET_REVIEW: ADVISORY,
  STATE_RECIPROCITY_REVIEW: ADVISORY,
  STATE_REVERSE_CREDIT_REVIEW: ADVISORY,
  STATE_SUPERSEDED_BY_PART_YEAR_STATES: ADVISORY,
  STATE_TREASURY_FUND_THRESHOLD_NOT_MET: ADVISORY,
  STATE_TREASURY_FUND_THRESHOLD_UNVERIFIED: ADVISORY,
  STATE_W2_STATE_MISMATCH: blocking(
    "Enter part-year or nonresident state residency and apportionment details for each out-of-state W-2 before filing.",
  ),
  STATE_WITHHOLDING_NO_INCOME_TAX: ADVISORY,
  UT_RETIREMENT_CREDIT_BIRTH_YEAR_REVIEW: ADVISORY,
  VA_MFS_AGE_DEDUCTION_COMBINED_AFAGI: ADVISORY,
  VA_MFS_LITC_FAMILY_AGI: ADVISORY,
  VA_STA_INVESTMENT_OWNER_REQUIRED: blocking(
    "Assign primary, spouse, or joint ownership to each affected capital lot, Form 1099-INT, and Form 1099-DIV before filing Virginia Form 760.",
  ),
  VA_RESIDENCY_DAYS_REQUIRED: blocking(
    "Enter residentDays for the Virginia part-year entry so Form 760PY personal exemptions can be prorated before filing.",
    "Virginia Form 760PY part-year personal exemption requires Virginia residency days.",
  ),
  W2_STATE_WITHHOLDING_WITHOUT_STATE: ADVISORY,
  WA_CAPITAL_GAINS_EXCISE_TAX: blocking(
    "File the Washington Department of Revenue capital gains excise tax return and pay any tax due.",
    "Washington capital gains excise tax likely applies and is not calculated.",
  ),
  WA_CAPITAL_GAINS_MFS_DEDUCTION_SHARED: ADVISORY,
  WI_1NPR_SUBTRACTION_SOURCING_REVIEW: ADVISORY,
  WI_CDCC_FULL_YEAR_ONLY: ADVISORY,
  WI_EITC_FULL_YEAR_ONLY: ADVISORY,
  WI_PROP_TAX_PRINCIPAL_RESIDENCE_CHECK: ADVISORY,
  WI_RETIREMENT_EXCLUSION_OTHER_STATE_CREDIT: ADVISORY,
  WI_SECOND_HOME_BOAT_RV_REVIEW: blocking(
    "Confirm whether the second residence is a boat (disallowed) or an RV located inside Wisconsin before completing Wisconsin Form 1 Schedule 1 line 2.",
    "Wisconsin Form 1 Schedule 1 disallows mortgage interest paid for a boat or a second home located outside Wisconsin, which cannot be distinguished from scheduleA.secondHomeBoatOrRv.",
  ),
  WV_PROPERTY_TAX_RELIEF_REVIEW: ADVISORY,
} satisfies Record<string, WarningReadinessPolicy>;
