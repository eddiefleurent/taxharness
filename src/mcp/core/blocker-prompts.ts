const BLOCKER_PLAIN_MESSAGES: ReadonlyMap<string, string> = new Map([
  ["DEPENDENT_CREDIT_DEPENDENT_ROSTER", "Could you share who you plan to claim as dependents this year, or confirm you have none?"],
  [
    "DEPENDENT_CREDIT_SPECIAL_SITUATIONS",
    "Did any dependent live with you under a special arrangement, such as split custody, divorce, or multiple supporters?",
  ],
  [
    "DEPENDENT_CREDIT_TAXPAYER_TIN",
    "Does everyone listed on this return (you and any spouse) have a Social Security number or ITIN issued before the filing deadline?",
  ],
  [
    "DEPENDENT_CREDIT_DEPENDENT_FACTS",
    "For each dependent, could you confirm their age, relationship to you, whether they lived with you over half the year, and whether they have an SSN or ITIN?",
  ],
  [
    "DEPENDENT_CREDIT_MEDICAID_WAIVER",
    "Do your W-2 Box 12 code II Medicaid waiver payments qualify as earned income you want included for dependent credits?",
  ],
  [
    "FORM_2210_UNDERPAYMENT_REVIEW",
    "You owe $1,000 or more and may face an underpayment penalty. Do you have last year's total tax and AGI, or should the IRS calculate any penalty?",
  ],
  [
    "FORM_2210_PENALTY_UNRESOLVED",
    "You did not meet the safe harbor for estimated taxes. Can you share the dates and amounts of your estimated payments, or should the IRS calculate any penalty?",
  ],
  [
    "FORM_2210_ESTIMATED_PAYMENTS_MISMATCH",
    "Your total estimated tax payments do not match the sum of your dated payment records. Could you confirm which payment dates and amounts were actually paid?",
  ],
  [
    "FORM_2210_WITHHOLDING_MISMATCH",
    "Your quarterly federal withholding amounts do not add up to the total withholding on your forms. Could you confirm how much was withheld each quarter?",
  ],
  ["MFS_SPOUSE_ITEMIZING_CHECK", "Since you are married filing separately, is your spouse itemizing deductions on their tax return?"],
  [
    "MULTI_STATE_APPORTIONMENT_UNSUPPORTED",
    "Your W-2s cover more than one state. Which state was your home state, and how many days or how much income belonged to each state?",
  ],
  [
    "CENTS_ESTIMATE",
    "This preview uses exact cents as an estimate. Should we switch to whole-dollar rounding using the official IRS tax tables before you file?",
  ],
  [
    "EARNED_INCOME_CREDIT_REVIEW",
    "Could you confirm a few details about your qualifying children and living situation so we can check your Earned Income Tax Credit accurately?",
  ],
  ["W2_OWNER_UNCONFIRMED", "Whose name is on each W-2 — yours or your spouse's?"],
  ["W2_STATE_MISSING", "One of your W-2s lists state tax withholding without naming the state. Which state was that tax withheld for?"],
  [
    "W2_CODE_W_HSA_COVERAGE_MISSING",
    "Your W-2 shows HSA contributions in Box 12 code W. Did you have self-only or family high-deductible health coverage, and how much did you spend on qualified medical expenses?",
  ],
  ["FORM_1099_STATE_MISSING", "One of your 1099 forms shows state tax withholding without naming the state. Which state should it go to?"],
  [
    "FORM_1099G_STATE_REFUND_REVIEW",
    "You received a state tax refund (Form 1099-G). Did you itemize deductions on last year's federal return? If so, part of the refund may be taxable.",
  ],
  [
    "FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW",
    "You have tax-exempt private activity bond interest that can affect the Alternative Minimum Tax. Does any of that interest qualify for an exclusion?",
  ],
  [
    "EXTRACTION_NEEDS_REVIEW",
    "At least one detail from your uploaded documents needs a quick human check. Could you double-check the flagged amounts before filing?",
  ],
  [
    "FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED",
    "You took money out of an HSA (Form 1099-SA). How much of that distribution paid for qualified medical expenses?",
  ],
  [
    "FORM_1095_A_COVERAGE_REVIEW",
    "Your Marketplace health insurance form (1095-A) needs review. Could you confirm your monthly coverage, premiums, and advance tax credits?",
  ],
  [
    "SCHEDULE_D_RATE_GAIN_REVIEW",
    "Your investment or K-1 gains might include collectibles or real estate recapture taxed at higher rates. Can you confirm whether both of those amounts are $0?",
  ],
  [
    "MEDICAID_WAIVER_REVIEW",
    "Your W-2 shows Medicaid waiver payments (Box 12 code II). Would you like to include them as earned income or exclude them?",
  ],
  [
    "STATE_SUPERSEDED_BY_PART_YEAR_STATES",
    "You listed part-year or nonresident states that replace your main state setting. Which states should we actually calculate a return for?",
  ],
  [
    "FORM_1040_DEPENDENT_DETAILS",
    "Please confirm each dependent's full name, Social Security number or ITIN, and relationship before finishing your Form 1040.",
  ],
  [
    "FORM_8863_DETAILS_INCOMPLETE",
    "To finish your education credit, could you confirm the student's details, school information, and qualified tuition paid?",
  ],
  [
    "FORM_8962_DETAILS_INCOMPLETE",
    "To finish your Marketplace health insurance credit, could you share the full annual or monthly amounts from your Form 1095-A?",
  ],
  ["ID_CTC_RESIDENCY_DAYS_REQUIRED", "How many days did you live in Idaho this year so we can calculate your Idaho child tax credit?"],
  [
    "ID_GROCERY_RESIDENCY_MONTHS_REQUIRED",
    "How many months did you live in Idaho this year so we can calculate your Idaho grocery credit?",
  ],
  [
    "ID_GROCERY_RESIDENCY_MONTHS_ESTIMATED",
    "Your Idaho grocery credit currently uses an estimated number of months lived in Idaho. Can you confirm the exact count?",
  ],
  [
    "MA_RESIDENCY_DAYS_REQUIRED",
    "How many days did you live in Massachusetts this year so we can calculate your Massachusetts return accurately?",
  ],
  [
    "NJ_RESIDENCY_MONTHS_REQUIRED",
    "How many months did you live in New Jersey this year so we can prorate your New Jersey credits accurately?",
  ],
  ["NY_PART_YEAR_LOCAL_MONTHS_REQUIRED", "How many months did you live in New York City or Yonkers this year?"],
  [
    "NY_PART_YEAR_LOCAL_MONTHS_CONFLICT",
    "The number of months reported for New York City or Yonkers conflicts with your New York residency dates. Could you confirm your exact move dates?",
  ],
  ["VA_RESIDENCY_DAYS_REQUIRED", "How many days did you live in Virginia this year so we can calculate your Virginia return accurately?"],
]);

export function plainMessageFor(code: string): string | undefined {
  return BLOCKER_PLAIN_MESSAGES.get(code);
}
