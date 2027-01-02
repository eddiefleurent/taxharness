import { sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { BaseOfficialStateTemplateKey } from "../acroform-manifest.js";
import { AL_FORM40_FIELDS, HI_N11_FIELDS } from "./al-hi-field-maps.js";
import { AZ_140_FIELDS, IN_IT40_FIELDS } from "./co-az-md-in-field-maps.js";
import { DC_D40_FIELDS, ID_40_FIELDS } from "./id-dc-mt-field-maps.js";
import { GA_500_FIELDS, IL_1040_FIELDS, MI_1040_FIELDS, OH_IT1040_FIELDS } from "./il-pa-oh-ga-mi-field-maps.js";
import { KS_K40_FIELDS } from "./ks-k40-fields.js";
import { KY_740_FIELDS, LA_IT540_FIELDS } from "./la-ky-or-field-maps.js";
import { MD_502_FIELDS } from "./md-502-field-map.js";
import { ME_1040ME_FIELDS } from "./me-mo-field-maps.js";
import { MO_MO1040_FIELDS } from "./mo-field-map.js";
import { MS_80105_FIELDS } from "./ms-field-map.js";
import { MT_FORM2_FIELDS } from "./mt-form2-field-map.js";
import { NE_1040N_FIELDS } from "./ne-ky-in-field-maps.js";
import { NY_IT201_FIELDS } from "./ny-field-maps.js";
import { OK_511_FIELDS } from "./ok-sc-wv-field-maps.js";
import { OR_40_FIELDS } from "./or-field-map.js";
import { muniAddbackCentsOf, ptetAddbackCentsOf, stateLineCents } from "./state-field-map-kit.js";
import { VA_760_FIELDS } from "./state-field-maps.js";
import type { StateArithmeticReconcileCheck, StateFieldRef } from "./state-pdf-plan.js";
import { UT_TC40_FIELDS } from "./ut-tc40-fields.js";
import { MN_M1_FIELDS, WI_FORM1_FIELDS } from "./wi-mn-field-maps.js";

export const isFullYearState = (_i: TaxReturnInputDraft, _s: StateReturnResult, _r: TaxCalculationResult, res?: StateResidency): boolean =>
  !res || res.residency === "full_year";

const addCheck = (
  label: string,
  base: string,
  add: string,
  total: string,
  when: StateArithmeticReconcileCheck["when"] = isFullYearState,
): StateArithmeticReconcileCheck => ({ label, add: [base, add], equals: total, toleranceCents: 100, when });

const subCheck = (
  label: string,
  add: readonly StateFieldRef[],
  subtract: readonly StateFieldRef[],
  equals: StateFieldRef,
  when: StateArithmeticReconcileCheck["when"] = isFullYearState,
  clampMinZero = false,
): StateArithmeticReconcileCheck => ({ label, add, subtract, equals, clampMinZero, toleranceCents: 100, when });

const nonNeg = (
  label: string,
  field: StateFieldRef,
  when: StateArithmeticReconcileCheck["when"] = isFullYearState,
): StateArithmeticReconcileCheck => ({ label, add: [field], minCents: 0, when });

const muniMin = (
  label: string,
  field: StateFieldRef,
  when: StateArithmeticReconcileCheck["when"] = isFullYearState,
): StateArithmeticReconcileCheck => ({
  label,
  add: [field],
  minCents: (_i, s) => muniAddbackCentsOf(s),
  toleranceCents: 100,
  when: (i, s, r, res) => Boolean(when?.(i, s, r, res)) && muniAddbackCentsOf(s) > 0,
});

export const STATE_ADDITIONS_CHECKS: Partial<Record<BaseOfficialStateTemplateKey, readonly StateArithmeticReconcileCheck[]>> = {
  al_40: [
    {
      label: "al_total_income",
      add: [AL_FORM40_FIELDS.wagesIncome, AL_FORM40_FIELDS.interestDividendIncome, AL_FORM40_FIELDS.otherIncome],
      equals: AL_FORM40_FIELDS.totalIncome,
      toleranceCents: 100,
      when: isFullYearState,
    },
    subCheck("al_agi", [AL_FORM40_FIELDS.totalIncome], [AL_FORM40_FIELDS.totalAdjustments], AL_FORM40_FIELDS.alAgi),
    nonNeg("al_subtractions", AL_FORM40_FIELDS.totalAdjustments),
    muniMin("al_muni_add", AL_FORM40_FIELDS.interestDividendIncome),
  ],
  az_140: [
    addCheck("az_additions_subtotal", AZ_140_FIELDS.federalAgi, AZ_140_FIELDS.otherAdditions, AZ_140_FIELDS.subtotalAdditions),
    subCheck(
      "az_after_subtractions",
      [AZ_140_FIELDS.subtotalAdditions],
      [AZ_140_FIELDS.ltcgSubtraction, AZ_140_FIELDS.usObligations, AZ_140_FIELDS.socialSecurity],
      AZ_140_FIELDS.afterSubtractions,
      isFullYearState,
      true,
    ),
    muniMin("az_muni_add", AZ_140_FIELDS.otherAdditions),
  ],
  dc_d40: [
    {
      label: "dc_additions",
      add: [DC_D40_FIELDS.federalAgi, DC_D40_FIELDS.additionsFranchise, DC_D40_FIELDS.additionsOther],
      equals: DC_D40_FIELDS.additionsTotal,
      toleranceCents: 100,
      when: () => true,
    },
    subCheck("dc_agi", [DC_D40_FIELDS.additionsTotal], [DC_D40_FIELDS.subtractionsTotal], DC_D40_FIELDS.dcAgi, () => true, true),
    nonNeg("dc_subtractions", DC_D40_FIELDS.subtractionsTotal, () => true),
    {
      label: "dc_ptet_add",
      add: [DC_D40_FIELDS.additionsOther],
      minCents: (_i, s) => ptetAddbackCentsOf(s),
      toleranceCents: 100,
      when: (_i, s) => ptetAddbackCentsOf(s) > 0,
    },
  ],
  ga_500: [addCheck("ga_agi", GA_500_FIELDS.federalAgi, GA_500_FIELDS.adjustments, GA_500_FIELDS.gaAgi)],
  hi_n11: [
    {
      label: "hi_total_additions",
      add: [HI_N11_FIELDS.additionsWages, HI_N11_FIELDS.additionsBonds, HI_N11_FIELDS.additionsOther],
      equals: HI_N11_FIELDS.totalAdditions,
      toleranceCents: 100,
      when: isFullYearState,
    },
    addCheck("hi_additions", HI_N11_FIELDS.federalAgi, HI_N11_FIELDS.totalAdditions, HI_N11_FIELDS.line12),
    subCheck("hi_agi", [HI_N11_FIELDS.line12], [HI_N11_FIELDS.totalSubtractions], HI_N11_FIELDS.hiAgi),
    nonNeg("hi_total_subtractions", HI_N11_FIELDS.totalSubtractions),
    nonNeg("hi_other_subtractions", HI_N11_FIELDS.otherSubtractions),
    muniMin("hi_muni_add", HI_N11_FIELDS.additionsBonds),
  ],
  id_40: [
    addCheck("id_additions", ID_40_FIELDS.federalAgi, ID_40_FIELDS.additions, ID_40_FIELDS.totalIncome),
    subCheck(
      "id_adjusted_income",
      [ID_40_FIELDS.totalIncome],
      [ID_40_FIELDS.subtractions],
      ID_40_FIELDS.adjustedIncome,
      isFullYearState,
      true,
    ),
    nonNeg("id_subtractions", ID_40_FIELDS.subtractions),
    muniMin("id_muni_add", ID_40_FIELDS.additions),
  ],
  il_1040: [
    addCheck("il_additions", IL_1040_FIELDS.federalAgi, IL_1040_FIELDS.additions, IL_1040_FIELDS.totalIncome),
    subCheck(
      "il_base_income",
      [IL_1040_FIELDS.totalIncome],
      [IL_1040_FIELDS.totalSubtractions],
      IL_1040_FIELDS.baseIncome,
      isFullYearState,
      true,
    ),
    nonNeg("il_subtractions", IL_1040_FIELDS.totalSubtractions),
  ],
  in_it40: [addCheck("in_additions", IN_IT40_FIELDS.federalAgi, IN_IT40_FIELDS.additions, IN_IT40_FIELDS.totalIncome)],
  ks_k40: [
    addCheck("ks_agi", KS_K40_FIELDS.fedAgi, KS_K40_FIELDS.modifications, KS_K40_FIELDS.ksAgi),
    subCheck("ks_taxable", [KS_K40_FIELDS.ksAgi], [KS_K40_FIELDS.totalDeductions], KS_K40_FIELDS.taxableIncome, isFullYearState, true),
  ],
  ky_740: [
    addCheck("ky_additions", KY_740_FIELDS.line5, KY_740_FIELDS.line6, KY_740_FIELDS.line7),
    subCheck("ky_agi", [KY_740_FIELDS.line7], [KY_740_FIELDS.line8], KY_740_FIELDS.line9, isFullYearState, true),
    nonNeg("ky_subtractions", KY_740_FIELDS.line8),
    muniMin("ky_muni_add", KY_740_FIELDS.line6),
  ],
  la_it540: [muniMin("la_muni_add", LA_IT540_FIELDS.schedEOtherAdd1)],
  md_502: [addCheck("md_additions", MD_502_FIELDS.federalAgi, MD_502_FIELDS.additionsTotal, MD_502_FIELDS.additionsAndAgi)],
  me_1040me: [
    subCheck(
      "me_agi",
      [ME_1040ME_FIELDS.federalAgi, ME_1040ME_FIELDS.additions],
      [ME_1040ME_FIELDS.subtractions],
      ME_1040ME_FIELDS.maineAgi,
      () => true,
      true,
    ),
    nonNeg("me_subtractions", ME_1040ME_FIELDS.subtractions, () => true),
    muniMin("me_muni_add", ME_1040ME_FIELDS.additions),
  ],
  mi_1040: [
    addCheck("mi_additions", MI_1040_FIELDS.federalAgi, MI_1040_FIELDS.additions, MI_1040_FIELDS.totalIncome),
    subCheck(
      "mi_income_subject",
      [MI_1040_FIELDS.totalIncome],
      [MI_1040_FIELDS.subtractions],
      MI_1040_FIELDS.incomeSubjectToTax,
      isFullYearState,
      true,
    ),
    nonNeg("mi_subtractions", MI_1040_FIELDS.subtractions),
    muniMin("mi_muni_add", MI_1040_FIELDS.additions),
  ],
  mn_m1: [addCheck("mn_additions", MN_M1_FIELDS.fedAgi, MN_M1_FIELDS.additions, MN_M1_FIELDS.afterAdditions)],
  mo_1040: [
    addCheck("mo_additions", MO_MO1040_FIELDS.federalAgiY, MO_MO1040_FIELDS.additionsY, MO_MO1040_FIELDS.totalIncomeY),
    subCheck("mo_agi", [MO_MO1040_FIELDS.totalIncomeY], [MO_MO1040_FIELDS.subtractionsY], MO_MO1040_FIELDS.moAgiY, isFullYearState, true),
    nonNeg("mo_subtractions", MO_MO1040_FIELDS.subtractionsY),
    muniMin("mo_muni_add", MO_MO1040_FIELDS.additionsY),
    {
      label: "mo_fed_tax_total",
      add: [MO_MO1040_FIELDS.fedTaxFromReturn, MO_MO1040_FIELDS.fedOtherTax],
      equals: MO_MO1040_FIELDS.fedTotalTax,
      clampMinZero: true,
      toleranceCents: 0,
    },
  ],
  ms_80105: [
    subCheck(
      "ms_agi",
      [MS_80105_FIELDS.totalIncomeTaxpayer],
      [MS_80105_FIELDS.totalAdjustmentsTaxpayer],
      MS_80105_FIELDS.msAgiPage2Taxpayer,
      isFullYearState,
      true,
    ),
    nonNeg("ms_subtractions", MS_80105_FIELDS.totalAdjustmentsTaxpayer),
    {
      label: "ms_muni_add",
      add: [MS_80105_FIELDS.totalIncomeTaxpayer],
      minCents: (_i, s, r) => sumSafeCents([r.federal.agiCents, muniAddbackCentsOf(s)]),
      toleranceCents: 100,
      when: (i, s, r, res) => isFullYearState(i, s, r, res) && muniAddbackCentsOf(s) > 0,
    },
  ],
  mt_form2: [
    subCheck(
      "mt_taxable",
      [MT_FORM2_FIELDS.startingBase, MT_FORM2_FIELDS.additions],
      [MT_FORM2_FIELDS.subtractions, MT_FORM2_FIELDS.seniorExemption],
      MT_FORM2_FIELDS.taxableIncome,
      isFullYearState,
      true,
    ),
    nonNeg("mt_subtractions", MT_FORM2_FIELDS.subtractions),
    muniMin("mt_muni_add", MT_FORM2_FIELDS.additions),
  ],
  ne_1040n: [
    subCheck(
      "ne_taxable",
      [NE_1040N_FIELDS.incomeBeforeAdjustments, NE_1040N_FIELDS.adjustmentsIncreasing],
      [NE_1040N_FIELDS.adjustmentsDecreasing],
      NE_1040N_FIELDS.taxableIncome,
      isFullYearState,
      true,
    ),
    nonNeg("ne_subtractions", NE_1040N_FIELDS.adjustmentsDecreasing),
    muniMin("ne_muni_add", NE_1040N_FIELDS.adjustmentsIncreasing),
  ],
  ny_it201: [
    {
      label: "ny_additions",
      add: [NY_IT201_FIELDS.federalAgi, NY_IT201_FIELDS.muniBondInterest, NY_IT201_FIELDS.otherAdditions],
      equals: NY_IT201_FIELDS.totalBeforeSubtractions,
      toleranceCents: 100,
      when: isFullYearState,
    },
  ],
  oh_it1040: [
    subCheck(
      "oh_agi",
      [OH_IT1040_FIELDS.federalAgi, OH_IT1040_FIELDS.additions],
      [OH_IT1040_FIELDS.deductions],
      OH_IT1040_FIELDS.ohioAgi,
      isFullYearState,
      true,
    ),
    nonNeg("oh_deductions", OH_IT1040_FIELDS.deductions),
    muniMin("oh_muni_add", OH_IT1040_FIELDS.additions),
  ],
  ok_511: [
    subCheck(
      "ok_after_subtractions",
      [OK_511_FIELDS.federalAgi],
      [OK_511_FIELDS.subtractions],
      OK_511_FIELDS.afterSubtractions,
      isFullYearState,
      true,
    ),
    addCheck("ok_agi", OK_511_FIELDS.afterOutOfState, OK_511_FIELDS.additions, OK_511_FIELDS.oklahomaAgi),
    nonNeg("ok_subtractions", OK_511_FIELDS.subtractions),
    muniMin("ok_muni_add", OK_511_FIELDS.additions),
  ],
  or_40: [
    addCheck("or_additions", OR_40_FIELDS.federalAgi, OR_40_FIELDS.additions, OR_40_FIELDS.incomeAfterAdditions),
    subCheck(
      "or_after_subtractions",
      [OR_40_FIELDS.incomeAfterAdditions],
      [OR_40_FIELDS.totalSubtractions],
      OR_40_FIELDS.incomeAfterSubtractions,
      isFullYearState,
      true,
    ),
    nonNeg("or_subtractions", OR_40_FIELDS.totalSubtractions),
    {
      label: "or_muni_add",
      add: [OR_40_FIELDS.additions],
      minCents: (_i, s) => Math.max(muniAddbackCentsOf(s), stateLineCents(s, "8") ?? 0),
      toleranceCents: 100,
      when: (i, s, r, res) => isFullYearState(i, s, r, res) && Math.max(muniAddbackCentsOf(s), stateLineCents(s, "8") ?? 0) > 0,
    },
  ],
  ut_tc40: [
    addCheck("ut_additions", UT_TC40_FIELDS.fedAgi, UT_TC40_FIELDS.additions, UT_TC40_FIELDS.totalIncome),
    subCheck(
      "ut_taxable",
      [UT_TC40_FIELDS.totalIncome],
      [UT_TC40_FIELDS.stateRefund, UT_TC40_FIELDS.subtractions],
      UT_TC40_FIELDS.taxableIncome,
      isFullYearState,
      true,
    ),
    nonNeg("ut_subtractions", UT_TC40_FIELDS.subtractions),
    muniMin("ut_muni_add", UT_TC40_FIELDS.additions),
  ],
  va_760: [addCheck("va_additions", VA_760_FIELDS.federalAgi, VA_760_FIELDS.additions, VA_760_FIELDS.line3Subtotal)],
  wi_form1: [
    addCheck("wi_additions", WI_FORM1_FIELDS.fedAgi, WI_FORM1_FIELDS.additions, WI_FORM1_FIELDS.afterAdditions),
    subCheck(
      "wi_income",
      [WI_FORM1_FIELDS.afterAdditions],
      [WI_FORM1_FIELDS.subtractions],
      WI_FORM1_FIELDS.wiIncome,
      isFullYearState,
      true,
    ),
    nonNeg("wi_subtractions", WI_FORM1_FIELDS.subtractions),
    muniMin("wi_muni_add", WI_FORM1_FIELDS.additions),
  ],
};

export const STATE_FED_AGI_FIELDS: Partial<Record<BaseOfficialStateTemplateKey, string>> = {
  al_40: AL_FORM40_FIELDS.fedAgiPage2,
  az_140: AZ_140_FIELDS.federalAgi,
  dc_d40: DC_D40_FIELDS.federalAgi,
  hi_n11: HI_N11_FIELDS.federalAgi,
  id_40: ID_40_FIELDS.federalAgi,
  ks_k40: KS_K40_FIELDS.fedAgi,
  ky_740: KY_740_FIELDS.line5,
  la_it540: LA_IT540_FIELDS.federalAgi,
  me_1040me: ME_1040ME_FIELDS.federalAgi,
  mo_1040: MO_MO1040_FIELDS.federalAgiY,
  mt_form2: MT_FORM2_FIELDS.federalAgi,
  ne_1040n: NE_1040N_FIELDS.federalAgi,
  ok_511: OK_511_FIELDS.federalAgi,
  ut_tc40: UT_TC40_FIELDS.fedAgi,
  wi_form1: WI_FORM1_FIELDS.fedAgi,
};
