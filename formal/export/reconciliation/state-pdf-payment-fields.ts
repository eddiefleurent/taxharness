import { AL_FORM40_FIELDS, HI_N11_FIELDS } from "../../../src/export/states/al-hi-field-maps.js";
import { AZ_140NR_FIELDS, AZ_140PY_FIELDS, MD_505_FIELDS } from "../../../src/export/states/az-md-pynr-field-maps.js";
import { AZ_140_FIELDS, IN_IT40_FIELDS } from "../../../src/export/states/co-az-md-in-field-maps.js";
import { MD_502_FIELDS } from "../../../src/export/states/md-502-field-map.js";
import { VT_IN111_FIELDS } from "../../../src/export/states/de-vt-field-maps.js";
import { DC_D40_FIELDS, ID_40_FIELDS, MT_FORM2_FIELDS } from "../../../src/export/states/id-dc-mt-field-maps.js";
import { GA_500_FIELDS, IL_1040_FIELDS, MI_1040_FIELDS, OH_IT1040_FIELDS, PA_40_FIELDS } from "../../../src/export/states/il-pa-oh-ga-mi-field-maps.js";
import { KY_740_FIELDS, LA_IT540_FIELDS, OR_40_FIELDS } from "../../../src/export/states/la-ky-or-field-maps.js";
import { ME_1040ME_FIELDS } from "../../../src/export/states/me-mo-field-maps.js";
import { MO_MO1040_FIELDS } from "../../../src/export/states/mo-field-map.js";
import { MS_80105_FIELDS } from "../../../src/export/states/ms-field-map.js";
import { ND_ND1_FIELDS, RI_RI1040_FIELDS } from "../../../src/export/states/nd-ri-field-maps.js";
import { IN_IT40PNR_FIELDS, KY_740NP_FIELDS, NE_1040N_FIELDS } from "../../../src/export/states/ne-ky-in-field-maps.js";
import { OK_511_FIELDS } from "../../../src/export/states/ok-sc-wv-field-maps.js";
import { OR_40N_FIELDS, OR_40P_FIELDS } from "../../../src/export/states/pynr-or-field-maps.js";
import { WI_1NPR_FIELDS } from "../../../src/export/states/pynr-wi-mn-ut-field-maps.js";
import { CA_540NR_FIELDS, CA_540_FIELDS, MA_FORM1_FIELDS, NC_D400_FIELDS, NY_IT201_FIELDS, NY_IT203_FIELDS, VA_760_FIELDS } from "../../../src/export/states/state-field-maps.js";
import { MA_FORM1_NRPY_FIELDS, NJ_1040NR_FIELDS, VA_760PY_FIELDS, VA_763_FIELDS } from "../../../src/export/states/state-pynr-field-maps.js";
import { AR_AR1000F_FIELDS } from "../../../src/export/states/ut-ar-field-maps.js";
import { IA_1040_FIELDS, KS_K40_FIELDS, UT_TC40_FIELDS } from "../../../src/export/states/ut-ia-ks-field-maps.js";
import { MN_M1_FIELDS, WI_FORM1_FIELDS } from "../../../src/export/states/wi-mn-field-maps.js";

export const STATE_PAYMENT_FIELD_NAMES = {
  nc_d400: { payments: NC_D400_FIELDS.totalPayments, tax: NC_D400_FIELDS.totalTax, refund: NC_D400_FIELDS.refund, owed: NC_D400_FIELDS.amountDue },
  ca_540: { payments: CA_540_FIELDS.totalPayments, tax: CA_540_FIELDS.totalTax, refund: CA_540_FIELDS.refund, owed: CA_540_FIELDS.amountOwed },
  ca_540nr: { payments: CA_540NR_FIELDS.totalPayments, tax: CA_540NR_FIELDS.totalTax, refund: CA_540NR_FIELDS.refund, owed: CA_540NR_FIELDS.amountOwed },
  ny_it201: { payments: NY_IT201_FIELDS.totalPayments, tax: NY_IT201_FIELDS.totalTax, refund: NY_IT201_FIELDS.refund, owed: NY_IT201_FIELDS.amountOwed },
  ny_it203: { payments: NY_IT203_FIELDS.totalPayments, tax: NY_IT203_FIELDS.totalTax, refund: NY_IT203_FIELDS.refund, owed: NY_IT203_FIELDS.amountOwed },
  nj_1040nr: { payments: NJ_1040NR_FIELDS.totalPaymentsDollars, tax: NJ_1040NR_FIELDS.totalTaxDueDollars, refund: NJ_1040NR_FIELDS.refundDollars, owed: NJ_1040NR_FIELDS.balanceDueDollars },
  va_760: { payments: VA_760_FIELDS.totalPayments, tax: VA_760_FIELDS.netTax, refund: VA_760_FIELDS.refund, owed: VA_760_FIELDS.amountOwed },
  va_760py: { payments: VA_760PY_FIELDS.totalPayments, tax: VA_760PY_FIELDS.totalTax, refund: VA_760PY_FIELDS.refund, owed: VA_760PY_FIELDS.amountOwed },
  va_763: { payments: VA_763_FIELDS.totalPayments, tax: VA_763_FIELDS.tax, refund: VA_763_FIELDS.refund, owed: VA_763_FIELDS.amountOwed },
  ma_form1: { payments: MA_FORM1_FIELDS.totalPayments, tax: MA_FORM1_FIELDS.totalTaxLine37, refund: MA_FORM1_FIELDS.refund, owed: MA_FORM1_FIELDS.taxDue },
  ma_form1_nrpy: { payments: MA_FORM1_NRPY_FIELDS.totalPayments, tax: MA_FORM1_NRPY_FIELDS.totalTaxLine41, refund: MA_FORM1_NRPY_FIELDS.refund, owed: MA_FORM1_NRPY_FIELDS.taxDue },
  il_1040: { payments: IL_1040_FIELDS.totalPayments, tax: IL_1040_FIELDS.totalTax, refund: IL_1040_FIELDS.refund, owed: IL_1040_FIELDS.amountOwed },
  pa_40: { payments: PA_40_FIELDS.totalPayments, tax: PA_40_FIELDS.taxLiability, refund: PA_40_FIELDS.refund, owed: PA_40_FIELDS.taxDue },
  oh_it1040: { payments: OH_IT1040_FIELDS.totalPayments, tax: OH_IT1040_FIELDS.totalTax, refund: OH_IT1040_FIELDS.refund, owed: OH_IT1040_FIELDS.taxDue },
  ga_500: { payments: GA_500_FIELDS.totalPrepayments, tax: GA_500_FIELDS.balanceAfterCredits, refund: GA_500_FIELDS.overpayment, owed: GA_500_FIELDS.balanceDue },
  mi_1040: { payments: MI_1040_FIELDS.totalPayments, tax: MI_1040_FIELDS.totalTaxLiability, refund: MI_1040_FIELDS.refund, owed: MI_1040_FIELDS.amountOwed },
  az_140: { payments: AZ_140_FIELDS.totalPayments, tax: AZ_140_FIELDS.taxSubtotal, refund: AZ_140_FIELDS.refund, owed: AZ_140_FIELDS.amountOwed },
  md_502: { payments: MD_502_FIELDS.totalPayments, tax: MD_502_FIELDS.totalWithContributions, refund: MD_502_FIELDS.refund, owed: MD_502_FIELDS.balanceDue },
  in_it40: { payments: IN_IT40_FIELDS.totalCredits, tax: IN_IT40_FIELDS.totalTaxes, refund: IN_IT40_FIELDS.refund, owed: IN_IT40_FIELDS.amountOwed },
  wi_form1: { payments: WI_FORM1_FIELDS.totalPayments, tax: WI_FORM1_FIELDS.totalTax, refund: WI_FORM1_FIELDS.refund, owed: WI_FORM1_FIELDS.amountOwed },
  mn_m1: { payments: MN_M1_FIELDS.totalPayments, tax: MN_M1_FIELDS.totalTax, refund: MN_M1_FIELDS.refund, owed: MN_M1_FIELDS.amountOwed },
  ut_tc40: { payments: UT_TC40_FIELDS.totalWithholdingRefundable, tax: UT_TC40_FIELDS.totalTaxUseTax, refund: UT_TC40_FIELDS.refund, owed: UT_TC40_FIELDS.totalDue },
  ia_1040: { payments: IA_1040_FIELDS.totalPayments, tax: IA_1040_FIELDS.totalWithContributions, refund: IA_1040_FIELDS.refund, owed: IA_1040_FIELDS.totalAmountDue },
  ks_k40: { payments: KS_K40_FIELDS.totalRefundable, tax: KS_K40_FIELDS.totalTaxBalance, refund: KS_K40_FIELDS.refund, owed: KS_K40_FIELDS.amountOwed },
  la_it540: { payments: LA_IT540_FIELDS.totalPayments, tax: LA_IT540_FIELDS.totalTax, refund: LA_IT540_FIELDS.refund, owed: LA_IT540_FIELDS.balanceDue },
  ky_740: { payments: KY_740_FIELDS.line32, tax: KY_740_FIELDS.line30, refund: KY_740_FIELDS.line41, owed: KY_740_FIELDS.line36 },
  or_40: { payments: OR_40_FIELDS.totalPayments40, tax: OR_40_FIELDS.taxAfterCredits31, refund: OR_40_FIELDS.refund47, owed: OR_40_FIELDS.amountOwed46 },
  ar_ar1000f: { payments: AR_AR1000F_FIELDS.totalPayments44, tax: AR_AR1000F_FIELDS.netTax38, refund: AR_AR1000F_FIELDS.refund50, owed: AR_AR1000F_FIELDS.totalDue52c },
  id_40: { payments: ID_40_FIELDS.totalPayments, tax: ID_40_FIELDS.totalPlusDonations, refund: ID_40_FIELDS.refund, owed: ID_40_FIELDS.totalDue },
  dc_d40: { payments: DC_D40_FIELDS.totalPayments, tax: DC_D40_FIELDS.totalTax, refund: DC_D40_FIELDS.refund, owed: DC_D40_FIELDS.totalAmountDue },
  mt_form2: { payments: MT_FORM2_FIELDS.totalPayments, tax: MT_FORM2_FIELDS.taxBeforeCredits, refund: MT_FORM2_FIELDS.refund, owed: MT_FORM2_FIELDS.taxDue },
  md_505: { payments: MD_505_FIELDS.totalPaymentsDollars49, tax: MD_505_FIELDS.totalTaxContributions43, refund: MD_505_FIELDS.refundDollars53, owed: MD_505_FIELDS.balanceDueDollars50 },
  az_140py: { payments: AZ_140PY_FIELDS.totalPayments68, tax: AZ_140PY_FIELDS.balanceOfTax62, refund: AZ_140PY_FIELDS.refund88, owed: AZ_140PY_FIELDS.amountOwed89 },
  az_140nr: { payments: AZ_140NR_FIELDS.totalPayments66, tax: AZ_140NR_FIELDS.balanceOfTax61, refund: AZ_140NR_FIELDS.refund86, owed: AZ_140NR_FIELDS.amountOwed87 },
  ne_1040n: { payments: NE_1040N_FIELDS.totalPayments, tax: NE_1040N_FIELDS.totalTaxPenalty, refund: NE_1040N_FIELDS.refund, owed: NE_1040N_FIELDS.amountOwed },
  ky_740np: { payments: KY_740NP_FIELDS.totalPayments32, tax: KY_740NP_FIELDS.totalTaxLiability28, refund: KY_740NP_FIELDS.refund41, owed: KY_740NP_FIELDS.amountOwed36 },
  in_it40pnr: { payments: IN_IT40PNR_FIELDS.totalCredits, tax: IN_IT40PNR_FIELDS.totalTaxes, refund: IN_IT40PNR_FIELDS.refund, owed: IN_IT40PNR_FIELDS.amountOwed },
  wi_form1npr: { payments: WI_1NPR_FIELDS.totalPayments, tax: WI_1NPR_FIELDS.totalTax, refund: WI_1NPR_FIELDS.refund, owed: WI_1NPR_FIELDS.amountOwed },
  vt_in111: { payments: VT_IN111_FIELDS.totalPayments, tax: VT_IN111_FIELDS.totalTaxes, refund: VT_IN111_FIELDS.refund, owed: VT_IN111_FIELDS.amountDue },
  ms_80105: { payments: MS_80105_FIELDS.totalPayments, tax: MS_80105_FIELDS.totalTax, refund: MS_80105_FIELDS.refund, owed: MS_80105_FIELDS.totalDue },
  nd_nd1: { payments: ND_ND1_FIELDS.totalPayments, tax: ND_ND1_FIELDS.netTax, refund: ND_ND1_FIELDS.refund, owed: ND_ND1_FIELDS.balanceDue },
  ri_ri1040: { payments: RI_RI1040_FIELDS.totalPayments, tax: RI_RI1040_FIELDS.totalTax13a, refund: RI_RI1040_FIELDS.refund, owed: RI_RI1040_FIELDS.totalAmountDue },
  al_40: { payments: AL_FORM40_FIELDS.totalPayments, tax: AL_FORM40_FIELDS.netTaxDue, refund: AL_FORM40_FIELDS.refund, owed: AL_FORM40_FIELDS.amountOwed },
  hi_n11: { payments: HI_N11_FIELDS.totalPayments, tax: HI_N11_FIELDS.balance, refund: HI_N11_FIELDS.refund, owed: HI_N11_FIELDS.amountOwed },
  me_1040me: { payments: ME_1040ME_FIELDS.totalPayments, tax: ME_1040ME_FIELDS.netTax, refund: ME_1040ME_FIELDS.refund, owed: ME_1040ME_FIELDS.amountDue },
  mo_1040: { payments: MO_MO1040_FIELDS.totalPayments, tax: MO_MO1040_FIELDS.totalTax, refund: MO_MO1040_FIELDS.refund, owed: MO_MO1040_FIELDS.amountDue },
  ok_511: { payments: OK_511_FIELDS.totalPayments33, tax: OK_511_FIELDS.balance20, refund: OK_511_FIELDS.refund38, owed: OK_511_FIELDS.totalDue42 },
  or_40p: { payments: OR_40P_FIELDS.totalPayments, tax: OR_40P_FIELDS.taxAfterCredits, refund: OR_40P_FIELDS.refund, owed: OR_40P_FIELDS.amountOwed },
  or_40n: { payments: OR_40N_FIELDS.totalPayments, tax: OR_40N_FIELDS.taxAfterCredits, refund: OR_40N_FIELDS.refund, owed: OR_40N_FIELDS.amountOwed },
} as const;
