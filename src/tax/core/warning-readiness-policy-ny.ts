export const NY_WARNING_READINESS_POLICY = {
  NY_BOX14_GENERIC_125_REVIEW: { disposition: "advisory" },
  NY_DUPLICATE_FULL_YEAR_LOCAL_RESIDENCY: {
    disposition: "blocking",
    manualStep:
      "Keep only the full-year city in nyLocalResidency, or set both nycPartYearResident and yonkersPartYearResident if you moved between cities. For joint filers with different city residency, compute each spouse's city tax separately under the Form IT-201 and Form IT-360.1 instructions.",
  },
  NY_HOUSEHOLD_CREDIT_DEPENDENT_CHECK: { disposition: "advisory" },
  NY_IT214_PRE_2025_MANUAL: { disposition: "advisory" },
  NY_IT214_2026_ESTIMATE: {
    disposition: "blocking",
    manualStep: "Verify the official 2026 New York Form IT-214 real property tax credit tables and thresholds before filing.",
  },
  NY_LOCAL_INCOME_TAX_NOT_INCLUDED: { disposition: "advisory" },
  NY_LOCAL_WITHHOLDING_UNSUPPORTED: {
    disposition: "blocking",
    reason:
      "New York City or Yonkers local withholding is present without local residency enabled; for a full-year NY return set nyLocalResidency: { nycFullYearResident: true } (or yonkersFullYearResident: true), or for a part-year NY return set { nycPartYearResident: true } (or yonkersPartYearResident: true), to include NYC/Yonkers tax and withholding.",
  },
  NY_MCTMT_ALLOCATION_ESTIMATE: { disposition: "advisory" },
  NY_MCTMT_ZONE_REVIEW: {
    disposition: "blocking",
    reason:
      "New York MCTMT may apply to self-employment earnings over the threshold in the MCTD, but the MCTMT zone (nyLocalResidency.mctmtZone) has not been selected, so MCTMT is not calculated.",
    manualStep: "Complete Form MTA-305 and enter MCTMT on Form IT-201 lines 54a-54b before filing.",
  },
  NY_MFS_HOUSEHOLD_COMBINED_AGI: { disposition: "advisory" },
  NY_MORTGAGE_ORIGINATION_REVIEW: {
    disposition: "blocking",
    reason:
      "New York Form IT-196 applies 2017 federal mortgage debt limits ($1,000,000 / $500,000 MFS) with October 13, 1987 grandfathering and home-equity rules, which cannot be verified without loan origination dates.",
    manualStep:
      "Confirm mortgage origination dates and acquisition vs. home-equity debt under 2017 IRS Publication 936 before completing New York Form IT-196 line 10.",
  },
  NY_NYC_CDCC_UNDER4_EXPENSES_REQUIRED: {
    disposition: "blocking",
    reason:
      "New York City Child and Dependent Care Credit (Form IT-216) requires qualifying child care expenses specifically for children under age 4.",
    manualStep:
      "Enter nyLocalResidency.nycUnder4CareExpensesCents with the child care expenses attributable to children under age 4 before filing.",
  },
  NY_PART_YEAR_LOCAL_MONTHS_CONFLICT: {
    disposition: "blocking",
    manualStep:
      "Adjust nyLocalResidency.nycMonthsResident and nyLocalResidency.yonkersMonthsResident so they do not exceed 12 months (or New York State part-year residentMonths). For joint filers who changed city residency at different times, compute each spouse's Form IT-360.1 separately.",
  },
  NY_PART_YEAR_LOCAL_MONTHS_REQUIRED: {
    disposition: "blocking",
    manualStep:
      "Enter nyLocalResidency.nycMonthsResident (1–12) for part-year New York City residency and nyLocalResidency.yonkersMonthsResident (1–12, or explicit Form IT-360.1 Part 5 allocation) for part-year Yonkers residency.",
  },
  NY_PENSION_EXCLUSION_AGE_CHECK: { disposition: "advisory" },
  NY_STAR_CREDIT_NOT_ON_RETURN: { disposition: "advisory" },
  NY_TUITION_BILLS_REQUIRED: { disposition: "advisory" },
  NY_W2_LOCAL_WITHHOLDING_CONFLICT: { disposition: "advisory" },
} as const;
