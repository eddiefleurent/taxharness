import { PDFDocument } from "pdf-lib";
import type { OfficialIrsFormKey } from "../../src/export/acroform-filler.js";
import type { AmendmentStateTemplateKey, OfficialStateTemplateKey } from "../../src/export/acroform-manifest.js";
import { mapForm1040Fields, mapForm8949Sheets, mapScheduleBFields, mapScheduleDFields } from "../../src/export/federal/irs-field-maps.js";
import type { FormFieldValues } from "../../src/export/field-format.js";
import { AL_FORM40_CHECKBOXES, AL_FORM40_FIELDS, HI_N11_CHECKBOXES, HI_N11_FIELDS } from "../../src/export/states/al-hi-field-maps.js";
import { AZ_140NR_FIELDS, AZ_140PY_FIELDS, MD_505_FIELDS } from "../../src/export/states/az-md-pynr-field-maps.js";
import { CA_540_S_FIELDS } from "../../src/export/states/ca-schedule-s-field-map.js";
import { AZ_140_FIELDS, CO_DR0104_FIELDS, IN_IT40_FIELDS } from "../../src/export/states/co-az-md-in-field-maps.js";
import { DE_PIT_RES_FIELDS, VT_IN111_FIELDS } from "../../src/export/states/de-vt-field-maps.js";
import { DC_D40_FIELDS, ID_40_FIELDS, MT_FORM2_FIELDS } from "../../src/export/states/id-dc-mt-field-maps.js";
import {
  GA_500_FIELDS,
  IL_1040_FIELDS,
  MI_1040_FIELDS,
  OH_IT1040_FIELDS,
  PA_40_FIELDS,
} from "../../src/export/states/il-pa-oh-ga-mi-field-maps.js";
import { KY_740_FIELDS, LA_IT540_FIELDS, OR_40_FIELDS } from "../../src/export/states/la-ky-or-field-maps.js";
import { MD_502_FIELDS } from "../../src/export/states/md-502-field-map.js";
import { ME_1040ME_FIELDS } from "../../src/export/states/me-mo-field-maps.js";
import { MO_MO1040_FIELDS } from "../../src/export/states/mo-field-map.js";
import { MS_80105_FIELDS } from "../../src/export/states/ms-field-map.js";
import { ND_ND1_FIELDS, RI_RI1040_FIELDS } from "../../src/export/states/nd-ri-field-maps.js";
import { IN_IT40PNR_FIELDS, KY_740NP_FIELDS, NE_1040N_FIELDS } from "../../src/export/states/ne-ky-in-field-maps.js";
import { NY_IT112R_FIELDS } from "../../src/export/states/ny-it112r-field-map.js";
import { NY_IT201_STATE_LINE_FIELDS, NY_IT203_STATE_LINE_FIELDS } from "../../src/export/states/ny-state-line-fields.js";
import { OK_511_FIELDS } from "../../src/export/states/ok-sc-wv-field-maps.js";
import { DC_D40B_FIELDS, MI_SCHNR_FIELDS } from "../../src/export/states/pynr-mi-dc-field-maps.js";
import { OH_ITNRC_FIELDS } from "../../src/export/states/pynr-oh-ga-mi-dc-field-maps.js";
import { CO_DR0104PN_FIELDS, PA_NRH_FIELDS } from "../../src/export/states/pynr-pa-co-or-field-maps.js";
import { MN_M1NR_FIELDS, UT_TC40B_FIELDS, WI_1NPR_FIELDS } from "../../src/export/states/pynr-wi-mn-ut-field-maps.js";
import {
  CA_540_FIELDS,
  CA_540_TAX_METHOD,
  CA_540NR_FIELDS,
  MA_FORM1_FIELDS,
  NC_D400_FIELDS,
  NC_SCHEDULE_PN_FIELDS,
  NJ_1040_DIGIT_BOXES,
  NY_IT201_FIELDS,
  NY_IT203_FIELDS,
  VA_760_FIELDS,
} from "../../src/export/states/state-field-maps.js";
import {
  IL_SCHEDULE_NR_FIELDS,
  MA_FORM1_NRPY_FIELDS,
  NJ_1040NR_FIELDS,
  VA_760PY_FIELDS,
  VA_763_FIELDS,
} from "../../src/export/states/state-pynr-field-maps.js";
import { AR_AR1000F_FIELDS } from "../../src/export/states/ut-ar-field-maps.js";
import { IA_1040_FIELDS, KS_K40_FIELDS, UT_TC40_FIELDS } from "../../src/export/states/ut-ia-ks-field-maps.js";
import { MN_M1_FIELDS, WI_FORM1_FIELDS } from "../../src/export/states/wi-mn-field-maps.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { VALID_INPUT } from "./hardening-harness.js";

const cachedTemplates = new Map<string, Promise<Uint8Array>>();
const validResult = calculateReturn(VALID_INPUT);
const defaultMaps: Partial<Record<OfficialIrsFormKey, FormFieldValues>> = {
  f1040: mapForm1040Fields(VALID_INPUT, validResult),
  f1040sb: mapScheduleBFields(VALID_INPUT, validResult),
  f1040sd: mapScheduleDFields(VALID_INPUT, validResult),
  f8949: mapForm8949Sheets(VALID_INPUT, validResult).sheets[0]?.part1?.fields,
};

export async function defaultSyntheticTemplate(key: OfficialIrsFormKey): Promise<Uint8Array | undefined> {
  const existing = cachedTemplates.get(key);
  if (existing) return existing;
  const created = (async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage();
    if (key !== "f1040sb") doc.addPage();
    const form = doc.getForm();
    const values = defaultMaps[key];
    if (values) {
      for (const name of Object.keys(values.text)) form.createTextField(name).addToPage(page);
      for (const name of Object.keys(values.checkboxes)) form.createCheckBox(name).addToPage(page);
    }
    return doc.save();
  })();
  cachedTemplates.set(key, created);
  return created;
}

const checkboxFieldNames = (fields: object): string[] =>
  Object.entries(fields)
    .filter(([k]) => k.endsWith("Checkbox"))
    .map(([, v]) => v as string);
const ME_CHECKBOX_FIELDS = checkboxFieldNames(ME_1040ME_FIELDS);
const MO_CHECKBOX_FIELDS = checkboxFieldNames(MO_MO1040_FIELDS);
const stateTextFields: Record<OfficialStateTemplateKey, string[]> = {
  nc_d400: Object.values(NC_D400_FIELDS),
  nc_d400_pn: Object.values(NC_SCHEDULE_PN_FIELDS).filter(
    (name) => name !== NC_SCHEDULE_PN_FIELDS.partYearBox && name !== NC_SCHEDULE_PN_FIELDS.nonresidentBox,
  ),
  ca_540: Object.values(CA_540_FIELDS),
  ca_540_s: Object.values(CA_540_S_FIELDS),
  ca_540nr: Object.values(CA_540NR_FIELDS),
  ny_it201: Object.values({ ...NY_IT201_FIELDS, ...NY_IT201_STATE_LINE_FIELDS }),
  ny_it112r: Object.values(NY_IT112R_FIELDS),
  ny_it203: Object.values({ ...NY_IT203_FIELDS, ...NY_IT203_STATE_LINE_FIELDS }),
  nj_1040: [...new Set(Object.values(NJ_1040_DIGIT_BOXES).flat())],
  nj_1040nr: Object.values(NJ_1040NR_FIELDS),
  va_760: Object.values(VA_760_FIELDS),
  va_760py: Object.values(VA_760PY_FIELDS),
  va_763: Object.values(VA_763_FIELDS),
  ma_form1: Object.values(MA_FORM1_FIELDS),
  ma_form1_nrpy: Object.values(MA_FORM1_NRPY_FIELDS),
  il_1040: Object.values(IL_1040_FIELDS),
  il_schedule_nr: Object.values(IL_SCHEDULE_NR_FIELDS),
  pa_40: Object.values(PA_40_FIELDS).filter((name) => !checkboxFieldNames(PA_40_FIELDS).includes(name)),
  oh_it1040: Object.values(OH_IT1040_FIELDS),
  ga_500: Object.values(GA_500_FIELDS),
  mi_1040: Object.values(MI_1040_FIELDS).filter(
    (name) =>
      name !== MI_1040_FIELDS.singleCheckbox &&
      name !== MI_1040_FIELDS.jointCheckbox &&
      name !== MI_1040_FIELDS.separateCheckbox &&
      name !== MI_1040_FIELDS.residentCheckbox &&
      name !== MI_1040_FIELDS.nonresidentCheckbox &&
      name !== MI_1040_FIELDS.partYearCheckbox &&
      name !== MI_1040_FIELDS.dependentCheckbox,
  ),
  co_dr0104: Object.values(CO_DR0104_FIELDS),
  az_140: Object.values(AZ_140_FIELDS).filter((name) => name !== AZ_140_FIELDS.charitableCheckbox),
  md_502: Object.values(MD_502_FIELDS),
  in_it40: Object.values(IN_IT40_FIELDS),
  wi_form1: Object.values(WI_FORM1_FIELDS),
  mn_m1: Object.values(MN_M1_FIELDS),
  ut_tc40: Object.values(UT_TC40_FIELDS),
  ia_1040: Object.values(IA_1040_FIELDS).flatMap((name) =>
    name === IA_1040_FIELDS.personalCount || name === IA_1040_FIELDS.seniorBlindCount || name === IA_1040_FIELDS.dependentCount
      ? [name]
      : [name, `${name} (cents)`],
  ),
  ks_k40: KS_K40_TEXT_FIELDS,
  la_it540: Object.values(LA_IT540_FIELDS).filter(
    (name) =>
      name !== LA_IT540_FIELDS.scheduleECheckbox &&
      name !== LA_IT540_FIELDS.age65PrimaryCheckbox &&
      name !== LA_IT540_FIELDS.age65SpouseCheckbox,
  ),
  ky_740: Object.values(KY_740_FIELDS),
  or_40: Object.values(OR_40_FIELDS).filter((name) => !checkboxFieldNames(OR_40_FIELDS).includes(name)),
  ar_ar1000f: Object.values(AR_AR1000F_FIELDS),
  id_40: Object.values(ID_40_FIELDS).filter(
    (name) =>
      name !== ID_40_FIELDS.singleCheckbox &&
      name !== ID_40_FIELDS.jointCheckbox &&
      name !== ID_40_FIELDS.separateCheckbox &&
      name !== ID_40_FIELDS.headCheckbox &&
      name !== ID_40_FIELDS.qssCheckbox &&
      name !== ID_40_FIELDS.age65YouCheckbox &&
      name !== ID_40_FIELDS.age65SpouseCheckbox &&
      name !== ID_40_FIELDS.blindYouCheckbox &&
      name !== ID_40_FIELDS.blindSpouseCheckbox,
  ),
  dc_d40: [...Object.values(DC_D40_FIELDS), "PY_Month_1", "PY_Month_2"],
  mt_form2: [...Object.values(MT_FORM2_FIELDS), ...MT_FORM2_SCH2_TEXT_FIELDS],
  md_505: Object.values(MD_505_FIELDS),
  az_140py: Object.values(AZ_140PY_FIELDS).filter((name) => name !== AZ_140PY_FIELDS.charitableCheckbox54C),
  az_140nr: Object.values(AZ_140NR_FIELDS).filter((name) => name !== AZ_140NR_FIELDS.charitableCheckbox54C),
  ne_1040n: Object.values(NE_1040N_FIELDS),
  ky_740np: Object.values(KY_740NP_FIELDS),
  in_it40pnr: Object.values(IN_IT40PNR_FIELDS).filter((name) => name !== IN_IT40PNR_FIELDS.marriedFilingSeparately),
  wi_form1npr: Object.values(WI_1NPR_FIELDS).filter(
    (name) => name !== WI_1NPR_FIELDS.seniorYouCheckbox && name !== WI_1NPR_FIELDS.seniorSpouseCheckbox,
  ),
  mn_m1nr: Object.values(MN_M1NR_FIELDS),
  ut_tc40b: Object.values(UT_TC40B_FIELDS),
  de_pit_res: Object.values(DE_PIT_RES_FIELDS).filter(
    (name) => name !== DE_PIT_RES_FIELDS.age60SelfCheckbox && name !== DE_PIT_RES_FIELDS.age60SpouseCheckbox,
  ),
  vt_in111: Object.values(VT_IN111_FIELDS).filter((name) => name !== VT_IN111_FIELDS.noUseTaxCheckbox),
  ms_80105: Object.values(MS_80105_FIELDS).filter(
    (name) =>
      name !== MS_80105_FIELDS.taxpayerOver65Checkbox &&
      name !== MS_80105_FIELDS.taxpayerBlindCheckbox &&
      name !== MS_80105_FIELDS.spouseOver65Checkbox &&
      name !== MS_80105_FIELDS.spouseBlindCheckbox,
  ),
  al_40: [...Object.values(AL_FORM40_FIELDS).filter((name) => !AL_FORM40_CHECKBOXES.includes(name)), "PRTYRBEGDATE", "PRTYRENDDTE"],
  hi_n11: Object.values(HI_N11_FIELDS).filter((name) => !HI_N11_CHECKBOXES.includes(name)),
  nd_nd1: Object.values(ND_ND1_FIELDS).filter(
    (name) =>
      name !== ND_ND1_FIELDS.singleCheckbox &&
      name !== ND_ND1_FIELDS.jointCheckbox &&
      name !== ND_ND1_FIELDS.separateCheckbox &&
      name !== ND_ND1_FIELDS.headCheckbox &&
      name !== ND_ND1_FIELDS.qssCheckbox,
  ),
  ok_511: Object.values(OK_511_FIELDS).filter(
    (name) =>
      name !== OK_511_FIELDS.useTaxCertifyCheckbox &&
      name !== OK_511_FIELDS.age65PrimaryCheckbox &&
      name !== OK_511_FIELDS.age65SpouseCheckbox,
  ),
  ri_ri1040: [
    ...Object.values(RI_RI1040_FIELDS)
      .filter(
        (name) =>
          name !== RI_RI1040_FIELDS.singleCheckbox &&
          name !== RI_RI1040_FIELDS.jointCheckbox &&
          name !== RI_RI1040_FIELDS.separateCheckbox &&
          name !== RI_RI1040_FIELDS.headCheckbox &&
          name !== RI_RI1040_FIELDS.qssCheckbox &&
          name !== RI_RI1040_FIELDS.useTaxCertifyCheckbox &&
          name !== RI_RI1040_FIELDS.yourselfCheckbox &&
          name !== RI_RI1040_FIELDS.spouseCheckbox &&
          name !== RI_RI1040_FIELDS.exemptionCount &&
          name !== RI_RI1040_FIELDS.summaryLine3 &&
          name !== RI_RI1040_FIELDS.summaryLine4a &&
          name !== RI_RI1040_FIELDS.summaryLine4b &&
          name !== RI_RI1040_FIELDS.summaryLine4c &&
          name !== RI_RI1040_FIELDS.summaryLine5 &&
          name !== RI_RI1040_FIELDS.scheduleWTotal &&
          name !== RI_RI1040_FIELDS.scheduleWTotalCents &&
          name !== RI_RI1040_FIELDS.totalTax13b &&
          name !== RI_RI1040_FIELDS.totalTax13bCents &&
          name !== RI_RI1040_FIELDS.sch2Ratio26 &&
          name !== RI_RI1040_FIELDS.sch2StateAbbrev28,
      )
      .flatMap((name) => {
        const index = name.lastIndexOf("[0]");
        return [name, `${name.slice(0, index)}-00[0]`];
      }),
    RI_RI1040_FIELDS.totalTax13b,
    RI_RI1040_FIELDS.totalTax13bCents,
    RI_RI1040_FIELDS.sch2Ratio26,
    RI_RI1040_FIELDS.sch2StateAbbrev28,
    RI_RI1040_FIELDS.exemptionCount,
    RI_RI1040_FIELDS.summaryLine3,
    RI_RI1040_FIELDS.summaryLine4a,
    RI_RI1040_FIELDS.summaryLine4b,
    RI_RI1040_FIELDS.summaryLine4c,
    RI_RI1040_FIELDS.summaryLine5,
    RI_RI1040_FIELDS.scheduleWTotal,
    RI_RI1040_FIELDS.scheduleWTotalCents,
  ],
  me_1040me: Object.values(ME_1040ME_FIELDS).filter((name) => !ME_CHECKBOX_FIELDS.includes(name)),
  mo_1040: Object.values(MO_MO1040_FIELDS).filter((name) => !MO_CHECKBOX_FIELDS.includes(name)),
  pa_nrh: Object.values(PA_NRH_FIELDS),
  co_dr0104pn: Object.values(CO_DR0104PN_FIELDS),
  or_40p: OR_40P_TEXT_FIELDS,
  or_40n: OR_40N_TEXT_FIELDS,
  oh_itnrc: Object.values(OH_ITNRC_FIELDS),
  mi_schnr: Object.values(MI_SCHNR_FIELDS).filter((name) => !name.includes("Check Box")),
  dc_d40b: Object.values(DC_D40B_FIELDS),
  ...PYNR_STATE_TEXT_FIELDS,
};

const stateTextFieldMap = new Map<string, readonly string[]>(Object.entries(stateTextFields));

export async function defaultSyntheticStateTemplate(
  key: OfficialStateTemplateKey | AmendmentStateTemplateKey,
): Promise<Uint8Array | undefined> {
  const fields = stateTextFieldMap.get(key);
  if (!fields) return undefined;
  const cacheKey = `state:${key}`;
  const existing = cachedTemplates.get(cacheKey);
  if (existing) return existing;
  const created = (async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage();
    doc.addPage();
    const form = doc.getForm();
    for (const name of fields) form.createTextField(name).addToPage(page);
    if (key === "nc_d400_pn") {
      form.createCheckBox(NC_SCHEDULE_PN_FIELDS.partYearBox).addToPage(page);
      form.createCheckBox(NC_SCHEDULE_PN_FIELDS.nonresidentBox).addToPage(page);
    }
    if (key === "il_1040") {
      for (const name of ["over_65_you", "over_65_spouse", "blind_you", "blind", "dependent_you", "dependent_status"]) {
        form.createCheckBox(name).addToPage(page);
      }
    }
    if (key === "wi_form1") {
      for (const name of ["you", "spouse"]) form.createCheckBox(name).addToPage(page);
    }
    if (key === "wi_form1npr") {
      for (const name of [WI_1NPR_FIELDS.seniorYouCheckbox, WI_1NPR_FIELDS.seniorSpouseCheckbox]) form.createCheckBox(name).addToPage(page);
    }
    if (key === "id_40") {
      for (const name of [
        ID_40_FIELDS.singleCheckbox,
        ID_40_FIELDS.jointCheckbox,
        ID_40_FIELDS.separateCheckbox,
        ID_40_FIELDS.headCheckbox,
        ID_40_FIELDS.qssCheckbox,
        ID_40_FIELDS.age65YouCheckbox,
        ID_40_FIELDS.age65SpouseCheckbox,
        ID_40_FIELDS.blindYouCheckbox,
        ID_40_FIELDS.blindSpouseCheckbox,
      ]) {
        form.createCheckBox(name).addToPage(page);
      }
    }
    if (key === "mn_m1") {
      for (const name of [
        "checkifsingle",
        "checkifmarriedfilingjoint",
        "checkifmarriedfilingseparately",
        "checkifheadofhousehold",
        "checkifqualifyingwidower",
      ]) {
        form.createCheckBox(name).addToPage(page);
      }
    }
    if (key === "mn_m1nr") {
      for (const name of ["Fullyear Nonresident of MN", "PartyearMNResidentFrom"]) {
        form.createCheckBox(name).addToPage(page);
      }
    }
    if (key === "ia_1040") {
      for (const name of ["Check if - over 65", "Check if - spouse over 65", "Check if - blind", "Check if - Spouse is blind"]) {
        form.createCheckBox(name).addToPage(page);
      }
    }
    if (key === "ks_k40") {
      for (const name of [
        KS_K40_FIELDS.jointCheckbox,
        KS_K40_FIELDS.separateCheckbox,
        KS_K40_FIELDS.singleStatusCheckbox,
        KS_K40_FIELDS.jointStatusCheckbox,
        KS_K40_FIELDS.separateStatusCheckbox,
        KS_K40_FIELDS.hohStatusCheckbox,
        KS_K40_FIELDS.residentCheckbox,
        "2 if a negative check this field",
        "1 if a negative check this field",
        "3 if a negative check this field",
      ]) {
        form.createCheckBox(name).addToPage(page);
      }
    }
    if (key === "mi_1040") {
      for (const name of [
        MI_1040_FIELDS.singleCheckbox,
        MI_1040_FIELDS.jointCheckbox,
        MI_1040_FIELDS.separateCheckbox,
        MI_1040_FIELDS.residentCheckbox,
        MI_1040_FIELDS.nonresidentCheckbox,
        MI_1040_FIELDS.partYearCheckbox,
        MI_1040_FIELDS.dependentCheckbox,
      ]) {
        form.createCheckBox(name).addToPage(page);
      }
    }
    if (key === "az_140") {
      form.createCheckBox(AZ_140_FIELDS.charitableCheckbox).addToPage(page);
    }
    if (key === "az_140py") {
      form.createCheckBox(AZ_140PY_FIELDS.charitableCheckbox54C).addToPage(page);
    }
    if (key === "az_140nr") {
      form.createCheckBox(AZ_140NR_FIELDS.charitableCheckbox54C).addToPage(page);
    }
    if (key === "la_it540") {
      for (const name of [LA_IT540_FIELDS.scheduleECheckbox, LA_IT540_FIELDS.age65PrimaryCheckbox, LA_IT540_FIELDS.age65SpouseCheckbox]) {
        form.createCheckBox(name).addToPage(page);
      }
    }
    if (key === "de_pit_res") {
      for (const name of [DE_PIT_RES_FIELDS.age60SelfCheckbox, DE_PIT_RES_FIELDS.age60SpouseCheckbox])
        form.createCheckBox(name).addToPage(page);
    }
    if (key === "vt_in111") {
      form.createCheckBox(VT_IN111_FIELDS.noUseTaxCheckbox).addToPage(page);
    }
    if (key === "ms_80105") {
      for (const name of [
        MS_80105_FIELDS.taxpayerOver65Checkbox,
        MS_80105_FIELDS.taxpayerBlindCheckbox,
        MS_80105_FIELDS.spouseOver65Checkbox,
        MS_80105_FIELDS.spouseBlindCheckbox,
      ]) {
        form.createCheckBox(name).addToPage(page);
      }
    }
    const extraCheckboxes: Partial<Record<OfficialStateTemplateKey | AmendmentStateTemplateKey, readonly string[]>> = {
      ca_540: Object.values(CA_540_TAX_METHOD),
      pa_40: [PA_40_FIELDS.rentsLossCheckbox],
      nd_nd1: checkboxFieldNames(ND_ND1_FIELDS),
      ok_511: checkboxFieldNames(OK_511_FIELDS),
      ri_ri1040: checkboxFieldNames(RI_RI1040_FIELDS),
      al_40: AL_FORM40_CHECKBOXES,
      hi_n11: HI_N11_CHECKBOXES,
      me_1040me: ME_CHECKBOX_FIELDS,
      mo_1040: MO_CHECKBOX_FIELDS,
      or_40: checkboxFieldNames(OR_40_FIELDS),
    };
    for (const name of extraCheckboxes[key] ?? []) form.createCheckBox(name).addToPage(page);
    for (const name of extraStateCheckboxNames(key)) form.createCheckBox(name).addToPage(page);
    if (key === "or_40p" || key === "or_40n") addOrPyNrCheckboxes(form, page, key);
    return doc.save();
  })();
  cachedTemplates.set(cacheKey, created);
  return created;
}

import { extraStateCheckboxNames } from "./state-harness-checkboxes.js";
import {
  addOrPyNrCheckboxes,
  KS_K40_TEXT_FIELDS,
  MT_FORM2_SCH2_TEXT_FIELDS,
  OR_40N_TEXT_FIELDS,
  OR_40P_TEXT_FIELDS,
  PYNR_STATE_TEXT_FIELDS,
} from "./state-harness-extra.js";
