import { AZ_140_FIELDS, CO_DR0104_FIELDS, IN_IT40_FIELDS } from "./co-az-md-in-field-maps.js";
import { GA_500_FIELDS, MI_1040_FIELDS, OH_IT1040_FIELDS, PA_40_FIELDS } from "./il-pa-oh-ga-mi-field-maps.js";
import { KS_K40_FIELDS } from "./ks-k40-fields.js";
import { KY_740_FIELDS, LA_IT540_FIELDS } from "./la-ky-or-field-maps.js";
import { MD_502_FIELDS } from "./md-502-field-map.js";
import { OR_40_FIELDS } from "./or-field-map.js";
import { stateLineCents } from "./state-field-map-kit.js";
import type { StateReconciliationDescriptor } from "./state-pdf-plan.js";
import { prePtetPairChecks, prePtetPaymentsExpected, prePtetTaxExpected, preRefundablePairChecks } from "./state-ptet-export.js";
import { KS_K40_PYNR_FIELDS } from "./state-reconcile-descriptors-c.js";
import {
  AR_AR1000F_OSTC_FIELDS,
  KS_K40_OSTC_FIELDS,
  MD_502_PART_YEAR_FIELDS,
  MD_502_PART_YEAR_TEXT_CHECKS,
  MN_M1_RECONCILE_FIELDS,
  OH_IT1040_OSTC_FIELDS,
  PA_40_OSTC_FIELDS,
  std,
  UT_TC40_OSTC_FIELDS,
} from "./state-reconcile-ostc.js";
import { STATE_CHECKBOX_CHECKS, STATE_RADIO_CHECKS } from "./state-reconcile-selections.js";
import { AR_AR1000F_FIELDS } from "./ut-ar-field-maps.js";
import { UT_TC40_FIELDS } from "./ut-ia-ks-field-maps.js";
import { MN_M1_FIELDS, WI_FORM1_FIELDS, wiForm1AllocatedPaymentCents } from "./wi-mn-field-maps.js";

export const STATE_RECONCILE_DESCRIPTORS_A2 = {
  pa_40: std({
    taxable: PA_40_FIELDS.adjustedTaxable,
    withholding: PA_40_FIELDS.withholding,
    estimated: PA_40_FIELDS.estimatedPayments,
    refund: PA_40_FIELDS.refund,
    owed: PA_40_FIELDS.totalDue,
    extra: PA_40_OSTC_FIELDS,
    checkboxes: STATE_CHECKBOX_CHECKS.pa_40,
  }),
  oh_it1040: std({
    agi: OH_IT1040_FIELDS.federalAgi,
    withholding: OH_IT1040_FIELDS.withholding,
    estimated: OH_IT1040_FIELDS.estimatedPayments,
    refund: OH_IT1040_FIELDS.refund,
    owed: OH_IT1040_FIELDS.amountDue,
    extra: [...prePtetPairChecks(OH_IT1040_FIELDS.totalTax, OH_IT1040_FIELDS.totalPayments), ...OH_IT1040_OSTC_FIELDS],
    checkboxes: STATE_CHECKBOX_CHECKS.oh_it1040,
  }),
  ga_500: std({
    agi: GA_500_FIELDS.federalAgi,
    taxable: GA_500_FIELDS.taxableIncome,
    tax: GA_500_FIELDS.balanceAfterCredits,
    withholding: GA_500_FIELDS.withholding,
    estimated: GA_500_FIELDS.estimatedPayments,
    totalPayments: GA_500_FIELDS.totalPrepayments,
    refund: GA_500_FIELDS.refund,
    owed: GA_500_FIELDS.owed,
    extra: [
      { field: GA_500_FIELDS.overpayment, expectedCents: (_i, s) => s.refundCents },
      { field: GA_500_FIELDS.balanceDue, expectedCents: (_i, s) => s.amountOwedCents },
    ],
  }),
  mi_1040: std({
    agi: MI_1040_FIELDS.federalAgi,
    withholding: MI_1040_FIELDS.withholding,
    estimated: MI_1040_FIELDS.estimatedPayments,
    refund: MI_1040_FIELDS.refund,
    owed: MI_1040_FIELDS.amountOwed,
  }),
  co_dr0104: std({
    withholdingWithLocal: CO_DR0104_FIELDS.withholding,
    estimated: CO_DR0104_FIELDS.estimatedPayments,
    refund: CO_DR0104_FIELDS.refund,
    owed: CO_DR0104_FIELDS.amountOwed,
    extra: [
      {
        field: CO_DR0104_FIELDS.netTaxAndRepayment,
        expectedCents: (i, s, r, res) => (res && res.residency !== "full_year" ? prePtetTaxExpected(i, s, r, res) : undefined),
      },
      {
        field: CO_DR0104_FIELDS.totalPayments,
        expectedCents: (i, s, r, res) => (res && res.residency !== "full_year" ? prePtetPaymentsExpected(i, s, r, res) : undefined),
      },
    ],
    radios: STATE_RADIO_CHECKS.co_dr0104,
  }),
  az_140: std({
    taxable: AZ_140_FIELDS.taxableIncome,
    withholdingWithLocal: AZ_140_FIELDS.withholding,
    estimated: AZ_140_FIELDS.estimatedPayments,
    refund: AZ_140_FIELDS.refund,
    owed: AZ_140_FIELDS.amountOwed,
    radios: STATE_RADIO_CHECKS.az_140,
  }),
  md_502: std({
    taxable: MD_502_FIELDS.taxableIncome,
    withholdingWithLocal: MD_502_FIELDS.withholding,
    estimated: MD_502_FIELDS.estimatedPayments,
    refund: MD_502_FIELDS.refund,
    owed: MD_502_FIELDS.totalAmountDue,
    extra: MD_502_PART_YEAR_FIELDS,
    checkboxes: STATE_CHECKBOX_CHECKS.md_502,
    textFields: MD_502_PART_YEAR_TEXT_CHECKS,
  }),
  in_it40: std({
    taxable: IN_IT40_FIELDS.taxableIncome,
    refund: IN_IT40_FIELDS.refund,
    owed: IN_IT40_FIELDS.amountOwed,
    checkboxes: STATE_CHECKBOX_CHECKS.in_it40,
  }),
  wi_form1: std({
    taxable: WI_FORM1_FIELDS.taxableIncome,
    refund: WI_FORM1_FIELDS.refund,
    owed: WI_FORM1_FIELDS.amountOwed,
    extra: [
      { field: WI_FORM1_FIELDS.withholding, expectedCents: (i, s, r) => wiForm1AllocatedPaymentCents(i, s, r)[0] },
      { field: WI_FORM1_FIELDS.estimatedPayments, expectedCents: (i, s, r) => wiForm1AllocatedPaymentCents(i, s, r)[1] },
    ],
    checkboxes: STATE_CHECKBOX_CHECKS.wi_form1,
  }),
  mn_m1: std({
    withholdingWithLocal: MN_M1_FIELDS.withholding,
    estimated: MN_M1_FIELDS.estimatedPayments,
    refund: MN_M1_FIELDS.refund,
    owed: MN_M1_FIELDS.amountOwed,
    extra: MN_M1_RECONCILE_FIELDS,
  }),
  ut_tc40: std({
    withholdingWithLocal: UT_TC40_FIELDS.withholding,
    refund: UT_TC40_FIELDS.refund,
    owed: UT_TC40_FIELDS.totalDue,
    extra: UT_TC40_OSTC_FIELDS,
  }),
  ks_k40: std({
    withholdingWithLocal: KS_K40_FIELDS.withholding,
    estimated: KS_K40_FIELDS.estimatedPayments,
    refund: KS_K40_FIELDS.refund,
    owed: KS_K40_FIELDS.amountOwed,
    extra: [
      { field: KS_K40_FIELDS.totalTaxBalance, expectedCents: prePtetTaxExpected },
      {
        field: KS_K40_FIELDS.taxableIncome,
        expectedCents: (_i, s, _r, res) =>
          res && res.residency !== "full_year" ? (stateLineCents(s, "Base") ?? s.taxableIncomeCents) : s.taxableIncomeCents,
      },
      ...KS_K40_OSTC_FIELDS,
      ...KS_K40_PYNR_FIELDS,
    ],
    checkboxes: STATE_CHECKBOX_CHECKS.ks_k40,
  }),
  la_it540: std({
    taxable: LA_IT540_FIELDS.taxableIncome,
    tax: LA_IT540_FIELDS.totalTax,
    withholding: LA_IT540_FIELDS.withholding,
    estimated: LA_IT540_FIELDS.estimatedPayments,
    refund: LA_IT540_FIELDS.refund,
    owed: LA_IT540_FIELDS.balanceDue,
  }),
  ky_740: std({
    taxable: KY_740_FIELDS.line11,
    withholding: KY_740_FIELDS.line31a,
    estimated: KY_740_FIELDS.line31b,
    refund: KY_740_FIELDS.line41,
    owed: KY_740_FIELDS.line36,
    extra: prePtetPairChecks(KY_740_FIELDS.line30, KY_740_FIELDS.line32),
    checkboxes: STATE_CHECKBOX_CHECKS.ky_740,
  }),
  or_40: std({
    agi: OR_40_FIELDS.federalAgi,
    taxable: OR_40_FIELDS.taxableIncome,
    withholding: OR_40_FIELDS.withholding33,
    estimated: OR_40_FIELDS.estimated35,
    refund: OR_40_FIELDS.netRefund53,
    owed: OR_40_FIELDS.amountOwed46,
    extra: preRefundablePairChecks(OR_40_FIELDS.taxAfterCredits31, OR_40_FIELDS.totalPayments40),
    radios: STATE_RADIO_CHECKS.or_40,
  }),
  ar_ar1000f: std({
    taxable: AR_AR1000F_FIELDS.taxableIncome28,
    tax: AR_AR1000F_FIELDS.netTax38,
    withholding: AR_AR1000F_FIELDS.withholding39a,
    estimated: AR_AR1000F_FIELDS.estimated40,
    totalPayments: AR_AR1000F_FIELDS.totalPayments44,
    refund: AR_AR1000F_FIELDS.refund50,
    owed: AR_AR1000F_FIELDS.totalDue52c,
    extra: AR_AR1000F_OSTC_FIELDS,
    radios: STATE_RADIO_CHECKS.ar_ar1000f,
  }),
} as const satisfies Record<string, StateReconciliationDescriptor>;
