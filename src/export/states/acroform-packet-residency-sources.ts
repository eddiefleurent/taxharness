import {
  type Fields,
  type FormSource,
  fullYearUnless,
  type LineSource,
  type LineSpec,
  partYearWhen,
  state,
} from "../acroform-packet-source-kit.js";
import { RESIDENCY_FORM_SOURCES_EXTRA } from "./acroform-packet-residency-sources-extra.js";
import {
  applyMi1040Fields2026,
  applyOhIt1040Fields2026,
  GA_500_ORIGINAL_SIGNATURE,
  RESIDENCY_MARKERS,
} from "./acroform-packet-state-sources.js";
import { AL_FORM40_FIELDS } from "./al-hi-field-maps.js";
import { MD_505_FIELDS } from "./az-md-pynr-field-maps.js";
import { AZ_140NR_FIELDS, AZ_140PY_FIELDS } from "./az-pynr-field-maps.js";
import { CO_DR0104_FIELDS } from "./co-az-md-in-field-maps.js";
import { DC_D40_FIELDS } from "./id-dc-mt-field-maps.js";
import { GA_500_FIELDS, IL_1040_FIELDS, OH_IT1040_FIELDS, PA_40_FIELDS } from "./il-pa-oh-ga-mi-field-maps.js";
import { KS_K40_FIELDS } from "./ks-k40-fields.js";
import { MI_1040_FIELDS } from "./mi-year-amounts.js";
import { MO_MO1040_FIELDS } from "./mo-field-map.js";
import { MT_FORM2_FIELDS } from "./mt-form2-field-map.js";
import { IN_IT40PNR_FIELDS, KY_740NP_FIELDS, NE_1040N_FIELDS } from "./ne-ky-in-field-maps.js";
import { NJ_1040_DIGIT_BOXES } from "./nj-1040-digit-boxes.js";
import { NY_IT203_FIELDS } from "./ny-field-maps.js";
import { AL_40NR_FIELDS, LA_IT540B_FIELDS, OK_511NR_FIELDS } from "./pynr-al-la-ok-field-maps.js";
import { DE_200_02_CHECKBOXES, DE_200_02_FIELDS } from "./pynr-de-field-map.js";
import { HI_N15_FIELDS, ID_43_CHECKBOXES, ID_43_FIELDS } from "./pynr-hi-id-field-maps.js";
import { IA_126_FIELDS, KS_S_PARTB_FIELDS, MO_NRI_FIELDS } from "./pynr-ia-ks-mo-field-maps.js";
import { MI_SCHNR_FIELDS } from "./pynr-mi-dc-field-maps.js";
import { MT_FORM2_SCH2_FIELDS, NE_1040N_SCH3_FIELDS } from "./pynr-mt-ne-field-maps.js";
import { GA_500_SCH3_FIELDS, ga500Sch3FieldsForYear, OH_ITNRC_FIELDS } from "./pynr-oh-ga-mi-dc-field-maps.js";
import { OR_40N_FIELDS, OR_40P_FIELDS } from "./pynr-or-field-maps.js";
import { CO_DR0104PN_FIELDS } from "./pynr-pa-co-or-field-maps.js";
import { MN_M1NR_FIELDS, UT_TC40B_FIELDS, WI_1NPR_FIELDS } from "./pynr-wi-mn-ut-field-maps.js";
import { CA_540NR_FIELDS } from "./state-field-maps.js";
import { IL_SCHEDULE_NR_FIELDS, MA_FORM1_NRPY_FIELDS, NJ_1040NR_FIELDS } from "./state-pynr-field-maps.js";
import { IA_1040_FIELDS, UT_TC40_FIELDS } from "./ut-ia-ks-field-maps.js";
import { VA_760PY_FIELDS, VA_763_FIELDS } from "./va-pynr-field-maps.js";

export { RESIDENCY_MARKERS };

function partYear<T extends Fields>(
  code: string,
  key: keyof typeof RESIDENCY_MARKERS,
  fields: T,
  lines: ReadonlyArray<LineSpec<T>>,
  signature: readonly string[] = [],
): FormSource {
  return state(code, key, fields, lines, { residency: partYearWhen(RESIDENCY_MARKERS[key]), signature });
}

function custom(code: string, key: string, lines: readonly LineSource[], signature: readonly string[]): FormSource {
  return { key, form: "State", state: code, copies: "main", lines, signature };
}

function cents<T extends Fields>(fields: T, lines: ReadonlyArray<readonly [string, keyof T, keyof T]>): LineSource[] {
  return lines.map(([line, dollars, fraction]) => ({ line, field: fields[dollars], addends: [fields[fraction]], read: "cents" }));
}

const digits = (line: string, boxes: readonly string[]): LineSource => ({
  line,
  field: boxes[0] ?? "",
  addends: boxes.slice(1),
  read: "digits",
});

const IA_PAIR_FIELDS = {
  iaTaxable: IA_1040_FIELDS.iaTaxable,
  iaTaxableCents: `${IA_1040_FIELDS.iaTaxable} (cents)`,
  iaTax: IA_1040_FIELDS.iaTax,
  iaTaxCents: `${IA_1040_FIELDS.iaTax} (cents)`,
  balanceAfterCredits: IA_1040_FIELDS.balanceAfterCredits,
  balanceAfterCreditsCents: `${IA_1040_FIELDS.balanceAfterCredits} (cents)`,
};

const GA_PART_YEAR_FIELDS = {
  totalAgi: GA_500_SCH3_FIELDS.agiA,
  georgiaAgi: GA_500_SCH3_FIELDS.agiC,
  deductions: GA_500_SCH3_FIELDS.proratedTotal,
  proratedDeductions: GA_500_SCH3_FIELDS.taxableIncome,
  taxableIncome: GA_500_SCH3_FIELDS.incomeBeforeNol,
  tax: GA_500_FIELDS.tax,
};

const GA_500_SCH3_2026 = ga500Sch3FieldsForYear(2026);

const GA_PART_YEAR_2026_FIELDS = {
  totalAgi: GA_500_SCH3_2026.agiA,
  georgiaAgi: GA_500_SCH3_2026.agiC,
  deductions: GA_500_SCH3_2026.proratedTotal,
  proratedDeductions: GA_500_SCH3_2026.taxableIncome,
  taxableIncome: GA_500_SCH3_2026.incomeBeforeNol,
  tax: GA_500_FIELDS.tax,
};

const GA_PART_YEAR_LINES: ReadonlyArray<LineSpec<Record<keyof typeof GA_PART_YEAR_FIELDS, string>>> = [
  ["Sch 3 8A", "totalAgi"],
  ["Sch 3 8C", "georgiaAgi"],
  ["Sch 3 10", "deductions"],
  ["Sch 3 12", "proratedDeductions"],
  ["Sch 3 13", "taxableIncome"],
  ["16", "tax"],
];

const GA_PART_YEAR_2026_SOURCE = partYear("GA", "ga_500", GA_PART_YEAR_2026_FIELDS, GA_PART_YEAR_LINES, [
  ...Object.values(GA_500_FIELDS),
  ...Object.values(GA_500_SCH3_2026),
  ...GA_500_ORIGINAL_SIGNATURE,
]);

export const RESIDENCY_FORM_SOURCES: readonly FormSource[] = [
  custom(
    "NJ",
    "nj_1040",
    [digits("29", NJ_1040_DIGIT_BOXES.grossIncome), digits("42", NJ_1040_DIGIT_BOXES.taxableIncome)],
    Object.values(NJ_1040_DIGIT_BOXES).flat(),
  ),
  custom(
    "NJ",
    "nj_1040nr",
    cents(NJ_1040NR_FIELDS, [
      ["29 A", "grossAllDollars", "grossAllCents"],
      ["29 B", "grossNjDollars", "grossNjCents"],
      ["39", "taxableDollars", "taxableCents"],
      ["40", "taxWorldwideDollars", "taxWorldwideCents"],
      ["42", "njTaxDollars", "njTaxCents"],
    ]),
    Object.values(NJ_1040NR_FIELDS),
  ),
  {
    ...custom(
      "IA",
      "ia_1040",
      cents(IA_PAIR_FIELDS, [
        ["3", "iaTaxable", "iaTaxableCents"],
        ["4", "iaTax", "iaTaxCents"],
      ]),
      Object.values(IA_1040_FIELDS),
    ),
    residency: fullYearUnless(RESIDENCY_MARKERS.ia_1040),
  },
  {
    ...custom(
      "IA",
      "ia_1040",
      cents(IA_PAIR_FIELDS, [
        ["Base", "iaTaxable", "iaTaxableCents"],
        ["Full", "balanceAfterCredits", "balanceAfterCreditsCents"],
      ]),
      Object.values(IA_1040_FIELDS),
    ),
    residency: partYearWhen(RESIDENCY_MARKERS.ia_1040),
  },
  custom(
    "IA",
    "ia_126",
    cents({ iaGross: IA_126_FIELDS.iaGrossIncome, iaGrossCents: `${IA_126_FIELDS.iaGrossIncome} (cents)` }, [
      ["Ratio", "iaGross", "iaGrossCents"],
    ]),
    Object.values(IA_126_FIELDS),
  ),
  state("CA", "ca_540nr", CA_540NR_FIELDS, [
    ["19", "totalTaxableIncome"],
    ["35", "caTaxableIncome"],
    ["74", "totalTax"],
  ]),
  state("NY", "ny_it203", NY_IT203_FIELDS, [
    ["31", "federalAgi"],
    ["31 NY", "nysAgi"],
    ["37", "taxableIncome"],
    ["46", "totalNysTax"],
  ]),
  state("VA", "va_760py", VA_760PY_FIELDS, [
    ["10", "vagi"],
    ["12", "standardDeduction"],
    ["13", "proratedExemptions"],
    ["16", "taxableIncome"],
    ["18", "tax"],
  ]),
  state("VA", "va_763", VA_763_FIELDS, [
    ["15", "residentTaxable"],
    ["17", "taxableIncome"],
    ["18", "tax"],
  ]),
  state("MA", "ma_form1_nrpy", MA_FORM1_NRPY_FIELDS, [
    ["14f", "totalIncome"],
    ["14d", "sourceIncome"],
    ["22", "exemption"],
    ["25", "taxableIncome"],
    ["26", "taxPartB"],
  ]),
  partYear("IL", "il_1040", IL_1040_FIELDS, [["IL 13", "incomeTax"]]),
  state("IL", "il_schedule_nr", IL_SCHEDULE_NR_FIELDS, [
    ["NR 46", "ilBaseIncome"],
    ["NR 47", "totalBaseIncome"],
    ["NR 49", "totalExemption"],
    ["NR 50", "proratedExemption"],
    ["NR 51", "ilNetIncome"],
  ]),
  partYear("PA", "pa_40", PA_40_FIELDS, [
    ["NRH", "adjustedTaxable"],
    ["12", "taxLiability"],
  ]),
  partYear("OH", "oh_it1040", OH_IT1040_FIELDS, [
    ["IT 1040 5", "taxableIncome"],
    ["IT 1040 8c", "taxBeforeCredits"],
    ["IT 1040 9", "taxAfterCredits"],
  ]),
  state("OH", "oh_itnrc", OH_ITNRC_FIELDS, [
    ["NRC 14", "ohioSourceAgi"],
    ["NRC 15", "totalOhioAgi"],
    ["NRC 16", "nonOhioPortion"],
    ["NRC 20", "nonresidentCredit"],
  ]),
  partYear("GA", "ga_500", GA_PART_YEAR_FIELDS, GA_PART_YEAR_LINES, [
    ...Object.values(GA_500_FIELDS),
    ...Object.values(GA_500_SCH3_FIELDS),
    ...GA_500_ORIGINAL_SIGNATURE,
  ]),
  partYear("MI", "mi_1040", MI_1040_FIELDS, [
    ["NR 18", "taxableIncome"],
    ["20", "tax"],
  ]),
  state("MI", "mi_schnr", MI_SCHNR_FIELDS, [
    ["NR 14A", "michiganIncome"],
    ["NR 14B", "totalIncome"],
    ["NR 15", "allowanceFull"],
    ["NR 16", "allowanceProrated"],
  ]),
  partYear("CO", "co_dr0104", CO_DR0104_FIELDS, [["PN 12", "taxableIncome"]]),
  state("CO", "co_dr0104pn", CO_DR0104PN_FIELDS, [
    ["PN 32", "agiFederal"],
    ["PN 33", "agiColorado"],
    ["PN 35", "taxWorldwide"],
    ["PN 36", "apportionedTax"],
  ]),
  state("AZ", "az_140py", AZ_140PY_FIELDS, [
    ["26", "azGrossIncome26"],
    ["34", "deduction53"],
    ["55", "taxableIncome55"],
    ["56", "tax56"],
  ]),
  state("AZ", "az_140nr", AZ_140NR_FIELDS, [
    ["26", "azGrossIncome26"],
    ["34", "deduction53"],
    ["55", "taxableIncome55"],
    ["56", "tax56"],
  ]),
  state("MD", "md_505", MD_505_FIELDS, [
    ["505NR 3", "agiFederal17"],
    ["505NR 8", "agiMaryland17"],
    ["505NR 10a", "deductionAmount26"],
    ["505NR 13", "taxableIncome31"],
    ["505NR 16", "tax32a"],
  ]),
  state("IN", "in_it40pnr", IN_IT40PNR_FIELDS, [
    ["Sch A 37B", "indianaIncome"],
    ["Sch D 4", "exemptions"],
    ["7", "adjustedGrossIncome"],
    ["8", "stateTax"],
  ]),
  state("WI", "wi_form1npr", WI_1NPR_FIELDS, [
    ["33", "largerIncome"],
    ["Base", "taxableIncome"],
    ["Gross", "tax"],
    ["Ratio", "wiIncome"],
    ["Apportioned", "proratedTax"],
  ]),
  state("MN", "mn_m1nr", MN_M1NR_FIELDS, [
    ["M1NR 26", "worldwideAgi"],
    ["M1NR 28", "mnAgi"],
    ["M1NR 32", "apportionedTax"],
  ]),
  partYear("UT", "ut_tc40", UT_TC40_FIELDS, [["Base", "taxableIncome"]]),
  state("UT", "ut_tc40b", UT_TC40B_FIELDS, [["Full", "line40"]]),
  state("KY", "ky_740np", KY_740NP_FIELDS, [
    ["9", "kyAgi9"],
    ["10", "standardDeduction10"],
    ["11", "taxableIncome13"],
    ["12", "grossTax14"],
  ]),
  state("OR", "or_40p", OR_40P_FIELDS, [
    ["34F", "incomeAfterSubtractionsFederal"],
    ["43", "taxableIncome"],
    ["44", "taxWorldwide"],
    ["45", "taxApportioned"],
    ["55", "taxMinusStandard"],
  ]),
  state("OR", "or_40n", OR_40N_FIELDS, [
    ["34F", "incomeAfterSubtractionsFederal"],
    ["34S", "incomeAfterSubtractionsOregon"],
    ["42", "deductionsTimesPercentage"],
    ["45", "taxableIncome"],
    ["46", "tax"],
    ["56", "taxMinusStandard"],
  ]),
  partYear("DC", "dc_d40", DC_D40_FIELDS, [
    ["Line 8", "dcAgi"],
    ["Deductions", "deduction"],
    ["Taxable", "taxableIncome"],
    ["Tax", "tax"],
  ]),
  partYear("KS", "ks_k40", KS_K40_FIELDS, [
    ["Base", "taxableIncome"],
    ["Full", "tax"],
    ["Tax", "totalIncomeTax"],
  ]),
  state("KS", "ks_s_partb", KS_S_PARTB_FIELDS, [["Ratio", "b1KsSource"]]),
  partYear("MO", "mo_1040", MO_MO1040_FIELDS, [
    ["Base", "taxableY"],
    ["Full", "taxY"],
    ["Tax", "totalTax"],
  ]),
  state("MO", "mo_nri", MO_NRI_FIELDS, [["Ratio", "moIncomeY"]]),
  partYear("AL", "al_40", AL_FORM40_FIELDS, [
    ["AL Income", "alAgi"],
    ["Taxable", "taxableIncome"],
    ["Tax", "totalTaxLiability"],
  ]),
  state("AL", "al_40nr", AL_40NR_FIELDS, [
    ["AL Income", "alAgi12c"],
    ["Taxable", "taxableIncome18"],
    ["Tax", "netTaxDue20"],
  ]),
  state("LA", "la_it540b", LA_IT540B_FIELDS, [
    ["1", "laAgi"],
    ["3", "standardDeduction"],
    ["4", "taxableIncome"],
    ["5", "totalTax"],
  ]),
  state("OK", "ok_511nr", OK_511NR_FIELDS, [
    ["Base", "taxableIncome13"],
    ["Full", "taxBase16"],
    ["Ratio", "okSourceIncomeB6"],
    ["Tax", "balance23"],
  ]),
  state(
    "ID",
    "id_43",
    ID_43_FIELDS,
    [
      ["1", "fedAgi28A"],
      ["2", "taxableIncome41"],
      ["3", "tax42"],
    ],
    { signature: Object.values(ID_43_FIELDS).filter((name) => !ID_43_CHECKBOXES.includes(name)) },
  ),
  state("HI", "hi_n15", HI_N15_FIELDS, [
    ["35B", "agiColB"],
    ["43", "taxableIncome43"],
    ["Tax", "balance53"],
  ]),
  partYear("NE", "ne_1040n", NE_1040N_FIELDS, [
    ["Base", "taxableIncome"],
    ["Tax", "taxAfterCredits"],
  ]),
  state("NE", "ne_1040n_sch3", NE_1040N_SCH3_FIELDS, [
    ["Ratio", "neSourceIncome1"],
    ["Full", "taxAfterPersonal8"],
  ]),
  partYear(
    "MT",
    "mt_form2",
    { taxableIncome: MT_FORM2_FIELDS.taxableIncome, sch2TotalMtTax25: MT_FORM2_SCH2_FIELDS.sch2TotalMtTax25 },
    [
      ["Base", "taxableIncome"],
      ["Tax", "sch2TotalMtTax25"],
    ],
    [
      ...Object.values(MT_FORM2_FIELDS),
      ...Object.values(MT_FORM2_SCH2_FIELDS).filter(
        (name) => name !== MT_FORM2_SCH2_FIELDS.filingStatusCheckbox && name !== MT_FORM2_SCH2_FIELDS.residencyStatusCheckbox,
      ),
    ],
  ),
  state(
    "DE",
    "de_200_02",
    DE_200_02_FIELDS,
    [
      ["1", "deSourceAgi30a"],
      ["28", "taxLiability43"],
    ],
    { signature: Object.values(DE_200_02_FIELDS).filter((name) => !DE_200_02_CHECKBOXES.includes(name)) },
  ),
  ...RESIDENCY_FORM_SOURCES_EXTRA,
];

export function residencyFormSourcesForYear(taxYear: number): readonly FormSource[] {
  if (taxYear < 2026) return RESIDENCY_FORM_SOURCES;
  return RESIDENCY_FORM_SOURCES.map((entry) =>
    entry.key === "ga_500" ? GA_PART_YEAR_2026_SOURCE : applyOhIt1040Fields2026(taxYear === 2026 ? applyMi1040Fields2026(entry) : entry),
  );
}
