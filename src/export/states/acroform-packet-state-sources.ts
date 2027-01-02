import { type FormSource, fullYearUnless, type ResidencyMarker, state } from "../acroform-packet-source-kit.js";
import { or40Source } from "./acroform-packet-or-sources.js";
import { AL_FORM40_FIELDS, HI_N11_FIELDS } from "./al-hi-field-maps.js";
import { AZ_140_FIELDS, CO_DR0104_FIELDS, IN_IT40_FIELDS } from "./co-az-md-in-field-maps.js";
import { dePitResFieldsForYear, VT_IN111_FIELDS } from "./de-vt-field-maps.js";
import { DC_D40_FIELDS, ID_40_FIELDS } from "./id-dc-mt-field-maps.js";
import { GA_500_FIELDS, IL_1040_FIELDS, OH_IT1040_FIELDS, PA_40_FIELDS } from "./il-pa-oh-ga-mi-field-maps.js";
import { KS_K40_FIELDS } from "./ks-k40-fields.js";
import { KY_740_FIELDS, LA_IT540_FIELDS } from "./la-ky-or-field-maps.js";
import { MD_502_FIELDS } from "./md-502-field-map.js";
import { ME_1040ME_FIELDS } from "./me-mo-field-maps.js";
import { MI_1040_FIELDS, mi1040FieldForYear } from "./mi-year-amounts.js";
import { MO_MO1040_FIELDS, mo1040FieldForYear, mo1040FieldsForYear } from "./mo-field-map.js";
import { MS_80105_FIELDS } from "./ms-field-map.js";
import { MT_FORM2_FIELDS } from "./mt-form2-field-map.js";
import { NC_D400_FIELDS } from "./nc-field-maps.js";
import { ND_ND1_FIELDS } from "./nd-ri-field-maps.js";
import { ne1040nFieldForYear } from "./ne-1040n-field-names.js";
import { NE_1040N_FIELDS } from "./ne-ky-in-field-maps.js";
import { NY_IT201_FIELDS } from "./ny-field-maps.js";
import { ohScheduleField2026 } from "./oh-schedule-lines.js";
import { ok511FieldsForYear } from "./ok-sc-wv-field-maps.js";
import { DC_D40_PART_YEAR_FIELDS } from "./pynr-mi-dc-field-maps.js";
import { MT_FORM2_SCH2_FIELDS, NE_1040N_SCH3_FIELDS, ne1040nSch3FieldsForYear } from "./pynr-mt-ne-field-maps.js";
import { GA_500_SCH3_FIELDS } from "./pynr-oh-ga-mi-dc-field-maps.js";
import { RI_RI1040_FIELDS } from "./ri-field-map.js";
import { CA_540_FIELDS, MA_FORM1_FIELDS, VA_760_FIELDS } from "./state-field-maps.js";
import { AR_AR1000F_FIELDS } from "./ut-ar-field-maps.js";
import { UT_TC40_FIELDS } from "./ut-ia-ks-field-maps.js";
import { MN_M1_FIELDS, WI_FORM1_FIELDS } from "./wi-mn-field-maps.js";

export const GA_500_ORIGINAL_SIGNATURE = ["L46"] as const;

export const RESIDENCY_MARKERS = {
  il_1040: { companion: "il_schedule_nr" },
  pa_40: { companion: "pa_nrh" },
  oh_it1040: { companion: "oh_itnrc" },
  ga_500: { field: GA_500_SCH3_FIELDS.agiC },
  mi_1040: { companion: "mi_schnr" },
  co_dr0104: { companion: "co_dr0104pn" },
  mn_m1: { companion: "mn_m1nr" },
  ut_tc40: { companion: "ut_tc40b" },
  dc_d40: { checkbox: DC_D40_PART_YEAR_FIELDS.partYearCheckbox },
  ia_1040: { companion: "ia_126" },
  ks_k40: { companion: "ks_s_partb" },
  mo_1040: { companion: "mo_nri" },
  al_40: { checkbox: "CHKPRTYRRES" },
  ne_1040n: { companion: "ne_1040n_sch3" },
  mt_form2: { field: MT_FORM2_SCH2_FIELDS.sch2TotalMtTax25 },
  me_1040me: { companion: "me_1040me_nr" },
  vt_in111: { companion: "vt_in113" },
  nd_nd1: { companion: "nd_1nr" },
} as const satisfies Record<string, ResidencyMarker>;

function ok511Source(taxYear: number): FormSource {
  return state("OK", "ok_511", ok511FieldsForYear(taxYear), [
    ["1", "federalAgi"],
    ["5", "taxableIncome"],
    ["14g", "taxTable"],
  ]);
}

function dePitResSourceForYear(taxYear: number): FormSource {
  return state("DE", "de_pit_res", dePitResFieldsForYear(taxYear), [
    ["1", "delawareAgi"],
    ["21", "taxableIncome"],
  ]);
}

export const STATE_FORM_SOURCES: readonly FormSource[] = [
  state("NC", "nc_d400", NC_D400_FIELDS, [
    ["6", "federalAgi"],
    ["14", "taxableIncome"],
    ["15", "incomeTax"],
  ]),
  state("CA", "ca_540", CA_540_FIELDS, [
    ["13", "federalAgi"],
    ["19", "taxableIncome"],
  ]),
  state("NY", "ny_it201", NY_IT201_FIELDS, [
    ["33", "nyAgi"],
    ["38", "taxableIncomePage3"],
    ["46", "totalNysTax"],
  ]),
  state("VA", "va_760", VA_760_FIELDS, [
    ["1", "federalAgi"],
    ["15", "taxableIncome"],
    ["18", "netTax"],
  ]),
  state("MA", "ma_form1", MA_FORM1_FIELDS, [["1", "taxableIncome"]]),
  state(
    "IL",
    "il_1040",
    IL_1040_FIELDS,
    [
      ["1", "federalAgi"],
      ["11", "netIncome"],
      ["12", "taxOnNetIncome"],
      ["14", "incomeTax"],
    ],
    { residency: fullYearUnless(RESIDENCY_MARKERS.il_1040) },
  ),
  state(
    "PA",
    "pa_40",
    PA_40_FIELDS,
    [
      ["11", "adjustedTaxable"],
      ["12", "taxLiability"],
    ],
    { residency: fullYearUnless(RESIDENCY_MARKERS.pa_40) },
  ),
  state(
    "OH",
    "oh_it1040",
    OH_IT1040_FIELDS,
    [
      ["1", "federalAgi"],
      ["5", "taxableIncome"],
      ["8c", "taxBeforeCredits"],
    ],
    { residency: fullYearUnless(RESIDENCY_MARKERS.oh_it1040) },
  ),
  state(
    "GA",
    "ga_500",
    GA_500_FIELDS,
    [
      ["8", "federalAgi"],
      ["9", "adjustments"],
      ["10", "gaAgi"],
      ["13", "incomeAfterDeduction"],
      ["14", "dependentExemption"],
      ["15c", "taxableIncome"],
      ["16", "tax"],
      ["22", "totalCredits"],
      ["23", "balanceAfterCredits"],
    ],
    { residency: fullYearUnless(RESIDENCY_MARKERS.ga_500), signature: GA_500_ORIGINAL_SIGNATURE },
  ),
  state(
    "MI",
    "mi_1040",
    MI_1040_FIELDS,
    [
      ["1", "federalAgi"],
      ["3", "taxableIncome"],
      ["4", "tax"],
    ],
    { residency: fullYearUnless(RESIDENCY_MARKERS.mi_1040) },
  ),
  state(
    "CO",
    "co_dr0104",
    CO_DR0104_FIELDS,
    [
      ["1", "federalTaxableIncome"],
      ["3", "taxableIncome"],
    ],
    { residency: fullYearUnless(RESIDENCY_MARKERS.co_dr0104) },
  ),
  state("AZ", "az_140", AZ_140_FIELDS, [
    ["1", "federalAgi"],
    ["3", "taxableIncome"],
    ["4", "tax"],
  ]),
  state("MD", "md_502", MD_502_FIELDS, [
    ["16", "mdAgi"],
    ["20", "taxableIncome"],
    ["21", "bracketTax"],
  ]),
  state("IN", "in_it40", IN_IT40_FIELDS, [
    ["1", "federalAgi"],
    ["3", "taxableIncome"],
    ["4", "stateTax"],
  ]),
  state("WI", "wi_form1", WI_FORM1_FIELDS, [
    ["1", "fedAgi"],
    ["11", "taxableIncome"],
    ["12", "tax"],
    ["22", "netTax"],
    ["27", "totalTax"],
  ]),
  state(
    "MN",
    "mn_m1",
    MN_M1_FIELDS,
    [
      ["1", "fedAgi"],
      ["9", "taxableIncome"],
      ["10", "tax"],
    ],
    { residency: fullYearUnless(RESIDENCY_MARKERS.mn_m1) },
  ),
  state(
    "UT",
    "ut_tc40",
    UT_TC40_FIELDS,
    [
      ["1", "fedAgi"],
      ["3", "taxableIncome"],
      ["5", "taxAfterCredit"],
    ],
    { residency: fullYearUnless(RESIDENCY_MARKERS.ut_tc40) },
  ),
  state(
    "KS",
    "ks_k40",
    KS_K40_FIELDS,
    [
      ["1", "fedAgi"],
      ["5", "taxableIncome"],
      ["6", "tax"],
    ],
    { residency: fullYearUnless(RESIDENCY_MARKERS.ks_k40) },
  ),
  state("LA", "la_it540", LA_IT540_FIELDS, [
    ["1", "federalAgi"],
    ["4", "taxableIncome"],
    ["5", "tax"],
  ]),
  state("KY", "ky_740", KY_740_FIELDS, [
    ["1", "line5"],
    ["3", "line11"],
    ["4", "line12"],
  ]),
  state(
    "NE",
    "ne_1040n",
    NE_1040N_FIELDS,
    [
      ["1", "federalAgi"],
      ["6", "taxableIncome"],
      ["7", "taxBeforeCredits"],
    ],
    { residency: fullYearUnless(RESIDENCY_MARKERS.ne_1040n) },
  ),
  or40Source(2025),
  state("AR", "ar_ar1000f", AR_AR1000F_FIELDS, [
    ["5", "taxableIncome28"],
    ["6", "tax29"],
    ["8", "netTax38"],
  ]),
  state("ID", "id_40", ID_40_FIELDS, [
    ["1", "federalAgi"],
    ["3", "taxableIncome"],
    ["4", "tax"],
  ]),
  state(
    "DC",
    "dc_d40",
    DC_D40_FIELDS,
    [
      ["1", "dcAgi"],
      ["3", "taxableIncome"],
      ["4", "tax"],
    ],
    { residency: fullYearUnless(RESIDENCY_MARKERS.dc_d40) },
  ),
  state("MT", "mt_form2", MT_FORM2_FIELDS, [["TI", "taxableIncome"]], { residency: fullYearUnless(RESIDENCY_MARKERS.mt_form2) }),
  dePitResSourceForYear(2025),
  state("VT", "vt_in111", VT_IN111_FIELDS, [["7", "taxableIncome"]], { residency: fullYearUnless(RESIDENCY_MARKERS.vt_in111) }),
  state("MS", "ms_80105", MS_80105_FIELDS, [
    ["5", "taxableTaxpayer", "taxableSpouse"],
    ["6", "taxBeforeCredits"],
  ]),
  state(
    "ND",
    "nd_nd1",
    ND_ND1_FIELDS,
    [
      ["TI", "ndTaxableIncome"],
      ["Tax", "taxLine20"],
    ],
    { residency: fullYearUnless(RESIDENCY_MARKERS.nd_nd1) },
  ),
  state("RI", "ri_ri1040", RI_RI1040_FIELDS, [
    ["1", "federalAgi"],
    ["7", "taxableIncome"],
    ["8", "incomeTax"],
  ]),
  state(
    "AL",
    "al_40",
    AL_FORM40_FIELDS,
    [
      ["6", "taxableIncome"],
      ["10", "alAgi"],
    ],
    { residency: fullYearUnless(RESIDENCY_MARKERS.al_40) },
  ),
  state("HI", "hi_n11", HI_N11_FIELDS, [
    ["AGI", "federalAgi"],
    ["TI", "taxableIncome"],
  ]),
  state(
    "ME",
    "me_1040me",
    ME_1040ME_FIELDS,
    [
      ["1", "federalAgi"],
      ["4", "taxableIncome"],
      ["5", "incomeTax"],
    ],
    { residency: fullYearUnless(RESIDENCY_MARKERS.me_1040me) },
  ),
  state(
    "MO",
    "mo_1040",
    MO_MO1040_FIELDS,
    [
      ["1", "federalAgiY", "federalAgiS"],
      ["6", "taxableY", "taxableS"],
      ["7", "taxY", "taxS"],
    ],
    { residency: fullYearUnless(RESIDENCY_MARKERS.mo_1040) },
  ),
  ok511Source(2025),
];

export function applyStateFields2026(entry: FormSource, taxYear: number): FormSource {
  if (entry.key === "oh_it1040") return { ...entry, signature: entry.signature.map(ohScheduleField2026) };
  if (taxYear !== 2026) return entry;
  if (entry.key === "ne_1040n") return { ...entry, signature: entry.signature.map((field) => ne1040nFieldForYear(field, taxYear)) };
  if (entry.key === "ne_1040n_sch3") {
    const field = ne1040nSch3FieldsForYear(taxYear).ratioNumeratorA;
    return { ...entry, signature: entry.signature.map((name) => (name === NE_1040N_SCH3_FIELDS.ratioNumeratorA ? field : name)) };
  }
  return entry;
}

export function applyMo1040FieldsForYear(entry: FormSource, taxYear: number): FormSource {
  if (entry.key !== "mo_1040" || taxYear !== 2026) return entry;
  const rename = (field: string) => mo1040FieldForYear(field, taxYear);
  return {
    ...entry,
    signature: Object.values(mo1040FieldsForYear(taxYear)),
    lines: entry.lines.map((line) => ({ ...line, field: rename(line.field), addends: line.addends.map(rename) })),
  };
}

export function applyMi1040Fields2026(entry: FormSource): FormSource {
  if (entry.key !== "mi_1040") return entry;
  const rename = (field: string) => mi1040FieldForYear(field, 2026);
  return {
    ...entry,
    signature: entry.signature.map(rename),
    lines: entry.lines.map((line) => ({ ...line, field: rename(line.field), addends: line.addends.map(rename) })),
  };
}

export function stateFormSourcesForYear(taxYear: number): readonly FormSource[] {
  if (taxYear < 2026) return STATE_FORM_SOURCES;
  return STATE_FORM_SOURCES.map((entry) => {
    if (entry.key === "ok_511") return ok511Source(taxYear);
    if (entry.key === "or_40") return or40Source(taxYear);
    if (entry.key === "de_pit_res") return dePitResSourceForYear(taxYear);
    const renamed = applyStateFields2026(taxYear === 2026 ? applyMi1040Fields2026(entry) : entry, taxYear);
    return applyMo1040FieldsForYear(renamed, taxYear);
  });
}
