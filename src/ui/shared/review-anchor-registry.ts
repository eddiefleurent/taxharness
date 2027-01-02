import type { RecordKind } from "../../pipeline/return-merge.js";

const sectionAnchor = (section: string, field: string): string => `${section}-${field}`;

export function recordAnchorId(group: RecordKind, index: number): string {
  return `review-record-${group}-${index}`;
}

export function fieldAnchorId(group: RecordKind, index: number, field: string): string {
  return `review-field-${group}-${index}-${field}`;
}

export function sectionFieldAnchorId(section: string, field: string): string {
  return `${section}-${field}`;
}

const STATE_LOCAL_SECTION_ID = "review-section-state-local";
export const MD_COUNTY_ANCHOR = sectionAnchor(STATE_LOCAL_SECTION_ID, "mdCounty");
export const IN_COUNTY_ANCHOR = sectionAnchor(STATE_LOCAL_SECTION_ID, "inCounty");
export const MCTMT_ZONE_ANCHOR = sectionAnchor(STATE_LOCAL_SECTION_ID, "mctmtZone");
export const NYC_FULL_YEAR_RESIDENT_ANCHOR = sectionAnchor(STATE_LOCAL_SECTION_ID, "nycFullYearResident");
export const NYC_UNDER4_CARE_EXPENSES_ANCHOR = sectionAnchor(STATE_LOCAL_SECTION_ID, "nycUnder4CareExpensesCents");
export const CO_SOURCE_MODIFIED_AMTI_ANCHOR = "multistate-CO-source-modified-amti";
export const NC_SCHEDULE_S_ADDITIONS_ANCHOR = sectionAnchor(STATE_LOCAL_SECTION_ID, "ncScheduleSAdditionsCents");
export const SC_OTHER_ADDITIONS_ANCHOR = sectionAnchor(STATE_LOCAL_SECTION_ID, "scOtherAdditionsCents");
export const SC_OTHER_SUBTRACTIONS_ANCHOR = sectionAnchor(STATE_LOCAL_SECTION_ID, "scOtherSubtractionsCents");
export const WA_CAPITAL_GAINS_CONFIRMED_ANCHOR = sectionAnchor(STATE_LOCAL_SECTION_ID, "waCapitalGainsConfirmed");
export const WA_MFS_STANDARD_DEDUCTION_ANCHOR = sectionAnchor(STATE_LOCAL_SECTION_ID, "waMfsStandardDeductionCents");
export const NH_EXEMPT_MUNICIPAL_INTEREST_ANCHOR = sectionAnchor(STATE_LOCAL_SECTION_ID, "nhExemptMunicipalInterestCents");
export const IA_SURTAX_ANCHOR = sectionAnchor(STATE_LOCAL_SECTION_ID, "iaSchoolDistrictSurtaxRate");
export const OR_METRO_SHS_RESIDENT_ANCHOR = sectionAnchor(STATE_LOCAL_SECTION_ID, "metroShsResident");
export const FOREIGN_QDCG_ANCHOR = sectionAnchor(STATE_LOCAL_SECTION_ID, "foreignQualifiedDividendsAndLtcgCents");
export const SCHEDULE_D_RATE_GAIN_ANCHOR = sectionAnchor(STATE_LOCAL_SECTION_ID, "scheduleDRateGainConfirmed");
const CARRYOVER_LEDGER_ANCHOR = "review-section-carryover-ledger";
export const CARRYOVER_LEDGER_REVIEWED_ANCHOR = sectionAnchor(CARRYOVER_LEDGER_ANCHOR, "reviewed");
const FEDERAL_ELECTIONS_SECTION_ID = "review-section-federal-elections";
export const MEDICAID_WAIVER_ANCHOR = sectionAnchor(FEDERAL_ELECTIONS_SECTION_ID, "includeMedicaidWaiverInEarnedIncome");
export const COMBAT_PAY_ANCHOR = sectionAnchor(FEDERAL_ELECTIONS_SECTION_ID, "includeCombatPayInEarnedIncome");
export const STATE_REFUND_WORKSHEET_ID = "review-section-state-refund-worksheet";
export const STATE_REFUND_WORKSHEET_ANCHOR = sectionAnchor(STATE_REFUND_WORKSHEET_ID, "itemizedDeductions");
export const JSON_ONLY_FIELD_ANCHOR = "review-section-json-fields";
export const ROUNDING_MODE_ANCHOR = "return-rounding-mode";
export const FILING_STATUS_ANCHOR = "return-filing-status";
export const FORM_8958_ANCHOR = "review-section-form8958";
export const HOUSEHOLD_EDUCATION_SECTION_ID = "review-section-household-education";
export const SCHEDULE_H_ANCHOR = sectionAnchor(HOUSEHOLD_EDUCATION_SECTION_ID, "scheduleH");
export const FORM_1099Q_ANCHOR = sectionAnchor(HOUSEHOLD_EDUCATION_SECTION_ID, "form1099Qs");
export const ADVANCED_FORMS_SECTION_ID = "review-section-advanced-forms";
export const FORM_8615_ANCHOR = sectionAnchor(ADVANCED_FORMS_SECTION_ID, "form8615");
export const FORM_8615_SIBLINGS_ANCHOR = sectionAnchor(ADVANCED_FORMS_SECTION_ID, "form8615Siblings");
export const FORM_8615_PARENT_INFO_ANCHOR = FORM_8615_ANCHOR;
export const FORM_8615_PARENT_ANCHOR = FORM_8615_ANCHOR;
export const FORM_8962_ADVANCED_ANCHOR = sectionAnchor(ADVANCED_FORMS_SECTION_ID, "form8962Parts");
export const FORM_8962_ANCHOR = FORM_8962_ADVANCED_ANCHOR;
export const FORM_8962_PARTS_IV_V_ANCHOR = FORM_8962_ADVANCED_ANCHOR;
export const FORM_2210_SCHEDULE_AI_ANCHOR = sectionAnchor(ADVANCED_FORMS_SECTION_ID, "form2210ScheduleAI");
export const FORM_2210_ANCHOR = FORM_2210_SCHEDULE_AI_ANCHOR;
export const FORM_2210_AI_ANCHOR = FORM_2210_SCHEDULE_AI_ANCHOR;
export const FORM_1116_ANCHOR = sectionAnchor(ADVANCED_FORMS_SECTION_ID, "form1116");
export const FORM_1116_FTC_ANCHOR = FORM_1116_ANCHOR;
export const FORM_8582_ANCHOR = sectionAnchor(ADVANCED_FORMS_SECTION_ID, "form8582");
export const FORM_8582_PASSIVE_ANCHOR = FORM_8582_ANCHOR;
export const FORM_4137_ANCHOR = sectionAnchor(ADVANCED_FORMS_SECTION_ID, "form4137");
export const FORM_8919_ANCHOR = sectionAnchor(ADVANCED_FORMS_SECTION_ID, "form8919");
const BUSINESS_RENTAL_SECTION_ID = "review-section-business-rentals";
const SCHEDULE_C_BUSINESSES_ANCHOR = sectionAnchor(BUSINESS_RENTAL_SECTION_ID, "scheduleCBusinesses");
const SCHEDULE_E_PROPERTIES_ANCHOR = sectionAnchor(BUSINESS_RENTAL_SECTION_ID, "scheduleEProperties");
export const SCHEDULE_C_ANCHOR = SCHEDULE_C_BUSINESSES_ANCHOR;
export const SCHEDULE_E_ANCHOR = SCHEDULE_E_PROPERTIES_ANCHOR;
export const QBI_ANCHOR = sectionAnchor(BUSINESS_RENTAL_SECTION_ID, "qbi");
export const SCHEDULE_A_ANCHOR = sectionAnchor("review-section-obbb", "scheduleA");
export const MFS_SPOUSE_ITEMIZING_ANCHOR = sectionAnchor("review-section-obbb", "spouseItemizes");
export const MFS_LIVED_APART_ANCHOR = sectionAnchor("review-section-obbb", "mfsLivedApartAllYear");
export const HSA_FORM_8889_ANCHOR = sectionAnchor("review-section-breaks", "hsa");
export const FORM_4684_ANCHOR = sectionAnchor("review-section-breaks", "form4684");
export const INVOLUNTARY_CONVERSION_ANCHOR = sectionAnchor("review-section-breaks", "involuntaryConversion");
export const FORM_5695_ANCHOR = sectionAnchor("review-section-breaks", "form5695");
export const SCHEDULE_R_ANCHOR = sectionAnchor("review-section-dependents", "scheduleR");
const TECH_INVESTOR_SECTION_ID = "review-section-tech";
export const FORM_2210_UNDERPAYMENT_ANCHOR = sectionAnchor(TECH_INVESTOR_SECTION_ID, "form2210PriorYearTaxCents");
export const FORM_2210_PENALTY_RESOLUTION_ANCHOR = sectionAnchor(TECH_INVESTOR_SECTION_ID, "form2210PenaltyResolution");
export const PRIVATE_ACTIVITY_BOND_CONFIRM_ANCHOR = sectionAnchor(TECH_INVESTOR_SECTION_ID, "privateActivityBondAmtConfirmed");

export const WARNING_CODE_TARGETS: Readonly<Record<string, string>> = {
  ADOPTION_CARRYFORWARD_INVALID_ORIGIN_YEAR: "review-section-breaks-adoptionCredit",
  AGE_FLAG_CONTRADICTS_RETURN_AGE: "review-section-obbb",
  AMT_FORM_6251_TRIGGERED: "review-section-tech",
  AT_RISK_LOSS_LIMITED: "review-section-business-rentals",
  AUGUSTA_RULE_DOCUMENTATION_MISSING: SCHEDULE_C_ANCHOR,
  BUSINESS_LOSS_LIMITATION_REQUIRED: SCHEDULE_C_ANCHOR,
  CHARITABLE_FORM_8283_APPRAISAL_REVIEW: SCHEDULE_A_ANCHOR,
  CHARITABLE_FORM_8283_SECTION_A_REVIEW: SCHEDULE_A_ANCHOR,
  CHARITABLE_GIFT_ANNUITY_FORM_1099R_REVIEW: "review-section-tech",
  EXTRACTION_NEEDS_REVIEW: "review-unread-pages",
  FORM_1095_A_COVERAGE_REVIEW: FORM_8962_ANCHOR,
  HOH_NO_QUALIFYING_PERSON: "review-section-dependents",
  INGEST_WARNING: "review-group-w2s",
  OIL_GAS_ROYALTY_SCHEDULE_E: SCHEDULE_E_ANCHOR,
  PARALLEL_INPUT_OVERLAP_REVIEW: "review-section-obbb",
  RENTAL_DEPRECIATION_NOT_ENTERED: SCHEDULE_E_PROPERTIES_ANCHOR,
  RESIDENCE_REMAINDER_APPRAISAL_REQUIRED: SCHEDULE_A_ANCHOR,
  STATUTORY_EXCLUSION_REPORTED_AS_TAXABLE: "review-section-breaks",
  WITHHOLDING_EXCEEDS_GROSS_PAYMENT: "review-group-w2s",
  CROSS_ACCOUNT_WASH_SALE_POSSIBLE: "review-group-capitalLots",
  WASH_SALE_CHAIN_APPLIED: "review-group-capitalLots",
  WASH_SALE_CHAIN_COMPLEXITY_LIMIT: "review-group-capitalLots",
  WASH_SALE_ROLLOVER_APPLIED: "review-group-capitalLots",
  WASH_SALE_ROLLOVER_REVIEW: "review-group-capitalLots",
  EQUITY_COMP_BASIS_MISMATCH: "review-group-capitalLots",
  EQUITY_COMP_W2_INCOME_UNCONFIRMED: "review-group-capitalLots",
  EARNED_INCOME_CREDIT_REVIEW: "review-section-dependents",
  EDUCATOR_EXPENSES_POSSIBLE: "review-section-breaks-educatorExpenses",
  ELECTIVE_DEFERRAL_AGE_UNCONFIRMED: "review-group-w2s",
  EXCESS_SOCIAL_SECURITY_UNCONFIRMED: "review-group-w2s",
  EXCESS_BUSINESS_LOSS_LIMITED_FORM_461: "review-section-business-rentals",
  FORM_461_EXCESS_BUSINESS_LOSS_REVIEW: "review-section-business-rentals",
  FORM_1040_AGE_65_BOXES: "review-section-obbb",
  FORM_1040_DEPENDENT_CONTINUATION: "review-section-dependents",
  FORM_1040_DEPENDENT_DETAILS: "review-section-dependents",
  FORM_1098_SCHEDULE_A_MISMATCH: SCHEDULE_A_ANCHOR,
  DISABILITY_PENSION_REVIEW: "review-section-tech",
  FORM_1099K_CLASSIFICATION_REVIEW: "review-group-form1099Ks",
  FORM_1099R_EARLY_DISTRIBUTION_PENALTY: "review-section-tech",
  FORM_1099R_EXCESS_RETURN_MISSING_BOX2A: "review-section-tech",
  FORM_1099_STATE_MISSING: "review-section-tech",
  FORM_2441_OVERLAPPING_DEEMED_MONTHS: JSON_ONLY_FIELD_ANCHOR,
  FORM_4952_ROYALTY_EXPENSES_COMBINED: JSON_ONLY_FIELD_ANCHOR,
  FORM_5329_DISASTER_FORM_8915F: "review-section-tech",
  FORM_5329_DISASTER_MIXED_ELECT_OUT: "review-section-tech",
  FORM_5329_DISASTER_THREE_YEAR_SPREAD: "review-section-tech",
  FORM_6781_STRADDLE_ELECTION_UNSUPPORTED: "review-section-breaks",
  ISO_EXERCISES_BARGAIN_ELEMENT_MISMATCH: "review-section-tech",
  ISO_EXERCISES_INCOMPLETE_PRICES: "review-section-tech",
  FORM_5329_PART_VII_HSA: HSA_FORM_8889_ANCHOR,
  FORM_7206_SE_HEALTH_INSURANCE: "review-section-breaks-seHealthInsurance",
  FORM_8396_SCHEDULE_A_MORTGAGE_INTEREST_MISSING: SCHEDULE_A_ANCHOR,
  FORM_8889_HSA_DETAILS: HSA_FORM_8889_ANCHOR,
  FORM_8959_LINE_25C: "review-group-w2s",
  FORM_982_ATTRIBUTE_REDUCTION_REVIEW: "review-section-breaks",
  FORM_982_PRINCIPAL_RESIDENCE_EXPIRED_2026: "review-section-breaks",
  FORM_982_TAXABLE_CANCELED_DEBT: "review-section-breaks",
  FORM_982_UNSUPPORTED_EXCLUSION: "review-section-breaks",
  HSA_EXCESS_CONTRIBUTION: HSA_FORM_8889_ANCHOR,
  IRA_SPOUSE_IGNORED_NON_JOINT: "review-section-breaks-iraDeduction",
  IRA_WORKPLACE_PLAN_CONFLICT: "review-section-breaks-iraDeduction",
  NOL_CARRYFORWARD_OUT: "review-section-breaks",
  PMI_PRE_2026_DISALLOWED: SCHEDULE_A_ANCHOR,
  SECTION_1244_FORM_4797_ATTACHMENT: "review-section-breaks",
  SECTION_195_AMORTIZATION_FORM_4562: SCHEDULE_C_ANCHOR,
  SECTION_83I_ELECTION_WINDOW_EXCEEDED: "review-group-capitalLots",
  LUMP_SUM_ADJUSTMENTS_TO_INCOME: "review-section-breaks",
  LUMP_SUM_ITEMIZED_DEDUCTIONS: SCHEDULE_A_ANCHOR,
  DEPENDENT_CREDIT_SPECIAL_SITUATIONS: "review-section-dependents",
  MORTGAGE_MIXED_GRANDFATHERED_DEBT_REVIEW: SCHEDULE_A_ANCHOR,
  MORTGAGE_BALANCE_SPLIT_AMBIGUOUS_REVIEW: SCHEDULE_A_ANCHOR,
  MULTI_STATE_APPORTIONMENT_UNSUPPORTED: "review-section-multistate",
  NC_BONUS_DEPRECIATION_ADDBACK_REVIEW: NC_SCHEDULE_S_ADDITIONS_ANCHOR,
  NIIT_FORM_4797_BUSINESS_ATTRIBUTION_REVIEW: JSON_ONLY_FIELD_ANCHOR,
  OBBB_MFS_INELIGIBLE: "review-section-obbb",
  QOF_INVALID_SPECIAL_GAIN_CODE: "review-group-capitalLots",
  QCD_SPOUSE_IGNORED_NON_JOINT: "review-section-breaks",
  QUALIFIED_DISASTER_LOSS_REVIEW: FORM_4684_ANCHOR,
  IRC_139_RELIEF_EXCLUDED_FROM_INSURANCE: FORM_4684_ANCHOR,
  IRC_165I_PRIOR_YEAR_ELECTION: FORM_4684_ANCHOR,
  IRC_1033H_UNSCHEDULED_CONTENTS_INELIGIBLE: INVOLUNTARY_CONVERSION_ANCHOR,
  IRC_1033_REPLACEMENT_DEADLINE: INVOLUNTARY_CONVERSION_ANCHOR,
  SECOND_HOME_BOAT_RV_INELIGIBLE: SCHEDULE_A_ANCHOR,
  SAVERS_CREDIT_POSSIBLE: "review-section-breaks-saversCredit",
  SC_BONUS_DEPRECIATION_ADDBACK_REVIEW: SC_OTHER_ADDITIONS_ANCHOR,
  SC_OUT_OF_STATE_PROPERTY_REVIEW: SC_OTHER_SUBTRACTIONS_ANCHOR,
  SCHEDULE_1A_LINE_13B: "review-section-obbb",
  SCHEDULE_1_LINE_11: "review-section-breaks-educatorExpenses",
  SCHEDULE_1_LINE_16_SE_RETIREMENT: "review-section-breaks-seRetirement",
  SCHEDULE_1_LINE_20: "review-section-breaks-iraDeduction",
  SCHEDULE_1_LINE_21: "review-section-breaks-studentLoanInterest",
  SCHEDULE_2_LINE_17: "review-section-tech",
  SCHEDULE_3_LINE_31: "review-section-dependents",
  SCHEDULE_3A_PUBLIC_BENEFIT_ELIGIBILITY: "review-section-dependents",
  SCHEDULE_B_FOREIGN_REVIEW: "review-group-form1099Divs",
  SCHEDULE_J_PRE_2022_BASE_RATE_APPROXIMATED: "review-section-business-rentals",
  SECTION_475F_ELECTION_NOT_CONFIRMED: "review-group-capitalLots",
  SE_HEALTH_INSURANCE_PTC_CIRCULAR_REVIEW: "review-section-breaks-seHealthInsurance",
  SE_HEALTH_INSURANCE_PTC_ITERATION_APPLIED: "review-section-breaks-seHealthInsurance",
  SE_MULTIPLE_BUSINESSES_REVIEW: "review-section-breaks-seRetirement",
  SE_RETIREMENT_BUSINESS_NOT_FOUND: "review-section-breaks-seRetirement",
  SE_RETIREMENT_CONTRIBUTION_LIMITED: "review-section-breaks-seRetirement",
  SINGLE_EMPLOYER_EXCESS_SOCIAL_SECURITY: "review-group-w2s",
  SPOUSE_FORM_1099R_ON_NON_JOINT_RETURN: "review-section-tech",
  SPOUSE_FORM_5329_ON_NON_JOINT_RETURN: "review-section-tech",
  SPOUSE_FORM_8606_ON_NON_JOINT_RETURN: "review-section-tech",
  SPOUSE_HSA_ON_NON_JOINT_RETURN: HSA_FORM_8889_ANCHOR,
  SPOUSE_INCOME_ON_NON_JOINT_RETURN: "review-group-w2s",
  "SUPPORTING_FORM_EXPORT_INCOMPLETE:8283": SCHEDULE_A_ANCHOR,
  "SUPPORTING_FORM_EXPORT_INCOMPLETE:8853-C": "review-section-breaks",
  "SUPPORTING_FORM_EXPORT_INCOMPLETE:8915-F": "review-section-tech",
  TERRITORY_EXCLUSION_MAGI_CONFLICT: ADVANCED_FORMS_SECTION_ID,
  TERRITORY_EXCLUSION_SOURCE_UNCONFIRMED: ADVANCED_FORMS_SECTION_ID,
  WASH_SALE_EXCEEDS_LOSS: "review-group-capitalLots",
};

export const WARNING_PREFIX_TARGETS: readonly (readonly [string, string])[] = [
  ["ADOPTION_", "review-section-breaks-adoptionCredit"],
  ["DEPENDENT_CREDIT_", "review-section-dependents"],
  ["CAPITAL_LOT_", "review-group-capitalLots"],
  ["DIV_", "review-group-form1099Divs"],
  ["FORM_1098E_", "review-group-form1098Es"],
  ["FORM_1099C_", JSON_ONLY_FIELD_ANCHOR],
  ["FORM_1099G_", "review-group-form1099Gs"],
  ["FORM_1099K_", "review-group-form1099Ks"],
  ["FORM_1099Q_", FORM_1099Q_ANCHOR],
  ["FORM_1099SA_", "review-group-form1099SAs"],
  ["FORM_1099_DA_", "review-group-capitalLots"],
  ["FORM_1099_LTC_", JSON_ONLY_FIELD_ANCHOR],
  ["FORM_1116_", FORM_1116_ANCHOR],
  ["FORM_2210_", FORM_2210_SCHEDULE_AI_ANCHOR],
  ["FORM_2441_", "review-section-obbb"],
  ["FORM_2555_", ADVANCED_FORMS_SECTION_ID],
  ["FORM_4137_", FORM_4137_ANCHOR],
  ["FORM_4562_", "review-section-breaks-form4562"],
  ["FORM_4684_", FORM_4684_ANCHOR],
  ["FORM_5695_", FORM_5695_ANCHOR],
  ["FORM_6198_", "review-section-business-rentals"],
  ["FORM_6251_", "review-section-tech"],
  ["FORM_6252_", "review-section-breaks-form6252"],
  ["FORM_7203_", "review-section-business-rentals"],
  ["FORM_8396_", "review-section-breaks-form8396"],
  ["FORM_8582_", FORM_8582_ANCHOR],
  ["FORM_8606_", "review-section-tech"],
  ["FORM_8615_", FORM_8615_ANCHOR],
  ["FORM_8801_", "review-section-tech"],
  ["FORM_8824_", "review-section-breaks-form8824"],
  ["FORM_8839_", "review-section-breaks-adoptionCredit"],
  ["FORM_8863_", "review-section-dependents"],
  ["FORM_8889_", HSA_FORM_8889_ANCHOR],
  ["FORM_8919_", FORM_8919_ANCHOR],
  ["FORM_8962_", FORM_8962_ADVANCED_ANCHOR],
  ["FORM_8995_", QBI_ANCHOR],
  ["FORM_W2G_", "review-group-formW2Gs"],
  ["FOREIGN_", ADVANCED_FORMS_SECTION_ID],
  ["FTC_FORM_1116_", FORM_1116_ANCHOR],
  ["FTC_", FORM_1116_ANCHOR],
  ["HSA_", HSA_FORM_8889_ANCHOR],
  ["MORTGAGE_", "review-section-breaks-form8396"],
  ["PASS_THROUGH_", "review-section-business-rentals"],
  ["PASSIVE_", FORM_8582_ANCHOR],
  ["QBI_", QBI_ANCHOR],
  ["QOF_", "review-group-capitalLots"],
  ["QSBS_", "review-group-capitalLots"],
  ["SCHEDULE_1_", "review-section-breaks"],
  ["SCHEDULE_2_", "review-section-breaks"],
  ["SCHEDULE_3_", "review-section-breaks"],
  ["SCHEDULE_8812_", "review-section-dependents"],
  ["SCHEDULE_A_", SCHEDULE_A_ANCHOR],
  ["SCHEDULE_C_", SCHEDULE_C_ANCHOR],
  ["SCHEDULE_E_", SCHEDULE_E_ANCHOR],
  ["SCHEDULE_EIC_", "review-section-dependents"],
  ["SCHEDULE_H_", SCHEDULE_H_ANCHOR],
  ["SCHEDULE_R_", SCHEDULE_R_ANCHOR],
  ["SSA_1099_", "review-group-ssa1099s"],
  ["STATE_", "review-section-multistate"],
  ["STUDENT_LOAN_", "review-section-breaks-studentLoanInterest"],
  ["W2_", "review-group-w2s"],
];

export const BLOCKER_FIELD_ANCHORS: Readonly<Record<string, string>> = {
  CARRYOVER_REVIEW: CARRYOVER_LEDGER_REVIEWED_ANCHOR,
  CENTS_ESTIMATE: ROUNDING_MODE_ANCHOR,
  CO_AMT_SOURCE_REQUIRED: CO_SOURCE_MODIFIED_AMTI_ANCHOR,
  DEPENDENT_AGE_CONTRADICTS_UNDER_17: "review-section-dependents",
  FORM_8829_BUSINESS_SQFT_EXCEEDS_HOME: JSON_ONLY_FIELD_ANCHOR,
  MFS_LIVED_APART_CONFLICT: JSON_ONLY_FIELD_ANCHOR,
  OBBB_OVERTIME_CONFLICT: "review-section-obbb",
  STATUTORY_EMPLOYEE_SCHEDULE_C_REQUIRED: SCHEDULE_C_ANCHOR,
  COMMUNITY_PROPERTY_FORM_8958_ATTACH: FORM_8958_ANCHOR,
  COMMUNITY_PROPERTY_FORM_8958_REQUIRED: FORM_8958_ANCHOR,
  COMMUNITY_PROPERTY_FORM_8958_UNBALANCED: FORM_8958_ANCHOR,
  STATE_COMMUNITY_PROPERTY_MFS_ATTACH: FORM_8958_ANCHOR,
  STATE_COMMUNITY_PROPERTY_MFS_SPLITTING_UNMODELED: FORM_8958_ANCHOR,
  DEPENDENT_CREDIT_MEDICAID_WAIVER: MEDICAID_WAIVER_ANCHOR,
  DEPENDENT_CREDIT_SPECIAL_SITUATIONS: "review-section-dependents",
  FORM_1099G_STATE_REFUND_REVIEW: STATE_REFUND_WORKSHEET_ANCHOR,
  FORM_1116_ATTACHMENT_REQUIRED: FORM_1116_ANCHOR,
  FORM_2210_PENALTY_UNRESOLVED: FORM_2210_PENALTY_RESOLUTION_ANCHOR,
  FORM_2210_UNDERPAYMENT_REVIEW: FORM_2210_UNDERPAYMENT_ANCHOR,
  FORM_1099_MISC_BOX6_SE_TAX_REVIEW: JSON_ONLY_FIELD_ANCHOR,
  SCHEDULE_C_NEC_LINK_UNMATCHED: "review-section-tech",
  NY_W2_LOCAL_WITHHOLDING_CONFLICT: JSON_ONLY_FIELD_ANCHOR,
  FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW: PRIVATE_ACTIVITY_BOND_CONFIRM_ANCHOR,
  FORM_8582_REQUIRED: FORM_8582_ANCHOR,
  FORM_8615_SIBLING_PREFERENTIAL_REVIEW: FORM_8615_SIBLINGS_ANCHOR,
  FTC_FORM_1116_AMT_NON_PASSIVE_REVIEW: FORM_1116_ANCHOR,
  FTC_FORM_1116_CARRYFORWARD: FORM_1116_ANCHOR,
  FTC_FORM_1116_EXPIRED: FORM_1116_ANCHOR,
  FTC_FORM_1116_GENERAL_CARRYFORWARD: FORM_1116_ANCHOR,
  FTC_FORM_1116_LINE_4_INTEREST_REVIEW: JSON_ONLY_FIELD_ANCHOR,
  FTC_FORM_1116_QDCG_ADJUSTMENT: FOREIGN_QDCG_ANCHOR,
  FTC_FORM_1116_REGULAR_TAX_CAP: FORM_1116_ANCHOR,
  FTC_FORM_1116_REQUIRED: FORM_1116_ANCHOR,
  HI_CDCC_QUALIFYING_PERSONS_REQUIRED: "deductions-dependentCareQualifyingPersons",
  IA_LOCAL_SURTAX_NOT_INCLUDED: IA_SURTAX_ANCHOR,
  MD_LOCAL_INCOME_TAX_NOT_INCLUDED: MD_COUNTY_ANCHOR,
  IN_COUNTY_INCOME_TAX_NOT_INCLUDED: IN_COUNTY_ANCHOR,
  MEDICAID_WAIVER_REVIEW: MEDICAID_WAIVER_ANCHOR,
  MFS_SOCIAL_SECURITY_LIVED_APART_CHECK: MFS_LIVED_APART_ANCHOR,
  MFS_SPOUSE_ITEMIZING_CHECK: MFS_SPOUSE_ITEMIZING_ANCHOR,
  NH_INTEREST_DIVIDENDS_TAX: NH_EXEMPT_MUNICIPAL_INTEREST_ANCHOR,
  NY_DUPLICATE_FULL_YEAR_LOCAL_RESIDENCY: NYC_FULL_YEAR_RESIDENT_ANCHOR,
  NY_LOCAL_WITHHOLDING_UNSUPPORTED: NYC_FULL_YEAR_RESIDENT_ANCHOR,
  NY_PART_YEAR_LOCAL_INCOME_REQUIRED: NYC_FULL_YEAR_RESIDENT_ANCHOR,
  NY_PART_YEAR_LOCAL_MONTHS_CONFLICT: NYC_FULL_YEAR_RESIDENT_ANCHOR,
  NY_PART_YEAR_LOCAL_MONTHS_REQUIRED: NYC_FULL_YEAR_RESIDENT_ANCHOR,
  NY_MCTMT_ALLOCATION_ESTIMATE: MCTMT_ZONE_ANCHOR,
  NY_MCTMT_NOT_CALCULATED: MCTMT_ZONE_ANCHOR,
  NY_MCTMT_ZONE_REVIEW: MCTMT_ZONE_ANCHOR,
  NY_NYC_CDCC_UNDER4_EXPENSES_REQUIRED: NYC_UNDER4_CARE_EXPENSES_ANCHOR,
  PASSIVE_DISPOSITION_SECTION_469G: FORM_8582_ANCHOR,
  PASSIVE_LOSS_LIMITED_FORM_8582: FORM_8582_ANCHOR,
  OR_LOCAL_TAX_NOT_INCLUDED: OR_METRO_SHS_RESIDENT_ANCHOR,
  QUALIFYING_SURVIVING_SPOUSE_FILING_STATUS_MISMATCH: FILING_STATUS_ANCHOR,
  SCHEDULE_D_RATE_GAIN_REVIEW: SCHEDULE_D_RATE_GAIN_ANCHOR,
  STATE_ESTIMATED_PAYMENTS_NOT_APPLIED: JSON_ONLY_FIELD_ANCHOR,
  STATE_PAYMENT_ADJUSTMENT_NOT_APPLIED: JSON_ONLY_FIELD_ANCHOR,
  WA_CAPITAL_GAINS_EXCISE_TAX: WA_CAPITAL_GAINS_CONFIRMED_ANCHOR,
  WA_CAPITAL_GAINS_MFS_DEDUCTION_SHARED: WA_MFS_STANDARD_DEDUCTION_ANCHOR,
};

export const JSON_BACKED_REVIEW_ANCHORS: readonly string[] = [
  "review-group-capitalLots",
  "review-section-manual",
  JSON_ONLY_FIELD_ANCHOR,
  "review-section-breaks-form4562",
  "review-section-breaks-form6252",
  "review-section-breaks-form8396",
  "review-section-breaks-form8824",
  SCHEDULE_R_ANCHOR,
  FORM_8615_ANCHOR,
  FORM_4137_ANCHOR,
  FORM_8919_ANCHOR,
  FORM_2210_SCHEDULE_AI_ANCHOR,
];
