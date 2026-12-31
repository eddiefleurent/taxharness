import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { BaseOfficialStateTemplateKey } from "../acroform-manifest.js";
import { AL_FORM40_FIELDS, HI_N11_FIELDS } from "./al-hi-field-maps.js";
import { CA_540_LINE_FIELDS } from "./ca540-line-map.js";
import { AZ_140_FIELDS, CO_DR0104_FIELDS, IN_IT40_FIELDS } from "./co-az-md-in-field-maps.js";
import { ID_40_FIELDS } from "./id-dc-mt-field-maps.js";
import { GA_500_FIELDS, IL_1040_FIELDS, MI_1040_FIELDS, OH_IT1040_FIELDS } from "./il-pa-oh-ga-mi-field-maps.js";
import { KS_K40_FIELDS } from "./ks-k40-fields.js";
import { KY_740_FIELDS, LA_IT540_FIELDS } from "./la-ky-or-field-maps.js";
import { MD_502_FIELDS } from "./md-502-field-map.js";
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
import { CA_540_FIELDS, CA_540NR_FIELDS, MA_FORM1_FIELDS, VA_760_FIELDS } from "./state-field-maps.js";
import type { StateArithmeticReconcileCheck, StateFieldRef, StateReconciliationDescriptor } from "./state-pdf-plan.js";
import { isFullYearState, STATE_ADDITIONS_CHECKS, STATE_FED_AGI_FIELDS } from "./state-reconcile-additions.js";
import { pynrBalanceChecksFor } from "./state-reconcile-pynr-arithmetic.js";
import { AR_AR1000F_FIELDS } from "./ut-ar-field-maps.js";
import { IA_1040_FIELDS } from "./ut-ia-ks-field-maps.js";
import { UT_TC40_FIELDS } from "./ut-tc40-fields.js";
import { VA_760_ARITHMETIC_CHECKS } from "./va-760-reconcile.js";
import { MN_M1_FIELDS, WI_FORM1_FIELDS } from "./wi-mn-field-maps.js";

const pair = (dollarsField: string, centsField: string): StateFieldRef => ({ dollarsField, centsField });
const boxes = (digitBoxes: readonly string[]): StateFieldRef => ({ digitBoxes });

const riPair = (dollarsField: string): StateFieldRef => {
  const index = dollarsField.lastIndexOf("[0]");
  return pair(dollarsField, `${dollarsField.slice(0, index)}-00[0]`);
};

const iaPair = (dollarsField: string): StateFieldRef => pair(dollarsField, `${dollarsField} (cents)`);

const always = (): boolean => true;

const bal = (
  totalPayments: StateFieldRef,
  totalTax: StateFieldRef,
  refund: StateFieldRef,
  owed: StateFieldRef,
  when: StateArithmeticReconcileCheck["when"] = isFullYearState,
  toleranceCents = 100,
): StateArithmeticReconcileCheck => ({
  label: "return_balance",
  add: [totalPayments, owed],
  subtract: [totalTax],
  equals: refund,
  toleranceCents,
  when,
});

const STATE_BALANCE_CHECKS: Partial<Record<BaseOfficialStateTemplateKey, readonly StateArithmeticReconcileCheck[]>> = {
  al_40: [
    bal(AL_FORM40_FIELDS.totalPayments, AL_FORM40_FIELDS.totalTaxLiability, AL_FORM40_FIELDS.refund, AL_FORM40_FIELDS.amountOwed, always),
  ],
  ar_ar1000f: [
    bal(AR_AR1000F_FIELDS.totalPayments44, AR_AR1000F_FIELDS.netTax38, AR_AR1000F_FIELDS.refund50, AR_AR1000F_FIELDS.totalDue52c),
  ],
  az_140: [bal(AZ_140_FIELDS.totalPayments, AZ_140_FIELDS.balanceOfTax, AZ_140_FIELDS.refund, AZ_140_FIELDS.amountOwed)],
  ca_540: [
    {
      label: "ca_total_credits",
      add: [
        CA_540_LINE_FIELDS.cdccCredit,
        CA_540_LINE_FIELDS.line43CreditAmount,
        CA_540_LINE_FIELDS.line44CreditAmount,
        CA_540_LINE_FIELDS.rentersCredit,
      ],
      equals: CA_540_LINE_FIELDS.totalCredits,
      toleranceCents: 200,
      when: isFullYearState,
    },
    {
      label: "return_balance",
      add: [CA_540_FIELDS.totalPayments, CA_540_FIELDS.amountOwed],
      subtract: [CA_540_FIELDS.totalTax, CA_540_FIELDS.useTax, CA_540_FIELDS.isrPenalty],
      equals: CA_540_FIELDS.refund,
      toleranceCents: 200,
      when: isFullYearState,
    },
  ],
  ca_540nr: [
    {
      label: "ca_nr_total_payments",
      add: [CA_540NR_FIELDS.withholding, CA_540NR_FIELDS.estimatedPayments, CA_540NR_FIELDS.calEitc, CA_540NR_FIELDS.yctc],
      equals: CA_540NR_FIELDS.totalPayments,
      toleranceCents: 200,
      when: (_input, s) => s.lines.some(({ line }) => line === "31"),
    },
  ],
  co_dr0104: [
    bal(CO_DR0104_FIELDS.totalPayments, CO_DR0104_FIELDS.netTaxAndRepayment, CO_DR0104_FIELDS.refund, CO_DR0104_FIELDS.amountOwed, always),
  ],
  ga_500: [
    {
      label: "ga_tax_after_credits",
      add: [GA_500_FIELDS.tax],
      subtract: [GA_500_FIELDS.totalCredits],
      equals: GA_500_FIELDS.balanceAfterCredits,
      clampMinZero: true,
      toleranceCents: 100,
    },
    bal(GA_500_FIELDS.totalPrepayments, GA_500_FIELDS.balanceAfterCredits, GA_500_FIELDS.overpayment, GA_500_FIELDS.balanceDue),
    bal(GA_500_FIELDS.totalPrepayments, GA_500_FIELDS.balanceAfterCredits, GA_500_FIELDS.refund, GA_500_FIELDS.owed),
  ],
  hi_n11: [bal(HI_N11_FIELDS.totalPayments, HI_N11_FIELDS.balance, HI_N11_FIELDS.refund, HI_N11_FIELDS.amountOwed)],
  ia_1040: [
    {
      label: "balance_after_other_state",
      add: [iaPair(IA_1040_FIELDS.balanceAfterPartYear)],
      subtract: [iaPair(IA_1040_FIELDS.otherStateCredit)],
      equals: iaPair(IA_1040_FIELDS.balanceAfterOtherState),
      clampMinZero: true,
      toleranceCents: 0,
      when: always,
    },
    bal(
      iaPair(IA_1040_FIELDS.totalPayments),
      iaPair(IA_1040_FIELDS.totalWithContributions),
      iaPair(IA_1040_FIELDS.refund),
      iaPair(IA_1040_FIELDS.totalAmountDue),
      always,
    ),
  ],
  id_40: [bal(ID_40_FIELDS.totalPayments, ID_40_FIELDS.totalTax, ID_40_FIELDS.refund, ID_40_FIELDS.totalDue)],
  il_1040: [bal(IL_1040_FIELDS.totalPayments, IL_1040_FIELDS.totalTax, IL_1040_FIELDS.refund, IL_1040_FIELDS.amountOwed, always)],
  in_it40: [bal(IN_IT40_FIELDS.totalCredits, IN_IT40_FIELDS.totalTaxes, IN_IT40_FIELDS.refund, IN_IT40_FIELDS.amountOwed)],
  ks_k40: [bal(KS_K40_FIELDS.totalRefundable, KS_K40_FIELDS.totalTaxBalance, KS_K40_FIELDS.refund, KS_K40_FIELDS.amountOwed, always)],
  ky_740: [bal(KY_740_FIELDS.line32, KY_740_FIELDS.line30, KY_740_FIELDS.line41, KY_740_FIELDS.line36)],
  la_it540: [bal(LA_IT540_FIELDS.totalPayments, LA_IT540_FIELDS.totalTax, LA_IT540_FIELDS.refund, LA_IT540_FIELDS.balanceDue)],
  ma_form1: [bal(MA_FORM1_FIELDS.totalPayments, MA_FORM1_FIELDS.totalTaxLine37, MA_FORM1_FIELDS.refund, MA_FORM1_FIELDS.taxDue)],
  md_502: [
    bal(MD_502_FIELDS.totalPayments, MD_502_FIELDS.totalWithContributions, MD_502_FIELDS.refund, MD_502_FIELDS.totalAmountDue, always),
  ],
  mi_1040: [bal(MI_1040_FIELDS.totalPayments, MI_1040_FIELDS.totalTaxLiability, MI_1040_FIELDS.refund, MI_1040_FIELDS.amountOwed, always)],
  mn_m1: [bal(MN_M1_FIELDS.totalPayments, MN_M1_FIELDS.totalTax, MN_M1_FIELDS.refund, MN_M1_FIELDS.amountOwed, always)],
  mo_1040: [bal(MO_MO1040_FIELDS.totalPayments, MO_MO1040_FIELDS.totalTax, MO_MO1040_FIELDS.refund, MO_MO1040_FIELDS.amountDue, always)],
  ms_80105: [bal(MS_80105_FIELDS.totalPayments, MS_80105_FIELDS.totalTax, MS_80105_FIELDS.refund, MS_80105_FIELDS.totalDue)],
  mt_form2: [bal(MT_FORM2_FIELDS.totalPayments, MT_FORM2_FIELDS.taxAfterCredits, MT_FORM2_FIELDS.refund, MT_FORM2_FIELDS.taxDue, always)],
  nc_d400: [bal(NC_D400_FIELDS.totalPayments, NC_D400_FIELDS.totalTax, NC_D400_FIELDS.refund, NC_D400_FIELDS.amountDue, always)],
  ne_1040n: [
    bal(NE_1040N_FIELDS.totalPayments, NE_1040N_FIELDS.totalTaxPenalty, NE_1040N_FIELDS.refund, NE_1040N_FIELDS.amountOwed, always),
  ],
  nj_1040: [
    bal(
      boxes(NJ_1040_DIGIT_BOXES.totalPayments),
      boxes(NJ_1040_DIGIT_BOXES.totalTax),
      boxes(NJ_1040_DIGIT_BOXES.refund),
      boxes(NJ_1040_DIGIT_BOXES.balanceDue),
      always,
    ),
  ],
  ny_it201: [
    bal(
      NY_IT201_FIELDS.totalPayments,
      NY_IT201_FIELDS.totalTax,
      NY_IT201_FIELDS.refund,
      NY_IT201_FIELDS.amountOwed,
      (i, s, r, res) =>
        isFullYearState(i, s, r, res) && ![...s.warnings, ...r.warnings].some((w) => w.code === "NY_LOCAL_WITHHOLDING_UNSUPPORTED"),
    ),
  ],
  oh_it1040: [
    {
      label: "oh_tax_after_credits",
      add: [OH_IT1040_FIELDS.taxBeforeCredits],
      subtract: [OH_IT1040_FIELDS.creditsLine9],
      equals: OH_IT1040_FIELDS.taxAfterCredits,
      clampMinZero: true,
      toleranceCents: 100,
    },
    bal(OH_IT1040_FIELDS.totalPayments, OH_IT1040_FIELDS.totalTax, OH_IT1040_FIELDS.refund, OH_IT1040_FIELDS.amountDue, always),
  ],
  ok_511: [bal(OK_511_FIELDS.totalPayments33, OK_511_FIELDS.balance20, OK_511_FIELDS.refund38, OK_511_FIELDS.totalDue42)],
  or_40: [bal(OR_40_FIELDS.totalPayments40, OR_40_FIELDS.taxAfterCredits31, OR_40_FIELDS.netRefund53, OR_40_FIELDS.amountOwed46)],
  ri_ri1040: [
    bal(
      riPair(RI_RI1040_FIELDS.totalPayments),
      riPair(RI_RI1040_FIELDS.totalTax13a),
      riPair(RI_RI1040_FIELDS.refund),
      riPair(RI_RI1040_FIELDS.totalAmountDue),
    ),
  ],
  ut_tc40: [
    bal(UT_TC40_FIELDS.totalWithholdingRefundable, UT_TC40_FIELDS.totalTaxUseTax, UT_TC40_FIELDS.refund, UT_TC40_FIELDS.totalDue, always),
  ],
  va_760: [
    ...VA_760_ARITHMETIC_CHECKS,
    {
      label: "return_balance",
      add: [VA_760_FIELDS.totalPayments, VA_760_FIELDS.amountOwed],
      subtract: [VA_760_FIELDS.netTax, VA_760_FIELDS.useTax],
      equals: VA_760_FIELDS.refund,
      toleranceCents: 100,
      when: isFullYearState,
    },
  ],
  wi_form1: [bal(WI_FORM1_FIELDS.totalPayments, WI_FORM1_FIELDS.totalTax, WI_FORM1_FIELDS.refund, WI_FORM1_FIELDS.amountOwed)],
};

function isTemplateKey(
  descriptors: Record<BaseOfficialStateTemplateKey, StateReconciliationDescriptor>,
  key: string,
): key is BaseOfficialStateTemplateKey {
  return Object.hasOwn(descriptors, key);
}

export function attachArithmeticChecks(
  descriptors: Record<BaseOfficialStateTemplateKey, StateReconciliationDescriptor>,
): Record<BaseOfficialStateTemplateKey, StateReconciliationDescriptor> {
  const out = { ...descriptors };
  for (const key of Object.keys(out)) {
    if (!isTemplateKey(out, key)) continue;
    const checks = [...(STATE_ADDITIONS_CHECKS[key] ?? []), ...(STATE_BALANCE_CHECKS[key] ?? []), ...pynrBalanceChecksFor(key)];
    const agiField = STATE_FED_AGI_FIELDS[key];
    const existing = out[key];
    const existingFields = existing.fields ?? [];
    const fedAgiCheck =
      agiField && !existingFields.some((f) => f.field === agiField)
        ? [
            {
              field: agiField,
              expectedCents: (i: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult, res?: StateResidency) =>
                isFullYearState(i, s, r, res) ? r.federal.agiCents : undefined,
            },
          ]
        : [];
    if (checks.length > 0 || fedAgiCheck.length > 0) {
      out[key] = {
        ...existing,
        ...(fedAgiCheck.length > 0 ? { fields: [...existingFields, ...fedAgiCheck] } : {}),
        ...(checks.length > 0 ? { arithmetic: [...(existing.arithmetic ?? []), ...checks] } : {}),
      };
    }
  }
  return out;
}
