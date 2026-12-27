import { sumSafeCents } from "../../tax/core/money.js";
import type { BaseOfficialStateTemplateKey } from "../acroform-manifest.js";
import { AL_FORM40_FIELDS, HI_N11_FIELDS } from "./al-hi-field-maps.js";
import { MD_505_FIELDS } from "./az-md-pynr-field-maps.js";
import { AZ_140NR_FIELDS, AZ_140PY_FIELDS } from "./az-pynr-field-maps.js";
import { DE_PIT_RES_FIELDS, VT_IN111_FIELDS } from "./de-vt-field-maps.js";
import { DC_D40_FIELDS, ID_40_FIELDS } from "./id-dc-mt-field-maps.js";
import { ME_1040ME_FIELDS } from "./me-mo-field-maps.js";
import { MO_MO1040_FIELDS } from "./mo-field-map.js";
import { MS_80105_FIELDS } from "./ms-field-map.js";
import { MT_FORM2_FIELDS } from "./mt-form2-field-map.js";
import { ND_ND1_FIELDS } from "./nd-ri-field-maps.js";
import { IN_IT40PNR_FIELDS, KY_740NP_FIELDS, NE_1040N_FIELDS } from "./ne-ky-in-field-maps.js";
import { OK_511_FIELDS } from "./ok-sc-wv-field-maps.js";
import { DC_D40B_FIELDS, MI_SCHNR_FIELDS } from "./pynr-mi-dc-field-maps.js";
import { OH_ITNRC_FIELDS } from "./pynr-oh-ga-mi-dc-field-maps.js";
import { OR_40N_FIELDS, OR_40P_FIELDS } from "./pynr-or-field-maps.js";
import { CO_DR0104PN_FIELDS, PA_NRH_FIELDS } from "./pynr-pa-co-or-field-maps.js";
import { MN_M1NR_FIELDS, UT_TC40B_FIELDS, WI_1NPR_FIELDS } from "./pynr-wi-mn-ut-field-maps.js";
import { RI_RI1040_FIELDS } from "./ri-field-map.js";
import { otherStateCreditCentsOf, ptetCreditAppliedCentsOf, stateLineCents } from "./state-field-map-kit.js";
import type { StateReconciliationDescriptor } from "./state-pdf-plan.js";
import { attachArithmeticChecks } from "./state-reconcile-arithmetic.js";
import { STATE_RECONCILE_DESCRIPTORS_A, std } from "./state-reconcile-descriptors-a.js";
import {
  AL_40_PYNR_FIELDS,
  AL_40_PYNR_TEXT_CHECKS,
  IA_1040_PYNR_PAIRS,
  MO_1040_PYNR_FIELDS,
  MT_FORM2_PYNR_CHECKBOXES,
  MT_FORM2_PYNR_FIELDS,
  NE_1040N_PYNR_FIELDS,
  STATE_RECONCILE_DESCRIPTORS_C,
} from "./state-reconcile-descriptors-c.js";
import {
  ME_1040ME_PYNR_FIELDS,
  ND_ND1_PYNR_FIELDS,
  STATE_RECONCILE_DESCRIPTORS_D,
  VT_IN111_PYNR_FIELDS,
} from "./state-reconcile-descriptors-d.js";
import {
  AL_40_OSTC_CHECKBOXES,
  AL_40_OSTC_FIELDS,
  DC_D40_OSTC_FIELDS,
  HI_N11_OSTC_FIELDS,
  IA_1040_OSTC_PAIRS,
  ID_40_OSTC_FIELDS,
} from "./state-reconcile-ostc.js";
import { STATE_CHECKBOX_CHECKS, STATE_RADIO_CHECKS } from "./state-reconcile-selections.js";
import { IA_1040_FIELDS } from "./ut-ia-ks-field-maps.js";

const riCentsField = (dollarsField: string): string => {
  const index = dollarsField.lastIndexOf("[0]");
  return `${dollarsField.slice(0, index)}-00[0]`;
};

const STATE_RECONCILE_DESCRIPTORS_B = {
  ia_1040: {
    dollarCentPairs: [
      {
        label: "taxableIncome",
        dollarsField: IA_1040_FIELDS.iaTaxable,
        centsField: `${IA_1040_FIELDS.iaTaxable} (cents)`,
        expectedCents: (_i, s, _r, res) =>
          res && res.residency !== "full_year" ? (stateLineCents(s, "Base") ?? s.taxableIncomeCents) : s.taxableIncomeCents,
      },
      {
        label: "withholding",
        dollarsField: IA_1040_FIELDS.withholding,
        centsField: `${IA_1040_FIELDS.withholding} (cents)`,
        expectedCents: (_i, s) => sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]),
      },
      {
        label: "estimatedPayments",
        dollarsField: IA_1040_FIELDS.estimatedPayments,
        centsField: `${IA_1040_FIELDS.estimatedPayments} (cents)`,
        expectedCents: (_i, s) => s.estimatedPaymentsCents,
      },
      {
        label: "refund",
        dollarsField: IA_1040_FIELDS.refund,
        centsField: `${IA_1040_FIELDS.refund} (cents)`,
        expectedCents: (_i, s) => s.refundCents,
      },
      {
        label: "amountOwed",
        dollarsField: IA_1040_FIELDS.totalAmountDue,
        centsField: `${IA_1040_FIELDS.totalAmountDue} (cents)`,
        expectedCents: (_i, s) => s.amountOwedCents,
      },
      ...IA_1040_OSTC_PAIRS,
      ...IA_1040_PYNR_PAIRS,
    ],
    checkboxes: STATE_CHECKBOX_CHECKS.ia_1040,
  },
  id_40: {
    fields: [
      { field: ID_40_FIELDS.taxableIncome, expectedCents: (_i, s) => s.taxableIncomeCents },
      { field: ID_40_FIELDS.withholding, expectedCents: (_i, s) => sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]) },
      { field: ID_40_FIELDS.estimatedPayments, expectedCents: (_i, s) => s.estimatedPaymentsCents },
      { field: ID_40_FIELDS.refund, expectedCents: (_i, s, _r, res) => (res && res.residency !== "full_year" ? undefined : s.refundCents) },
      {
        field: ID_40_FIELDS.totalDue,
        expectedCents: (_i, s, _r, res) => (res && res.residency !== "full_year" ? undefined : s.amountOwedCents),
      },
      ...ID_40_OSTC_FIELDS,
    ],
  },
  dc_d40: std({
    taxable: DC_D40_FIELDS.taxableIncome,
    withholdingWithLocal: DC_D40_FIELDS.withholding,
    estimated: DC_D40_FIELDS.estimatedPayments,
    refund: DC_D40_FIELDS.refund,
    owed: DC_D40_FIELDS.totalAmountDue,
    extra: DC_D40_OSTC_FIELDS,
    radios: STATE_RADIO_CHECKS.dc_d40,
  }),
  mt_form2: std({
    withholdingWithLocal: MT_FORM2_FIELDS.withholdingW2,
    estimated: MT_FORM2_FIELDS.estimatedPayments,
    refund: MT_FORM2_FIELDS.refund,
    owed: MT_FORM2_FIELDS.taxDue,
    extra: MT_FORM2_PYNR_FIELDS,
    checkboxes: MT_FORM2_PYNR_CHECKBOXES,
  }),
  md_505: {
    fields: [
      { field: MD_505_FIELDS.taxableIncome31, expectedCents: (_i, s) => s.taxableIncomeCents },
      { field: MD_505_FIELDS.povertyCredit33, expectedCents: (_i, s) => stateLineCents(s, "33") },
      { field: MD_505_FIELDS.totalTaxContributions43, expectedCents: (_i, s) => s.totalTaxCents },
    ],
    dollarCentPairs: [
      {
        label: "withholding",
        dollarsField: MD_505_FIELDS.withholdingDollars44,
        centsField: MD_505_FIELDS.withholdingCents44,
        expectedCents: (_i, s) => sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]),
      },
      {
        label: "estimated",
        dollarsField: MD_505_FIELDS.estimatedDollars46,
        centsField: MD_505_FIELDS.estimatedCents46,
        expectedCents: (_i, s) => s.estimatedPaymentsCents,
      },
      {
        label: "refund",
        dollarsField: MD_505_FIELDS.refundDollars53,
        centsField: MD_505_FIELDS.refundCents53,
        expectedCents: (_i, s) => s.refundCents,
      },
      {
        label: "totalDue",
        dollarsField: MD_505_FIELDS.totalDueDollars55,
        centsField: MD_505_FIELDS.totalDueCents55,
        expectedCents: (_i, s) => s.amountOwedCents,
      },
    ],
    checkboxes: STATE_CHECKBOX_CHECKS.md_505,
  },
  az_140py: std({
    withholdingWithLocal: AZ_140PY_FIELDS.withholding63,
    estimated: AZ_140PY_FIELDS.estimatedPayments64a,
    refund: AZ_140PY_FIELDS.refund88,
    owed: AZ_140PY_FIELDS.amountOwed89,
    radios: STATE_RADIO_CHECKS.az_140py,
  }),
  az_140nr: std({
    withholdingWithLocal: AZ_140NR_FIELDS.withholding62,
    estimated: AZ_140NR_FIELDS.estimatedPayments63a,
    refund: AZ_140NR_FIELDS.refund86,
    owed: AZ_140NR_FIELDS.amountOwed87,
    radios: STATE_RADIO_CHECKS.az_140nr,
  }),
  ne_1040n: std({
    withholdingWithLocal: NE_1040N_FIELDS.withholdingW2,
    estimated: NE_1040N_FIELDS.estimatedPayments,
    refund: NE_1040N_FIELDS.refund,
    owed: NE_1040N_FIELDS.amountOwed,
    extra: [
      { field: NE_1040N_FIELDS.totalTaxPenalty, expectedCents: (_i, s) => sumSafeCents([s.totalTaxCents, ptetCreditAppliedCentsOf(s)]) },
      ...NE_1040N_PYNR_FIELDS,
    ],
    radios: STATE_RADIO_CHECKS.ne_1040n,
  }),
  ky_740np: std({
    taxable: KY_740NP_FIELDS.taxableIncome13,
    tax: KY_740NP_FIELDS.totalTax30,
    withholdingWithLocal: KY_740NP_FIELDS.withholding31a,
    estimated: KY_740NP_FIELDS.estimatedPayments31b,
    refund: KY_740NP_FIELDS.refund41,
    owed: KY_740NP_FIELDS.amountOwed36,
    checkboxes: STATE_CHECKBOX_CHECKS.ky_740np,
  }),
  in_it40pnr: std({ taxable: IN_IT40PNR_FIELDS.adjustedGrossIncome, refund: IN_IT40PNR_FIELDS.refund, owed: IN_IT40PNR_FIELDS.amountOwed }),
  wi_form1npr: std({
    tax: WI_1NPR_FIELDS.totalTax,
    withholdingWithLocal: WI_1NPR_FIELDS.withholding,
    estimated: WI_1NPR_FIELDS.estimatedPayments,
    refund: WI_1NPR_FIELDS.refund,
    owed: WI_1NPR_FIELDS.amountOwed,
    checkboxes: STATE_CHECKBOX_CHECKS.wi_form1npr,
  }),
  mn_m1nr: {
    fields: [
      {
        field: MN_M1NR_FIELDS.apportionedTax,
        expectedCents: (_i, s) => {
          const m1nr32 = stateLineCents(s, "M1NR 32");
          if (m1nr32 !== undefined) return sumSafeCents([m1nr32, stateLineCents(s, "M1MT") ?? 0]);
          const fallback = sumSafeCents([s.totalTaxCents, otherStateCreditCentsOf(s), stateLineCents(s, "M1C") ?? 0]);
          return stateLineCents(s, "M1NR") ?? Math.max(0, sumSafeCents([fallback, -(stateLineCents(s, "M1NI 12") ?? 0)]));
        },
      },
    ],
    checkboxes: STATE_CHECKBOX_CHECKS.mn_m1nr,
  },
  ut_tc40b: {
    fields: [{ field: UT_TC40B_FIELDS.line41, expectedCents: (_i, s) => sumSafeCents([s.totalTaxCents, otherStateCreditCentsOf(s)]) }],
    checkboxes: STATE_CHECKBOX_CHECKS.ut_tc40b,
  },
  de_pit_res: std({
    taxable: DE_PIT_RES_FIELDS.taxableIncome,
    withholdingWithLocal: DE_PIT_RES_FIELDS.withholding,
    estimated: DE_PIT_RES_FIELDS.estimatedPayments,
    refund: DE_PIT_RES_FIELDS.netRefund,
    owed: DE_PIT_RES_FIELDS.netBalanceDue,
    radios: STATE_RADIO_CHECKS.de_pit_res,
  }),
  vt_in111: std({
    tax: VT_IN111_FIELDS.totalTaxes,
    withholdingWithLocal: VT_IN111_FIELDS.withholding,
    estimated: VT_IN111_FIELDS.estimatedPayments,
    refund: VT_IN111_FIELDS.refund,
    owed: VT_IN111_FIELDS.amountDue,
    extra: VT_IN111_PYNR_FIELDS,
    radios: STATE_RADIO_CHECKS.vt_in111,
  }),
  ms_80105: std({
    taxable: MS_80105_FIELDS.taxableTaxpayer,
    withholdingWithLocal: MS_80105_FIELDS.withholding,
    estimated: MS_80105_FIELDS.estimatedPayments,
    refund: MS_80105_FIELDS.refund,
    owed: MS_80105_FIELDS.totalDue,
    extra: [{ field: MS_80105_FIELDS.totalTax, expectedCents: (_i, s) => sumSafeCents([s.totalTaxCents, ptetCreditAppliedCentsOf(s)]) }],
    checkboxes: STATE_CHECKBOX_CHECKS.ms_80105,
  }),
  nd_nd1: std({
    tax: ND_ND1_FIELDS.netTax,
    withholdingWithLocal: ND_ND1_FIELDS.withholding,
    refund: ND_ND1_FIELDS.refund,
    owed: ND_ND1_FIELDS.balanceDue,
    extra: ND_ND1_PYNR_FIELDS,
  }),
  ri_ri1040: {
    dollarCentPairs: [
      {
        label: "taxableIncome",
        dollarsField: RI_RI1040_FIELDS.taxableIncome,
        centsField: riCentsField(RI_RI1040_FIELDS.taxableIncome),
        expectedCents: (_i, s) => s.taxableIncomeCents,
        rounding: "cents",
      },
      {
        label: "totalTax13a",
        dollarsField: RI_RI1040_FIELDS.totalTax13a,
        centsField: riCentsField(RI_RI1040_FIELDS.totalTax13a),
        expectedCents: (_i, s) => sumSafeCents([s.totalTaxCents, ptetCreditAppliedCentsOf(s)]),
        rounding: "cents",
      },
      {
        label: "totalTax13b",
        dollarsField: RI_RI1040_FIELDS.totalTax13b,
        centsField: RI_RI1040_FIELDS.totalTax13bCents,
        expectedCents: (_i, s) => sumSafeCents([s.totalTaxCents, ptetCreditAppliedCentsOf(s)]),
        rounding: "cents",
      },
      {
        label: "withholding",
        dollarsField: RI_RI1040_FIELDS.withholding,
        centsField: riCentsField(RI_RI1040_FIELDS.withholding),
        expectedCents: (_i, s) => sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]),
        rounding: "cents",
      },
      {
        label: "estimatedPayments",
        dollarsField: RI_RI1040_FIELDS.estimatedPayments,
        centsField: riCentsField(RI_RI1040_FIELDS.estimatedPayments),
        expectedCents: (_i, s) => s.estimatedPaymentsCents,
        rounding: "cents",
      },
      {
        label: "refund",
        dollarsField: RI_RI1040_FIELDS.refund,
        centsField: riCentsField(RI_RI1040_FIELDS.refund),
        expectedCents: (_i, s) => s.refundCents,
        rounding: "cents",
      },
      {
        label: "totalAmountDue",
        dollarsField: RI_RI1040_FIELDS.totalAmountDue,
        centsField: riCentsField(RI_RI1040_FIELDS.totalAmountDue),
        expectedCents: (_i, s) => s.amountOwedCents,
        rounding: "cents",
      },
    ],
  },
  al_40: std({
    taxable: AL_FORM40_FIELDS.taxableIncome,
    withholdingWithLocal: AL_FORM40_FIELDS.withholdingTotal,
    refund: AL_FORM40_FIELDS.refund,
    owed: AL_FORM40_FIELDS.amountOwed,
    extra: [
      { field: AL_FORM40_FIELDS.totalTaxLiability, expectedCents: (_i, s) => sumSafeCents([s.totalTaxCents, ptetCreditAppliedCentsOf(s)]) },
      ...AL_40_OSTC_FIELDS,
      ...AL_40_PYNR_FIELDS,
    ],
    checkboxes: [...AL_40_OSTC_CHECKBOXES, ...(STATE_CHECKBOX_CHECKS.al_40 ?? [])],
    textFields: AL_40_PYNR_TEXT_CHECKS,
  }),
  hi_n11: std({
    taxable: HI_N11_FIELDS.taxableIncome,
    withholdingWithLocal: HI_N11_FIELDS.withholding,
    estimated: HI_N11_FIELDS.estimatedPayments,
    refund: HI_N11_FIELDS.refund,
    owed: HI_N11_FIELDS.amountOwed,
    extra: HI_N11_OSTC_FIELDS,
  }),
  me_1040me: std({
    withholdingWithLocal: ME_1040ME_FIELDS.withholding,
    estimated: ME_1040ME_FIELDS.estimatedPayments,
    refund: ME_1040ME_FIELDS.refund,
    owed: ME_1040ME_FIELDS.amountDue,
    extra: ME_1040ME_PYNR_FIELDS,
    radios: STATE_RADIO_CHECKS.me_1040me,
  }),
  mo_1040: std({
    withholdingWithLocal: MO_MO1040_FIELDS.withholding,
    estimated: MO_MO1040_FIELDS.estimatedPayments,
    refund: MO_MO1040_FIELDS.refund,
    owed: MO_MO1040_FIELDS.amountDue,
    extra: [
      {
        field: MO_MO1040_FIELDS.taxableY,
        expectedCents: (_i, s, _r, res) =>
          res && res.residency !== "full_year" ? (stateLineCents(s, "Base") ?? s.taxableIncomeCents) : s.taxableIncomeCents,
      },
      ...MO_1040_PYNR_FIELDS,
    ],
  }),
  ok_511: std({
    taxable: OK_511_FIELDS.taxableIncome,
    withholdingWithLocal: OK_511_FIELDS.withholding21,
    estimated: OK_511_FIELDS.estimated22,
    refund: OK_511_FIELDS.refund38,
    owed: OK_511_FIELDS.totalDue42,
    checkboxes: STATE_CHECKBOX_CHECKS.ok_511,
  }),
  pa_nrh: { fields: [{ field: PA_NRH_FIELDS.apportionedCompensation, expectedCents: (_i, s) => s.taxableIncomeCents }] },
  co_dr0104pn: {
    fields: [{ field: CO_DR0104PN_FIELDS.apportionedTax, expectedCents: (_i, s) => stateLineCents(s, "PN 36") ?? s.totalTaxCents }],
    radios: STATE_RADIO_CHECKS.co_dr0104pn,
  },
  or_40p: std({
    tax: OR_40P_FIELDS.taxAfterCredits,
    withholdingWithLocal: OR_40P_FIELDS.withholding,
    estimated: OR_40P_FIELDS.estimatedPayments,
    refund: OR_40P_FIELDS.netRefund,
    owed: OR_40P_FIELDS.amountOwed,
    radios: STATE_RADIO_CHECKS.or_40p,
  }),
  or_40n: std({
    taxable: OR_40N_FIELDS.taxableIncome,
    tax: OR_40N_FIELDS.taxAfterCredits,
    withholdingWithLocal: OR_40N_FIELDS.withholding,
    estimated: OR_40N_FIELDS.estimatedPayments,
    refund: OR_40N_FIELDS.netRefund,
    owed: OR_40N_FIELDS.amountOwed,
    radios: STATE_RADIO_CHECKS.or_40n,
  }),
  oh_itnrc: {
    fields: [{ field: OH_ITNRC_FIELDS.nonresidentCredit, expectedCents: (_i, s) => stateLineCents(s, "NRC 20") ?? 0, whenPresent: true }],
  },
  mi_schnr: { fields: [{ field: MI_SCHNR_FIELDS.allowanceProrated, expectedCents: (_i, s) => stateLineCents(s, "NR 16") ?? 0 }] },
  dc_d40b: {
    fields: [
      { field: DC_D40B_FIELDS.withholding, expectedCents: (_i, s) => sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]) },
      { field: DC_D40B_FIELDS.estimatedPayments, expectedCents: (_i, s) => s.estimatedPaymentsCents },
      { field: DC_D40B_FIELDS.refundRequest, expectedCents: (_i, s) => s.refundCents },
    ],
  },
} as const satisfies Record<string, StateReconciliationDescriptor>;

export const STATE_RECONCILE_DESCRIPTORS: Record<BaseOfficialStateTemplateKey, StateReconciliationDescriptor> = attachArithmeticChecks({
  ...STATE_RECONCILE_DESCRIPTORS_A,
  ...STATE_RECONCILE_DESCRIPTORS_B,
  ...STATE_RECONCILE_DESCRIPTORS_C,
  ...STATE_RECONCILE_DESCRIPTORS_D,
});
