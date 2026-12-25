import type { EngineWarning, EngineWarningCode } from "../core/engine-warning.js";
import type { StateCode, TaxYear } from "../core/schemas.js";

export type ProvisionalParamStatus = "confirmed" | "provisional" | "carried_over";

export type Provisional2026WarningCode = Extract<
  EngineWarningCode,
  | "AR_ADDITIONAL_CREDIT_2026_ESTIMATE"
  | "AR_LOW_INCOME_TABLE_2026_ESTIMATE"
  | "AR_TAX_TABLES_2026_ESTIMATE"
  | "CA_CALEITC_YCTC_2026_ESTIMATE"
  | "DC_STANDARD_DEDUCTION_2026_ESTIMATE"
  | "ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE"
  | "MD_CDCC_AGI_CAP_2026_ESTIMATE"
  | "NY_IT214_2026_ESTIMATE"
  | "NY_STAR_CREDIT_2026_ESTIMATE"
  | "OR_KIDS_CREDIT_2026_ESTIMATE"
  | "OR_MULTNOMAH_PFA_2026_RATE_REVIEW"
  | "OR_TAX_TABLES_2026_ESTIMATE"
  | "OR_WFHDC_2026_ESTIMATE"
>;

export interface ProvisionalParamEntry {
  readonly code: EngineWarningCode;
  readonly state: "AR" | "CA" | "DC" | "ID" | "MD" | "NY" | "OR";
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
    status: "carried_over",
    message:
      "The 2026 Arkansas additional qualified personal tax credit phaseout ($26,500-$27,600) uses 2025 limits. Verify indexed 2026 thresholds on Form AR1000F.",
  },
  AR_LOW_INCOME_TABLE_2026_ESTIMATE: {
    code: "AR_LOW_INCOME_TABLE_2026_ESTIMATE",
    state: "AR",
    taxYear: 2026,
    parameter: "AR_LOW_INCOME_TABLES",
    status: "carried_over",
    message: "The 2026 Arkansas low-income tax estimate uses the 2025 table. Verify the indexed amounts on the 2026 return.",
  },
  AR_TAX_TABLES_2026_ESTIMATE: {
    code: "AR_TAX_TABLES_2026_ESTIMATE",
    state: "AR",
    taxYear: 2026,
    parameter: "SCHEDULES[2026] / STANDARD_DEDUCTION_DOLLARS[2026]",
    status: "provisional",
    message:
      "The 2026 Arkansas Form AR1000F brackets and $2,470 standard deduction are derived from 2026 DFA withholding formulas and are provisional pending final 2026 Form AR1000F tables.",
  },
  CA_CALEITC_YCTC_2026_ESTIMATE: {
    code: "CA_CALEITC_YCTC_2026_ESTIMATE",
    state: "CA",
    taxYear: 2026,
    parameter: "CA_YEARS[2026].calEitcOfficialTable / YCTC phaseout",
    status: "provisional",
    message:
      "The 2026 California CalEITC and Young Child Tax Credit use continuous statutory approximations pending publication of the official 2026 FTB 3514 $50-band table and YCTC phaseout rate.",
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
    status: "carried_over",
    message:
      "The 2026 Maryland child and dependent care credit AGI cap uses 2025 limits ($112,100 single / $174,300 MFJ). Verify indexed 2026 Form 502CR limits before filing.",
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
  NY_STAR_CREDIT_2026_ESTIMATE: {
    code: "NY_STAR_CREDIT_2026_ESTIMATE",
    state: "NY",
    taxYear: 2026,
    parameter: "nyStarCreditCents",
    status: "provisional",
    message:
      "The New York STAR credit amount entered is not a supported 2026 Form IT-201 entry: tax.ny.gov says a STAR credit received needs no income tax return reporting (only itemizers reduce real estate taxes paid), Form IT-119 is not on its current forms list, and 2026 IT-201 instructions are unpublished. Confirm with NYS before claiming it on IT-201-ATT other refundable credits.",
  },
  OR_KIDS_CREDIT_2026_ESTIMATE: {
    code: "OR_KIDS_CREDIT_2026_ESTIMATE",
    state: "OR",
    taxYear: 2026,
    parameter: "OR_KIDS_CREDIT_PARAMS",
    status: "provisional",
    message:
      "The 2026 Oregon Kids Credit parameters ($1,050 per child, $27,250-$32,250 phaseout) reflect 2026 Form OR-40 Instructions Draft 3 and remain provisional pending the final 2026 booklet.",
    sourceCitation: "https://secure.dor.state.or.us/Services/draftforms/api/document/7872/download",
    publicationTitle: "Oregon DOR: 2026 Form OR-40 Instructions Draft 3 (150-101-040-1 Rev. 09-11-26)",
    verifiedDate: "2026-12-21",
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
    status: "provisional",
    message:
      "The 2026 Oregon Form OR-40 brackets, standard deduction, federal tax subtraction cap, and exemption credit are provisional estimates pending final 2026 Oregon DOR tables.",
  },
  OR_WFHDC_2026_ESTIMATE: {
    code: "OR_WFHDC_2026_ESTIMATE",
    state: "OR",
    taxYear: 2026,
    parameter: "OR_WFHDC_UNIT_DOLLARS",
    status: "carried_over",
    message:
      "The 2026 Oregon Working Family Household and Dependent Care (WFHDC) credit estimate uses carried-over 2025 income unit tables. Verify indexed 2026 Schedule OR-WFHDC tables.",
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
