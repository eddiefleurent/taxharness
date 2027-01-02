import type { EngineWarning, EngineWarningCode } from "../core/engine-warning.js";
import type { StateCode, TaxYear } from "../core/schemas.js";

export type ProvisionalParamStatus = "confirmed" | "provisional" | "carried_over";

export type Provisional2026WarningCode = Extract<
  EngineWarningCode,
  | "AR_ADDITIONAL_CREDIT_2026_ESTIMATE"
  | "AR_LOW_INCOME_TABLE_2026_ESTIMATE"
  | "AR_TAX_TABLES_2026_ESTIMATE"
  | "CA_CALEITC_YCTC_2026_ESTIMATE"
  | "DC_CHILDLESS_EITC_2026_ESTIMATE"
  | "DC_STANDARD_DEDUCTION_2026_ESTIMATE"
  | "ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE"
  | "MD_CDCC_AGI_CAP_2026_ESTIMATE"
  | "MI_SENIOR_INVESTMENT_CAP_2026_ESTIMATE"
  | "NY_IT214_2026_ESTIMATE"
  | "OR_KIDS_CREDIT_2026_ESTIMATE"
  | "OR_MULTNOMAH_PFA_2026_RATE_REVIEW"
  | "OR_TAX_TABLES_2026_ESTIMATE"
  | "OR_WFHDC_2026_ESTIMATE"
>;

export interface ProvisionalParamEntry {
  readonly code: EngineWarningCode;
  readonly state: "AR" | "CA" | "DC" | "ID" | "MD" | "MI" | "NY" | "OR";
  readonly taxYear: TaxYear;
  readonly parameter: string;
  readonly status: ProvisionalParamStatus;
  readonly message: string;
  readonly sourceCitation?: string;
  readonly publicationTitle?: string;
  readonly verifiedDate?: string;
}

export const PROVISIONAL_2026_PARAMS: Record<Provisional2026WarningCode, ProvisionalParamEntry> = {
  AR_ADDITIONAL_CREDIT_2026_ESTIMATE: {
    code: "AR_ADDITIONAL_CREDIT_2026_ESTIMATE",
    state: "AR",
    taxYear: 2026,
    parameter: "ADDITIONAL_QUALIFIED_CREDIT_FULL_DOLLARS",
    status: "confirmed",
    message:
      "The 2026 Arkansas additional qualified personal tax credit phaseout ($27,300-$28,400) is confirmed by the 2026 Form AR1000F instructions.",
    sourceCitation: "https://www.dfa.arkansas.gov/wp-content/uploads/2026_AR1000F_and_AR1000NR_Instructions.pdf",
    publicationTitle: "Arkansas 2026 Individual Income Tax Forms and Instructions (Rev. 10/15/2026)",
    verifiedDate: "2026-12-30",
  },
  AR_LOW_INCOME_TABLE_2026_ESTIMATE: {
    code: "AR_LOW_INCOME_TABLE_2026_ESTIMATE",
    state: "AR",
    taxYear: 2026,
    parameter: "AR_LOW_INCOME_TABLES",
    status: "confirmed",
    message: "The 2026 Arkansas low-income tax tables are confirmed by the 2026 Form AR1000F instructions.",
    sourceCitation: "https://www.dfa.arkansas.gov/wp-content/uploads/2026_AR1000F_and_AR1000NR_Instructions.pdf",
    publicationTitle: "Arkansas 2026 Individual Income Tax Forms and Instructions (Rev. 10/15/2026)",
    verifiedDate: "2026-12-30",
  },
  AR_TAX_TABLES_2026_ESTIMATE: {
    code: "AR_TAX_TABLES_2026_ESTIMATE",
    state: "AR",
    taxYear: 2026,
    parameter: "SCHEDULES[2026] / STANDARD_DEDUCTION_DOLLARS[2026]",
    status: "confirmed",
    message:
      "The 2026 Arkansas Form AR1000F regular tax tables and $2,540 standard deduction ($5,080 MFJ) are confirmed by the 2026 Form AR1000F instructions.",
    sourceCitation: "https://www.dfa.arkansas.gov/wp-content/uploads/2026_AR1000F_and_AR1000NR_Instructions.pdf",
    publicationTitle: "Arkansas 2026 Individual Income Tax Forms and Instructions (Rev. 10/15/2026)",
    verifiedDate: "2026-12-30",
  },
  CA_CALEITC_YCTC_2026_ESTIMATE: {
    code: "CA_CALEITC_YCTC_2026_ESTIMATE",
    state: "CA",
    taxYear: 2026,
    parameter: "CA_YEARS[2026].calEitcOfficialTable / YCTC phaseout",
    status: "confirmed",
    message:
      "The 2026 California CalEITC $50-band table and Young Child Tax Credit ($1,229 max, $21.58 per $100 phaseout above $28,357) are confirmed by 2026 Form FTB 3514 and instructions.",
    sourceCitation: "https://www.ftb.ca.gov/forms/2026/2026-3514.pdf; https://www.ftb.ca.gov/forms/2026/2026-3514-booklet.html",
    publicationTitle: "2026 Form FTB 3514 and Instructions (California Earned Income Tax Credit Booklet)",
    verifiedDate: "2026-12-30",
  },
  DC_CHILDLESS_EITC_2026_ESTIMATE: {
    code: "DC_CHILDLESS_EITC_2026_ESTIMATE",
    state: "DC",
    taxYear: 2026,
    parameter: "DC_CHILDLESS_WORKSHEETS[2026]",
    status: "carried_over",
    message:
      "The 2026 District of Columbia childless EITC calculation uses the carried-over 2025 Form D-40 worksheet ($8,484 earned income threshold, $649 maximum credit, $23,288 phaseout start, $30,941 income limit). Verify the indexed 2026 Form D-40 childless EITC worksheet before filing.",
  },
  DC_STANDARD_DEDUCTION_2026_ESTIMATE: {
    code: "DC_STANDARD_DEDUCTION_2026_ESTIMATE",
    state: "DC",
    taxYear: 2026,
    parameter: "DC_STANDARD",
    status: "confirmed",
    message:
      "The 2026 District of Columbia basic standard deduction is confirmed by the DC Office of Tax and Revenue ($15,000 single/MFS, $22,500 head of household, $30,000 joint/surviving spouse).",
    sourceCitation: "https://otr.cfo.dc.gov/release/notice-oct-1-2026-tax-changes",
    publicationTitle: "DC Office of Tax and Revenue: Notice of Oct. 1, 2026, Tax Changes (Individual Income Tax: Standard Deduction)",
    verifiedDate: "2026-12-20",
  },
  ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE: {
    code: "ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE",
    state: "ID",
    taxYear: 2026,
    parameter: "ID_SCHEDULES[2026]",
    status: "provisional",
    message:
      "The 2026 Idaho zero-tax thresholds ($4,938 single/MFS, $9,876 MFJ/HoH) are provisional estimates; the Idaho State Tax Commission has not published a 2026 Form 40 rate schedule (its 2026 withholding tables confirm the 5.3% rate only).",
  },
  MD_CDCC_AGI_CAP_2026_ESTIMATE: {
    code: "MD_CDCC_AGI_CAP_2026_ESTIMATE",
    state: "MD",
    taxYear: 2026,
    parameter: "MD_CDCC_AGI_CAP",
    status: "confirmed",
    message:
      "Maryland 2026 Form 502CR confirms child and dependent care credit AGI limits of $115,700 individual / $179,850 joint and refundable limits of $62,900 individual / $94,350 joint.",
    sourceCitation: "https://www.marylandcomptroller.gov/content/dam/mdcomp/tax/forms/2026/502cr.pdf",
    publicationTitle: "2026 Maryland Form 502CR, Part B and Worksheet 21B",
    verifiedDate: "2027-01-01",
  },
  MI_SENIOR_INVESTMENT_CAP_2026_ESTIMATE: {
    code: "MI_SENIOR_INVESTMENT_CAP_2026_ESTIMATE",
    state: "MI",
    taxYear: 2026,
    parameter: "MI_SENIOR_INVESTMENT_CAP_SINGLE",
    status: "confirmed",
    message:
      "The 2026 Michigan pre-1946 senior interest, dividend, and capital gain subtraction cap ($15,070 single / $30,140 joint) is confirmed by 2026 Michigan Form MI-1040 Schedule 1 (Form 3423), Line 32.",
    sourceCitation: "https://www.michigan.gov/taxes/-/media/Project/Websites/taxes/Forms/IIT/TY2026/Schedule-1.pdf",
    publicationTitle: "2026 Michigan Schedule 1 (Form 3423) Additions and Subtractions, Line 32",
    verifiedDate: "2027-01-02",
  },
  NY_IT214_2026_ESTIMATE: {
    code: "NY_IT214_2026_ESTIMATE",
    state: "NY",
    taxYear: 2026,
    parameter: "IT214_TABLES",
    status: "confirmed",
    message: "The 2026 New York Form IT-214 real property tax credit uses confirmed statutory tables and thresholds (NY Tax Law § 606(e)).",
    sourceCitation: "NY Tax Law § 606(e); https://www.tax.ny.gov/pit/credits/real_property_tax_credit.htm",
    publicationTitle: "NYS Department of Taxation and Finance: Real property tax credit",
    verifiedDate: "2026-12-18",
  },
  OR_KIDS_CREDIT_2026_ESTIMATE: {
    code: "OR_KIDS_CREDIT_2026_ESTIMATE",
    state: "OR",
    taxYear: 2026,
    parameter: "OR_KIDS_CREDIT_PARAMS",
    status: "confirmed",
    message:
      "The 2026 Oregon Kids Credit parameters ($1,050 per child, $27,250-$32,250 phaseout) are confirmed by the final 2026 Form OR-40 instructions.",
    sourceCitation: "https://www.oregon.gov/dor/forms/FormsPubs/form-or-40-inst_101-040-1_2026.pdf",
    publicationTitle: "2026 Oregon Income Tax Form OR-40 Instructions (150-101-040-1, Rev. 10-20-26, published 2026-12-31)",
    verifiedDate: "2027-01-02",
  },
  OR_MULTNOMAH_PFA_2026_RATE_REVIEW: {
    code: "OR_MULTNOMAH_PFA_2026_RATE_REVIEW",
    state: "OR",
    taxYear: 2026,
    parameter: "OR_MULTNOMAH_PFA_RATES",
    status: "confirmed",
    message: "The 2026 Multnomah County Preschool for All local tax uses confirmed 1.5%/3.0% rates (0.8% rate increase delayed to 2028).",
    sourceCitation: "https://www.portland.gov/revenue/personal-tax",
    publicationTitle: "City of Portland Revenue Division: Personal Income Tax Filing and Payment Information",
    verifiedDate: "2026-12-18",
  },
  OR_TAX_TABLES_2026_ESTIMATE: {
    code: "OR_TAX_TABLES_2026_ESTIMATE",
    state: "OR",
    taxYear: 2026,
    parameter: "OR_PARAMS[2026]",
    status: "confirmed",
    message:
      "The 2026 Oregon Form OR-40 tax tables, rate charts ($4,550/$11,400/$125,000 Chart S; $9,100/$22,800/$250,000 Chart J), standard deduction ($2,910/$5,820/$4,685), federal tax subtraction cap ($8,750/$4,375 MFS), and $263 exemption credit are confirmed by the final 2026 Form OR-40 and Form OR-40-N/OR-40-P instructions.",
    sourceCitation:
      "https://www.oregon.gov/dor/forms/FormsPubs/form-or-40-inst_101-040-1_2026.pdf; https://www.oregon.gov/dor/forms/FormsPubs/form-or-40-n_or-40-p-inst_101-048-1_2026.pdf",
    publicationTitle:
      "2026 Oregon Income Tax Form OR-40 Instructions (150-101-040-1, Rev. 10-20-26) and Form OR-40-N/OR-40-P Instructions (150-101-048-1, Rev. 10-20-26)",
    verifiedDate: "2027-01-02",
  },
  OR_WFHDC_2026_ESTIMATE: {
    code: "OR_WFHDC_2026_ESTIMATE",
    state: "OR",
    taxYear: 2026,
    parameter: "OR_WFHDC_UNIT_DOLLARS",
    status: "confirmed",
    message:
      "The 2026 Oregon Working Family Household and Dependent Care (WFHDC) credit 300% FPL AGI limits ($64,920-$167,160 for household sizes 2-8+) and 10% FPL income units ($2,164-$5,572) are confirmed by 2026 Oregon Publication OR-17 (Table 16) and the 2026 HHS Poverty Guidelines under ORS 315.264.",
    sourceCitation:
      "https://www.oregon.gov/dor/forms/FormsPubs/publication-or-17_101-431_2026.pdf; https://aspe.hhs.gov/topics/poverty-economic-mobility/poverty-guidelines",
    publicationTitle: "2026 Oregon Publication OR-17 (150-101-431, Rev. 12-15-26, Table 16) and 2026 HHS Poverty Guidelines",
    verifiedDate: "2027-01-02",
  },
};

export function provisional2026Warning(code: Provisional2026WarningCode): EngineWarning {
  const entry = PROVISIONAL_2026_PARAMS[code];
  return { code: entry.code, message: entry.message };
}

export function provisional2026WarningsIf(taxYear: TaxYear, condition: boolean, code: Provisional2026WarningCode): EngineWarning[] {
  return taxYear === 2026 && condition && PROVISIONAL_2026_PARAMS[code].status !== "confirmed" ? [provisional2026Warning(code)] : [];
}

export function unconfirmedProvisionalParamsFor(
  state: StateCode,
  taxYear: TaxYear,
  params: Readonly<Record<string, ProvisionalParamEntry>> = PROVISIONAL_2026_PARAMS,
): readonly ProvisionalParamEntry[] {
  return Object.values(params).filter((entry) => entry.state === state && entry.taxYear === taxYear && entry.status !== "confirmed");
}
