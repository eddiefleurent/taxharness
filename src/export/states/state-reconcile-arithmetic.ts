import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { BaseOfficialStateTemplateKey } from "../acroform-manifest.js";
import { AL_FORM40_FIELDS, HI_N11_FIELDS } from "./al-hi-field-maps.js";
import { CA_540_LINE_FIELDS } from "./ca540-line-map.js";
import { AZ_140_FIELDS, CO_DR0104_FIELDS, IN_IT40_FIELDS, MD_502_FIELDS } from "./co-az-md-in-field-maps.js";
import { ID_40_FIELDS } from "./id-dc-mt-field-maps.js";
import { GA_500_FIELDS, IL_1040_FIELDS, MI_1040_FIELDS, OH_IT1040_FIELDS } from "./il-pa-oh-ga-mi-field-maps.js";
import { KS_K40_FIELDS } from "./ks-k40-fields.js";
import { KY_740_FIELDS, LA_IT540_FIELDS } from "./la-ky-or-field-maps.js";
import { MO_MO1040_FIELDS } from "./mo-field-map.js";
import { MS_80105_FIELDS } from "./ms-field-map.js";
import { MT_FORM2_FIELDS } from "./mt-form2-field-map.js";
import { NC_D400_FIELDS } from "./nc-field-maps.js";
import { NE_1040N_FIELDS } from "./ne-ky-in-field-maps.js";
import { NJ_1040_DIGIT_BOXES } from "./nj-1040-digit-boxes.js";
import { NY_IT201_FIELDS } from "./ny-field-maps.js";
import { OK_511_FIELDS } from "./ok-sc-wv-field-maps.js";
import { OR_40_FIELDS } from "./or-field-map.js";
import { RI_RI1040_FIELDS } from "./ri-field-map.js";
import { CA_540_FIELDS, MA_FORM1_FIELDS, VA_760_FIELDS } from "./state-field-maps.js";
import type { StateArithmeticReconcileCheck, StateFieldRef, StateReconciliationDescriptor } from "./state-pdf-plan.js";
import { AR_AR1000F_FIELDS } from "./ut-ar-field-maps.js";
import { IA_1040_FIELDS } from "./ut-ia-ks-field-maps.js";
import { UT_TC40_FIELDS } from "./ut-tc40-fields.js";
import { MN_M1_FIELDS, WI_FORM1_FIELDS } from "./wi-mn-field-maps.js";

const isFullYear = (_i: TaxReturnInputDraft, _s: StateReturnResult, _r: TaxCalculationResult, res?: StateResidency): boolean =>
  !res || res.residency === "full_year";

const pair = (dollarsField: string, centsField: string): StateFieldRef => ({ dollarsField, centsField });
const boxes = (digitBoxes: readonly string[]): StateFieldRef => ({ digitBoxes });

const riPair = (dollarsField: string): StateFieldRef => {
  const index = dollarsField.lastIndexOf("[0]");
  return pair(dollarsField, `${dollarsField.slice(0, index)}-00[0]`);
};

const iaPair = (dollarsField: string): StateFieldRef => pair(dollarsField, `${dollarsField} (cents)`);

const bal = (
  totalPayments: StateFieldRef,
  totalTax: StateFieldRef,
  refund: StateFieldRef,
  owed: StateFieldRef,
  when: StateArithmeticReconcileCheck["when"] = isFullYear,
  toleranceCents = 100,
): StateArithmeticReconcileCheck => ({
  label: "return_balance",
  add: [totalPayments, owed],
  subtract: [totalTax],
  equals: refund,
  toleranceCents,
  when,
});

const addCheck = (
  label: string,
  base: string,
  add: string,
  total: string,
  when: StateArithmeticReconcileCheck["when"] = isFullYear,
): StateArithmeticReconcileCheck => ({ label, add: [base, add], equals: total, toleranceCents: 100, when });

const STATE_ARITHMETIC_CHECKS: Partial<Record<BaseOfficialStateTemplateKey, readonly StateArithmeticReconcileCheck[]>> = {
  al_40: [bal(AL_FORM40_FIELDS.totalPayments, AL_FORM40_FIELDS.totalTaxLiability, AL_FORM40_FIELDS.refund, AL_FORM40_FIELDS.amountOwed)],
  ar_ar1000f: [
    bal(AR_AR1000F_FIELDS.totalPayments44, AR_AR1000F_FIELDS.netTax38, AR_AR1000F_FIELDS.refund50, AR_AR1000F_FIELDS.totalDue52c),
  ],
  az_140: [
    addCheck("az_additions_subtotal", AZ_140_FIELDS.federalAgi, AZ_140_FIELDS.otherAdditions, AZ_140_FIELDS.subtotalAdditions),
    bal(AZ_140_FIELDS.totalPayments, AZ_140_FIELDS.balanceOfTax, AZ_140_FIELDS.refund, AZ_140_FIELDS.amountOwed),
  ],
  ca_540: [
    {
      label: "ca_total_credits",
      add: [CA_540_LINE_FIELDS.cdccCredit, CA_540_LINE_FIELDS.line43CreditAmount, CA_540_LINE_FIELDS.line44CreditAmount],
      equals: CA_540_LINE_FIELDS.totalCredits,
      toleranceCents: 200,
      when: isFullYear,
    },
    {
      label: "return_balance",
      add: [CA_540_FIELDS.totalPayments, CA_540_FIELDS.amountOwed],
      subtract: [CA_540_FIELDS.totalTax, CA_540_FIELDS.useTax, CA_540_FIELDS.isrPenalty],
      equals: CA_540_FIELDS.refund,
      toleranceCents: 200,
      when: isFullYear,
    },
  ],
  co_dr0104: [
    bal(CO_DR0104_FIELDS.totalPayments, CO_DR0104_FIELDS.netTaxAndRepayment, CO_DR0104_FIELDS.refund, CO_DR0104_FIELDS.amountOwed),
  ],
  ga_500: [
    addCheck("ga_agi", GA_500_FIELDS.federalAgi, GA_500_FIELDS.adjustments, GA_500_FIELDS.gaAgi),
    bal(GA_500_FIELDS.totalPrepayments, GA_500_FIELDS.balanceAfterCredits, GA_500_FIELDS.overpayment, GA_500_FIELDS.balanceDue),
  ],
  hi_n11: [
    addCheck("hi_additions", HI_N11_FIELDS.federalAgi, HI_N11_FIELDS.totalAdditions, HI_N11_FIELDS.line12),
    bal(HI_N11_FIELDS.totalPayments, HI_N11_FIELDS.balance, HI_N11_FIELDS.refund, HI_N11_FIELDS.amountOwed),
  ],
  ia_1040: [
    bal(
      iaPair(IA_1040_FIELDS.totalPayments),
      iaPair(IA_1040_FIELDS.totalWithContributions),
      iaPair(IA_1040_FIELDS.refund),
      iaPair(IA_1040_FIELDS.totalAmountDue),
    ),
  ],
  id_40: [
    addCheck("id_additions", ID_40_FIELDS.federalAgi, ID_40_FIELDS.additions, ID_40_FIELDS.totalIncome),
    bal(ID_40_FIELDS.totalPayments, ID_40_FIELDS.totalTax, ID_40_FIELDS.refund, ID_40_FIELDS.totalDue),
  ],
  il_1040: [
    addCheck("il_additions", IL_1040_FIELDS.federalAgi, IL_1040_FIELDS.additions, IL_1040_FIELDS.totalIncome),
    bal(IL_1040_FIELDS.totalPayments, IL_1040_FIELDS.totalTax, IL_1040_FIELDS.refund, IL_1040_FIELDS.amountOwed),
  ],
  in_it40: [
    addCheck("in_additions", IN_IT40_FIELDS.federalAgi, IN_IT40_FIELDS.additions, IN_IT40_FIELDS.totalIncome),
    bal(IN_IT40_FIELDS.totalCredits, IN_IT40_FIELDS.totalTaxes, IN_IT40_FIELDS.refund, IN_IT40_FIELDS.amountOwed),
  ],
  ks_k40: [
    addCheck("ks_agi", KS_K40_FIELDS.fedAgi, KS_K40_FIELDS.modifications, KS_K40_FIELDS.ksAgi),
    bal(KS_K40_FIELDS.totalRefundable, KS_K40_FIELDS.totalTaxBalance, KS_K40_FIELDS.refund, KS_K40_FIELDS.amountOwed),
  ],
  ky_740: [
    addCheck("ky_additions", KY_740_FIELDS.line5, KY_740_FIELDS.line6, KY_740_FIELDS.line7),
    bal(KY_740_FIELDS.line32, KY_740_FIELDS.line30, KY_740_FIELDS.line41, KY_740_FIELDS.line36),
  ],
  la_it540: [bal(LA_IT540_FIELDS.totalPayments, LA_IT540_FIELDS.totalTax, LA_IT540_FIELDS.refund, LA_IT540_FIELDS.balanceDue)],
  ma_form1: [bal(MA_FORM1_FIELDS.totalPayments, MA_FORM1_FIELDS.totalTaxLine37, MA_FORM1_FIELDS.refund, MA_FORM1_FIELDS.taxDue)],
  md_502: [
    addCheck("md_additions", MD_502_FIELDS.federalAgi, MD_502_FIELDS.additionsTotal, MD_502_FIELDS.additionsAndAgi),
    bal(MD_502_FIELDS.totalPayments, MD_502_FIELDS.totalWithContributions, MD_502_FIELDS.refund, MD_502_FIELDS.totalAmountDue),
  ],
  mi_1040: [
    addCheck("mi_additions", MI_1040_FIELDS.federalAgi, MI_1040_FIELDS.additions, MI_1040_FIELDS.totalIncome),
    bal(MI_1040_FIELDS.totalPayments, MI_1040_FIELDS.totalTaxLiability, MI_1040_FIELDS.refund, MI_1040_FIELDS.amountOwed),
  ],
  mn_m1: [
    addCheck("mn_additions", MN_M1_FIELDS.fedAgi, MN_M1_FIELDS.additions, MN_M1_FIELDS.afterAdditions),
    bal(MN_M1_FIELDS.totalPayments, MN_M1_FIELDS.totalTax, MN_M1_FIELDS.refund, MN_M1_FIELDS.amountOwed),
  ],
  mo_1040: [
    addCheck("mo_additions", MO_MO1040_FIELDS.federalAgiY, MO_MO1040_FIELDS.additionsY, MO_MO1040_FIELDS.totalIncomeY),
    bal(MO_MO1040_FIELDS.totalPayments, MO_MO1040_FIELDS.totalTax, MO_MO1040_FIELDS.refund, MO_MO1040_FIELDS.amountDue),
  ],
  ms_80105: [bal(MS_80105_FIELDS.totalPayments, MS_80105_FIELDS.totalTax, MS_80105_FIELDS.refund, MS_80105_FIELDS.totalDue)],
  mt_form2: [bal(MT_FORM2_FIELDS.totalPayments, MT_FORM2_FIELDS.taxAfterCredits, MT_FORM2_FIELDS.refund, MT_FORM2_FIELDS.taxDue)],
  nc_d400: [bal(NC_D400_FIELDS.totalPayments, NC_D400_FIELDS.totalTax, NC_D400_FIELDS.refund, NC_D400_FIELDS.amountDue)],
  ne_1040n: [bal(NE_1040N_FIELDS.totalPayments, NE_1040N_FIELDS.totalTaxPenalty, NE_1040N_FIELDS.refund, NE_1040N_FIELDS.amountOwed)],
  nj_1040: [
    bal(
      boxes(NJ_1040_DIGIT_BOXES.totalPayments),
      boxes(NJ_1040_DIGIT_BOXES.totalTax),
      boxes(NJ_1040_DIGIT_BOXES.refund),
      boxes(NJ_1040_DIGIT_BOXES.balanceDue),
    ),
  ],
  ny_it201: [
    bal(
      NY_IT201_FIELDS.totalPayments,
      NY_IT201_FIELDS.totalTax,
      NY_IT201_FIELDS.refund,
      NY_IT201_FIELDS.amountOwed,
      (_i, s, r, res) =>
        isFullYear(_i, s, r, res) && ![...s.warnings, ...r.warnings].some((w) => w.code === "NY_LOCAL_WITHHOLDING_UNSUPPORTED"),
    ),
  ],
  oh_it1040: [
    {
      label: "oh_tax_after_credits",
      add: [OH_IT1040_FIELDS.taxBeforeCredits],
      subtract: [OH_IT1040_FIELDS.creditsLine9],
      equals: OH_IT1040_FIELDS.taxAfterCredits,
      toleranceCents: 100,
      when: isFullYear,
    },
    bal(OH_IT1040_FIELDS.totalPayments, OH_IT1040_FIELDS.totalTax, OH_IT1040_FIELDS.refund, OH_IT1040_FIELDS.amountDue),
  ],
  ok_511: [bal(OK_511_FIELDS.totalPayments33, OK_511_FIELDS.balance20, OK_511_FIELDS.refund38, OK_511_FIELDS.totalDue42)],
  or_40: [
    addCheck("or_additions", OR_40_FIELDS.federalAgi, OR_40_FIELDS.additions, OR_40_FIELDS.incomeAfterAdditions),
    bal(OR_40_FIELDS.totalPayments40, OR_40_FIELDS.taxAfterCredits31, OR_40_FIELDS.netRefund53, OR_40_FIELDS.amountOwed46),
  ],
  ri_ri1040: [
    bal(
      riPair(RI_RI1040_FIELDS.totalPayments),
      riPair(RI_RI1040_FIELDS.totalTax13a),
      riPair(RI_RI1040_FIELDS.refund),
      riPair(RI_RI1040_FIELDS.totalAmountDue),
    ),
  ],
  ut_tc40: [
    addCheck("ut_additions", UT_TC40_FIELDS.fedAgi, UT_TC40_FIELDS.additions, UT_TC40_FIELDS.totalIncome),
    bal(UT_TC40_FIELDS.totalWithholdingRefundable, UT_TC40_FIELDS.totalTaxUseTax, UT_TC40_FIELDS.refund, UT_TC40_FIELDS.totalDue),
  ],
  va_760: [
    {
      label: "return_balance",
      add: [VA_760_FIELDS.totalPayments, VA_760_FIELDS.amountOwed],
      subtract: [VA_760_FIELDS.netTax, VA_760_FIELDS.useTax],
      equals: VA_760_FIELDS.refund,
      toleranceCents: 100,
      when: isFullYear,
    },
  ],
  wi_form1: [bal(WI_FORM1_FIELDS.totalPayments, WI_FORM1_FIELDS.totalTax, WI_FORM1_FIELDS.refund, WI_FORM1_FIELDS.amountOwed)],
};

const ARITHMETIC_KEYS: readonly BaseOfficialStateTemplateKey[] = [
  "al_40",
  "ar_ar1000f",
  "az_140",
  "ca_540",
  "co_dr0104",
  "ga_500",
  "hi_n11",
  "ia_1040",
  "id_40",
  "il_1040",
  "in_it40",
  "ks_k40",
  "ky_740",
  "la_it540",
  "ma_form1",
  "md_502",
  "mi_1040",
  "mn_m1",
  "mo_1040",
  "ms_80105",
  "mt_form2",
  "nc_d400",
  "ne_1040n",
  "nj_1040",
  "ny_it201",
  "oh_it1040",
  "ok_511",
  "or_40",
  "ri_ri1040",
  "ut_tc40",
  "va_760",
  "wi_form1",
];

export function attachArithmeticChecks(
  descriptors: Record<BaseOfficialStateTemplateKey, StateReconciliationDescriptor>,
): Record<BaseOfficialStateTemplateKey, StateReconciliationDescriptor> {
  const out = { ...descriptors };
  for (const key of ARITHMETIC_KEYS) {
    const checks = STATE_ARITHMETIC_CHECKS[key];
    const existing = out[key];
    if (checks && checks.length > 0) {
      out[key] = { ...existing, arithmetic: [...(existing.arithmetic ?? []), ...checks] };
    }
  }
  return out;
}
