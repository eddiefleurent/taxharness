import { IN_IT40PNR_FIELDS } from "../../src/export/states/ne-ky-in-field-maps.js";
import { AL_40NR_FIELDS, LA_IT540B_FIELDS, OK_511NR_FIELDS } from "../../src/export/states/pynr-al-la-ok-field-maps.js";
import { MS_80205_CHECKBOXES } from "../../src/export/states/pynr-ar-ms-field-maps.js";
import { DE_200_02_CHECKBOXES } from "../../src/export/states/pynr-de-field-map.js";
import { ID_43_CHECKBOXES } from "../../src/export/states/pynr-hi-id-field-maps.js";
import { IA_126_FIELDS, MO_NRI_FIELDS } from "../../src/export/states/pynr-ia-ks-mo-field-maps.js";
import { ND_1NR_CHECKBOXES } from "../../src/export/states/pynr-me-vt-nd-field-maps.js";
import { MI_SCHNR_FIELDS } from "../../src/export/states/pynr-mi-dc-field-maps.js";
import { MT_FORM2_SCH2_FIELDS } from "../../src/export/states/pynr-mt-ne-field-maps.js";
import { RI_1040NR_CHECKBOXES } from "../../src/export/states/pynr-ri-field-map.js";

export function extraStateCheckboxNames(key: string): string[] {
  if (key === "dc_d40") return ["PART_YR_TOTAL"];
  if (key === "mi_schnr") return [MI_SCHNR_FIELDS.nonresidentCheckbox, MI_SCHNR_FIELDS.partYearCheckbox];
  if (key === "al_40") return ["CHKFULLYRRES", "CHKPRTYRRES"];
  if (key === "ks_k40") return ["residency status - nonresident", "residency status - part-year resident"];
  if (key === "mo_nri") {
    return [
      MO_NRI_FIELDS.nonresidentCheckbox,
      MO_NRI_FIELDS.partYearCheckbox,
      MO_NRI_FIELDS.spouseNonresidentCheckbox,
      MO_NRI_FIELDS.spousePartYearCheckbox,
    ];
  }
  if (key === "al_40nr") {
    return [
      AL_40NR_FIELDS.singleCheckbox,
      AL_40NR_FIELDS.mfjCheckbox,
      AL_40NR_FIELDS.mfsCheckbox,
      AL_40NR_FIELDS.hofCheckbox,
      AL_40NR_FIELDS.itemizedCheckbox,
      AL_40NR_FIELDS.standardCheckbox,
    ];
  }
  if (key === "la_it540b") {
    return [
      LA_IT540B_FIELDS.age65PrimaryCheckbox,
      LA_IT540B_FIELDS.age65SpouseCheckbox,
      LA_IT540B_FIELDS.partYearCheckbox,
      LA_IT540B_FIELDS.nonresidentCheckbox,
    ];
  }
  if (key === "ok_511nr") {
    return [
      OK_511NR_FIELDS.filingStatusCheckbox,
      OK_511NR_FIELDS.residencyStatusCheckbox,
      OK_511NR_FIELDS.age65PrimaryCheckbox,
      OK_511NR_FIELDS.age65SpouseCheckbox,
    ];
  }
  if (key === "ia_126") return [IA_126_FIELDS.residencyStatus, IA_126_FIELDS.spouseResidencyStatus];
  if (key === "id_43") return [...ID_43_CHECKBOXES];
  if (key === "de_200_02") return [...DE_200_02_CHECKBOXES];
  if (key === "mt_form2") return [MT_FORM2_SCH2_FIELDS.filingStatusCheckbox, MT_FORM2_SCH2_FIELDS.residencyStatusCheckbox];
  if (key === "nd_1nr") return [...ND_1NR_CHECKBOXES];
  if (key === "ms_80205") return [...MS_80205_CHECKBOXES];
  if (key === "ri_1040nr") return [...RI_1040NR_CHECKBOXES];
  if (key === "in_it40pnr") return [IN_IT40PNR_FIELDS.marriedFilingSeparately];
  return [];
}
