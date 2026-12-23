import type { PDFForm, PDFPage } from "pdf-lib";
import { AL_40NR_FIELDS, LA_IT540B_FIELDS, OK_511NR_FIELDS } from "../../src/export/states/pynr-al-la-ok-field-maps.js";
import { AR_AR1000NR_FIELDS, MS_80205_CHECKBOXES, MS_80205_FIELDS } from "../../src/export/states/pynr-ar-ms-field-maps.js";
import { DE_200_02_CHECKBOXES, DE_200_02_FIELDS } from "../../src/export/states/pynr-de-field-map.js";
import { HI_N15_FIELDS, ID_43_CHECKBOXES, ID_43_FIELDS } from "../../src/export/states/pynr-hi-id-field-maps.js";
import { IA_126_FIELDS, KS_S_PARTB_FIELDS, MO_NRI_FIELDS } from "../../src/export/states/pynr-ia-ks-mo-field-maps.js";
import {
  ME_1040ME_NR_FIELDS,
  ND_1NR_CHECKBOXES,
  ND_1NR_FIELDS,
  VT_IN113_FIELDS,
} from "../../src/export/states/pynr-me-vt-nd-field-maps.js";
import { MT_FORM2_SCH2_FIELDS, NE_1040N_SCH3_FIELDS } from "../../src/export/states/pynr-mt-ne-field-maps.js";
import { OR_40N_FIELDS, OR_40P_FIELDS } from "../../src/export/states/pynr-or-field-maps.js";
import { ri1040nrTextFieldNames } from "../../src/export/states/pynr-ri-field-map.js";
import { KS_K40_FIELDS } from "../../src/export/states/ut-ia-ks-field-maps.js";

const orCheckboxNames = (fields: Record<string, string>): string[] =>
  Object.entries(fields)
    .filter(([key]) => key.endsWith("Checkbox"))
    .map(([, name]) => name);

export const OR_40P_TEXT_FIELDS = Object.values(OR_40P_FIELDS).filter((name) => !orCheckboxNames(OR_40P_FIELDS).includes(name));
export const OR_40N_TEXT_FIELDS = Object.values(OR_40N_FIELDS).filter((name) => !orCheckboxNames(OR_40N_FIELDS).includes(name));
export const KS_K40_TEXT_FIELDS = [
  ...Object.values(KS_K40_FIELDS).filter((name) => !orCheckboxNames(KS_K40_FIELDS).includes(name)),
  "9 nonresident percentage, from sch s line b23 or if 100% enter 100.0000",
  "10 nonresident tax, multiply line 8 by line 9",
];

export const PYNR_STATE_TEXT_FIELDS = {
  mo_nri: Object.values(MO_NRI_FIELDS).filter((name) => !orCheckboxNames(MO_NRI_FIELDS).includes(name)),
  al_40nr: Object.values(AL_40NR_FIELDS).filter((name) => !orCheckboxNames(AL_40NR_FIELDS).includes(name)),
  la_it540b: Object.values(LA_IT540B_FIELDS).filter((name) => !orCheckboxNames(LA_IT540B_FIELDS).includes(name)),
  ok_511nr: Object.values(OK_511NR_FIELDS).filter((name) => !orCheckboxNames(OK_511NR_FIELDS).includes(name)),
  ia_126: Object.values(IA_126_FIELDS)
    .filter((name) => name !== IA_126_FIELDS.residencyStatus && name !== IA_126_FIELDS.spouseResidencyStatus)
    .flatMap((name) =>
      name === IA_126_FIELDS.partYearStart ||
      name === IA_126_FIELDS.partYearEnd ||
      name === IA_126_FIELDS.iaIncomePct ||
      name === IA_126_FIELDS.creditPct
        ? [name]
        : [name, `${name} (cents)`],
    ),
  ks_s_partb: Object.values(KS_S_PARTB_FIELDS),
  id_43: Object.values(ID_43_FIELDS).filter((name) => !ID_43_CHECKBOXES.includes(name)),
  hi_n15: Object.values(HI_N15_FIELDS),
  ne_1040n_sch3: Object.values(NE_1040N_SCH3_FIELDS),
  de_200_02: Object.values(DE_200_02_FIELDS).filter((name) => !DE_200_02_CHECKBOXES.includes(name)),
  ar_ar1000nr: Object.values(AR_AR1000NR_FIELDS),
  me_1040me_nr: Object.values(ME_1040ME_NR_FIELDS),
  vt_in113: Object.values(VT_IN113_FIELDS),
  nd_1nr: Object.values(ND_1NR_FIELDS).filter((name) => !ND_1NR_CHECKBOXES.includes(name)),
  ms_80205: Object.values(MS_80205_FIELDS).filter((name) => !MS_80205_CHECKBOXES.includes(name)),
  ri_1040nr: ri1040nrTextFieldNames(),
};

export const MT_FORM2_SCH2_TEXT_FIELDS = Object.values(MT_FORM2_SCH2_FIELDS).filter(
  (name) => name !== MT_FORM2_SCH2_FIELDS.filingStatusCheckbox && name !== MT_FORM2_SCH2_FIELDS.residencyStatusCheckbox,
);

export function addOrPyNrCheckboxes(form: PDFForm, page: PDFPage, key: string): void {
  const fields = key === "or_40p" ? OR_40P_FIELDS : OR_40N_FIELDS;
  for (const name of orCheckboxNames(fields)) form.createCheckBox(name).addToPage(page);
}
